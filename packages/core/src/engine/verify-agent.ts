// 감정 담당에게 판정 받기 (설계 7.2절): 리뷰만이면 한 번에, E2E 기준이 있으면 테스트 작성 → 앱이 실행 → 판정. 감정 담당이 바꾼 파일은 되돌린다.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, gitRaw } from '../git.js';
import { acquireDevServerPort, type DevServerHandle, startDevServer } from '../e2e/devserver.js';
import type { RunnerTestResult } from '../e2e/driver.js';
import { type Criterion, E2eWriteOutputSchema, VerifyOutputSchema } from '../schemas.js';
import type { Run, Stage } from '../store.js';
import { stepOf } from '../steps.js';
import { verifyE2eJudgePrompt, verifyE2eWritePrompt, verifyPrompt, type VerifyPromptInput } from './prompts.js';
import type { E2eReport, VerifyRun } from './types.js';
import { errMessage, isAbort, oneLine } from './util.js';
import type { EngineCore } from './core.js';

/** 검증자에게 주는 첫 화면 DOM 최대 길이 */
const DOM_MAX_CHARS = 30_000;

/** 리뷰만: 한 번 호출로 판정 */
export async function verifyReview(core: EngineCore, run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined): Promise<VerifyRun> {
  const wt = core.worktree(run);
  const before = new Set(untrackedAndModified(wt));
  const r = await core.runAgent(run, stage, 'verify', verifyPrompt(context), VerifyOutputSchema, 'read-only', signal);
  const verifierModifiedFiles = restoreAfterVerify(core, run, stage.round, before);
  if (r.kind !== 'ok') return { stop: await core.agentStop(run, stage, r) };
  return { data: r.data, model: r.result.meta.model ?? null, verifierModifiedFiles };
}

/**
 * E2E (설계 7.2절, S4-P): 개발 서버 → 첫 화면 DOM → ① 검증자가 테스트 작성 → 앱이 별도 프로세스에서 실행 →
 * 개발 서버 끔 → ② 같은 대화를 이어 판정. 개발 서버·러너 실패는 인프라 오류(자동 재시도 1회 후 사람에게).
 * 단계로 나눈 의뢰(설계 3.3절): 개발 서버를 띄운 뒤 앞 단계에서 합격한 E2E 테스트(prior)를 앱이 먼저 다시 돌린다.
 * 실패한 것은 그 기준을 이번 감정에 더해 감정사가 테스트를 새로 쓰고 판정한다. 쓸 e2e 테스트가 없으면 개발 서버를 끄고 한 번에 판정한다.
 */
