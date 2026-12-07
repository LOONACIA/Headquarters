// 준비(작업 사본 만들기)와 설계 단계, 설계 결재 (설계 3절, 5.1절). 결재 화면에 보여 줄 설계와 브랜치 이름도 여기서 정한다.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { GateKind } from '../events.js';
import { addWorktreeDetached, commitPaths, git, gitRaw, headCommit, recentHumanSubjects } from '../git.js';
import { branchProblem, repoBranchPrefixes, uniqueBranch } from '../branch-git.js';
import { composeBranch, LEGACY_BRANCH_NAMING, slugFromBranch } from '../branch-name.js';
import { type Criterion, type DesignOutput, DesignOutputSchema } from '../schemas.js';
import type { Run, StageInput, StepProgress } from '../store.js';
import { firstChangedStep, stepCountOf, stepProblem } from '../steps.js';
import { designPrompt } from './prompts.js';
import type { AdvanceResult, DesignDecision, DesignGateBranch, DesignGateLock, GateDecision } from './types.js';
import { errMessage, localDate, oneLine } from './util.js';
import type { EngineCore } from './core.js';

/**
 * 실패하면(저장소 폴더가 옮겨짐, 기본 브랜치가 없어짐, 작업 사본 폴더를 만들 수 없음 등) 다른 단계처럼 한 번 더 해 보고 길드장을 부른다.
 * 예전에는 오류를 던져 의뢰가 접수 상태로 남았다 (앱의 기록에만 남고, 밖에서 붙인 쪽은 알 수 없었음)
 */
export function prepareStage(core: EngineCore, run: Run): AdvanceResult | undefined {
  const stage = core.store.startStage(run.id, 'prepare', 0);
  core.emit(run.id, { type: 'stage.started', stage: 'prepare', round: 0 });
  let worktree: string;
  let base = run.baseCommit;
  try {
    const project = core.mustProject(run.projectId);
    worktree = run.worktreePath ?? core.paths.worktree(project.id, run.id);
    if (!(existsSync(worktree) && gitRaw(worktree, ['rev-parse', 'HEAD']).code === 0)) {
      rmSync(worktree, { recursive: true, force: true });
      gitRaw(project.repoPath, ['worktree', 'prune']);
      base = git(project.repoPath, 'rev-parse', `refs/heads/${project.defaultBranch}`);
      mkdirSync(path.dirname(worktree), { recursive: true });
      addWorktreeDetached(project.repoPath, worktree, base);
    }
    base ??= headCommit(worktree);
  } catch (e) {
    return core.stageFailed(run, stage, oneLine(errMessage(e), 500));
  }
  core.store.endStage(stage.id, 'succeeded', 'ok', { output: { worktree, base } });
  core.emit(run.id, { type: 'stage.ended', stage: 'prepare', round: 0, outcome: 'ok' });
  core.move(run, 'designing', { worktreePath: worktree, baseCommit: base, lastAppCommit: base, designRound: Math.max(run.designRound, 1) });
  return undefined;
}

export async function designStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
  const round = run.designRound;
  const stage = core.startStage(run, 'design', round, 'design');
  const previous = round > 1 ? (core.store.lastSucceededStage(run.id, 'design', round - 1)?.output as DesignOutput | undefined) : undefined;
  const last = round > 1 ? lastDecision(core, run.id, 'design', round - 1) : undefined;
  const revise = last?.action === 'revise' ? last : undefined;
  // 검증의 스펙 결함이나 길드장 메모로 다시 설계할 때 (승인할 때까지 유지)
  const input = run.stageInput.design;
  const feedback = [revise?.feedback ?? '', input?.feedback ?? ''].filter((f) => f.trim()).join('\n\n');
  const prompt = designPrompt({
    goal: run.goal,
    guidelines: core.guidelines(run),
    checks: run.config.checks,
    e2eAvailable: run.config.devServer !== null,
    e2eTestSec: run.config.timeouts.e2eTestSec,
    appWindow: run.config.desktopApp != null,
    ...(previous ? { previous } : {}),
    ...(revise ? { answers: revise.answers } : {}),
    ...(feedback ? { feedback } : {}),
    ...(input?.specDefects.length ? { specDefects: input.specDefects } : {}),
    implemented: run.implAttempt > 0,
    // 단계로 나눈 의뢰에서 합격한 단계는 잠근다 (설계 3.3절)
    ...(run.implAttempt > 0 && run.step > 1 ? { lockedSteps: run.step - 1 } : {}),
    ...branchPromptInput(core, run),
    recentCommits: recentCommits(core, run),
  });
  const r = await core.runAgent(run, stage, 'design', prompt, DesignOutputSchema, 'read-only', signal);
  if (r.kind === 'interrupted') return core.interrupted(run, stage);
  if (r.kind === 'limit') return core.limitReached(run, stage, r);
  if (r.kind === 'failed') return core.stageFailed(run, stage, r.message);
  const design = checkDesign(core, run, r.data);
  if (typeof design === 'string') return core.stageFailed(run, stage, design);

  const gateDir = core.paths.run(run.id).gate;
  mkdirSync(gateDir, { recursive: true });
  writeFileSync(path.join(gateDir, `design-r${round}.json`), JSON.stringify(design, null, 2));
  writeFileSync(path.join(gateDir, `spec-r${round}.md`), design.specMarkdown);
  core.store.tx(() => {
    core.endStage(run, stage, 'ok', design);
    core.emit(run.id, { type: 'artifact.handoff', from: run.config.roles.design, to: 'guild-master', artifact: 'spec', ref: path.join(gateDir, `spec-r${round}.md`) });
    core.move(run, 'awaiting_design_approval');
  });
  return undefined;
}

