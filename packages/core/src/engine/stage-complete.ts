// 최종 결재와 완료 (설계 9절): 결재 화면 정보, 결재 반영, 기본 브랜치 합치기, 로컬 머지와 PR.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commitCount, currentBranch, git, gitAsync, gitRaw, headCommit, isAncestor, mergeInProgress, statusLines, unmergedPaths } from '../git.js';
import { type Criterion, ImplementOutputSchema, type StepPlan, type VerifyResult } from '../schemas.js';
import { riskyFiles } from '../risky.js';
import type { Run, Stage } from '../store.js';
import { githubRepoOf, prBody } from './pr.js';
import { mergeBody } from '../commit-message.js';
import type { AdvanceResult, FinalDecision, FinalGateInfo, StepGateInfo } from './types.js';
import { errMessage, isAbort, oneLine } from './util.js';
import type { EngineCore } from './core.js';
import { cancelReason, decidedBy } from './delegate.js';

/** PR 완료에서 원격 git(fetch, push)과 gh 호출의 시간 제한 */
export const GIT_NETWORK_TIMEOUT_MS = 300_000;
const GH_TIMEOUT_MS = 120_000;
/** PR을 만들 원격 */
export const PR_REMOTE = 'origin';

/** 머지하려고 기본 브랜치를 합치는 횟수 한도 (기본 브랜치가 계속 앞으로 가면 사람에게) */
const MAX_SYNCS = 3;

/** 기본 브랜치가 base에서 얼마나 앞서 갔는지, 지금 머지하면 충돌하는지 (작업 트리를 건드리지 않는 merge-tree로 확인) */
export function baseDrift(repo: string, defaultBranch: string, head: string): { behind: number; conflicts: string[] | null } {
  // head에 없는 기본 브랜치 커밋 (기본 브랜치를 합친 뒤에는 그 뒤로 들어온 것만)
  const count = gitRaw(repo, ['rev-list', '--count', `${head}..refs/heads/${defaultBranch}`]);
  const behind = count.code === 0 ? Number(count.stdout.trim()) || 0 : 0;
  if (behind === 0) return { behind, conflicts: [] };
  const mt = gitRaw(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `refs/heads/${defaultBranch}`, head]);
  if (mt.code !== 0 && mt.code !== 1) return { behind, conflicts: null };
  const files = mt.stdout.split('\n').slice(1).map((x) => x.trim()).filter(Boolean);
  return { behind, conflicts: mt.code === 1 ? [...new Set(files)] : [] };
}

export function applyFinalDecision(core: EngineCore, run: Run): AdvanceResult | undefined {
  const pending = core.store.pendingDecision(run.id, 'final', run.verifyRound);
  if (!pending) return core.waiting(run, 'final');
  core.store.consumeDecision(pending.id);
  const d = pending.decision as FinalDecision;
  core.emit(run.id, { type: 'gate.decided', gate: 'final', round: run.verifyRound, action: d.action, ...decidedBy(pending) });
  if (d.action === 'cancel') return core.cancel(run, cancelReason(pending, '최종 결재에서 취소'));
  if (d.action === 'rework') {
    // 머지하려고 기본 브랜치를 합치던 중이었으면 그 합치기는 접는다 (고친 뒤 머지할 때 다시 합친다)
    abortSync(core, run);
    const { sync: _s, complete: _c, verify: _v, finalUnpassed, ...rest } = run.stageInput;
    core.move(
      run,
      'implementing',
      {
        implRetries: run.implRetries + 1,
        stageFloor: core.store.lastStage(run.id)?.id ?? 0,
        stageInput: { ...rest, implement: { kind: 'feedback', feedback: d.feedback.trim(), ...(finalUnpassed ? { unpassed: true } : {}) } },
      },
      '최종 결재에서 수정을 요청함',
    );
    return undefined;
  }
  core.move(run, 'completing', { stageInput: { ...run.stageInput, complete: { via: d.action } } });
  return undefined;
}

export async function completeStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
  const via = run.stageInput.complete?.via ?? run.config.completion;
  return via === 'pr' ? completePr(core, run, signal) : completeMerge(core, run);
}

