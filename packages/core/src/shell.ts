// 정해진 검사와 설치 명령 실행 (설계 7.1절).
// Windows에서는 PowerShell 실행 정책(npm.ps1 차단)을 피하려고 cmd.exe로 실행한다 (M1에서 확인).
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DescendantWatch, describeProcess } from './orphans.js';
import { cleanEnv, killChildTree, PIPE_GRACE_MS } from './proc.js';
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
  const kill = () => killChildTree(child);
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
    let graceTimer: NodeJS.Timeout | undefined;
    const finish = (exitCode: number | null, spawnError?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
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
    // 'close'는 stdio가 모두 닫혀야 온다. 명령이 남긴 프로세스가 출력 파이프를 물려받아 쥐고 있으면 오지 않고,
    // 명령은 이미 끝나 시간 초과·취소로도 끌 수 없으므로 잠시 뒤 파이프를 끊는다. 남은 프로세스는 finish에서 정리한다
    child.on('exit', () => {
      // 끝났으면 시간 초과가 아니다 (파이프를 기다리는 동안 시간이 다 되어도)
      clearTimeout(timer);
      watch?.rootExited();
      graceTimer = setTimeout(() => {
        write('\n[명령이 끝난 뒤에도 출력 파이프가 열려 있어 닫았습니다 (남은 하위 프로세스가 있을 수 있음)]\n');
        child.stdout.destroy();
        child.stderr.destroy();
      }, PIPE_GRACE_MS);
    });
    child.on('close', (code) => finish(code));
  });
}
