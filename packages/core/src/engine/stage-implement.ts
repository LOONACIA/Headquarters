// 구현 단계 (설계 3절, 8절): 설치 명령, 구현 담당 부르기, 보호 파일 복구, 앱 커밋. 첫 구현 전에 기준선 검사를 돌린다(stage-checks.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commitAllVerified, commitHooks, commitMerge, currentBranch, filesWithConflictMarkers, git, gitRaw, headCommit, isAncestor, mergeInProgress, mergeTree, removeUntracked, statusLines } from '../git.js';
import { type ImplementOutput, ImplementOutputSchema } from '../schemas.js';
import { runShellCommand } from '../shell.js';
import type { ImplementInput, Run, Stage } from '../store.js';
import { stepCountOf } from '../steps.js';
import { implementPrompt, type RetryInput } from './prompts.js';
import { commitBody, commitTitle } from '../commit-message.js';
import type { AdvanceResult, CommitHookFailure } from './types.js';
import { oneLine, RETRY_TAIL_CHARS, trimTail } from './util.js';
import type { EngineCore } from './core.js';
import { baselineFailures, baselineStage } from './stage-checks.js';
import { stepHasMerge } from './step-commits.js';

export async function implementStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
  if (!run.setupDone) {
    const stop = await setupStage(core, run, signal);
    if (stop !== 'done') return stop;
    run = core.mustRun(run.id);
  }
  if (run.implAttempt === 0) {
    const stop = await baselineStage(core, run, signal);
    if (stop !== 'done') return stop;
    run = core.mustRun(run.id);
  }
  const last = core.store.lastStage(run.id, 'implement');
  // 이전 구현이 성공했거나 처음이면 새 회차, 중단·실패한 회차는 같은 번호로 이어 간다
  const newAttempt = run.implAttempt === 0 || !last || last.round !== run.implAttempt || last.status === 'succeeded';
  if (newAttempt) run = core.store.updateRun(run.id, { implAttempt: run.implAttempt + 1 });
  const attempt = run.implAttempt;
  const input = run.stageInput.implement;
  const retry = input && input.kind !== 'respec' ? retryInput(core, input, run) : undefined;
  const sync = input?.kind === 'sync' ? input : undefined;
  // 합치다 충돌한 경우: 중단 뒤나 에이전트가 합치기를 취소한 뒤라면 다시 합쳐 충돌 상태로 맡긴다
  if (sync?.conflicts.length) {
    const wt = core.worktree(run);
    if (!mergeInProgress(wt) && !isAncestor(wt, sync.target, 'HEAD')) gitRaw(wt, ['merge', '--no-ff', '--no-edit', sync.target]);
  }
  // 이어받기: 같은 회차를 앞 담당이 하다 사용 한도로 멈춰 다른 에이전트에게 넘겼다 (설계 11절). 새 세션, 작업 폴더의 변경을 이어 간다
  const previous = !newAttempt && last ? core.store.listAttempts(run.id).filter((a) => a.stageId === last.id).at(-1) : undefined;
  const handedOver = previous !== undefined && previous.agent !== core.agentFor(run, 'implement');
  // 이어 가기: 같은 회차가 중단·실패했으면 같은 세션. 재시도·합치기: 구현 담당의 같은 세션(설계 6절). 설계 복귀·처음부터 다시: 새 세션
  const mode = handedOver
    ? 'handover'
    : !newAttempt && run.implSessionId
      ? 'continue'
      : sync
        ? 'sync'
        : input?.kind === 'restart'
          ? 'restart'
          : retry
            ? 'retry'
            : input?.kind === 'respec'
              ? 'respec'
              : 'new';
  const resumeSessionId = (mode === 'continue' || mode === 'retry' || mode === 'sync') && run.implSessionId ? run.implSessionId : undefined;
  const stage = core.startStage(run, 'implement', attempt, 'implement');
  const spec = core.approvedSpec(run);
  const stepped = stepCountOf(spec) > 1;
  const prompt = implementPrompt({
    specMarkdown: spec.specMarkdown,
    criteria: spec.criteria,
    checks: run.config.checks,
    guidelines: core.guidelines(run),
    runDir: run.runDir as string,
    mode,
    ...(retry ? { retry } : {}),
    baselineFailures: baselineFailures(core, run),
    ...(run.config.devServer && core.stepCriteria(run, spec).some((c) => c.verify === 'e2e') ? { devServer: run.config.devServer } : {}),
    commitGuide: core.commitStyle(run).guide,
    commitHooks: commitHooks(core.worktree(run)),
    // 기본 브랜치를 합쳤으면 단계를 마칠 때 커밋을 정리하지 않는다 (squashStep). 받은 제목이 그대로 남으니 이번 것만 쓰게
    ...(sync || stepHasMerge(core, run) ? { commitsKept: true } : {}),
    // 단계로 나눈 의뢰: 의뢰서 전체와 "이번에는 단계 k만" (설계 3.3절)
    ...(stepped ? { step: { n: run.step, plan: spec.steps } } : {}),
  });
  const r = await core.runAgent(run, stage, 'implement', prompt, ImplementOutputSchema, 'workspace-write', signal, resumeSessionId ? { resumeSessionId } : {});
  if (r.kind === 'interrupted') return core.interrupted(run, stage);
  if (r.kind === 'limit') return core.limitReached(run, stage, r);
  if (r.kind === 'failed') return core.stageFailed(run, stage, r.message);

  const err = await afterImplement(core, run.id, stage, r.data, r.result.sessionId, sync?.conflicts.length ? sync : undefined, signal);
  if (err === 'cancelled') return core.interrupted(core.mustRun(run.id), stage);
  if (err) return core.stageFailed(run, stage, err, 'merge');
  return undefined;
}