/** PR 완료: 브랜치를 push하고 gh로 PR을 만든다. 사용자의 체크아웃은 건드리지 않는다 */
async function completePr(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
  const project = core.mustProject(run.projectId);
  const repo = project.repoPath;
  const base = project.defaultBranch;
  const branch = run.branch as string;
  const stage = core.startStage(run, 'complete', 0);
  const blocked = (reason: string): AdvanceResult => {
    core.store.endStage(stage, 'failed', 'blocked', { detail: reason });
    core.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'blocked', detail: reason });
    const next = core.move(run, 'awaiting_final_approval', {}, reason);
    return { runId: run.id, status: next.status, gate: 'final', reason };
  };
  const remoteUrl = gitRaw(repo, ['remote', 'get-url', PR_REMOTE]);
  if (remoteUrl.code !== 0) return blocked(`원격 저장소(${PR_REMOTE})가 없어 PR을 만들 수 없습니다. 머지를 고르거나 원격을 추가하세요`);
  const net = { timeoutMs: GIT_NETWORK_TIMEOUT_MS, ...(signal ? { signal } : {}) };
  // 작업을 시작한 커밋이 원격 기본 브랜치에 있어야 PR에 push하지 않은 다른 커밋이 섞이지 않는다
  const fetch = await gitAsync(repo, ['fetch', '--quiet', '--no-tags', PR_REMOTE, `+refs/heads/${base}:refs/remotes/${PR_REMOTE}/${base}`], net);
  if (fetch.cancelled) return core.interrupted(run, stage);
  if (fetch.code !== 0) return core.stageFailed(run, stage, `${PR_REMOTE}에서 ${base} 브랜치를 가져오지 못했습니다: ${oneLine(fetch.stderr, 300)}`, 'merge');
  const baseCommit = run.baseCommit as string;
  if (gitRaw(repo, ['merge-base', '--is-ancestor', baseCommit, `refs/remotes/${PR_REMOTE}/${base}`]).code !== 0) {
    return blocked(`작업을 시작한 커밋 ${baseCommit.slice(0, 7)}이 ${PR_REMOTE}/${base}에 없습니다. 기본 브랜치(${base})를 먼저 push하세요 (그대로 PR을 만들면 push하지 않은 커밋이 섞입니다)`);
  }
  const push = await gitAsync(repo, ['push', '--quiet', PR_REMOTE, `refs/heads/${branch}:refs/heads/${branch}`], net);
  if (push.cancelled) return core.interrupted(run, stage);
  if (push.code !== 0) return core.stageFailed(run, stage, `브랜치를 push하지 못했습니다: ${oneLine(push.stderr, 300)}`, 'merge');

  const githubRepo = githubRepoOf(remoteUrl.stdout);
  const call = { timeoutMs: GH_TIMEOUT_MS, ...(signal ? { signal } : {}) };
  let url: string;
  try {
    // 이전 시도에서 PR을 만든 뒤 끊겼으면 그 PR을 쓴다
    const existing = await core.pr.find(repo, branch, githubRepo, call);
    if (existing) url = existing;
    else {
      const { title, bodyFile } = prContent(core, run);
      url = await core.pr.create({ repo, base, head: branch, title, bodyFile, ...(githubRepo ? { githubRepo } : {}) }, call);
    }
  } catch (e) {
    if (isAbort(e)) return core.interrupted(run, stage);
    return core.stageFailed(run, stage, errMessage(e), 'merge');
  }
  core.store.updateRun(run.id, { prUrl: url });
  // 막 만들었거나 열린 것을 찾은 PR이다. 그 뒤는 PR 따라가기가 본다 (pr-follow.ts)
  core.store.setPrState(run.id, { checkedAt: new Date(core.now()).toISOString(), expected: run.prState, state: 'open' });
  // PR이 머지될 때까지 브랜치는 남기고 worktree만 정리한다
  core.removeWorktree(run, repo);
  core.endStage(run, stage, 'pr', { url, branch });
  core.emit(run.id, { type: 'pr.created', url, branch });
  core.move(run, 'done', {}, `PR을 만들었습니다: ${url}`);
  return { runId: run.id, status: 'done' };
}

/**
 * 이 의뢰의 구현 커밋 제목 (브랜치 차례대로, 충돌을 푼 합치기 포함). 머지 본문에 "바뀐 것"으로 적는다.
 * 정리한 단계는 그 구현 커밋 하나, 정리하지 못한 단계(기본 브랜치를 합침)는 구현 단계가 남긴 커밋. 되감아 브랜치에서 빠진 커밋은 적지 않는다
 */
