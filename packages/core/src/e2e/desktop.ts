// 엔진이 데스크톱 앱 E2E를 부르는 창구 (설계 7.2절 "데스크톱 앱"). 기본 구현은 UI Automation(UiaE2e)이고, 엔진의 desktopE2e로 바꿔 끼울 수 있다.
// - 첫 화면 뜨기와 테스트마다 앱을 새로 띄운다(웹 E2E가 테스트마다 새 브라우저 컨텍스트를 쓰는 것과 같다). 앱 데이터 폴더 환경 변수도 띄울 때마다 새 폴더다.
// - 앱은 숨은 데스크톱에서만 띄운다(win-job.ts hidden 'only'). 보이는 화면으로 물러나지 않는다: 조작은 창 메시지와 UIA 패턴이라
//   숨은 데스크톱에서도 되고, 길드장 화면에 창이 뜨거나 포커스를 가져가면 안 된다. 하드웨어로 그리는 WPF는 숨은 데스크톱에서 그림이 비지만
//   UIA 트리와 조작은 된다 (2026-12-08 시험).
// - 앱 하나마다 러너 자식 프로세스(uia-runner.ts) 하나가 UIA 도우미(uia-helper.ts)로 앱 창에 붙는다. 러너는 검증자가 쓴 코드를 돌린다.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, killTree } from '../proc.js';
import { LineDecoder } from '../text.js';
import { type AppExit, type AppProcess, jobLauncher, spawnAppCommand } from '../win-job.js';
import { E2eRunnerError } from './driver.js';
import { ATTACH_FAILED, type DesktopAppHandle, type DesktopRunnerInput, type DesktopSnapshotOutput, RESULT_MARKER, type RunnerTestResult } from './protocol.js';
import { uiaHelper } from './uia-helper.js';

export type { DesktopSnapshotOutput } from './protocol.js';

/**
 * 데스크톱 앱 E2E를 할 수 없음. environment는 앱이 아니라 이 컴퓨터(도우미, 숨은 데스크톱)의 문제.
 * appExited는 앱이 창을 띄우기 전에 끝났다(작업 개체 도우미가 끝남). 둘 다 거짓이면 까닭을 모른다(UIA 도우미 고장, 시간 초과 등)
 */
export class DesktopE2eError extends Error {
  override name = 'DesktopE2eError';
  readonly environment: boolean;
  readonly appExited: boolean;
  constructor(message: string, o: { environment?: boolean; appExited?: boolean } = {}) {
    super(message);
    this.environment = o.environment ?? false;
    this.appExited = o.appExited ?? false;
  }
}

/** 띄울 앱 (프로젝트 설정의 desktopApp) */
export interface DesktopE2eApp {
  command: string;
  cwd: string;
  /** 띄울 때마다 부른다: 새 앱 데이터 폴더를 가리키는 환경 변수 (label은 snapshot, 테스트 ID 등) */
  env: (label: string) => Record<string, string>;
  /** 앱 출력 로그를 둘 폴더 (app-<label>.log) */
  logDir: string;
  /** 창이 나타나기를 기다리는 시간 */
  windowTimeoutMs: number;
  /** 띄운 앱을 끈 뒤마다 부른다 (label은 env와 같음): 앱이 작업 폴더에 쓴 것을 치워 다음 테스트와 구현 커밋에 남지 않게 */
  afterStop?: (label: string) => void;
}

export interface DesktopE2eCallOptions {
  signal?: AbortSignal;
}

export interface DesktopE2eDriver {
  /** 앱을 띄워 UIA 트리와 첫 창을 뜬다 (검증자가 선택자를 고를 수 있게). 창이 나타나지 않으면 DesktopE2eError */
  snapshot(app: DesktopE2eApp, o: DesktopE2eCallOptions & { maxChars: number; shotFile: string }): Promise<DesktopSnapshotOutput>;
  /** 테스트마다 앱을 새로 띄워 실행하고, 끝난 직후의 주 창을 찍는다 */
  run(app: DesktopE2eApp, tests: readonly { id: string; code: string }[], o: DesktopE2eCallOptions & { shotsDir: string; testTimeoutMs: number }): Promise<RunnerTestResult[]>;
}

/** 빌드 결과(dist)에서는 uia-runner.js, 소스로 돌릴 때는 uia-runner.ts (Node 22.18+ 타입 제거) */
function defaultRunner(): string {
  const js = fileURLToPath(new URL('./uia-runner.js', import.meta.url));
  return existsSync(js) ? js : fileURLToPath(new URL('./uia-runner.ts', import.meta.url));
}

function abortError(): Error {
  const e = new Error('데스크톱 앱 E2E 취소');
  e.name = 'AbortError';
  return e;
}

const TAIL = 1_500;