/**
 * 구현이 끝난 뒤: 보호 파일 복구, 앱 커밋, 검사로.
 * sync: 기본 브랜치를 합치다 충돌한 것을 구현 담당이 해결함. 두 부모를 둔 커밋으로 합치기를 마무리한다. 마무리할 수 없으면 오류 문구.
 * 구현 커밋은 저장소의 커밋 훅을 거친다. 훅이 막으면 커밋하지 않고 검사로 넘겨, 검사 단계가 훅 실패를 검사 실패로 다룬다.
 * 충돌을 푼 합치기 커밋은 commit-tree로 만들어 훅을 거치지 않는다
 */
async function afterImplement(
  core: EngineCore,
  runId: string,
  stage: Stage<'implement'>,
  data: ImplementOutput,
  sessionId: string | undefined,
  sync: { target: string; conflicts: string[] } | undefined,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const run = core.mustRun(runId);
  const wt = core.worktree(run);
  // 구현 담당이 쓴 제목과 본문 (비었으면 의뢰 제목), 끝 표기는 앱이 붙인다
  const message = core.commitMessage(run, {
    title: commitTitle(data.commitTitle) || core.commitStyle(run).title,
    body: commitBody(data.commitBody),
    roles: ['implement'],
  });
  let integrity: { protectedFilesModified: boolean; agentCommitted: boolean };
  let commit: string | null;
  let hook: CommitHookFailure | undefined;
  if (sync) {
    const agentMerged = headCommit(wt) !== run.lastAppCommit && isAncestor(wt, sync.target, 'HEAD');
    if (!mergeInProgress(wt) && !agentMerged) return '합치기가 취소되어 기본 브랜치의 변경이 빠졌습니다 (git merge --abort 등). 다시 합쳐서 맡깁니다';
    // 보호 파일은 "두 쪽을 합친 상태"와 비교한다 (기본 브랜치에서 온 다른 의뢰의 기록은 그대로 둔다)
    integrity = protectAfterImplement(core, run, mergeTree(wt, run.lastAppCommit as string, sync.target) ?? undefined);
    const left = filesWithConflictMarkers(wt, sync.conflicts);
    if (left.length) return `충돌 표시가 남아 있습니다: ${left.join(', ')}`;
    commit = commitMerge(wt, message, sync.target, { exclude: run.setupExcludes });
  } else {
    integrity = protectAfterImplement(core, run);
    const c = await commitAllVerified(wt, message, { exclude: run.setupExcludes, timeoutMs: run.config.timeouts.checkSec * 1000, ...(signal ? { signal } : {}) });
    if ('cancelled' in c) return 'cancelled';
    if ('hookFailed' in c) {
      commit = null;
      const logFile = path.join(core.paths.run(run.id).checks, `a${stage.round}-commit-hook.log`);
      mkdirSync(path.dirname(logFile), { recursive: true });
      writeFileSync(logFile, `${c.hookFailed.output}\n`);
      hook = { ...c.hookFailed, output: trimTail(c.hookFailed.output, RETRY_TAIL_CHARS), logFile };
      core.log(run.id, 'warn', `커밋 훅(${c.hookFailed.hooks.join(', ')})이 구현 ${stage.round}회차의 커밋을 막았습니다${c.hookFailed.timedOut ? ' (시간 초과)' : ''}. 정해진 검사 실패처럼 구현 담당에게 돌려 고치게 합니다`);
    } else commit = c.commit;
  }
  if (!commit && !hook) core.log(run.id, 'warn', `구현 ${stage.round}회차에서 바뀐 파일이 없습니다`);
  core.store.tx(() => {
    const { implement: _done, ...rest } = run.stageInput;
    const next = core.store.updateRun(run.id, { lastAppCommit: commit ?? run.lastAppCommit, stageInput: rest, ...(sessionId ? { implSessionId: sessionId } : {}) });
    core.endStage(run, stage, 'ok', { ...data, integrity, commit, ...(hook ? { hook } : {}) });
    core.emit(run.id, { type: 'artifact.handoff', from: core.agentFor(run, 'implement'), to: 'checks', artifact: 'build', fromRole: 'implement', ...(commit ? { ref: commit } : {}) });
    core.move(next, 'checking');
  });
  return undefined;
}

