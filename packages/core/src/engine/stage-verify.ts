// 감정 단계 (설계 7.2절): 감정에 넘길 맥락을 모으고, 판정을 감정서로 커밋하고, 라우팅한다. 판정 받기는 verify-agent.ts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AppWindowError } from '../e2e/window.js';
import { commitPaths, diffForReview, headCommit } from '../git.js';
import { appEnv } from '../proc.js';
import type { Criterion } from '../schemas.js';
import { collectArtifacts } from './artifacts.js';
import type { Run, Stage } from '../store.js';
import type { ArtifactsReport, VerifyReport } from '../stage-output.js';
import { stepCountOf, stepOf } from '../steps.js';
import type { AppWindowContext, VerifyPromptInput } from './prompts.js';
import { countVerdicts, normalizeResults, route, type RouteDecision } from './route.js';
import type { AdvanceResult, AppWindowReport, FinalDecision } from './types.js';
import { errMessage, isAbort, MAX_DESIGN_RETURNS, oneLine } from './util.js';
import type { EngineCore } from './core.js';
import { applyRoute } from './apply-route.js';
import { verifyE2e, verifyReview } from './verify-agent.js';

export async function verifyStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
  const round = run.verifyRound;
  const stage = core.startStage(run, 'verify', round, 'verify');
  const wt = core.worktree(run);
  const spec = core.approvedSpec(run);
  const checksOfAttempt = core.store.lastSucceededStage(run.id, 'checks', run.implAttempt);
  const checks = checksOfAttempt?.output ?? [];
  const artifacts = checksOfAttempt ? collectArtifacts(core.paths.run(run.id).artifacts(checksOfAttempt.id)) : null;
  const previouslyBlocked = run.stageInput.verify?.blocked ?? [];
  // 최종 결재에서 고쳐 오게 한 요청: 감정사가 명세 밖 변경으로 오해하지 않게, 요청대로 고쳐졌는지도 보게
  const guildRequests = core.store.decisionsOf(run.id, 'final').flatMap((d) => {
    const x = d.decision as FinalDecision;
    return d.consumed && x.action === 'rework' ? [x.feedback] : [];
  });
  // 단계로 나눈 의뢰: 이번 단계의 기준과 이번 단계의 변경만 판정한다. 의뢰서는 전체를 준다 (설계 3.3절)
  const stepped = stepCountOf(spec) > 1;
  const current = core.stepCriteria(run, spec);
  const diff = diffForReview(wt, verifyDiffBase(core, run));
  const context: VerifyPromptInput = {
    specMarkdown: spec.specMarkdown,
    criteria: current,
    checks,
    diff: diff.diff,
    diffTruncated: diff.truncated,
    diffStat: diff.stat,
    guidelines: core.guidelines(run),
    ...(previouslyBlocked.length ? { previouslyBlocked } : {}),
    ...(guildRequests.length ? { guildRequests } : {}),
    ...(stepped ? { step: { n: run.step, plan: spec.steps } } : {}),
    ...(artifacts ? { artifacts } : {}),
  };
  // 데스크톱 앱: 감정 전에 첫 창을 찍어 감정사에게 준다
  const shot = await captureWindow(core, run, stage, signal);
  if (shot === 'aborted') return core.interrupted(run, stage);
  if (shot) context.appWindow = shot.context;
  // 앞 단계에서 합격한 E2E 테스트: 앱이 다시 돌려 깨지지 않았는지 본다. 이번 단계에 e2e 기준이 없어도 개발 서버를 띄운다
  const prior = stepped && run.config.devServer !== null ? priorE2eTests(core, run, spec.criteria) : [];
  // e2e 기준(또는 다시 돌릴 앞 단계 E2E)이 있고 개발 서버가 설정되어 있으면 2단계(테스트 작성 → 실행 → 판정), 아니면 한 번에 판정
  const useE2e = run.config.devServer !== null && (current.some((c) => c.verify === 'e2e') || prior.length > 0);
  const v = useE2e ? await verifyE2e(core, run, stage, context, signal, { prior, criteria: spec.criteria }) : await verifyReview(core, run, stage, context, signal);
  if ('stop' in v) return v.stop;

  // 앞 단계 E2E가 다시 실패하면 그 기준도 이번에 판정했다
  const judged = v.criteria ?? current;
  const results = normalizeResults(judged, v.data.results);
  const counts = countVerdicts(results);
  const implStage = core.store.lastSucceededStage(run.id, 'implement', run.implAttempt);
  const implIntegrity = implStage?.output?.integrity;
  const decision: RouteDecision = route({
    checksPassed: checks.every((c) => c.passed),
    results,
    reverifiedThisAttempt: run.reverifiedAttempt === run.implAttempt,
    designReturns: run.designReturns,
    maxDesignReturns: MAX_DESIGN_RETURNS,
    implRetries: run.implRetries,
    maxImplRetries: run.config.maxImplRetries,
  });
  const report: VerifyReport = {
    runId: run.id,
    round,
    attempt: run.implAttempt,
    // 단계로 나눈 의뢰만: 이 감정이 판정한 단계 (회차는 의뢰 전체로 이어 센다)
    ...(stepped ? { step: run.step } : {}),
    verdict: counts.fail ? 'fail' : counts.blocked ? 'blocked' : 'pass',
    checks: checks.map((c) => ({
      name: c.name,
      command: c.command,
      exitCode: c.exitCode,
      newFailures: c.newFailures,
      ...(c.baselineFailed ? { baselineFailed: true } : {}),
      // 작업 전부터 실패하던 항목: 길드장이 무엇을 눈감아 줬는지 볼 수 있게
      ...(c.baselineFailed && c.exitCode !== 0 && c.failures.some((f) => !c.newFailures.includes(f)) ? { knownFailures: c.failures.filter((f) => !c.newFailures.includes(f)) } : {}),
      ...(c.warning ? { warning: c.warning } : {}),
    })),
    results,
    ...(v.e2e ? { e2e: v.e2e } : {}),
    ...(shot ? { window: shot.report } : {}),
    ...(artifacts ? { artifacts: artifactsReport(core, run, artifacts) } : {}),
    notes: v.data.notes,
    integrity: { protectedFilesModified: implIntegrity?.protectedFilesModified ?? false, verifierModifiedFiles: v.verifierModifiedFiles },
    verifier: { agent: run.config.roles.verify, model: v.model },
    next: decision.action,
  };
  const reportPath = `${run.runDir}/report-${round}.json`;
  mkdirSync(path.join(wt, run.runDir as string), { recursive: true });
  // 저장소의 보고서는 경로를 가린 사본. 앱(DB, 감정서 화면)에는 실제 경로를 남겨 그림을 연다
  writeFileSync(path.join(wt, reportPath), `${JSON.stringify(core.repoMask(wt).deep(report), null, 2)}\n`);
  // 담긴 것(감정 보고서)만 적고 판정은 적지 않는다. 감정 담당은 코드를 쓰지 않아 공동 작성자로 붙이지 않는다
  const verifyMessage = core.recordMessage(run, { kind: 'verify' }, []);
  const commit = commitPaths(wt, [reportPath], verifyMessage) ?? headCommit(wt);
  const record = () => {
    const next = core.store.updateRun(run.id, { lastAppCommit: commit });
    core.endStage(next, stage, report.verdict, report);
    core.emit(run.id, { type: 'verify.result', round, ...counts });
    return next;
  };
  return core.store.tx(() => applyRoute(core, record(), decision, { kind: 'verify', results, reportPath }));
}

