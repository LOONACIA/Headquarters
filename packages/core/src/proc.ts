// 에이전트 CLI를 자식 프로세스로 실행하는 공용 도구 (설계 4.3절).
// - 프롬프트는 stdin으로 넘긴다.
// - stdout은 줄 단위로 넘기고 원본을 파일에 그대로 저장한다. 한글이 청크 경계에서 잘려도 깨지지 않게 utf8 디코더를 쓴다.
// - 시간 제한과 취소는 프로세스 트리 전체를 종료한다 (Codex는 손자 프로세스까지 띄움, S8).
import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import path from 'node:path';
import { DescendantWatch, describeProcess } from './orphans.js';

/** 구독 로그인을 강제하려고 자식 환경에서 지우는 API 키 (설계 4.3절). */
export const SCRUBBED_ENV_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY'] as const;
/** Orca 터미널에서 이어지는 변수. 남아 있으면 사용자 설정의 Orca hook이 실행을 Orca로 보고한다. */
export const SCRUBBED_ENV_PREFIXES = ['ORCA_'] as const;

/**
 * 자식 프로세스용 환경 변수. API 키와 `ORCA_*`를 지우고 overrides를 덮어쓴다.
 * Windows 환경 변수는 대소문자를 가리지 않으므로 키 비교도 대소문자를 무시한다.
 */
export function cleanEnv(base: NodeJS.ProcessEnv = process.env, overrides: Record<string, string> = {}): Record<string, string> {
  const drop = new Set<string>(SCRUBBED_ENV_KEYS);
  const replaced = new Set(Object.keys(overrides).map((k) => k.toUpperCase()));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (drop.has(upper) || replaced.has(upper) || SCRUBBED_ENV_PREFIXES.some((p) => upper.startsWith(p))) continue;
    env[key] = value;
  }
  return { ...env, ...overrides };
}

/**
 * 거래처 데스크톱 앱(감정의 앱 창 찍기, 직접 써 보기)용 환경 변수: cleanEnv에 더해 앱 데이터 폴더를 이 실행 전용 폴더(appData)로 바꾼다.
 * - APPDATA·LOCALAPPDATA: appData의 Roaming·Local. 이 환경 변수를 직접 읽는 앱만 따른다 (.NET·Electron·Win32는 실제 폴더를 쓴다)
 * - HQ_HOME: appData의 hq-home. 거래처가 Headquarters 자신일 때를 위한 것이다. Electron은 APPDATA를 따르지 않아, 이것이 없으면
 *   거래처 앱이 길드장 앱의 데이터와 단일 실행 잠금을 쓴다 (잠금에 막히면 길드장 앱 창을 앞으로 가져온다)
 * - 다른 HQ_*는 넘기지 않는다: HQ_HIDDEN을 물려받으면 찍을 창을 숨긴다
 */
export function appEnv(appData: string, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const overrides = { APPDATA: path.join(appData, 'Roaming'), LOCALAPPDATA: path.join(appData, 'Local'), HQ_HOME: path.join(appData, 'hq-home') };
  const env = cleanEnv(base, overrides);
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('HQ_') && key !== 'HQ_HOME') delete env[key];
  return env;
}

/** appEnv와 같고, 가리키는 앱 데이터 폴더(Roaming, Local)를 빈 폴더로 만들어 둔다 */
export function freshAppEnv(appData: string, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  mkdirSync(path.join(appData, 'Roaming'), { recursive: true });
  mkdirSync(path.join(appData, 'Local'), { recursive: true });
  return appEnv(appData, base);
}

/** 실행 파일과 앞에 붙는 인자. 예: Codex는 `{ command: node, args: [codex.js] }`. */
export interface Launch {
  command: string;
  args: readonly string[];
}

export interface SpawnLinesOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  /** 지정하지 않으면 `cleanEnv()` */
  env?: Record<string, string>;
  stdin?: string;
  /** stdout 원본 저장 파일 */
  stdoutFile?: string;
  /** stderr 원본 저장 파일 */
  stderrFile?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 비어 있지 않은 stdout 줄마다 호출된다 (앞뒤 공백 제거). 예외는 `lineErrors`에 모은다. */
  onLine?: (line: string) => void;
  /** 끝난 뒤 남은 자손 프로세스를 종료한다 (Windows. 에이전트 CLI용, orphans.ts) */
  reapOrphans?: boolean;
}

export interface ProcExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
  /** stderr 마지막 16KB */
  stderrTail: string;
  /** onLine 예외, 파이프 정리 같은 내부 경고 */
  warnings: string[];
  /** 끝난 뒤 남아 있어 종료한 자손 프로세스 (describeProcess: 이름 pid (부모, 시작 시각)) */
  reaped?: string[];
}