function implementSubjects(core: EngineCore, run: Run, repo: string): string[] {
  const wanted = new Set([
    ...run.steps.flatMap((p) => (p.commit ? [p.commit] : [])),
    ...core.store.listStages(run.id).flatMap((s) => {
      const c = s.kind === 'implement' && s.status === 'succeeded' ? s.output?.commit : undefined;
      return typeof c === 'string' ? [c] : [];
    }),
  ]);
  const tip = run.lastAppCommit ?? run.branch;
  if (!tip || !run.baseCommit) return [];
  const onBranch = gitRaw(repo, ['rev-list', '--reverse', '--first-parent', `${run.baseCommit}..${tip}`]);
  if (onBranch.code !== 0) return [];
  return onBranch.stdout
    .split('\n')
    .filter((c) => wanted.has(c))
    .flatMap((c) => {
      const r = gitRaw(repo, ['log', '-1', '--format=%s', c]);
      return r.code === 0 && r.stdout.trim() ? [r.stdout.trim()] : [];
    });
}

/** PR 제목과 본문 파일 (본문은 앱 데이터에 쓴다). 승인한 의뢰서를 본문에 접어 넣는다: 저장소에는 커밋하지 않으므로 검토자가 볼 곳은 여기다 */
function prContent(core: EngineCore, run: Run): { title: string; bodyFile: string } {
  const spec = core.approvedSpec(run);
  const checks = core.store.lastSucceededStage(run.id, 'checks')?.output ?? [];
  const body = prBody({
    goal: run.goal,
    runId: run.id,
    specMarkdown: spec.specMarkdown,
    criteria: spec.criteria.map((c) => ({ id: c.id, desc: c.desc })),
    results: run.stepCount > 1 ? latestResults(core, run, spec.criteria) : (core.lastReport(run)?.results ?? []),
    verifyRound: run.verifyRound,
    implRetries: run.implRetries,
    checks: checks.map((c) => ({ name: c.name, passed: c.passed, ...(c.baselineFailed && (c.exitCode !== 0 || c.timedOut) ? { knownFailure: true } : {}) })),
  });
  const bodyFile = path.join(core.paths.run(run.id).root, 'pr-body.md');
  mkdirSync(path.dirname(bodyFile), { recursive: true });
  writeFileSync(bodyFile, core.repoMask(core.worktree(run)).text(body));
  // PR 제목은 머지 제목과 같다 (설계 담당이 저장소 관례대로 씀, 결정 47). 형식이 없는 예전 의뢰는 spec 첫 제목
  return { title: core.repoMask(core.worktree(run)).text(core.commitStyle(run).title), bodyFile };
}

function completeMerge(core: EngineCore, run: Run): AdvanceResult | undefined {
  const project = core.mustProject(run.projectId);
  const repo = project.repoPath;
  const stage = core.startStage(run, 'complete', 0);
  const branch = run.branch as string;
  // 사용자의 실제 체크아웃이 기본 브랜치이고 깨끗할 때만 머지한다
  const current = currentBranch(repo);
  const dirty = statusLines(repo, { untracked: false });
  if (current !== project.defaultBranch || dirty.length > 0) {
    const reason =
      current !== project.defaultBranch
        ? `저장소가 기본 브랜치(${project.defaultBranch})가 아니라 ${current ?? '(detached)'}에 있어 머지하지 않았습니다`
        : `저장소에 커밋하지 않은 변경이 있어 머지하지 않았습니다 (${dirty.length}개)`;
    core.store.endStage(stage, 'failed', 'blocked', { detail: reason });
    core.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'blocked', detail: reason });
    const next = core.move(run, 'awaiting_final_approval', {}, reason);
    return { runId: run.id, status: next.status, gate: 'final', reason };
  }
  // 의뢰를 시작한 뒤 기본 브랜치가 앞으로 갔으면 먼저 작업 사본에 합친다 (합친 코드를 검사한 뒤에 머지)
  const synced = syncDefault(core, run, stage, project.defaultBranch);
  if (synced !== 'current') return synced;
  const style = core.commitStyle(run);
  const mergeMessage = core.commitMessage(run, {
    title: style.title,
    body: mergeBody({ goal: run.goal, changes: implementSubjects(core, run, repo), criteria: core.approvedSpec(run).criteria, language: style.language }),
    roles: ['design', 'implement'],
  });
  const merge = gitRaw(repo, ['merge', '--no-ff', '--no-edit', '-m', mergeMessage, branch]);
  if (merge.code !== 0) {
    gitRaw(repo, ['merge', '--abort']);
    const reason = `머지 실패: ${oneLine(merge.stdout + merge.stderr, 300)}`;
    core.store.endStage(stage, 'failed', 'conflict', { detail: reason });
    core.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'conflict', detail: reason });
    return core.escalate(run, reason, 'merge');
  }
  const mergeCommit = headCommit(repo);
  core.removeWorktree(run, repo);
  gitRaw(repo, ['branch', '-d', branch]);
  core.endStage(run, stage, 'merged', { mergeCommit, branch });
  core.move(run, 'done', {}, `${project.defaultBranch}에 머지함 (${mergeCommit.slice(0, 7)})`);
  return { runId: run.id, status: 'done' };
}