/**
 * 데스크톱 앱: 실행 명령으로 앱을 띄워 첫 창을 찍고 끈다. 찍지 못하면 이유(앱 출력 끝부분 포함)를 감정사에게 넘긴다.
 * 시작하자마자 죽는 것도 결함일 수 있어 단계를 실패시키지 않고 감정사가 판정하게 한다.
 */
async function captureWindow(core: EngineCore, run: Run, stage: Stage, signal: AbortSignal | undefined): Promise<{ context: AppWindowContext; report: AppWindowReport } | 'aborted' | undefined> {
  const app = run.config.desktopApp;
  if (!app) return undefined;
  const runRoot = core.paths.run(run.id).root;
  const dir = core.paths.run(run.id).e2e(stage.round);
  const rel = (f: string) => path.relative(runRoot, f).replaceAll('\\', '/');
  const outFile = path.join(dir, `window-s${stage.id}.png`);
  const logFile = path.join(dir, `app-s${stage.id}.log`);
  // 앱 데이터 폴더 환경 변수는 띄울 때마다 빈 폴더로 (WPF를 보이는 화면에서 다시 띄우면 첫 실행이 남긴 것을 보지 않게 새 폴더).
  // 이 환경 변수를 직접 읽는 앱(Node·Python 스크립트 등)만 따른다.
  // .NET(GetFolderPath)·Electron(app.getPath)·Win32(SHGetKnownFolderPath)는 실제 폴더를 쓴다 (2026-12-06 확인, 프롬프트와 설정 안내에 적음)
  const envIn = (name: string) => {
    const appData = path.join(dir, name);
    mkdirSync(path.join(appData, 'Roaming'), { recursive: true });
    mkdirSync(path.join(appData, 'Local'), { recursive: true });
    return appEnv(appData);
  };
  core.emit(run.id, { type: 'app.window', state: 'starting', command: app.command });
  try {
    const s = await core.appWindow.capture({
      command: app.command,
      cwd: core.worktree(run),
      outFile,
      logFile,
      timeoutMs: run.config.timeouts.appWindowSec * 1000,
      env: envIn(`appdata-s${stage.id}`),
      retryEnv: () => envIn(`appdata-s${stage.id}-2`),
      ...(signal ? { signal } : {}),
    });
    core.emit(run.id, { type: 'app.window', state: 'captured', command: app.command, detail: `"${s.title}" ${s.width}×${s.height}, ${(s.readyMs / 1000).toFixed(1)}초${s.blank ? ', 한 가지 색뿐' : s.contentBlank ? ', 내용 칸이 한 가지 색' : ''}${s.fellBack ? ', WPF라 보이는 화면에서 다시 찍음' : s.desktop === 'hidden' ? (s.wpf ? ', 숨은 화면(WPF: 내용이 그려지지 않았을 수 있음)' : ', 숨은 화면') : s.desktop === 'visible' ? ', 보이는 화면' : ''}` });
    // 숨긴 실행이라 숨은 화면에서 찍은 WPF: 그려졌는지 화소로 가릴 수 없어 감정사에게 알린다
    const hiddenWpf = s.desktop === 'hidden' && s.wpf === true;
    return {
      context: { command: app.command, file: s.file, title: s.title, width: s.width, height: s.height, blank: s.blank, ...(s.contentBlank ? { contentBlank: true } : {}), ...(hiddenWpf ? { hiddenWpf: true } : {}) },
      report: { command: app.command, log: rel(logFile), screenshot: rel(s.file), title: s.title, width: s.width, height: s.height, readyMs: s.readyMs, blank: s.blank, ...(s.contentBlank ? { contentBlank: true } : {}), ...(hiddenWpf ? { hiddenWpf: true } : {}) },
    };
  } catch (e) {
    if (isAbort(e)) return 'aborted';
    const error = errMessage(e);
    // 앱이 아니라 이 컴퓨터의 문제(도우미, 숨은 데스크톱): 감정사와 결재 화면이 앱 결함·실행 명령 문제로 보지 않게
    const environment = e instanceof AppWindowError && e.environment;
    core.emit(run.id, { type: 'app.window', state: 'failed', command: app.command, detail: oneLine(error, 300) });
    return { context: { command: app.command, error, ...(environment ? { environment: true } : {}) }, report: { command: app.command, log: rel(logFile), error, ...(environment ? { environment: true } : {}) } };
  }
}

