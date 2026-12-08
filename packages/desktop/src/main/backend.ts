// 서비스 서버 프로세스(시스템 Node) 관리와 JSON 줄 RPC 클라이언트.
// 기본은 자식 프로세스(stdio)로 띄우고 앱을 끝내면 함께 끝낸다.
// HQ_ENGINE_DETACHED=1이면(시제품, docs/engine-detach.md) 앱과 따로 사는 엔진에 named pipe로 붙고, 없으면 띄운다. 앱을 끝내면 연결만 닫는다.
// 숨김 실행(HQ_HIDDEN, 점검)은 떼지 않는다(설계안 3.9절). 떼기를 시험하는 점검만 HQ_ENGINE_DETACHED=force.
// 값이 없어도 이미 따로 도는 엔진이 있으면 거기에 붙는다 (같은 DB를 두 엔진이 나눠 맡지 않게).
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { type EngineInfo, engineRoot, readEngineInfo } from '@hq/service/engine-pipe';
import type { MethodName, Params, Push, Result, WireOut } from '@hq/service/protocol';

export interface BackendOptions {
  /** 시스템 node 실행 파일 (기본: PATH의 node) */
  node?: string;
  env?: NodeJS.ProcessEnv;
  onPush: (p: Push) => void;
  onExit: (code: number | null) => void;
  onStderr?: (line: string) => void;
}

/** 떼어 돈 엔진이 파이프를 열 때까지 기다리는 시간 */
const ATTACH_TIMEOUT_MS = 15_000;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** engine.json의 엔진이 살아 있고 파이프에 붙으면 그 연결 */
async function findEngine(root: string): Promise<{ info: EngineInfo; socket: net.Socket } | null> {
  const info = readEngineInfo(root);
  if (!info || !alive(info.pid)) return null;
  const socket = await connect(info.pipe);
  return socket ? { info, socket } : null;
}

function connect(pipe: string): Promise<net.Socket | null> {
  return new Promise((resolve) => {
    const s = net.connect(pipe);
    s.once('connect', () => resolve(s));
    s.once('error', () => resolve(null));
  });
}

export class Backend {
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #next = 1;
  readonly ready: Promise<void>;
  #exited = false;
  /** 한 줄을 엔진에 보낸다 (붙기 전에는 붙을 때까지 쌓음) */
  #send: (line: string) => void;
  #queued: string[] = [];
  /** 끝내기: 자식이면 app.shutdown 뒤 끝날 때까지, 떼어 돈 엔진이면 연결만 닫음 */
  #close: (timeoutMs: number) => Promise<void> = async () => {};
  #detached = false;
  readonly #o: BackendOptions;
  #markReady: () => void = () => {};
  #markFailed: (e: Error) => void = () => {};

  constructor(o: BackendOptions) {
    this.#o = o;
    // 서비스 서버 (화면과 무관한 @hq/service). 앱 버전을 알려 준다
    const entry = fileURLToPath(import.meta.resolve('@hq/service/server'));
    const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    const env: NodeJS.ProcessEnv = { ...(o.env ?? process.env), HQ_APP_VERSION: version };
    const node = o.node ?? process.env.HQ_NODE ?? 'node';
    this.ready = new Promise((resolve, reject) => {
      this.#markReady = resolve;
      this.#markFailed = reject;
    });
    this.#send = (line) => this.#queued.push(line);
    const want = env.HQ_ENGINE_DETACHED;
    const detach = want === 'force' || (want === '1' && env.HQ_HIDDEN !== '1');
    void this.#start(node, entry, env, version, detach);
  }

  /** 떼어 돈 엔진에 붙어 있음 (앱을 끝내면 연결만 닫음) */
  get detached(): boolean {
    return this.#detached;
  }