/** 앱이 보증해야 하는 규칙: e2e는 개발 서버가 있을 때만, ID 중복 없음, 나눴으면 단계마다 기준이 있음 */
function checkDesign(core: EngineCore, run: Run, design: DesignOutput): DesignOutput | string {
  const ids = design.criteria.map((c) => c.id);
  if (new Set(ids).size !== ids.length) return `완료 기준 ID가 중복됩니다: ${ids.join(', ')}`;
  // 나누지 않았으면(단계 0~1개) 모든 기준을 단계 1로 둔다
  const d = design.steps.length <= 1 ? { ...design, criteria: design.criteria.map((c) => ({ ...c, step: 1 })) } : design;
  const problem = stepProblem(d);
  if (problem) return problem;
  if (run.config.devServer === null && d.criteria.some((c) => c.verify === 'e2e')) {
    // 개발 서버가 없으면 e2e를 review로 바꿔 진행한다 (설계자가 규칙을 어긴 경우)
    core.log(run.id, 'warn', '개발 서버가 없는데 e2e 기준이 있어 review로 바꿨습니다');
    return { ...d, criteria: d.criteria.map((c) => (c.verify === 'e2e' ? { ...c, verify: 'review' as const } : c)) };
  }
  return d;
}

function lastDecision(core: EngineCore, runId: string, gate: GateKind, round: number): GateDecision | undefined {
  const row = core.store.db
    .prepare('SELECT decision_json FROM decisions WHERE run_id = ? AND gate = ? AND round = ? AND consumed = 1 ORDER BY id DESC LIMIT 1')
    .get(runId, gate, round) as { decision_json: string } | undefined;
  return row ? (JSON.parse(row.decision_json) as GateDecision) : undefined;
}

export function applyDesignDecision(core: EngineCore, run: Run): AdvanceResult | undefined {
  const pending = core.store.pendingDecision(run.id, 'design', run.designRound);
  if (!pending) return core.waiting(run, 'design');
  core.store.consumeDecision(pending.id);
  const d = pending.decision as DesignDecision;
  core.emit(run.id, { type: 'gate.decided', gate: 'design', round: run.designRound, action: d.action });
  if (d.action === 'cancel') return core.cancel(run, '설계 결재에서 취소');
  if (d.action === 'revise') {
    core.move(run, 'designing', { designRound: run.designRound + 1 });
    return undefined;
  }
  return approveDesign(core, run, d.slug, d.branch);
}

/** AI 추천이면 설계 담당에게 저장소가 쓰는 접두사를 알려 준다 (앱이 만든 브랜치는 빼고) */
function branchPromptInput(core: EngineCore, run: Run): { branchPrefixes?: { prefix: string; count: number }[] } {
  if ((run.config.branch ?? LEGACY_BRANCH_NAMING).prefix !== 'ai' || run.branch) return {};
  const project = core.mustProject(run.projectId);
  return { branchPrefixes: repoBranchPrefixes(project.repoPath, { exclude: appBranches(core, project.id) }) };
}

/** 설계 담당이 커밋 형식 관례를 읽게: 작업을 시작한 커밋까지 사람이 남긴 최근 커밋 제목 (결정 47) */
function recentCommits(core: EngineCore, run: Run): { branch: string; subjects: string[] } {
  const project = core.mustProject(run.projectId);
  return { branch: project.defaultBranch, subjects: recentHumanSubjects(project.repoPath, run.baseCommit ?? `refs/heads/${project.defaultBranch}`) };
}