/** 감정서의 산출물 (결재 화면이 그림을 연다). 경로는 의뢰 폴더 기준 */
function artifactsReport(core: EngineCore, run: Run, a: NonNullable<ReturnType<typeof collectArtifacts>>): ArtifactsReport {
  const root = core.paths.run(run.id).root;
  const rel = (f: string) => path.relative(root, f).replaceAll('\\', '/');
  return {
    dir: rel(a.dir),
    images: a.images.map((f) => ({ file: rel(f.file), name: f.name, bytes: f.bytes })),
    ...(a.moreImages ? { moreImages: a.moreImages } : {}),
    ...(a.tooLarge.length ? { tooLarge: a.tooLarge.map((f) => f.name) } : {}),
    ...(a.others.length ? { others: a.others.map((f) => f.name) } : {}),
  };
}

/**
 * 감정에 넘길 변경의 기준점: 단계 2부터는 앞 단계가 합격한 커밋 (이번 단계의 변경만).
 * 기본 브랜치를 합쳤으면(머지 직전, 드묾) 단계와 상관없이 기본 브랜치에 더해지는 변경 전체를 본다. 합친 커밋을 지나는 diff에는 다른 작업의 변경이 섞이기 때문이다
 */
function verifyDiffBase(core: EngineCore, run: Run): string {
  const whole = core.diffBase(run);
  if (run.step <= 1 || whole !== run.baseCommit) return whole;
  return core.stepProgress(run)[run.step - 1]?.base ?? whole;
}

/** 앞 단계에서 합격한 E2E 테스트: 앞 단계 기준마다, 합격한 회차 가운데 가장 나중 것에서 통과한 테스트 코드 */
function priorE2eTests(core: EngineCore, run: Run, criteria: readonly Criterion[]): { id: string; code: string }[] {
  const ids = new Set(criteria.filter((c) => c.verify === 'e2e' && stepOf(c) < run.step).map((c) => c.id));
  const byId = new Map<string, { id: string; code: string }>();
  for (const p of core.stepProgress(run).slice(0, run.step - 1)) {
    if (p.passedRound === null) continue;
    const report = core.store.lastSucceededStage(run.id, 'verify', p.passedRound)?.output;
    const passed = new Set((report?.e2e?.tests ?? []).filter((t) => t.pass).map((t) => t.id));
    const file = path.join(core.paths.run(run.id).e2e(p.passedRound), 'tests.json');
    if (!passed.size || !existsSync(file)) continue;
    let written: { tests?: { id: string; code: string }[] };
    try {
      written = JSON.parse(readFileSync(file, 'utf8')) as typeof written;
    } catch {
      continue;
    }
    // 앱은 기준마다 첫 테스트만 실행했다
    const seen = new Set<string>();
    for (const t of written.tests ?? []) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      if (ids.has(t.id) && passed.has(t.id)) byId.set(t.id, { id: t.id, code: t.code });
    }
  }
  return [...byId.values()];
}
