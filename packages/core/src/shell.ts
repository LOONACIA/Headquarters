// 정해진 검사와 설치 명령 실행 (설계 7.1절).
// Windows에서는 PowerShell 실행 정책(npm.ps1 차단)을 피하려고 cmd.exe로 실행한다 (M1에서 확인).
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DescendantWatch, describeProcess } from './orphans.js';
import { cleanEnv, killTree } from './proc.js';
import { LineDecoder } from './text.js';

export interface ShellResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  durationMs: number;
  /** 출력 마지막 8KB (stdout과 stderr를 섞은 것) */
  tail: string;
  logFile: string;
  spawnError?: string;
  /** 끝난 뒤 남아 있어 종료한 자손 프로세스 (예: 테스트가 띄우고 끄지 않은 서버) */
  reaped?: string[];
}

const TAIL = 8_192;

/**
 * 검사·설치 명령의 기본 환경. Python은 파이프로 내보낼 때 시스템 코드 페이지를 써서
 * 터미널에서는 되는 글자(이모지 등)를 출력하다 UnicodeEncodeError로 멈출 수 있어 UTF-8로 맞춘다.
 */
export function shellEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return cleanEnv(base, { CI: '1', ...(base.PYTHONIOENCODING ? {} : { PYTHONIOENCODING: 'utf-8' }) });
}

export function runShellCommand(o: { command: string; cwd: string; logFile: string; timeoutMs: number; signal?: AbortSignal; env?: Record<string, string> }): Promise<ShellResult> {
  mkdirSync(path.dirname(o.logFile), { recursive: true });
  const t0 = Date.now();
  const log = createWriteStream(o.logFile);
  log.write(`$ ${o.command}\n`);
  const isWin = process.platform === 'win32';
  // shell:true와 같은 방식: cmd.exe /d /s /c "<명령>"
  const child = isWin
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${o.command}"`], { cwd: o.cwd, env: o.env ?? shellEnv(), windowsHide: true, windowsVerbatimArguments: true })
    : spawn('/bin/sh', ['-c', o.command], { cwd: o.cwd, env: o.env ?? shellEnv() });
  // 검사·설치 명령이 남긴 프로세스(테스트 서버 등)가 worktree를 붙잡지 않게 끝난 뒤 정리한다
  const watch = child.pid !== undefined ? new DescendantWatch(child.pid, t0) : undefined;
  let tail = '';
  let timedOut = false;
  let cancelled = false;
  // 로그는 UTF-8로 남긴다. 시스템 코드 페이지로 나온 줄(Python, Java, MSVC 등)은 바꿔서 적는다
  const write = (text: string) => {
    if (!text) return;
    log.write(text);
    tail = (tail + text).slice(-TAIL);
  };
  const out = new LineDecoder();
  const err = new LineDecoder();
  child.stdout.on('data', (d: Buffer) => write(out.push(d)));
  child.stderr.on('data', (d: Buffer) => write(err.push(d)));
  child.stdin.end();
  // 자식이 끝난 뒤('exit')에는 그 PID를 남이 받았을 수 있어 끄지 않는다. 남은 자손은 끝날 때 watch가 정리한다
  const kill = () => (child.pid !== undefined && child.exitCode === null && child.signalCode === null ? killTree(child.pid) : Promise.resolve());
  const timer = setTimeout(() => {
    timedOut = true;
    void kill();
  }, o.timeoutMs);
  const onAbort = () => {
    cancelled = true;
    void kill();
  };
  if (o.signal?.aborted) onAbort();
  else o.signal?.addEventListener('abort', onAbort, { once: true });

  return new Promise((resolve) => {
    let done = false;
    const finish = (exitCode: number | null, spawnError?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      write(out.end());
      write(err.end());
      void (watch ? watch.reap() : Promise.resolve([])).then((list) => {
        const reaped = list.map(describeProcess);
        const note = reaped.length ? `\n[끝난 뒤 남은 하위 프로세스 ${reaped.length}개를 종료함: ${reaped.join(', ')}]` : '';
        log.end(`\n[종료 코드 ${exitCode}${timedOut ? ', 시간 초과' : ''}${cancelled ? ', 취소' : ''}]${note}\n`, () =>
          resolve({ exitCode, timedOut, cancelled, durationMs: Date.now() - t0, tail, logFile: o.logFile, ...(spawnError ? { spawnError } : {}), ...(reaped.length ? { reaped } : {}) }),
        );
      });
    };
    child.on('error', (e) => finish(null, e.message));
    child.on('exit', () => watch?.rootExited());
    child.on('close', (code) => finish(code));
  });
}