function retryInput(core: EngineCore, input: Exclude<ImplementInput, { kind: 'respec' }>, run: Run): RetryInput {
  if (input.kind === 'sync') return { kind: 'sync', defaultBranch: core.mustProject(run.projectId).defaultBranch, commits: input.commits, conflicts: input.conflicts, checks: input.checks };
  if (input.kind === 'feedback') return { kind: 'feedback', feedback: input.feedback, ...(input.unpassed ? { unpassed: true } : {}) };
  if (input.kind === 'restart') return { kind: 'restart', feedback: input.feedback, checks: input.checks, failures: input.failures };
  return input.kind === 'checks' ? { kind: 'checks', checks: input.checks } : { kind: 'verify', failures: input.failures };
}

/** 설치 명령 (worktree에는 의존성이 없음, 설계 7.1절) */
async function setupStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined | 'done'> {
  const command = run.config.setupCommand;
  if (!command) {
    core.store.updateRun(run.id, { setupDone: true });
    return 'done';
  }
  const stage = core.startStage(run, 'setup', 0);
  const wt = core.worktree(run);
  const r = await runShellCommand({
    command,
    cwd: wt,
    logFile: path.join(core.paths.run(run.id).checks, `setup-s${stage.id}.log`),
    timeoutMs: run.config.timeouts.setupSec * 1000,
    ...(signal ? { signal } : {}),
  });
  if (r.cancelled) return core.interrupted(run, stage);
  if (r.exitCode !== 0) {
    return core.stageFailed(run, stage, `설치 명령 실패 (${r.timedOut ? '시간 초과' : `종료 코드 ${r.exitCode}`}): ${oneLine(r.tail, 300)}`);
  }
  // 설치가 만든 추적되지 않는 경로(예: node_modules/)는 커밋하지 않는다
  const excludes = git(wt, 'status', '--porcelain=v1', '--untracked-files=normal')
    .split('\n')
    .filter((l) => l.startsWith('?? '))
    .map((l) => l.slice(3).replace(/^"|"$/g, '').replace(/\/$/, ''));
  core.store.updateRun(run.id, { setupDone: true, setupExcludes: excludes });
  core.endStage(run, stage, 'ok', { command, durationMs: r.durationMs, excludes });
  return 'done';
}

/** 보호 파일 복구와 에이전트 커밋 되돌리기 (설계 8절) */
/** reference: 보호 파일을 비교할 트리 (기본 브랜치를 합치는 중이면 두 쪽을 합친 트리). 없으면 마지막 앱 커밋 */
function protectAfterImplement(core: EngineCore, run: Run, reference?: string): { protectedFilesModified: boolean; agentCommitted: boolean } {
  const wt = core.worktree(run);
  const appCommit = run.lastAppCommit as string;
  let agentCommitted = false;
  if (headCommit(wt) !== appCommit) {
    git(wt, 'reset', '-q', '--soft', appCommit);
    agentCommitted = true;
    core.emit(run.id, { type: 'integrity.violation', kind: 'agent_commit', detail: '구현 에이전트가 커밋해서 커밋만 되돌렸습니다 (변경 내용은 유지)' });
  }
  if (currentBranch(wt) !== run.branch && run.branch) {
    git(wt, 'switch', '-q', run.branch);
  }
  const changed = reference
    ? [
        ...git(wt, 'diff', '--name-only', reference, '--', '.headquarters').split('\n'),
        ...git(wt, 'ls-files', '--others', '--exclude-standard', '--', '.headquarters').split('\n'),
      ].filter(Boolean)
    : statusLines(wt, { paths: ['.headquarters'] }).map((l) => l.slice(3));
  if (changed.length > 0) {
    gitRaw(wt, ['reset', '-q', '--', '.headquarters']);
    git(wt, 'checkout', reference ?? appCommit, '--', '.headquarters');
    removeUntracked(wt, ['.headquarters']);
    core.emit(run.id, { type: 'integrity.violation', kind: 'protected_files', detail: `보호 파일을 되돌렸습니다: ${changed.join(', ')}` });
  }
  return { protectedFilesModified: changed.length > 0, agentCommitted };
}
