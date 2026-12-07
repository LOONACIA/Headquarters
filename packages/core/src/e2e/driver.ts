// 엔진이 E2E를 부르는 창구. 기본 구현은 러너 자식 프로세스(runner.ts)와 설치된 Chrome을 쓴다.
// 테스트에서는 FakeE2e(core/testing)로 바꿔 끼운다.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cleanEnv, killTree } from '../proc.js';
import { RESULT_MARKER, type RunnerInput, type RunnerTestResult, type SnapshotOutput } from './protocol.js';

export type { RunnerTestResult, SnapshotOutput } from './protocol.js';

/** 러너를 띄우지 못했거나 결과를 내지 못함 (인프라 오류) */
export class E2eRunnerError extends Error {
  override name = 'E2eRunnerError';
}

export interface E2eCallOptions {
  /** 러너 프로세스 전체 시간 제한 */
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface E2eDriver {
  /** 첫 화면을 열어 DOM 구조를 뜬다 (검증자가 선택자를 고를 수 있게) */
  snapshot(url: string, o: E2eCallOptions & { maxChars: number }): Promise<SnapshotOutput>;
  /** 테스트마다 새 브라우저 컨텍스트에서 실행하고 스크린샷을 남긴다 */
  run(url: string, tests: readonly { id: string; code: string }[], o: E2eCallOptions & { shotsDir: string; testTimeoutMs: number }): Promise<RunnerTestResult[]>;
}

/** 빌드 결과(dist)에서는 runner.js, 소스로 돌리는 테스트에서는 runner.ts (Node 22.18+ 타입 제거) */
function defaultRunner(): string {
  const js = fileURLToPath(new URL('./runner.js', import.meta.url));
  return existsSync(js) ? js : fileURLToPath(new URL('./runner.ts', import.meta.url));
}

function abortError(): Error {
  const e = new Error('E2E 러너 취소');
  e.name = 'AbortError';
  return e;
}

export class ChromeE2e implements E2eDriver {
  constructor(private readonly runnerPath: string = defaultRunner()) {}

  snapshot(url: string, o: E2eCallOptions & { maxChars: number }): Promise<SnapshotOutput> {
    return this.#call<SnapshotOutput>({ mode: 'snapshot', url, maxChars: o.maxChars }, o);
  }

  run(url: string, tests: readonly { id: string; code: string }[], o: E2eCallOptions & { shotsDir: string; testTimeoutMs: number }): Promise<RunnerTestResult[]> {
    return this.#call<RunnerTestResult[]>({ mode: 'run', url, shotsDir: o.shotsDir, testTimeoutMs: o.testTimeoutMs, tests: [...tests] }, o);
  }

  #call<T>(input: RunnerInput, o: E2eCallOptions): Promise<T> {
    if (o.signal?.aborted) return Promise.reject(abortError());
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
    let timedOut = false;
    let cancelled = false;
    const kill = () => (child.pid !== undefined ? killTree(child.pid) : Promise.resolve());
    const timer = setTimeout(() => {
      timedOut = true;
      void kill();
    }, o.timeoutMs);
    const onAbort = () => {
      cancelled = true;
      void kill();
    };
    o.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin.end(JSON.stringify(input));
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        o.signal?.removeEventListener('abort', onAbort);
        fn();
      };
      child.on('error', (e) => finish(() => reject(new E2eRunnerError(`E2E 러너를 띄우지 못했습니다: ${e.message}`))));
      child.on('close', (code) =>
        finish(() => {
          if (cancelled) return reject(abortError());
          if (timedOut) return reject(new E2eRunnerError(`E2E 러너가 ${Math.round(o.timeoutMs / 1000)}초 안에 끝나지 않았습니다`));
          const line = out.split('\n').findLast((l) => l.startsWith(RESULT_MARKER));
          if (code !== 0 || !line) {
            const hint = /executable doesn't exist|Chromium distribution 'chrome' is not found|browserType\.launch/i.test(err) ? ' (Chrome이 설치되어 있는지 확인하세요. hq doctor)' : '';
            return reject(new E2eRunnerError(`E2E 러너 실패 (종료 코드 ${code})${hint}: ${err.trim().slice(-1_500) || out.trim().slice(-500)}`));
          }
          try {
            resolve(JSON.parse(line.slice(RESULT_MARKER.length)) as T);
          } catch (e) {
            reject(new E2eRunnerError(`E2E 러너 결과를 읽지 못했습니다: ${(e as Error).message}`));
          }
        }),
      );
    });
  }
}
