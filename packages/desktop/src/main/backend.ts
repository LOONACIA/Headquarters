// 서비스 서버(엔진) 프로세스(시스템 Node) 관리와 JSON 줄 RPC 클라이언트.
// 길드장의 앱은 앱과 따로 사는 엔진에 named pipe로 붙고, 없으면 띄운다 (docs/engine-detach.md, 설계 결정 59·60·61, wantsDetached).
// 앱을 끝내면 연결만 닫는다. 엔진은 트레이에 남고(트레이의 끄기나 창 닫기 설정 '종료'로 끔, main.ts), 트레이가 없으면 할 일을 마치고 스스로 끝난다.
// 붙은 엔진이 지금 디스크의 빌드와 다르면(stale) 화면이 쉬는 틈에 다시 켜게 한다 (engine-detach.md 3.7·3.8절, main.ts).
// 점검·숨김 실행과 HQ_ENGINE_DETACHED=0은 자식 프로세스(stdio)로 띄우고 앱을 끝내면 함께 끝낸다(engine-detach.md 3.9절).
// 그래도 이미 따로 도는 엔진이 있으면 거기에 붙는다 (같은 DB를 두 엔진이 나눠 맡지 않게).
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { engineBuild, type EngineInfo, engineRoot, readEngineInfo } from '@hq/service/engine-pipe';
import type { EngineMethodName, EngineMethods, MethodName, Params, Push, Result, WireOut } from '@hq/service/protocol';

export interface BackendOptions {
  /** 시스템 node 실행 파일 (기본: PATH의 node) */
  node?: string;
  env?: NodeJS.ProcessEnv;
  onPush: (p: Push) => void;
  onExit: (code: number | null) => void;
  onStderr?: (line: string) => void;
}

/**
 * 엔진을 떼어 띄울지. 값이 없으면 길드장의 앱만 뗀다(설계 결정 61): 점검·숨김 실행(HQ_HIDDEN, HQ_QUIET)과
 * 다른 앱 데이터 폴더(HQ_HOME: 가짜 에이전트 앱, 거래처가 HQ일 때 직접 써 보기)는 자식 엔진이라 끝난 뒤 남는 엔진·트레이가 없다.
 * =0은 늘 자식 엔진(예전 모드), =1은 숨김 실행 말고는 뗌, =force는 숨김 실행도 뗌(떼기 점검).
 */
