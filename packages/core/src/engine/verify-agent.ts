// 감정 담당에게 판정 받기 (설계 7.2절): 리뷰만이면 한 번에, E2E 기준이 있으면 테스트 작성 → 앱이 실행 → 판정. 감정 담당이 바꾼 파일은 되돌린다.
// E2E는 웹 앱(개발 서버 + 브라우저)과 데스크톱 앱(숨은 데스크톱 + UI Automation) 두 가지다. 첫 화면을 떠 주고, 테스트를 받아 돌리고, 같은 대화에서 판정받는 흐름은 같다.
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, gitRaw } from '../git.js';
import { type DesktopE2eApp, DesktopE2eError } from '../e2e/desktop.js';
import { acquireDevServerPort, type DevServerHandle, startDevServer } from '../e2e/devserver.js';
import type { RunnerTestResult } from '../e2e/driver.js';
import { freshAppEnv } from '../proc.js';
import { type Criterion, type E2eWriteOutput, E2eWriteOutputSchema, VerifyOutputSchema } from '../schemas.js';
import type { Run, Stage } from '../store.js';
import { stepOf } from '../steps.js';
import { verifyDesktopE2eWritePrompt, verifyE2eJudgePrompt, verifyE2eWritePrompt, verifyPrompt, type VerifyPromptInput } from './prompts.js';
import type { AdvanceResult, E2eReport, VerifyRun } from './types.js';
import { e2eTarget, errMessage, isAbort, oneLine } from './util.js';
import type { EngineCore } from './core.js';

/** 검증자에게 주는 첫 화면 DOM 최대 길이 */
const DOM_MAX_CHARS = 30_000;
/** 검증자에게 주는 데스크톱 앱 첫 화면 UIA 트리 최대 길이 */
const TREE_MAX_CHARS = 30_000;

type Tests = { id: string; code: string }[];
type Stop = { stop: AdvanceResult | undefined };
/** ① 테스트 작성의 결과: 실행할 테스트(기준마다 첫 것)와 실행하지 않은 ID */
interface Written {
  data: E2eWriteOutput;
  sessionId: string | undefined;
  tests: Tests;
  ignored: string[];
  /** 작성하는 동안 감정 담당이 파일을 바꿨다 (되돌림) */
  modified: boolean;
}
type E2eOptions = { prior?: readonly { id: string; code: string }[]; criteria?: readonly Criterion[] };

/** 리뷰만: 한 번 호출로 판정 */
export async function verifyReview(core: EngineCore, run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined): Promise<VerifyRun> {
  const wt = core.worktree(run);
  const before = new Set(untrackedAndModified(wt));
  const r = await core.runAgent(run, stage, 'verify', verifyPrompt(context), VerifyOutputSchema, 'read-only', signal, { readDirs: verifyReadDirs(core, run, stage, context) });
  const verifierModifiedFiles = restoreAfterVerify(core, run, stage.round, before);
  if (r.kind !== 'ok') return { stop: await core.agentStop(run, stage, r) };
  return { data: r.data, model: r.result.meta.model ?? null, verifierModifiedFiles };
}

/**
 * 감정 담당이 작업 폴더 밖에서 읽을 폴더: 이번 검사의 산출물(설계 7.3절)과 이번 회차의 앱 그림·E2E 폴더. 있는 것만.
 * 프롬프트가 이 폴더의 그림 경로를 주는데, Claude는 열어 주지 않으면 작업 폴더 밖을 읽지 못한다 (2026-12-09 의뢰 20261209-0126)
 */
function verifyReadDirs(core: EngineCore, run: Run, stage: Stage, context: VerifyPromptInput): string[] {
  return [context.artifacts?.dir, core.paths.run(run.id).e2e(stage.round)].filter((d): d is string => !!d && existsSync(d));
}

