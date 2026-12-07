// 정해진 검사 단계와 기준선 (설계 7.1절). 커밋 훅이 막은 구현도 검사 실패로 다룬다.
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { type CheckOutcome, checksConfigHash, type CheckVerdict, COMMIT_HOOK_CHECK, extractFailures, judgeCheck } from '../checks.js';
import { runShellCommand, shellEnv } from '../shell.js';
import { ARTIFACTS_ENV } from './artifacts.js';
import type { Run } from '../store.js';
import type { BaselineFailure } from './prompts.js';
import { routeChecksFailure } from './route.js';
import type { AdvanceResult, CommitHookFailure } from './types.js';
import { RETRY_TAIL_CHARS, trimTail } from './util.js';
import type { EngineCore } from './core.js';
import { applyRoute } from './apply-route.js';

/** 검사 로그에서 실패 항목을 찾을 때 읽는 끝부분 */
const CHECK_LOG_SCAN_BYTES = 2 * 1024 * 1024;

/** 큰 로그 파일의 끝부분만 읽는다 */
function readTail(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** 이 회차 구현의 커밋을 커밋 훅이 막았으면 그 내용 */
function hookFailureOf(core: EngineCore, run: Run, round: number): CommitHookFailure | undefined {
  const last = core.store.lastStage(run.id, 'implement');
  if (!last || last.round !== round || last.status !== 'succeeded') return undefined;
  return (last.output as { hook?: CommitHookFailure } | null)?.hook;
}

function baselineKey(run: Run): [string, string, string] {
  return [run.projectId, run.baseCommit as string, checksConfigHash(run.config.setupCommand, run.config.checks)];
}

/** 기준선: 첫 구현 직전에 base 상태에서 검사를 한 번 돌린다. 같은 base와 같은 검사 설정이면 재사용 (설계 7.1절) */
export async function baselineStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined | 'done'> {
  if (run.config.checks.length === 0) return 'done';
  const key = baselineKey(run);
  if (core.store.getBaseline(...key)) {
    if (!core.store.lastSucceededStage(run.id, 'baseline')) {
      const stage = core.startStage(run, 'baseline', 0);
      core.endStage(run, stage, 'cached', { cached: true });
    }
    return 'done';
  }
  const stage = core.startStage(run, 'baseline', 0);
  const outcomes: CheckOutcome[] = [];
  for (const c of run.config.checks) {
    const o = await runCheck(core, run, c.name, c.command, `baseline-${c.name}.log`, signal);
    if (o === 'cancelled') return core.interrupted(run, stage);
    outcomes.push(o);
    core.emit(run.id, { type: 'check.result', name: c.name, passed: o.exitCode === 0 && !o.timedOut, exitCode: o.exitCode, durationMs: o.durationMs, baseline: true });
  }
  core.store.putBaseline(...key, run.id, outcomes.map((o) => ({ ...o, tail: trimTail(o.tail, 2000) })));
  const failing = outcomes.filter((o) => o.exitCode !== 0 || o.timedOut);
  if (failing.length) core.log(run.id, 'info', `기준선에서 이미 실패하는 검사: ${failing.map((o) => `${o.name}(${o.failures.length ? `${o.failures.length}개 항목` : '항목 해석 못함'})`).join(', ')}`);
  core.endStage(run, stage, failing.length ? 'failing' : 'ok', outcomes.map(({ tail: _t, ...o }) => o));
  return 'done';
}

export function baselineFailures(core: EngineCore, run: Run): BaselineFailure[] {
  if (!run.baseCommit) return [];
  const baseline = core.store.getBaseline(...baselineKey(run)) ?? [];
  return baseline.filter((b) => b.exitCode !== 0 || b.timedOut).map((b) => ({ name: b.name, failures: b.failures, unparsed: !b.parsed }));
}

async function runCheck(core: EngineCore, run: Run, name: string, command: string, logName: string, signal: AbortSignal | undefined, env?: Record<string, string>): Promise<CheckOutcome | 'cancelled'> {
  const wt = core.worktree(run);
  const r = await runShellCommand({
    command,
    cwd: wt,
    logFile: path.join(core.paths.run(run.id).checks, logName),
    timeoutMs: run.config.timeouts.checkSec * 1000,
    ...(signal ? { signal } : {}),
    ...(env ? { env } : {}),
  });
  if (r.cancelled) return 'cancelled';
  const full = existsSync(r.logFile) ? readTail(r.logFile, CHECK_LOG_SCAN_BYTES) : r.tail;
  const { failures, parsed } = r.exitCode === 0 ? { failures: [], parsed: false } : extractFailures(full, wt);
  return { name, command, exitCode: r.exitCode, timedOut: r.timedOut, failures, parsed, tail: r.tail, durationMs: r.durationMs, logFile: r.logFile };
}

export async function checksStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
  const round = run.implAttempt;
  const stage = core.startStage(run, 'checks', round);
  const baseline = core.store.getBaseline(...baselineKey(run));
  if (!baseline && run.config.checks.length) core.log(run.id, 'warn', '기준선이 없어 종료 코드로만 판정합니다');
  const results: CheckVerdict[] = [];
  // 커밋 훅이 이번 구현의 커밋을 막았으면 첫 검사 실패로 (나머지 검사도 돌려 한 번에 돌려준다).
  // 머지 직전에 기본 브랜치를 합친 코드의 검사는 구현 회차가 같아도 따로다 (그 전에 최종 결재로 보내며 훅 없이 커밋했다)
  const hook = run.stageInput.sync?.direct ? undefined : hookFailureOf(core, run, round);
  if (hook) {
    results.push({
      name: COMMIT_HOOK_CHECK,
      command: `git commit (${hook.hooks.join(', ')})`,
      exitCode: hook.exitCode,
      timedOut: hook.timedOut,
      failures: [],
      parsed: false,
      tail: hook.output,
      durationMs: hook.durationMs,
      logFile: hook.logFile,
      passed: false,
      newFailures: [hook.timedOut ? '커밋 훅이 시간 안에 끝나지 않아 커밋하지 못함' : `커밋 훅이 커밋을 막음 (종료 코드 ${hook.exitCode ?? '?'})`],
      baselineFailed: false,
    });
    core.emit(run.id, { type: 'check.result', name: COMMIT_HOOK_CHECK, passed: false, exitCode: hook.exitCode, durationMs: hook.durationMs, newFailures: 1 });
  }
  // 검사 산출물 (설계 7.3절): 검사 단계마다 빈 폴더. 감정 담당과 길드장이 거기 남은 그림을 본다
  const artifactsDir = core.paths.run(run.id).artifacts(stage.id);
  mkdirSync(artifactsDir, { recursive: true });
  const checkEnv = { ...shellEnv(), [ARTIFACTS_ENV]: artifactsDir };
  for (const c of run.config.checks) {
    const o = await runCheck(core, run, c.name, c.command, `a${round}-${c.name}.log`, signal, checkEnv);
    if (o === 'cancelled') return core.interrupted(run, stage);
    const v = judgeCheck(o, baseline?.find((b) => b.name === c.name));
    results.push({ ...v, tail: trimTail(v.tail, RETRY_TAIL_CHARS) });
    core.emit(run.id, {
      type: 'check.result',
      name: c.name,
      passed: v.passed,
      exitCode: v.exitCode,
      durationMs: v.durationMs,
      newFailures: v.newFailures.length,
      ...(v.baselineFailed ? { baselineFailed: true } : {}),
    });
    if (v.warning) core.log(run.id, 'warn', `검사 ${c.name}: ${v.warning}`);
  }
  const failed = results.filter((r) => !r.passed);
  core.store.endStage(stage.id, failed.length ? 'failed' : 'succeeded', failed.length ? 'fail' : 'pass', { output: results });
  core.emit(run.id, { type: 'stage.ended', stage: 'checks', round, outcome: failed.length ? 'fail' : 'pass' });
  const sync = run.stageInput.sync;
  if (sync?.direct) {
    // 머지하려고 기본 브랜치를 충돌 없이 합친 코드: 통과하면 그대로 머지, 실패하면 구현 담당이 고친 뒤 감정까지 다시 (재시도 수에 넣지 않음)
    core.store.tx(() => {
      if (failed.length) {
        core.move(
          run,
          'implementing',
          { stageInput: { ...run.stageInput, sync: { ...sync, direct: false }, implement: { kind: 'sync', target: sync.target, commits: sync.commits, conflicts: [], checks: failed } } },
          `기본 브랜치를 합친 코드가 검사에 실패했습니다 (${failed.map((f) => f.name).join(', ')})`,
        );
      } else {
        core.log(run.id, 'info', '기본 브랜치를 합친 코드가 검사를 통과했습니다. 머지합니다');
        core.move(run, 'completing');
      }
    });
    return undefined;
  }
  if (failed.length) {
    // 검사가 실패하면 검증 없이 바로 구현 재시도 (설계 7.1절)
    const decision = routeChecksFailure(run.implRetries, run.config.maxImplRetries, failed.map((f) => f.name));
    return core.store.tx(() => applyRoute(core, run, decision, { kind: 'checks', checks: failed }));
  }
  core.store.tx(() => {
    core.emit(run.id, { type: 'artifact.handoff', from: 'checks', to: run.config.roles.verify, artifact: 'check_result' });
    core.move(run, 'verifying', { verifyRound: run.verifyRound + 1 });
  });
  return undefined;
}