/** 띄운 앱 하나: 출력은 로그 파일과 끝부분(tail)에 */
interface Launched {
  proc: AppProcess;
  tail(): string;
  /** 지금까지 끝났으면 그 결과 */
  exit(): AppExit | undefined;
  stop(): Promise<void>;
}

export class UiaE2e implements DesktopE2eDriver {
  constructor(private readonly runnerPath: string = defaultRunner()) {}

  async snapshot(app: DesktopE2eApp, o: DesktopE2eCallOptions & { maxChars: number; shotFile: string }): Promise<DesktopSnapshotOutput> {
    const helper = await this.#helper();
    const a = await this.#launch(app, 'snapshot', o.signal);
    try {
      const out = await this.#call<DesktopSnapshotOutput | { attachError: string }>(
        { mode: 'snapshot', helper, app: handle(a), windowTimeoutMs: app.windowTimeoutMs, maxChars: o.maxChars, shotFile: o.shotFile },
        a,
        app.windowTimeoutMs + 60_000,
        o.signal,
      );
      if ('attachError' in out) {
        // 앱이 끝났는지는 작업 개체 도우미가 끝났는지로 안다. 러너가 먼저 알아챌 수 있어 잠깐 기다린다
        const x = a.exit() ?? (await Promise.race([a.proc.exited, new Promise<undefined>((r) => setTimeout(() => r(undefined), 1_000))]));
        throw new DesktopE2eError(withTail(`${out.attachError}${exitNote(x)}`, a.tail()), { appExited: x !== undefined && !x.error });
      }
      return out;
    } finally {
      await a.stop();
      app.afterStop?.('snapshot');
    }
  }

  async run(app: DesktopE2eApp, tests: readonly { id: string; code: string }[], o: DesktopE2eCallOptions & { shotsDir: string; testTimeoutMs: number }): Promise<RunnerTestResult[]> {
    const helper = await this.#helper();
    const results: RunnerTestResult[] = [];
    for (const t of tests) {
      const a = await this.#launch(app, t.id, o.signal);
      try {
        const r = await this.#call<RunnerTestResult>(
          { mode: 'run', helper, app: handle(a), windowTimeoutMs: app.windowTimeoutMs, shotsDir: o.shotsDir, testTimeoutMs: o.testTimeoutMs, test: { id: t.id, code: t.code } },
          a,
          app.windowTimeoutMs + o.testTimeoutMs + 30_000,
          o.signal,
        );
        const x = a.exit();
        // 앱이 창을 띄우지 못했거나 테스트 중에 끝났으면 감정사가 까닭을 볼 수 있게 종료 코드와 출력 끝부분을 붙인다
        if (r.error?.startsWith(ATTACH_FAILED)) r.error = withTail(`${r.error}${exitNote(x)}`, a.tail());
        else if (x && !r.pass) r.error = withTail(`${r.error ?? ''}\n(앱이 테스트 중에 끝났습니다${exitNote(x)})`, a.tail());
        else if (x) r.logs.push(`[앱이 테스트 중에 끝났습니다${exitNote(x)}]`);
        results.push(r);
      } finally {
        await a.stop();
        app.afterStop?.(t.id);
      }
    }
    return results;
  }

  async #helper(): Promise<string> {
    const h = await uiaHelper();
    if (!h.exe) throw new DesktopE2eError(`Headquarters가 앱을 조작할 UI Automation 도우미를 준비하지 못했습니다 (앱과 무관한 이 컴퓨터의 문제): ${h.problem ?? ''}`.trim(), { environment: true });
    return h.exe;
  }

  async #launch(app: DesktopE2eApp, label: string, signal: AbortSignal | undefined): Promise<Launched> {
    if (signal?.aborted) throw abortError();
    if (process.platform !== 'win32') throw new DesktopE2eError('데스크톱 앱 조작(UI Automation)은 Windows에서만 됩니다', { environment: true });
    const launcher = await jobLauncher();
    // 숨은 데스크톱에서만 띄운다. 도우미가 없으면 띄우지 않는다
    if (!launcher.exe) throw new DesktopE2eError(`Headquarters가 앱을 띄우지 않았습니다 (앱과 무관한 이 컴퓨터의 문제): 숨은 화면에서만 띄우는데, 작업 개체 도우미를 준비하지 못했습니다. ${launcher.problem ?? ''}`.trim(), { environment: true });
    mkdirSync(app.logDir, { recursive: true });
    const log = createWriteStream(path.join(app.logDir, `app-${label.replace(/[^\w.-]+/g, '_')}.log`));
    log.write(`$ ${app.command}\n`);
    let tail = '';
    const write = (text: string) => {
      if (!text) return;
      log.write(text);
      tail = (tail + text).slice(-TAIL * 2);
    };
    const out = new LineDecoder();
    const err = new LineDecoder();
    let proc: AppProcess;
    try {
      proc = spawnAppCommand(app.command, { cwd: app.cwd, env: app.env(label), launcher: launcher.exe, hidden: 'only' });
    } catch (e) {
      log.end();
      throw new DesktopE2eError(`Headquarters가 앱을 띄우지 못했습니다 (앱과 무관한 이 컴퓨터의 문제): ${(e as Error).message}`, { environment: true });
    }
    proc.child.stdout?.on('data', (d: Buffer) => write(out.push(d)));
    proc.child.stderr?.on('data', (d: Buffer) => write(err.push(d)));
    let exited: AppExit | undefined;
    void proc.exited.then((x) => (exited = x));
    if (proc.pid === undefined) {
      const x = await proc.exited;
      await new Promise<void>((r) => log.end(`[띄우지 못함: ${x.error ?? `종료 코드 ${x.code}`}]\n`, () => r()));
      throw new DesktopE2eError(existsSync(app.cwd) ? `Headquarters가 앱 명령을 띄우지 못했습니다 (앱과 무관한 이 컴퓨터의 문제)${x.error ? `: ${x.error}` : ''}` : `작업 폴더가 없습니다: ${app.cwd}`, { environment: true });
    }
    return {
      proc,
      tail: () => tail.trim().slice(-TAIL),
      exit: () => exited,
      stop: async () => {
        // 작업 개체면 안의 프로세스가 모두 끝날 때까지 기다린다 (작업 폴더를 붙잡지 않게)
        if (!exited) await proc.stop();
        write(out.end());
        write(err.end());
        await new Promise<void>((r) => log.end(`\n[앱 종료${exited ? exitNote(exited) : ''}]\n`, () => r()));
      },
    };
  }

  /** 러너 하나를 돌린다. 작업 개체 도우미가 앱을 띄우지 못하면(숨은 데스크톱을 못 만듦 등) 창을 기다리지 않고 이 컴퓨터의 문제로 끝낸다 */
  #call<T>(input: DesktopRunnerInput, a: Launched, timeoutMs: number, signal: AbortSignal | undefined): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError());
    // 엔진은 시스템 Node에서 돈다. Electron 안에서 불려도 러너가 Node로 뜨게 ELECTRON_RUN_AS_NODE를 붙여 둔다
    const child = spawn(process.execPath, [this.runnerPath], {
      env: cleanEnv(process.env, { ELECTRON_RUN_AS_NODE: '1' }),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-4_000)));
    let why: 'timeout' | 'abort' | 'setup' | undefined;
    let setupError = '';
    const kill = (w: typeof why) => {
      why ??= w;
      if (child.pid !== undefined) void killTree(child.pid);
    };
    const timer = setTimeout(() => kill('timeout'), timeoutMs);
    const onAbort = () => kill('abort');
    signal?.addEventListener('abort', onAbort, { once: true });
    void a.proc.exited.then((x) => {
      if (x.error) {
        setupError = x.error;
        kill('setup');
      }
    });
    child.stdin.end(JSON.stringify(input));
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        fn();
      };
      child.on('error', (e) => finish(() => reject(new E2eRunnerError(`데스크톱 E2E 러너를 띄우지 못했습니다: ${e.message}`))));
      child.on('close', (code) =>
        finish(() => {
          if (why === 'abort') return reject(abortError());
          if (why === 'setup') return reject(new DesktopE2eError(`Headquarters가 앱을 띄우지 못했습니다 (앱과 무관한 이 컴퓨터의 문제): ${setupError}`, { environment: true }));
          if (why === 'timeout') return reject(new E2eRunnerError(`데스크톱 E2E 러너가 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않았습니다`));
          const line = out.split('\n').findLast((l) => l.startsWith(RESULT_MARKER));
          if (code !== 0 || !line) return reject(new E2eRunnerError(`데스크톱 E2E 러너 실패 (종료 코드 ${code}): ${err.trim().slice(-1_500) || out.trim().slice(-500)}`));
          try {
            resolve(JSON.parse(line.slice(RESULT_MARKER.length)) as T);
          } catch (e) {
            reject(new E2eRunnerError(`데스크톱 E2E 러너 결과를 읽지 못했습니다: ${(e as Error).message}`));
          }
        }),
      );
    });
  }
}

/** 러너에 넘길 앱: 숨은 데스크톱에서만 띄우므로 작업 개체와 도우미 프로세스가 있다 */
function handle(a: Launched): DesktopAppHandle {
  return { job: a.proc.job ?? '', desktop: a.proc.desktop, launcherPid: a.proc.pid ?? 0 };
}

function exitNote(x: AppExit | undefined): string {
  if (!x) return '';
  return x.error ? ` (띄우지 못함: ${x.error})` : x.code === null ? '' : ` (종료 코드 ${x.code})`;
}

function withTail(m: string, tail: string): string {
  return tail ? `${m}\n--- 앱 출력 끝부분 ---\n${tail}` : m;
}