/**
 * E2E (설계 7.2절, S4-P): 첫 화면 → ① 검증자가 테스트 작성 → 앱이 별도 프로세스에서 실행 → ② 같은 대화를 이어 판정.
 * 웹 앱은 개발 서버를 띄운 동안, 데스크톱 앱은 테스트마다 앱을 숨은 데스크톱에 띄워 한다(e2eTarget). 개발 서버·러너 실패는 인프라 오류(자동 재시도 1회 후 사람에게).
 * 단계로 나눈 의뢰(설계 3.3절): 앞 단계에서 합격한 E2E 테스트(prior)를 앱이 먼저 다시 돌린다.
 * 실패한 것은 그 기준을 이번 감정에 더해 감정사가 테스트를 새로 쓰고 판정한다. 쓸 e2e 테스트가 없으면 한 번에 판정한다.
 */
export async function verifyE2e(core: EngineCore, run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined, opts: E2eOptions = {}): Promise<VerifyRun> {
  return e2eTarget(run.config) === 'desktop' ? verifyDesktopE2e(core, run, stage, context, signal, opts) : verifyWebE2e(core, run, stage, context, signal, opts);
}

/** 웹 앱: 개발 서버 → 첫 화면 DOM → 테스트 작성 → 실행 → 개발 서버 끔 → 판정 */
async function verifyWebE2e(core: EngineCore, run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined, opts: E2eOptions): Promise<VerifyRun> {
  const wt = core.worktree(run);
  const dev = run.config.devServer as NonNullable<Run['config']['devServer']>;
  const e2eDir = core.paths.run(run.id).e2e(stage.round);
  mkdirSync(e2eDir, { recursive: true });
  let e2eIds = e2eIdsOf(context);
  let server: DevServerHandle | undefined;
  let written: Written | undefined;
  let prior: E2eReport['prior'];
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

    const perTest = run.config.timeouts.e2eTestSec * 1000;
    if (opts.prior?.length) {
      let rerun: RunnerTestResult[];
      try {
        rerun = await core.e2e.run(dev.url, opts.prior, {
          shotsDir: path.join(e2eDir, 'prior'),
          testTimeoutMs: perTest,
          timeoutMs: opts.prior.length * (perTest + 20_000) + 60_000,
          ...(signal ? { signal } : {}),
        });
      } catch (e) {
        return failed(core, run, stage, '앞 단계 E2E 다시 실행', e);
      }
      prior = applyPrior(core, run, context, e2eDir, rerun, opts.criteria);
      e2eIds = e2eIdsOf(context);
    }

    // 쓸 e2e 테스트가 없으면(이번 단계에 e2e 기준이 없고 앞 단계 E2E가 모두 통과) 개발 서버를 끄고 한 번에 판정한다
    if (e2eIds.length) {
      let snap;
      try {
        snap = await core.e2e.snapshot(dev.url, { maxChars: DOM_MAX_CHARS, timeoutMs: 120_000, ...(signal ? { signal } : {}) });
      } catch (e) {
        return failed(core, run, stage, '첫 화면 DOM을 뜨지 못했습니다', e);
      }
      writeFileSync(path.join(e2eDir, 'dom.html'), snap.html);
      const w = await writeTests(core, run, stage, verifyE2eWritePrompt({ ...context, url: dev.url, dom: snap.html, domTruncated: snap.truncated }), signal, e2eIds, verifyReadDirs(core, run, stage, context));
      if ('stop' in w) return w;
      written = w;
      if (w.tests.length) {
        try {
          results = await core.e2e.run(dev.url, w.tests, {
            shotsDir: e2eDir,
            testTimeoutMs: perTest,
            timeoutMs: w.tests.length * (perTest + 20_000) + 60_000,
            ...(signal ? { signal } : {}),
          });
        } catch (e) {
          return failed(core, run, stage, 'E2E 러너', e);
        }
      }
      recordResults(core, run, e2eDir, results);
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
  return judgeE2e(core, run, stage, context, signal, { written, results, e2eIds, prior, head: { url: dev.url, devServerReadyMs: server?.readyMs ?? 0 } });
}

/**
 * 데스크톱 앱: 앱을 띄워 첫 화면 UIA 트리 → 테스트 작성 → 테스트마다 앱을 새로 띄워 실행 → 판정.
 * 앱은 숨은 데스크톱에서만 띄운다(보이는 화면으로 물러나지 않음). 띄울 때마다 앱 데이터 폴더 환경 변수를 새 빈 폴더로 준다.
 * 앱이 창을 띄우지 못하는 것(시작하자마자 끝남)은 감정 전 첫 화면 찍기에서 걸러 감정사가 판정한다(stage-verify.ts).
 * 그 뒤 UIA 첫 화면을 뜨려고 다시 띄웠을 때 창 없이 끝나도(가끔 시작하다 죽는 앱) 테스트 없이 감정사가 판정한다.
 * 앱이 작업 사본에 쓴 것은 띄울 때마다 치운다 (다음 테스트와 다음 구현 커밋에 남지 않게)
 */
async function verifyDesktopE2e(core: EngineCore, run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined, opts: E2eOptions): Promise<VerifyRun> {
  const wt = core.worktree(run);
  const command = (run.config.desktopApp as NonNullable<Run['config']['desktopApp']>).command;
  const e2eDir = core.paths.run(run.id).e2e(stage.round);
  mkdirSync(e2eDir, { recursive: true });
  let e2eIds = e2eIdsOf(context);
  let written: Written | undefined;
  let prior: E2eReport['prior'];
  let results: RunnerTestResult[] = [];
  let wpf = false;
  const perTest = run.config.timeouts.e2eTestSec * 1000;
  // 첫 창 찍기로 앱을 한 번 띄운 뒤라 빌드 결과는 이미 있다. 그 뒤 앱이 쓴 것은 무시 목록에 걸린 것까지 치운다 (다음 테스트가 보지 않게)
  const clean = new Set(untrackedAndModified(wt, { ignored: true }));
  const safe = (label: string) => label.replace(/[^\w.-]+/g, '_');
  const appFor = (part: string): DesktopE2eApp => ({
    command,
    cwd: wt,
    env: (label) => freshAppEnv(path.join(e2eDir, `appdata-s${stage.id}`, part, safe(label))),
    logDir: path.join(e2eDir, `app-s${stage.id}`, part),
    windowTimeoutMs: run.config.timeouts.appWindowSec * 1000,
    afterStop: (label) => restoreAfterApp(core, run, stage.round, clean, `s${stage.id}-${part}-${safe(label)}`, { ignored: true }),
  });
  const sig = signal ? { signal } : {};

  if (opts.prior?.length) {
    let rerun: RunnerTestResult[];
    try {
      rerun = await core.desktopE2e.run(appFor('prior'), opts.prior, { shotsDir: path.join(e2eDir, 'prior'), testTimeoutMs: perTest, ...sig });
    } catch (e) {
      return failed(core, run, stage, '앞 단계 E2E 다시 실행', e);
    }
    prior = applyPrior(core, run, context, e2eDir, rerun, opts.criteria);
    e2eIds = e2eIdsOf(context);
  }

  if (e2eIds.length) {
    let snap;
    try {
      snap = await core.desktopE2e.snapshot(appFor('snapshot'), { maxChars: TREE_MAX_CHARS, shotFile: path.join(e2eDir, `ui-s${stage.id}.png`), ...sig });
    } catch (e) {
      // 앱이 창을 띄우기 전에 끝났다(작업 개체 도우미가 끝남): 테스트 없이 감정사가 판정한다 (인프라 오류로 사람을 부르지 않게).
      // 까닭을 모르는 실패(UIA 도우미 고장, 시간 초과)는 앱 결함으로 넘기지 않고 인프라 오류로
      if (e instanceof DesktopE2eError && e.appExited && !isAbort(e)) {
        const error = errMessage(e);
        core.log(run.id, 'warn', `데스크톱 앱 첫 화면의 UI 트리를 뜨려고 띄운 앱이 끝나 e2e 테스트 없이 판정합니다: ${oneLine(error, 300)}`);
        const w = context.appWindow;
        context.appWindow = w ? { ...w, e2eAppDown: error } : { command, error, e2eSkipped: true };
        return judgeE2e(core, run, stage, context, signal, { written: undefined, results: [], e2eIds, prior, head: { app: command, appDown: error } });
      }
      return failed(core, run, stage, '데스크톱 앱 첫 화면의 UI 트리를 뜨지 못했습니다', e);
    }
    writeFileSync(path.join(e2eDir, 'ui-tree.txt'), snap.tree);
    wpf = snap.wpf;
    core.log(run.id, 'info', `데스크톱 앱 첫 화면의 UI 트리를 떴습니다: "${snap.title}" ${snap.width}×${snap.height}, ${(snap.readyMs / 1000).toFixed(1)}초${snap.wpf ? ', WPF(숨은 화면이라 그림은 빔)' : ''}`);
    const w = await writeTests(
      core,
      run,
      stage,
      verifyDesktopE2eWritePrompt({ ...context, command, tree: snap.tree, treeTruncated: snap.truncated, title: snap.title, screenshot: snap.screenshot, wpf: snap.wpf }),
      signal,
      e2eIds,
      verifyReadDirs(core, run, stage, context),
    );
    if ('stop' in w) return w;
    written = w;
    if (w.tests.length) {
      try {
        results = await core.desktopE2e.run(appFor('test'), w.tests, { shotsDir: e2eDir, testTimeoutMs: perTest, ...sig });
      } catch (e) {
        return failed(core, run, stage, '데스크톱 앱 E2E', e);
      }
    }
    recordResults(core, run, e2eDir, results);
  }
  return judgeE2e(core, run, stage, context, signal, { written, results, e2eIds, prior, head: { app: command, ...(wpf ? { wpf: true } : {}) }, desktop: { wpf } });
}

const e2eIdsOf = (context: VerifyPromptInput) => context.criteria.filter((c) => c.verify === 'e2e').map((c) => c.id);

/** 실행 중 실패: 중단이면 중단, 아니면 인프라 오류로 단계 실패 */
function failed(core: EngineCore, run: Run, stage: Stage, what: string, e: unknown): Stop {
  if (isAbort(e)) return { stop: core.interrupted(run, stage) };
  return { stop: core.stageFailed(run, stage, `${what}: ${errMessage(e)}`) };
}

/** 앞 단계 E2E를 다시 돌린 결과를 남기고, 실패한 기준을 이번 감정에 더한다 (context를 바꾼다). 감정서의 prior를 돌려준다 */
function applyPrior(core: EngineCore, run: Run, context: VerifyPromptInput, e2eDir: string, rerun: RunnerTestResult[], criteria: readonly Criterion[] | undefined): E2eReport['prior'] {
  const runRoot = core.paths.run(run.id).root;
  writeFileSync(path.join(e2eDir, 'prior-results.json'), `${JSON.stringify(rerun, null, 2)}\n`);
  const prior = rerun.map((r) => ({ id: r.id, pass: r.pass, error: r.error, screenshot: r.screenshot ? path.relative(runRoot, r.screenshot).replaceAll('\\', '/') : null }));
  const failedTests = rerun.filter((r) => !r.pass);
  core.log(
    run.id,
    failedTests.length ? 'warn' : 'info',
    `앞 단계에서 합격한 E2E ${rerun.length}개를 다시 돌렸습니다: ${failedTests.length ? `${failedTests.map((r) => r.id).join(', ')} 실패, 이번 검증에서 다시 판정합니다` : '모두 통과'}`,
  );
  if (failedTests.length) {
    const ids = new Set(failedTests.map((r) => r.id));
    const again = (criteria ?? []).filter((c) => ids.has(c.id) && !context.criteria.some((x) => x.id === c.id));
    context.criteria = [...context.criteria, ...again];
    context.priorFailures = failedTests.map((r) => ({ id: r.id, step: stepOf(again.find((c) => c.id === r.id) ?? {}), error: r.error ?? '' }));
  }
  return prior;
}

/** ① 테스트 작성 (리뷰 메모 포함). e2e 기준 ID만, 기준마다 첫 테스트만 실행한다 */
async function writeTests(core: EngineCore, run: Run, stage: Stage, prompt: string, signal: AbortSignal | undefined, e2eIds: readonly string[], readDirs: readonly string[]): Promise<Stop | Written> {
  const wt = core.worktree(run);
  const runRoot = core.paths.run(run.id).root;
  const e2eDir = core.paths.run(run.id).e2e(stage.round);
  const before = new Set(untrackedAndModified(wt));
  const w = await core.runAgent(run, stage, 'verify', prompt, E2eWriteOutputSchema, 'read-only', signal, { part: 'write', readDirs });
  const modified = restoreAfterVerify(core, run, stage.round, before);
  if (w.kind !== 'ok') return { stop: await core.agentStop(run, stage, w) };
  const tests: Tests = [];
  const ignored: string[] = [];
  const seen = new Set<string>();
  for (const t of w.data.tests) {
    if (!e2eIds.includes(t.id)) ignored.push(t.id);
    else if (!seen.has(t.id)) {
      seen.add(t.id);
      tests.push({ id: t.id, code: t.code });
    }
  }
  writeFileSync(path.join(e2eDir, 'tests.json'), `${JSON.stringify(w.data, null, 2)}\n`);
  core.emit(run.id, { type: 'artifact.handoff', from: run.config.roles.verify, to: 'checks', artifact: 'e2e_tests', fromRole: 'verify', ref: path.relative(runRoot, path.join(e2eDir, 'tests.json')).replaceAll('\\', '/') });
  return { data: w.data, sessionId: w.result.sessionId ?? undefined, tests, ignored: [...new Set(ignored)], modified };
}

function recordResults(core: EngineCore, run: Run, e2eDir: string, results: RunnerTestResult[]): void {
  for (const r of results) core.emit(run.id, { type: 'e2e.result', id: r.id, pass: r.pass, durationMs: r.durationMs, ...(r.error ? { error: oneLine(r.error, 200) } : {}) });
  writeFileSync(path.join(e2eDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
}

/** ② 같은 대화를 이어 판정 (세션 ID가 없으면 맥락을 다시 넣어 새로 묻는다). 쓸 테스트가 없었으면 한 번에 판정한다 */
async function judgeE2e(
  core: EngineCore,
  run: Run,
  stage: Stage,
  context: VerifyPromptInput,
  signal: AbortSignal | undefined,
  x: { written: Written | undefined; results: RunnerTestResult[]; e2eIds: string[]; prior: E2eReport['prior']; head: Pick<E2eReport, 'url' | 'devServerReadyMs' | 'app' | 'wpf' | 'appDown'>; desktop?: { wpf: boolean } },
): Promise<VerifyRun> {
  const wt = core.worktree(run);
  const runRoot = core.paths.run(run.id).root;
  const prior = x.prior ? { prior: x.prior } : {};
  if (!x.written) {
    const r = await verifyReview(core, run, stage, context, signal);
    if ('stop' in r) return r;
    return { ...r, criteria: context.criteria, e2e: { ...x.head, tests: [], missing: [], ignored: [], notes: '', ...prior } };
  }
  const { tests, ignored } = x.written;
  const missing = x.e2eIds.filter((id) => !tests.some((t) => t.id === id));
  core.emit(run.id, { type: 'artifact.handoff', from: 'checks', to: run.config.roles.verify, artifact: 'e2e_tests', toRole: 'verify', ref: path.relative(runRoot, path.join(core.paths.run(run.id).e2e(stage.round), 'results.json')).replaceAll('\\', '/') });
  const before = new Set(untrackedAndModified(wt));
  const judgePrompt = verifyE2eJudgePrompt({
    results: x.results,
    missing,
    ignored,
    ...(x.desktop ? { desktop: x.desktop } : {}),
    ...(x.written.sessionId ? {} : { standalone: { context, tests, review: x.written.data.review } }),
  });
  const j = await core.runAgent(run, stage, 'verify', judgePrompt, VerifyOutputSchema, 'read-only', signal, { part: 'judge', readDirs: verifyReadDirs(core, run, stage, context), ...(x.written.sessionId ? { resumeSessionId: x.written.sessionId } : {}) });
  const modified = restoreAfterVerify(core, run, stage.round, before) || x.written.modified;
  if (j.kind !== 'ok') return { stop: await core.agentStop(run, stage, j) };
  return {
    data: j.data,
    model: j.result.meta.model ?? null,
    verifierModifiedFiles: modified,
    criteria: context.criteria,
    e2e: {
      ...x.head,
      tests: x.results.map((r) => ({
        id: r.id,
        pass: r.pass,
        error: r.error,
        durationMs: r.durationMs,
        // 앱 데이터의 run 폴더 기준 상대 경로
        screenshot: r.screenshot ? path.relative(runRoot, r.screenshot).replaceAll('\\', '/') : null,
        consoleErrors: r.consoleErrors.length,
        // 길드장이 감정서에서 무슨 오류인지 볼 수 있게 앞의 몇 개만 짧게.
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
      notes: x.written.data.notes,
      ...prior,
    },
  };
}

/** git status 줄. ignored면 .gitignore에 걸린 파일·폴더도 (!! 줄, 이미 있던 무시 폴더 안의 새 파일은 폴더 한 줄로 접혀 보이지 않음) */
export function untrackedAndModified(wt: string, o: { ignored?: boolean } = {}): string[] {
  return git(wt, 'status', '--porcelain=v1', '--untracked-files=normal', ...(o.ignored ? ['--ignored'] : []))
    .split('\n')
    .filter((l) => l.trim());
}

/** before 뒤에 바뀐 것을 치운다: 추적 파일은 되돌리고, 새 파일은 dest 폴더로 옮긴다. 치운 줄(git status)을 돌려준다 */
function cleanWorktree(wt: string, before: Set<string>, dest: string, o: { ignored?: boolean } = {}): string[] {
  const after = untrackedAndModified(wt, o).filter((l) => !before.has(l));
  for (const line of after) {
    const file = line.slice(3).replace(/^"|"$/g, '');
    if (line.startsWith('??') || line.startsWith('!!')) {
      const to = path.join(dest, file);
      mkdirSync(path.dirname(to), { recursive: true });
      renameSync(path.join(wt, file), to);
    } else {
      gitRaw(wt, ['checkout', 'HEAD', '--', file]);
    }
  }
  return after;
}

/** 검증자가 바꾼 추적 파일은 되돌리고, 새 파일은 증거 폴더로 옮긴다 (설계 7.2절) */
function restoreAfterVerify(core: EngineCore, run: Run, round: number, before: Set<string>): boolean {
  const after = cleanWorktree(core.worktree(run), before, core.paths.run(run.id).evidence(round));
  if (after.length === 0) return false;
  core.emit(run.id, { type: 'integrity.violation', kind: 'verifier_modified', detail: `검증자가 바꾼 파일을 정리했습니다: ${after.map((l) => l.slice(3)).join(', ')}` });
  return true;
}

/**
 * 거래처 앱(첫 화면 찍기, 데스크톱 e2e)이 작업 사본에 쓴 것을 치운다: 추적 파일은 되돌리고, 새 파일은 증거 폴더의 app-<label>/로.
 * 상대 경로로 저장하는 앱이면 테스트의 저장이 작업 사본에 파일을 만들고, 그대로 두면 다음 테스트가 보고 다시 구현할 때 커밋된다.
 * 검증자의 위반이 아니므로 기록만 남긴다. 치우다 실패해도(파일 잠김 등) 감정을 멈추지 않는다.
 * ignored면 .gitignore에 걸린 새 파일도 옮긴다(앱 데이터 파일을 무시 목록에 두는 앱): before를 앱을 한 번 띄운 뒤에 떠야
 * 첫 띄우기가 만든 빌드 결과(bin/, obj/)를 테스트마다 옮겨 다시 빌드하지 않는다
 */
export function restoreAfterApp(core: EngineCore, run: Run, round: number, before: Set<string>, label: string, o: { ignored?: boolean } = {}): void {
  try {
    const after = cleanWorktree(core.worktree(run), before, path.join(core.paths.run(run.id).evidence(round), `app-${label}`), o);
    if (after.length) core.log(run.id, 'warn', `앱이 작업 사본에 쓴 것을 치웠습니다 (${label}): ${oneLine(after.map((l) => l.slice(3)).join(', '), 300)}`);
  } catch (e) {
    core.log(run.id, 'warn', `앱이 작업 사본에 쓴 것을 치우지 못했습니다 (${label}): ${oneLine(errMessage(e), 300)}`);
  }
}