export interface LineProcess {
  readonly pid: number | undefined;
  readonly exit: Promise<ProcExit>;
  /** 트리 전체를 종료하고 exit가 끝날 때까지 기다린다. 여러 번 불러도 된다. */
  cancel(): Promise<ProcExit>;
}

const STDERR_TAIL = 16_384;
/** 자식이 끝났는데 손자가 파이프를 붙잡고 있을 때 기다리는 시간 */
export const PIPE_GRACE_MS = 5_000;

export function spawnLines(o: SpawnLinesOptions): LineProcess {
  const t0 = Date.now();
  for (const f of [o.stdoutFile, o.stderrFile]) if (f) mkdirSync(path.dirname(f), { recursive: true });

  const child = spawn(o.command, [...o.args], {
    cwd: o.cwd,
    env: o.env ?? cleanEnv(),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const out = o.stdoutFile ? createWriteStream(o.stdoutFile) : undefined;
  const err = o.stderrFile ? createWriteStream(o.stderrFile) : undefined;
  const watch = o.reapOrphans && child.pid !== undefined ? new DescendantWatch(child.pid, t0) : undefined;

  let buf = '';
  let stderrTail = '';
  let timedOut = false;
  let cancelled = false;
  let spawnError: string | undefined;
  const warnings: string[] = [];

  const emit = (raw: string) => {
    const line = raw.trim();
    if (!line || !o.onLine) return;
    try {
      o.onLine(line);
    } catch (e) {
      warnings.push(`줄 처리 오류: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d: string) => {
    out?.write(d);
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      emit(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => {
    err?.write(d);
    stderrTail = (stderrTail + d).slice(-STDERR_TAIL);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(o.stdin ?? '');

  let killing: Promise<void> | undefined;
  const kill = () => (killing ??= killChildTree(child));
  const timer = o.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        void kill();
      }, o.timeoutMs)
    : undefined;
  const onAbort = () => {
    cancelled = true;
    void kill();
  };
  if (o.signal) {
    if (o.signal.aborted) onAbort();
    else o.signal.addEventListener('abort', onAbort, { once: true });
  }

  const exit = new Promise<ProcExit>((resolve) => {
    let settled = false;
    let graceTimer: NodeJS.Timeout | undefined;
    const finish = async (code: number | null, sig: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      o.signal?.removeEventListener('abort', onAbort);
      if (buf.trim()) emit(buf);
      buf = '';
      await Promise.all([closeStream(out), closeStream(err)]);
      const reaped = watch ? (await watch.reap()).map(describeProcess) : [];
      if (reaped.length) warnings.push(`끝난 뒤 남은 하위 프로세스 ${reaped.length}개를 종료했습니다: ${reaped.join(', ')}`);
      resolve({ code, signal: sig, durationMs: Date.now() - t0, timedOut, cancelled, spawnError, stderrTail, warnings, ...(reaped.length ? { reaped } : {}) });
    };
    child.on('error', (e) => {
      spawnError = e.message;
      void finish(null, null);
    });
    // 'close'는 stdio가 모두 닫혀야 온다. 손자 프로세스가 파이프를 물려받아 붙잡고 있으면 오지 않으므로 잠시 뒤 파이프를 끊는다.
    child.on('exit', () => {
      // 끝났으면 시간 초과가 아니다 (파이프를 기다리는 동안 시간이 다 되어도)
      clearTimeout(timer);
      watch?.rootExited();
      graceTimer = setTimeout(() => {
        warnings.push('프로세스가 끝난 뒤에도 출력 파이프가 열려 있어 닫았습니다 (남은 손자 프로세스가 있을 수 있음)');
        child.stdout.destroy();
        child.stderr.destroy();
      }, PIPE_GRACE_MS);
    });
    child.on('close', (code, sig) => void finish(code, sig));
  });

  return {
    pid: child.pid,
    exit,
    cancel: async () => {
      cancelled = true;
      await kill();
      return exit;
    },
  };
}

function closeStream(s: WriteStream | undefined): Promise<void> {
  return s ? new Promise((resolve) => s.end(() => resolve())) : Promise.resolve();
}

/**
 * 띄운 자식의 프로세스 트리를 강제 종료한다. 자식이 이미 끝났으면('exit') 아무것도 하지 않는다:
 * 그 뒤에는 libuv가 핸들을 놓아 그 PID를 남의 프로세스가 받았을 수 있다 (orphans.ts의 2026-12-11 사고). 남은 자손은 DescendantWatch가 정리한다
 */
export function killChildTree(child: ChildProcess): Promise<void> {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null ? killTree(child.pid) : Promise.resolve();
}

/** 프로세스 트리 전체를 강제 종료한다. Windows는 `taskkill /T /F`. pid가 아직 그 프로세스의 것인지는 부르는 쪽이 안다 (띄운 자식이면 killChildTree) */
export function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      k.on('error', () => resolve());
      k.on('close', () => resolve());
    } else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // 이미 끝남
      }
      resolve();
    }
  });
}
