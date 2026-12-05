// E2E용 개발 서버 수명 관리 (설계 7.2절, ②계획 M4).
// - 검증 회차마다 worktree에서 띄우고, 테스트가 끝나면 프로세스 트리째 끈다.
// - 띄우기 전에 포트가 비어 있는지 확인한다. 다른 프로그램(예: 사용자가 원래 체크아웃에서 띄운 서버)이
//   이미 응답하면 엉뚱한 코드를 검증하게 되므로 인프라 오류로 처리한다.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { cleanEnv, killTree } from '../proc.js';

export class DevServerError extends Error {
  override name = 'DevServerError';
}

export interface DevServerHandle {
  url: string;
  pid: number | undefined;
  logFile: string;
  /** 준비될 때까지 걸린 시간 */
  readyMs: number;
  /** 첫 응답의 HTTP 상태 */
  status: number;
  stop(): Promise<void>;
}

export interface StartDevServerOptions {
  command: string;
  url: string;
  cwd: string;
  logFile: string;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
}

const TAIL = 4_000;
const POLL_MS = 300;

function hostPort(url: string): { hosts: string[]; port: number } {
  const u = new URL(url);
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // localhost는 IPv4와 IPv6 어느 쪽으로든 열릴 수 있다
  const hosts = host === 'localhost' ? ['127.0.0.1', '::1'] : [host];
  return { hosts, port };
}

function canConnect(host: string, port: number, timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok: boolean) => {
      s.removeAllListeners();
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/** 주소의 포트에 누가 이미 듣고 있는지 */
export async function portInUse(url: string): Promise<boolean> {
  const { hosts, port } = hostPort(url);
  for (const h of hosts) if (await canConnect(h, port)) return true;
  return false;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startDevServer(o: StartDevServerOptions): Promise<DevServerHandle> {
  if (await portInUse(o.url)) {
    throw new DevServerError(`다른 프로그램이 이미 ${new URL(o.url).host}를 쓰고 있어 개발 서버를 띄우지 않았습니다. 그 프로그램을 끄거나 프로젝트 설정의 개발 서버 주소(포트)를 바꾸세요.`);
  }
  mkdirSync(path.dirname(o.logFile), { recursive: true });
  const log = createWriteStream(o.logFile);
  log.write(`$ ${o.command}\n`);
  const t0 = Date.now();
  const env = o.env ?? cleanEnv(process.env, { BROWSER: 'none' });
  const child =
    process.platform === 'win32'
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${o.command}"`], { cwd: o.cwd, env, windowsHide: true, windowsVerbatimArguments: true })
      : spawn('/bin/sh', ['-c', o.command], { cwd: o.cwd, env, detached: true });
  let tail = '';
  const onData = (d: Buffer) => {
    log.write(d);
    tail = (tail + d.toString('utf8')).slice(-TAIL);
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);
  child.stdin?.end();
  let exited: { code: number | null; error?: string } | undefined;
  child.on('error', (e) => (exited = { code: null, error: e.message }));
  child.on('exit', (code) => (exited ??= { code }));

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (!exited && child.pid !== undefined) await killTree(child.pid);
    // 다음 회차가 같은 포트로 띄울 수 있게 포트가 닫힐 때까지 기다린다
    for (let i = 0; i < 50 && (await portInUse(o.url)); i++) await sleep(200);
    await new Promise<void>((r) => log.end(`\n[개발 서버 종료]\n`, () => r()));
  };

  const fail = async (message: string): Promise<never> => {
    await stop();
    throw new DevServerError(`${message}${tail.trim() ? `\n--- 출력 끝부분 ---\n${tail.trim().slice(-1500)}` : ''}`);
  };

  const deadline = t0 + o.timeoutMs;
  for (;;) {
    if (o.signal?.aborted) {
      await stop();
      const e = new Error('개발 서버 준비 중 취소');
      e.name = 'AbortError';
      throw e;
    }
    if (exited) return fail(`개발 서버가 준비되기 전에 끝났습니다 (종료 코드 ${exited.code}${exited.error ? `, ${exited.error}` : ''})`);
    try {
      const res = await fetch(o.url, { signal: AbortSignal.timeout(2_000), redirect: 'manual' });
      await res.body?.cancel();
      log.write(`\n[준비됨: HTTP ${res.status}, ${Date.now() - t0}ms]\n`);
      return { url: o.url, pid: child.pid, logFile: o.logFile, readyMs: Date.now() - t0, status: res.status, stop };
    } catch {
      // 아직 듣지 않음
    }
    if (Date.now() > deadline) return fail(`개발 서버가 ${Math.round(o.timeoutMs / 1000)}초 안에 ${o.url}에서 응답하지 않았습니다`);
    await sleep(POLL_MS);
  }
}