export function wantsDetached(env: NodeJS.ProcessEnv): boolean {
  const want = env.HQ_ENGINE_DETACHED;
  if (want === 'force') return true;
  if (want === '0' || env.HQ_HIDDEN === '1') return false;
  if (want === '1') return true;
  return env.HQ_QUIET !== '1' && !env.HQ_HOME;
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

/** 기록 파일에서 from 뒤에 쓴 마지막 두 줄 (': …'로, 없으면 빈 글) */
function logTail(file: string, from: number): string {
  try {
    const lines = readFileSync(file).subarray(from).toString('utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.length ? `: ${lines.slice(-2).join(' | ')}` : '';
  } catch {
    return '';
  }
}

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
  /** shutdown을 불렀음: 연결을 닫는 중이라 새 요청을 보내지 않는다 (끝낸 소켓에 쓰면 write after end) */
  #closing = false;
  /** 한 줄을 엔진에 보낸다 (붙기 전에는 붙을 때까지 쌓음) */
  #send: (line: string) => void;
  #queued: string[] = [];
  /** 끝내기: 자식이면 app.shutdown 뒤 끝날 때까지, 떼어 돈 엔진이면 연결만 닫음 */
  #close: (timeoutMs: number) => Promise<void> = async () => {};
  #detached = false;
  /** 붙은 엔진이 옛 빌드·판임 (까닭). 같거나 자식 엔진이면 null */
  #stale: string | null = null;
  readonly #o: BackendOptions;
  #markReady: () => void = () => {};
  #markFailed: (e: Error) => void = () => {};

  constructor(o: BackendOptions) {
    this.#o = o;
    // 서비스 서버 (화면과 무관한 @hq/service). 앱 버전을 알려 준다
    const entry = fileURLToPath(import.meta.resolve('@hq/service/server'));
    const pkgFile = fileURLToPath(new URL('../../package.json', import.meta.url));
    const { version } = JSON.parse(readFileSync(pkgFile, 'utf8')) as { version: string };
    // 판 파일도 알려 준다: 엔진이 다음 엔진을 띄울 때 그 엔진은 디스크의 판을 읽음 (server.ts)
    const env: NodeJS.ProcessEnv = { ...(o.env ?? process.env), HQ_APP_VERSION: version, HQ_APP_VERSION_FILE: pkgFile };
    const node = o.node ?? process.env.HQ_NODE ?? 'node';
    this.ready = new Promise((resolve, reject) => {
      this.#markReady = resolve;
      this.#markFailed = reject;
    });
    this.#send = (line) => this.#queued.push(line);
    void this.#start(node, entry, env, version, wantsDetached(env));
  }

  /** 떼어 돈 엔진에 붙어 있음 (앱을 끝내면 연결만 닫음) */
  get detached(): boolean {
    return this.#detached;
  }

  /** 붙은 떼어 돈 엔진이 지금 디스크의 빌드나 앱 판과 다르면 그 까닭 (화면을 고쳐 다시 켰는데 엔진은 옛 것) */
  get stale(): string | null {
    return this.#stale;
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
    createInterface({ input: proc.stderr }).on('line', (line) => this.#o.onStderr?.(line)).on('error', () => {});
    // 엔진이 먼저 끝나 닫힌 stdin에 쓰면 EPIPE: 듣는 쪽이 없으면 앱이 죽는다 (끝난 것은 exit로 안다)
    proc.stdin.on('error', (e) => this.#o.onStderr?.(`엔진 입력 오류: ${e.message}`));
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
    const logFile = path.join(logs, 'engine.log');
    const out = openSync(logFile, 'a');
    // 이 엔진이 남길 기록의 시작 (붙기 전에 끝나면 그 까닭을 보이려고)
    const from = statSync(logFile).size;
    // 현재 폴더는 앱 데이터 폴더로: 띄운 쪽의 폴더(작업 사본 등)를 엔진이 사는 동안 붙잡지 않게
    const child = spawn(node, [entry], { cwd: root, env: { ...env, HQ_ENGINE_LISTEN: '1' }, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    child.unref();
    // 붙기 전에 끝남: 종료 코드 3은 동시에 띄운 다른 엔진에 져서 끝난 것이라 그 엔진을 계속 찾는다.
    // 그 밖(예: DB가 이 빌드보다 새 판, 설계 결정 63)은 기다리지 않고 기록의 끝 줄을 보인다
    const ended: { code?: number | null } = {};
    child.once('exit', (code) => (ended.code = code));
    const failedEarly = () => ended.code !== undefined && ended.code !== 3;
    this.#o.onStderr?.(`엔진을 따로 띄웠습니다 (pid ${child.pid}, 기록 ${logFile})`);
    const deadline = Date.now() + ATTACH_TIMEOUT_MS;
    let found = await findEngine(root);
    while (!found && !failedEarly() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      found = await findEngine(root);
    }
    if (!found) {
      const why = failedEarly() ? `엔진이 붙기 전에 끝났습니다 (종료 코드 ${ended.code})${logTail(logFile, from)}` : `엔진에 붙지 못했습니다 (${ATTACH_TIMEOUT_MS / 1000}초)`;
      this.#markFailed(new Error(`${why}. ${logFile}를 보세요`));
      this.#ended(null);
      return;
    }
    // 방금 띄운 엔진은 지금 빌드다 (지문이 어긋나도 옛 것으로 보지 않음: 다시 켜기가 되풀이되지 않게)
    this.#attachTo(found, version, true);
  }

  #attachTo({ info, socket }: { info: EngineInfo; socket: net.Socket }, version: string, spawned = false): void {
    this.#detached = true;
    this.#stale = spawned ? null : staleReason(info, version);
    socket.setEncoding('utf8');
    socket.on('error', (e) => this.#o.onStderr?.(`엔진 연결 오류: ${e.message}`));
    socket.on('close', () => this.#ended(null));
    this.#wire(socket);
    // screen: 붙은 화면 수와 hq app --quit이 기다릴 pid (engine-detach.md 3.6절)
    socket.write(`${JSON.stringify({ hello: { token: info.token, version, screen: process.pid } })}\n`);
    this.#setSender((line) => socket.write(line));
    this.#o.onStderr?.(`엔진(pid ${info.pid})에 붙었습니다${this.#stale ? ` (${this.#stale})` : ''}`);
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
    const rl = createInterface({ input });
    // readline은 입력(소켓·stdout)의 오류를 자기 'error'로 다시 낸다. 듣는 쪽이 없으면 앱의 처리되지 않은 예외가 된다.
    // 오류는 입력 쪽 리스너가 이미 알리고(#attachTo), 연결이 끝난 것은 close·exit로 안다
    rl.on('error', () => {});
    rl.on('line', (line) => {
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
    return this.#call(method, params) as Promise<Result<M>>;
  }

  /** 엔진 서버가 직접 받는 메서드 (엔진 끄기, 쉬는 틈에 다시 켜기, 알림 글 틀 맡기) */
  callEngine<M extends EngineMethodName>(method: M, params: EngineMethods[M]['params']): Promise<EngineMethods[M]['result']> {
    return this.#call(method, params) as Promise<EngineMethods[M]['result']>;
  }

  #call(method: string, params: unknown): Promise<unknown> {
    if (this.#exited || this.#closing) return Promise.reject(new Error('백엔드가 실행 중이 아닙니다'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#send(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  /**
   * 앱을 끝낼 때. 자식 엔진: 진행 중인 실행을 중단하고 끝낸다 (다음에 열면 이어 감). 시간 안에 안 끝나면 강제 종료.
   * 떼어 돈 엔진: 연결만 닫는다 (엔진은 트레이에 남음. 엔진까지 끄는 것은 엔진 트레이의 끄기, 설계 결정 60)
   */
  async shutdown(o: { timeoutMs?: number } = {}): Promise<void> {
    if (this.#exited) return;
    // 앱을 끝내는 동안(숨긴 창) 화면이 부르는 hq:call은 보내지 않고 거절한다
    this.#closing = true;
    await this.#close(o.timeoutMs ?? 15_000);
  }
}

/**
 * 붙은 엔진이 이 화면과 다른 빌드·판인 까닭. 지문을 적지 않은 엔진은 지문을 적기 전의 옛 엔진(시제품)이다.
 * 지금 빌드의 지문을 만들지 못하면 판만 본다
 */
function staleReason(info: EngineInfo, version: string): string | null {
  if (info.version !== version) return `엔진 판 ${info.version}, 화면 판 ${version}`;
  let now: string | null = null;
  try {
    now = engineBuild();
  } catch {
    return null;
  }
  if (!info.build) return `엔진이 빌드 지문을 적지 않음 (지문을 적기 전의 엔진), 지금 빌드 ${now}`;
  return info.build !== now ? `엔진 빌드 ${info.build}, 지금 빌드 ${now}` : null;
}