export async function verifyE2e(
  core: EngineCore,
  run: Run,
  stage: Stage,
  context: VerifyPromptInput,
  signal: AbortSignal | undefined,
  opts: { prior?: readonly { id: string; code: string }[]; criteria?: readonly Criterion[] } = {},
): Promise<VerifyRun> {
  const round = stage.round;
  const wt = core.worktree(run);
  const dev = run.config.devServer as NonNullable<Run['config']['devServer']>;
  const runRoot = core.paths.run(run.id).root;
  const e2eDir = core.paths.run(run.id).e2e(round);
  mkdirSync(e2eDir, { recursive: true });
  let e2eIds = context.criteria.filter((c) => c.verify === 'e2e').map((c) => c.id);
  const verifier = run.config.roles.verify;
  let modified = false;
  let server: DevServerHandle | undefined;
  let write: { data: { tests: { id: string; code: string }[]; review: { id: string; observation: string }[]; notes: string }; sessionId: string | undefined } | undefined;
  let prior: E2eReport['prior'];
  let tests: { id: string; code: string }[] = [];
  let ignored: string[] = [];
  let results: RunnerTestResult[] = [];
  // 같은 주소의 개발 서버를 다른 의뢰(같은 거래처를 함께 진행)가 쓰는 중이면 끝날 때까지 기다린다
  let releasePort: () => void;
  try {
    releasePort = await acquireDevServerPort(dev.url, {
      ...(signal ? { signal } : {}),
      onWait: () => core.emit(run.id, { type: 'devserver', state: 'waiting', url: dev.url, detail: '같은 주소를 쓰는 다른 실행의 검증이 끝나기를 기다림' }),
    });
  } catch (e) {
    if (isAbort(e)) return { stop: core.interrupted(run, stage) };
    throw e;
  }
  try {
    core.emit(run.id, { type: 'devserver', state: 'starting', url: dev.url });
    try {
      server = await startDevServer({
        command: dev.command,
        url: dev.url,
        cwd: wt,
        logFile: path.join(e2eDir, `devserver-s${stage.id}.log`),
        timeoutMs: run.config.timeouts.devServerSec * 1000,
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      if (isAbort(e)) return { stop: core.interrupted(run, stage) };
      core.emit(run.id, { type: 'devserver', state: 'failed', url: dev.url, detail: oneLine(errMessage(e), 300) });
      return { stop: core.stageFailed(run, stage, `개발 서버: ${errMessage(e)}`) };
    }
    core.emit(run.id, { type: 'devserver', state: 'ready', url: dev.url, detail: `${(server.readyMs / 1000).toFixed(1)}초, HTTP ${server.status}` });

    if (opts.prior?.length) {
      const perTest = run.config.timeouts.e2eTestSec * 1000;
      let rerun: RunnerTestResult[];
      try {
        rerun = await core.e2e.run(dev.url, opts.prior, {
          shotsDir: path.join(e2eDir, 'prior'),
          testTimeoutMs: perTest,
          timeoutMs: opts.prior.length * (perTest + 20_000) + 60_000,
          ...(signal ? { signal } : {}),
        });
      } catch (e) {
        if (isAbort(e)) return { stop: core.interrupted(run, stage) };
        return { stop: core.stageFailed(run, stage, `앞 단계 E2E 다시 실행: ${errMessage(e)}`) };
      }
      writeFileSync(path.join(e2eDir, 'prior-results.json'), `${JSON.stringify(rerun, null, 2)}\n`);
      prior = rerun.map((r) => ({ id: r.id, pass: r.pass, error: r.error, screenshot: r.screenshot ? path.relative(runRoot, r.screenshot).replaceAll('\\', '/') : null }));
      const failed = rerun.filter((r) => !r.pass);
      core.log(
        run.id,
        failed.length ? 'warn' : 'info',
        `앞 단계에서 합격한 E2E ${rerun.length}개를 다시 돌렸습니다: ${failed.length ? `${failed.map((r) => r.id).join(', ')} 실패, 이번 검증에서 다시 판정합니다` : '모두 통과'}`,
      );
      if (failed.length) {
        const ids = new Set(failed.map((r) => r.id));
        const again = (opts.criteria ?? []).filter((c) => ids.has(c.id) && !context.criteria.some((x) => x.id === c.id));
        context.criteria = [...context.criteria, ...again];
        context.priorFailures = failed.map((r) => ({ id: r.id, step: stepOf(again.find((c) => c.id === r.id) ?? {}), error: r.error ?? '' }));
        e2eIds = context.criteria.filter((c) => c.verify === 'e2e').map((c) => c.id);
      }
    }

    // 쓸 e2e 테스트가 없으면(이번 단계에 e2e 기준이 없고 앞 단계 E2E가 모두 통과) 개발 서버를 끄고 한 번에 판정한다
    if (e2eIds.length) {
      let snap;
      try {
        snap = await core.e2e.snapshot(dev.url, { maxChars: DOM_MAX_CHARS, timeoutMs: 120_000, ...(signal ? { signal } : {}) });
      } catch (e) {
        if (isAbort(e)) return { stop: core.interrupted(run, stage) };
        return { stop: core.stageFailed(run, stage, `첫 화면 DOM을 뜨지 못했습니다: ${errMessage(e)}`) };
      }
      writeFileSync(path.join(e2eDir, 'dom.html'), snap.html);

      // ① 테스트 작성 (리뷰 메모 포함)
      const before = new Set(untrackedAndModified(wt));
      const w = await core.runAgent(
        run,
        stage,
        'verify',
        verifyE2eWritePrompt({ ...context, url: dev.url, dom: snap.html, domTruncated: snap.truncated }),
        E2eWriteOutputSchema,
        'read-only',
        signal,
        { part: 'write' },
      );
      modified = restoreAfterVerify(core, run, round, before) || modified;
      if (w.kind !== 'ok') return { stop: await core.agentStop(run, stage, w) };
      write = { data: w.data, sessionId: w.result.sessionId ?? undefined };

      // e2e 기준 ID만, 기준마다 첫 테스트만 실행한다
      const seen = new Set<string>();
      for (const t of w.data.tests) {
        if (!e2eIds.includes(t.id)) ignored.push(t.id);
        else if (!seen.has(t.id)) {
          seen.add(t.id);
          tests.push({ id: t.id, code: t.code });
        }
      }
      ignored = [...new Set(ignored)];
      writeFileSync(path.join(e2eDir, 'tests.json'), `${JSON.stringify(w.data, null, 2)}
`);
      core.emit(run.id, { type: 'artifact.handoff', from: verifier, to: 'checks', artifact: 'e2e_tests', fromRole: 'verify', ref: path.relative(runRoot, path.join(e2eDir, 'tests.json')).replaceAll('\\', '/') });

      if (tests.length) {
        const perTest = run.config.timeouts.e2eTestSec * 1000;
        try {
          results = await core.e2e.run(dev.url, tests, {
            shotsDir: e2eDir,
            testTimeoutMs: perTest,
            timeoutMs: tests.length * (perTest + 20_000) + 60_000,
            ...(signal ? { signal } : {}),
          });
        } catch (e) {
          if (isAbort(e)) return { stop: core.interrupted(run, stage) };
          return { stop: core.stageFailed(run, stage, `E2E 러너: ${errMessage(e)}`) };
        }
      }
      for (const r of results) core.emit(run.id, { type: 'e2e.result', id: r.id, pass: r.pass, durationMs: r.durationMs, ...(r.error ? { error: oneLine(r.error, 200) } : {}) });
      writeFileSync(path.join(e2eDir, 'results.json'), `${JSON.stringify(results, null, 2)}
`);
    }
  } finally {
    try {
      if (server) {
        await server.stop();
        core.emit(run.id, { type: 'devserver', state: 'stopped', url: dev.url });
      }
    } finally {
      releasePort();
    }
  }

  if (!write) {
    const r = await verifyReview(core, run, stage, context, signal);
    if ('stop' in r) return r;
    return { ...r, criteria: context.criteria, e2e: { url: dev.url, devServerReadyMs: server?.readyMs ?? 0, tests: [], missing: [], ignored: [], notes: '', ...(prior ? { prior } : {}) } };
  }
  // ② 같은 대화를 이어 판정 (세션 ID가 없으면 맥락을 다시 넣어 새로 묻는다)
  const missing = e2eIds.filter((id) => !tests.some((t) => t.id === id));
  core.emit(run.id, { type: 'artifact.handoff', from: 'checks', to: verifier, artifact: 'e2e_tests', toRole: 'verify', ref: path.relative(runRoot, path.join(e2eDir, 'results.json')).replaceAll('\\', '/') });
  const before = new Set(untrackedAndModified(wt));
  const judgePrompt = verifyE2eJudgePrompt({
    results,
    missing,
    ignored,
    ...(write.sessionId ? {} : { standalone: { context, tests, review: write.data.review } }),
  });
  const j = await core.runAgent(run, stage, 'verify', judgePrompt, VerifyOutputSchema, 'read-only', signal, { part: 'judge', ...(write.sessionId ? { resumeSessionId: write.sessionId } : {}) });
  modified = restoreAfterVerify(core, run, round, before) || modified;
  if (j.kind !== 'ok') return { stop: await core.agentStop(run, stage, j) };
  return {
    data: j.data,
    model: j.result.meta.model ?? null,
    verifierModifiedFiles: modified,
    criteria: context.criteria,
    e2e: {
      url: dev.url,
      devServerReadyMs: server?.readyMs ?? 0,
      tests: results.map((r) => ({
        id: r.id,
        pass: r.pass,
        error: r.error,
        durationMs: r.durationMs,
        // 앱 데이터의 run 폴더 기준 상대 경로 (report는 저장소에 커밋된다)
        screenshot: r.screenshot ? path.relative(runRoot, r.screenshot).replaceAll('\\', '/') : null,
        consoleErrors: r.consoleErrors.length,
        // 길드장이 감정서에서 무슨 오류인지 볼 수 있게 앞의 몇 개만 (report는 저장소에 커밋되니 짧게).
        // 러너가 글을 400자로 줄이고 출처를 붙여 온다. 경로 가림은 자르기 전에 (잘린 경로는 가림 패턴에 안 맞아 사용자 이름 일부가 남음)
        ...(r.consoleErrors.length
          ? {
              consoleErrorTexts: r.consoleErrors.slice(0, 3).map((e) => {
                const t = core.repoMask(wt).text(e);
                return t.length > 600 ? `${t.slice(0, 600)}…` : t;
              }),
            }
          : {}),
      })),
      missing,
      ignored,
      notes: write.data.notes,
      ...(prior ? { prior } : {}),
    },
  };
}

function untrackedAndModified(wt: string): string[] {
  return git(wt, 'status', '--porcelain=v1', '--untracked-files=normal')
    .split('\n')
    .filter((l) => l.trim());
}

/** 검증자가 바꾼 추적 파일은 되돌리고, 새 파일은 증거 폴더로 옮긴다 (설계 7.2절) */
function restoreAfterVerify(core: EngineCore, run: Run, round: number, before: Set<string>): boolean {
  const wt = core.worktree(run);
  const after = untrackedAndModified(wt).filter((l) => !before.has(l));
  if (after.length === 0) return false;
  const evidence = core.paths.run(run.id).evidence(round);
  for (const line of after) {
    const file = line.slice(3).replace(/^"|"$/g, '');
    if (line.startsWith('??')) {
      const dest = path.join(evidence, file);
      mkdirSync(path.dirname(dest), { recursive: true });
      renameSync(path.join(wt, file), dest);
    } else {
      gitRaw(wt, ['checkout', 'HEAD', '--', file]);
    }
  }
  core.emit(run.id, { type: 'integrity.violation', kind: 'verifier_modified', detail: `검증자가 바꾼 파일을 정리했습니다: ${after.map((l) => l.slice(3)).join(', ')}` });
  return true;
}