/**
 * 기본 브랜치를 작업 사본에 합친다.
 * - 이미 들어 있으면 'current'
 * - 충돌 없이 합쳐지면 검사만 다시 (통과하면 머지로 돌아옴)
 * - 충돌하면 구현 담당에게 맡기고, 검사와 감정을 다시 거쳐 최종 결재로
 */
function syncDefault(core: EngineCore, run: Run, stage: Stage<'complete'>, defaultBranch: string): AdvanceResult | undefined | 'current' {
  const wt = core.worktree(run);
  const target = gitRaw(wt, ['rev-parse', '--verify', '-q', `refs/heads/${defaultBranch}^{commit}`]).stdout.trim();
  if (!target || isAncestor(wt, target, 'HEAD')) return 'current';
  const fail = (reason: string): AdvanceResult => {
    core.store.endStage(stage, 'failed', 'conflict', { detail: reason });
    core.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'conflict', detail: reason });
    return core.escalate(run, reason, 'merge');
  };
  const syncs = core.store.listStages(run.id).filter((s) => s.kind === 'complete' && (s.outcome === 'synced' || s.outcome === 'sync-conflict')).length;
  if (syncs >= MAX_SYNCS) return fail(`기본 브랜치(${defaultBranch})가 계속 앞으로 가서 ${syncs}번 합쳤지만 아직 머지하지 못했습니다`);
  const behind = commitCount(wt, 'HEAD', target);
  const commits = git(wt, 'log', '--no-merges', '--format=%h %s', '-n', '20', `HEAD..${target}`).split('\n').filter(Boolean);
  const m = gitRaw(wt, ['merge', '--no-ff', '--no-edit', '-m', core.syncMessage(run, defaultBranch), target]);
  if (m.code === 0) {
    const head = headCommit(wt);
    core.store.tx(() => {
      core.endStage(run, stage, 'synced', { target, behind, commits });
      core.log(run.id, 'info', `기본 브랜치(${defaultBranch})의 새 커밋 ${behind}개를 충돌 없이 합쳤습니다. 합친 코드로 검사를 다시 돌리고, 통과하면 머지합니다`);
      core.move(run, 'checking', { lastAppCommit: head, stageInput: { ...run.stageInput, sync: { target, behind, commits, conflicts: [], direct: true } } });
    });
    return undefined;
  }
  const conflicts = unmergedPaths(wt);
  if (!conflicts.length) {
    gitRaw(wt, ['merge', '--abort']);
    return fail(`기본 브랜치(${defaultBranch})를 합치지 못했습니다: ${oneLine(m.stdout + m.stderr, 300)}`);
  }
  core.store.tx(() => {
    core.store.endStage(stage, 'succeeded', 'sync-conflict', { output: { target, behind, commits, conflicts } });
    core.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'sync-conflict', detail: conflicts.join(', ') });
    core.move(
      run,
      'implementing',
      { stageInput: { ...run.stageInput, sync: { target, behind, commits, conflicts, direct: false }, implement: { kind: 'sync', target, commits, conflicts, checks: [] } } },
      `기본 브랜치(${defaultBranch})를 합치다 충돌했습니다 (${conflicts.join(', ')}). ${core.agentFor(run, 'implement')}에게 맡깁니다`,
    );
  });
  return undefined;
}

/** 기본 브랜치를 합치다 멈춘 상태를 되돌린다 (사람이 최종 결재로 보내거나 다른 길을 고를 때) */
export function abortSync(core: EngineCore, run: Run): void {
  const wt = run.worktreePath;
  if (wt && existsSync(wt) && mergeInProgress(wt)) {
    gitRaw(wt, ['merge', '--abort']);
    core.log(run.id, 'info', '기본 브랜치를 합치던 것을 되돌렸습니다 (충돌 해결 전)');
  }
}

