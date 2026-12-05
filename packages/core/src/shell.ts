// 정해진 검사와 설치 명령 실행 (설계 7.1절).
// Windows에서는 PowerShell 실행 정책(npm.ps1 차단)을 피하려고 cmd.exe로 실행한다 (M1에서 확인).
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DescendantWatch } from './orphans.js';
import { cleanEnv, killTree } from './proc.js';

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

export function runShellCommand(o: { command: string; cwd: string; logFile: string; timeoutMs: number; signal?: AbortSignal; env?: Record<string, string> }): Promise<ShellResult> {
  mkdirSync(path.dirname(o.logFile), { recursive: true });
  const t0 = Date.now();
  const log = createWriteStream(o.logFile);
  log.write(`$ ${o.command}\n`);
  const isWin = process.platform === 'win32';
  // shell:true와 같은 방식: cmd.exe /d /s /c "<명령>"
  const child = isWin
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${o.command}"`], { cwd: o.cwd, env: o.env ?? cleanEnv(process.env, { CI: '1' }), windowsHide: true, windowsVerbatimArguments: true })
    : spawn('/bin/sh', ['-c', o.command], { cwd: o.cwd, env: o.env ?? cleanEnv(process.env, { CI: '1' }) });
  // 검사·설치 명령이 남긴 프로세스(테스트 서버 등)가 worktree를 붙잡지 않게 끝난 뒤 정리한다
  const watch = child.pid !== undefined ? new DescendantWatch(child.pid, t0) : undefined;
  let tail = '';
  let timedOut = false;
  let cancelled = false;
  const onData = (d: Buffer) => {
    log.write(d);
    tail = (tail + d.toString('utf8')).slice(-TAIL);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.stdin.end();
  const kill = () => (child.pid !== undefined ? killTree(child.pid) : Promise.resolve());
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
      void (watch ? watch.reap() : Promise.resolve([])).then((list) => {
        const reaped = list.map((p) => `${p.name} ${p.pid}`);
        const note = reaped.length ? `\n[끝난 뒤 남은 하위 프로세스 ${reaped.length}개를 종료함: ${reaped.join(', ')}]` : '';
        log.end(`\n[종료 코드 ${exitCode}${timedOut ? ', 시간 초과' : ''}${cancelled ? ', 취소' : ''}]${note}\n`, () =>
          resolve({ exitCode, timedOut, cancelled, durationMs: Date.now() - t0, tail, logFile: o.logFile, ...(spawnError ? { spawnError } : {}), ...(reaped.length ? { reaped } : {}) }),
        );
      });
    };
    child.on('error', (e) => finish(null, e.message));
    child.on('close', (code) => finish(code));
  });
}