  async #start(node: string, entry: string, env: NodeJS.ProcessEnv, version: string, detach: boolean): Promise<void> {
    const root = engineRoot(env);
    const running = await findEngine(root);
    if (running) return this.#attachTo(running, version);
    if (detach) return this.#spawnDetached(node, entry, env, version, root);
    this.#spawnChild(node, entry, env);
  }

  #spawnChild(node: string, entry: string, env: NodeJS.ProcessEnv): void {
    const proc = spawn(node, [entry], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#wire(proc.stdout);
    createInterface({ input: proc.stderr }).on('line', (line) => this.#o.onStderr?.(line));
    this.#setSender((line) => proc.stdin.write(line));
    proc.on('error', (e) => this.#markFailed(e));
    proc.on('exit', (code) => this.#ended(code));
    this.#close = async (timeoutMs) => {
      const exited = new Promise<void>((r) => proc.once('exit', () => r()));
      proc.stdin.write(`${JSON.stringify({ id: this.#next++, method: 'app.shutdown', params: {} })}\n`);
      const t = setTimeout(() => {
        if (!this.#exited && proc.pid) spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
      }, timeoutMs);
      await exited;
      clearTimeout(t);
    };
  }

  /** 앱과 따로 사는 엔진을 띄우고 파이프가 생길 때까지 기다려 붙는다 */
  async #spawnDetached(node: string, entry: string, env: NodeJS.ProcessEnv, version: string, root: string): Promise<void> {
    // 둘이 동시에 띄워도 파이프 이름이 잠금이라 하나만 남는다 (진 쪽은 종료 코드 3으로 끝남)
    const logs = path.join(root, 'logs');
    mkdirSync(logs, { recursive: true });
    const out = openSync(path.join(logs, 'engine.log'), 'a');
    // 현재 폴더는 앱 데이터 폴더로: 띄운 쪽의 폴더(작업 사본 등)를 엔진이 사는 동안 붙잡지 않게
    const child = spawn(node, [entry], { cwd: root, env: { ...env, HQ_ENGINE_LISTEN: '1' }, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    child.unref();
    this.#o.onStderr?.(`엔진을 따로 띄웠습니다 (pid ${child.pid}, 기록 ${path.join(logs, 'engine.log')})`);
    const deadline = Date.now() + ATTACH_TIMEOUT_MS;
    let found = await findEngine(root);
    while (!found && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      found = await findEngine(root);
    }
    if (!found) {
      this.#markFailed(new Error(`엔진에 붙지 못했습니다 (${ATTACH_TIMEOUT_MS / 1000}초). ${path.join(logs, 'engine.log')}를 보세요`));
      this.#ended(null);
      return;
    }
    this.#attachTo(found, version);
  }

  #attachTo({ info, socket }: { info: EngineInfo; socket: net.Socket }, version: string): void {
    this.#detached = true;
    socket.setEncoding('utf8');
    socket.on('error', (e) => this.#o.onStderr?.(`엔진 연결 오류: ${e.message}`));
    socket.on('close', () => this.#ended(null));
    this.#wire(socket);
    socket.write(`${JSON.stringify({ hello: { token: info.token, version } })}\n`);
    this.#setSender((line) => socket.write(line));
    this.#o.onStderr?.(`엔진(pid ${info.pid})에 붙었습니다`);
    this.#close = async () => {
      if (socket.destroyed) return;
      await new Promise<void>((r) => {
        socket.once('close', () => r());
        socket.end();
      });
    };
  }

  #setSender(send: (line: string) => void): void {
    this.#send = send;
    for (const line of this.#queued.splice(0)) send(line);
  }

  #wire(input: Readable): void {
    createInterface({ input }).on('line', (line) => {
      let m: WireOut;
      try {
        m = JSON.parse(line) as WireOut;
      } catch {
        this.#o.onStderr?.(`(stdout) ${line}`);
        return;
      }
      if ('ready' in m) this.#markReady();
      else if ('push' in m) this.#o.onPush(m.push);
      else {
        const p = this.#pending.get(m.id);
        if (!p) return;
        this.#pending.delete(m.id);
        if ('error' in m) p.reject(new Error(m.error));
        else p.resolve(m.result);
      }
    });
  }

  #ended(code: number | null): void {
    if (this.#exited) return;
    this.#exited = true;
    this.#markFailed(new Error(`백엔드가 끝났습니다 (종료 코드 ${code})`));
    for (const p of this.#pending.values()) p.reject(new Error('백엔드가 끝났습니다'));
    this.#pending.clear();
    this.#o.onExit(code);
  }

  get exited(): boolean {
    return this.#exited;
  }

  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    if (this.#exited) return Promise.reject(new Error('백엔드가 실행 중이 아닙니다'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.#send(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  /** 자식 엔진: 진행 중인 실행을 중단하고 끝낸다 (다음에 열면 이어 감). 시간 안에 안 끝나면 강제 종료. 떼어 돈 엔진: 연결만 닫는다 */
  async shutdown(timeoutMs = 15_000): Promise<void> {
    if (this.#exited) return;
    await this.#close(timeoutMs);
  }
}