function appBranches(core: EngineCore, projectId: string): string[] {
  return core.store.listRuns({ projectId, limit: 10_000 }).flatMap((r) => (r.branch ? [r.branch] : []));
}

/** 의뢰의 규칙대로 만든 브랜치 이름. 겹치면 -2, -3 … 붙이고, 접두사 때문에 만들 수 없으면(같은 이름의 브랜치가 있음) 접두사를 이름에 넣는다 */
function suggestBranch(core: EngineCore, run: Run, design: DesignOutput, slug: string): string {
  const project = core.mustProject(run.projectId);
  const naming = run.config.branch ?? LEGACY_BRANCH_NAMING;
  const date = localDate(core.now());
  const first = composeBranch(naming, { aiPrefix: design.branchPrefix, date, slug });
  const rest = naming.date ? `${date}-${slug}` : slug;
  const candidates = [first, first.replace(/\//g, '-'), rest, `${rest}-${run.id}`];
  for (const c of candidates) {
    const u = uniqueBranch(project.repoPath, c, { defaultBranch: project.defaultBranch });
    if (u) return u;
  }
  return `hq/${run.id}`;
}

/** 기록 폴더(.headquarters/runs/<이름>): 브랜치와 따로, 이 거래처의 다른 의뢰나 기본 브랜치의 기록과 겹치지 않게 */
function newRunDir(core: EngineCore, projectId: string, repoPath: string, stem: string): string {
  const used = new Set(core.store.listRuns({ projectId, limit: 10_000 }).flatMap((r) => (r.runDir ? [r.runDir] : [])));
  for (let n = 1; ; n++) {
    const name = n === 1 ? stem : `${stem}-${n}`;
    const dir = `.headquarters/runs/${name}`;
    if (!used.has(dir) && !existsSync(path.join(repoPath, '.headquarters', 'runs', name))) return dir;
  }
}

/** 설계 결재에서 고친 브랜치 이름을 쓸 수 있는지. 쓸 수 있으면 null */
export function checkBranch(core: EngineCore, runId: string, name: string): string | null {
  const run = core.mustRun(runId);
  if (run.branch) return run.branch === name ? null : '이미 만든 브랜치는 바꿀 수 없습니다';
  const project = core.mustProject(run.projectId);
  return branchProblem(project.repoPath, name, { defaultBranch: project.defaultBranch })?.message ?? null;
}

function approveDesign(core: EngineCore, run: Run, slugOverride: string | undefined, branchOverride: string | undefined): AdvanceResult | undefined {
  const design = core.store.lastSucceededStage(run.id, 'design', run.designRound)?.output as DesignOutput | undefined;
  if (!design) return core.escalate(run, '승인할 설계 출력이 없습니다', 'stage_error');
  const wt = core.worktree(run);
  let { branch, runDir, slug } = run;
  if (!branch || !runDir) {
    const project = core.mustProject(run.projectId);
    const date = localDate(core.now());
    if (branchOverride) {
      // 결재 때 확인했지만 그사이 같은 이름이 생겼으면 -2 …, 그래도 안 되면 규칙대로
      slug = slugFromBranch(branchOverride) ?? design.slug;
      branch = uniqueBranch(project.repoPath, branchOverride, { defaultBranch: project.defaultBranch }) ?? suggestBranch(core, run, design, slug);
    } else {
      slug = slugOverride ?? design.slug;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(`slug는 영어 소문자 kebab-case여야 합니다: ${slug}`);
      branch = suggestBranch(core, run, design, slug);
    }
    runDir = newRunDir(core, project.id, project.repoPath, `${date}-${slug}`);
    git(wt, 'switch', '-q', '-c', branch);
  }
  // 구현 뒤에 설계로 돌아왔으면: 재시도 횟수는 0부터, 구현 담당은 새 세션, 코드는 그대로 (설계 3.2절)
  const respec = run.implAttempt > 0;
  // 단계 (설계 3.3절): 처음이면 단계 1부터. 설계 복귀면 합격한 단계는 그대로 두고 지금 단계부터,
  // 합격한 단계의 기준이 바뀌었으면(길드장이 결재에서 승인함) 바뀐 가장 앞 단계부터
  const stepCount = stepCountOf(design);
  let step = 1;
  let steps: StepProgress[] = [{ base: run.baseCommit as string, passedRound: null }];
  if (respec) {
    const changed = run.step > 1 ? firstChangedStep(core.approvedSpec(run).criteria, design.criteria, run.step - 1) : null;
    step = Math.min(changed ?? run.step, stepCount);
    steps = core.stepProgress(run)
      .slice(0, step)
      .map((p, i) => (i === step - 1 ? { ...p, passedRound: null } : p));
    if (step < run.step) core.log(run.id, 'warn', `합격한 단계 ${step}의 기준이 바뀌어 단계 ${step}부터 다시 구현합니다`);
  }
  const dir = path.join(wt, runDir);
  mkdirSync(dir, { recursive: true });
  // 저장소에 커밋하는 글에는 이 컴퓨터의 경로(사용자 이름이 든 앱 데이터·홈 폴더)를 가린다
  const mask = core.repoMask(wt);
  writeFileSync(path.join(dir, 'spec.md'), mask.text(design.specMarkdown.endsWith('\n') ? design.specMarkdown : `${design.specMarkdown}\n`));
  // 나누지 않은 의뢰의 기록은 이 기능 전과 같은 모양 (단계 번호 없음)
  const acceptance = {
    runId: run.id,
    goal: run.goal,
    designRound: run.designRound,
    ...(stepCount > 1 ? { steps: design.steps, splitReason: design.splitReason } : {}),
    criteria: stepCount > 1 ? design.criteria : design.criteria.map(({ step: _s, ...c }) => c),
    openQuestions: design.openQuestions.map((q) => ({ ...q, decision: q.proposal })),
  };
  writeFileSync(path.join(dir, 'acceptance.json'), `${JSON.stringify(mask.deep(acceptance), null, 2)}\n`);
  const first = run.lastAppCommit === run.baseCommit;
  const message = core.recordMessage(run, { kind: 'spec', revised: !first }, ['design']);
  const commit = commitPaths(wt, [runDir], message) ?? headCommit(wt);
  const stageInput: StageInput = respec ? { implement: { kind: 'respec' } } : {};
  if (!respec && stepCount > 1) core.log(run.id, 'info', `작업을 ${stepCount}단계로 나눴습니다: ${design.steps.map((p, i) => `${i + 1}. ${p.name}`).join(', ')}`);
  core.move(run, 'implementing', {
    slug,
    branch,
    runDir,
    lastAppCommit: commit,
    stageInput,
    step,
    stepCount,
    // 이 단계의 구현 시작점: 처음이면 의뢰서 커밋. 설계 복귀면 그 단계의 원래 시작점을 그대로 둔다 (의뢰서 수정은 단계를 정리할 때 기록 커밋에 묶임)
    steps: steps.map((p, i) => (i === step - 1 && !p.start ? { ...p, start: commit } : p)),
    ...(respec ? { implRetries: 0, implSessionId: null } : {}),
  });
  core.emit(run.id, { type: 'artifact.handoff', from: 'guild-master', to: run.config.roles.implement, artifact: 'spec', ref: `${runDir}/spec.md` });
  return undefined;
}

/** 설계 결재에 보여 줄 설계. 2회차부터는 직전 회차 설계도 준다 (무엇이 바뀌었는지 보여 주려고) */
export function designForGate(core: EngineCore, runId: string): { round: number; design: DesignOutput; previous?: DesignOutput; branch: DesignGateBranch; lock?: DesignGateLock } | undefined {
  const run = core.mustRun(runId);
  const design = core.store.lastSucceededStage(runId, 'design', run.designRound)?.output as DesignOutput | undefined;
  if (!design) return undefined;
  const previous = run.designRound > 1 ? (core.store.lastSucceededStage(runId, 'design', run.designRound - 1)?.output as DesignOutput | undefined) : undefined;
  // 브랜치를 이미 만들었으면(구현 뒤 설계 복귀) 그 이름 그대로
  const branch = run.branch ? { name: run.branch, fixed: true } : { name: suggestBranch(core, run, design, design.slug), fixed: false };
  const lock = designLock(core, run, design);
  return { round: run.designRound, design, ...(previous ? { previous } : {}), branch: { ...branch, naming: run.config.branch ?? LEGACY_BRANCH_NAMING }, ...(lock ? { lock } : {}) };
}

/** 합격한 단계가 있는 의뢰가 설계로 돌아왔을 때: 승인하면 다시 구현할 첫 단계 (approveDesign과 같은 계산) */
function designLock(core: EngineCore, run: Run, design: DesignOutput): DesignGateLock | undefined {
  if (run.implAttempt === 0 || run.step <= 1 || !run.runDir || !run.lastAppCommit || !run.worktreePath) return undefined;
  const passed = run.step - 1;
  let before: Criterion[];
  try {
    before = core.approvedSpec(run).criteria;
  } catch {
    return undefined;
  }
  const changed = firstChangedStep(before, design.criteria, passed);
  return { passed, restart: Math.min(changed ?? run.step, stepCountOf(design)) };
}