/** 최종 게이트에 보여 줄 정보 */
export function finalGateInfo(core: EngineCore, runId: string): FinalGateInfo {
  const run = core.mustRun(runId);
  const wt = core.worktree(run);
  // 기본 브랜치를 합쳤으면 그 지점부터: 기본 브랜치에 더해지는 변경만 보여 준다
  const base = core.diffBase(run);
  const head = headCommit(wt);
  const files = git(wt, 'diff', '--name-only', `${base}..HEAD`).split('\n').filter(Boolean);
  const risky = riskyFiles(files);
  const report = core.store.lastSucceededStage(runId, 'verify')?.output ?? null;
  const project = core.mustProject(run.projectId);
  const remote = gitRaw(project.repoPath, ['remote', 'get-url', PR_REMOTE]);
  const drift = baseDrift(project.repoPath, project.defaultBranch, head);
  const sync = run.stageInput.sync;
  return {
    branch: run.branch ?? '',
    base,
    head,
    defaultBranch: project.defaultBranch,
    ...drift,
    commits: Number(git(wt, 'rev-list', '--count', `${base}..HEAD`)),
    stat: git(wt, 'diff', '--stat', `${base}..HEAD`),
    report,
    risky,
    completion: run.config.completion,
    remote: remote.code === 0 ? remote.stdout.trim() : null,
    synced: sync && !sync.direct ? { behind: sync.behind, commits: sync.commits, conflicts: sync.conflicts } : null,
    implNotes: implNotes(core, runId),
    ...(run.stepCount > 1 ? { steps: stepReports(core, run) } : {}),
  };
}

/** 단계마다 마지막 감정서: 합격한 단계는 합격 회차, 지금 단계는 그 단계의 마지막 감정 */
function stepReports(core: EngineCore, run: Run): StepGateInfo[] {
  let plan: StepPlan[] = [];
  try {
    plan = core.approvedSpec(run).steps;
  } catch {
    // 의뢰서를 읽지 못하면 이름 없이
  }
  const progress = core.stepProgress(run);
  const verifies = core.store.listStages(run.id).filter((s) => s.kind === 'verify').filter((s) => s.status === 'succeeded' && s.round > 0);
  return Array.from({ length: run.stepCount }, (_, i) => {
    const step = i + 1;
    const passedRound = progress[i]?.passedRound ?? null;
    const last = step === run.step ? verifies.filter((s) => (s.output?.step ?? 1) === step).at(-1) : undefined;
    const round = passedRound ?? last?.round ?? null;
    const report = round === null ? null : (core.store.lastSucceededStage(run.id, 'verify', round)?.output ?? null);
    return { step, name: plan[i]?.name ?? `단계 ${step}`, goal: plan[i]?.goal ?? '', passed: passedRound !== null, round, report };
  });
}

/** 기준마다 가장 나중 판정 (단계로 나눈 의뢰는 단계마다 감정이 따로라서 모아 본다). 나누지 않은 의뢰는 마지막 감정서와 같다 */
function latestResults(core: EngineCore, run: Run, criteria: readonly Criterion[]): VerifyResult[] {
  const latest = new Map<string, VerifyResult>();
  for (const s of core.store.listStages(run.id)) {
    if (s.kind !== 'verify' || s.status !== 'succeeded' || s.round === 0) continue;
    for (const r of s.output?.results ?? []) latest.set(r.id, r);
  }
  return criteria.flatMap((c) => {
    const r = latest.get(c.id);
    return r ? [r] : [];
  });
}

function implNotes(core: EngineCore, runId: string): FinalGateInfo['implNotes'] {
  const stage = core.store.lastSucceededStage(runId, 'implement');
  const parsed = ImplementOutputSchema.safeParse(stage?.output);
  if (!stage || !parsed.success) return null;
  const concerns = parsed.data.concerns.map((c) => c.trim()).filter(Boolean);
  const unfinished = parsed.data.criteria.flatMap((c) => (c.status === 'done' ? [] : [{ id: c.id, status: c.status, note: c.note }]));
  return concerns.length || unfinished.length ? { round: stage.round, concerns, unfinished } : null;
}
