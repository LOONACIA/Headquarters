// 서비스 서버 프로세스(시스템 Node) 관리와 JSON 줄 RPC 클라이언트.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { MethodName, Params, Push, Result, WireOut } from '@hq/service/protocol';

export interface BackendOptions {
  /** 시스템 node 실행 파일 (기본: PATH의 node) */
  node?: string;
  env?: NodeJS.ProcessEnv;
  onPush: (p: Push) => void;
  onExit: (code: number | null) => void;
  onStderr?: (line: string) => void;
}

export class Backend {
  readonly #proc: ChildProcessWithoutNullStreams;
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #next = 1;
  readonly ready: Promise<void>;
  #exited = false;

  constructor(o: BackendOptions) {
    // 서비스 서버 (화면과 무관한 @hq/service). 앱 버전을 알려 준다
    const entry = fileURLToPath(import.meta.resolve('@hq/service/server'));
    const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    this.#proc = spawn(o.node ?? process.env.HQ_NODE ?? 'node', [entry], { env: { ...(o.env ?? process.env), HQ_APP_VERSION: version }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let markReady: () => void = () => {};
    let markFailed: (e: Error) => void = () => {};
    this.ready = new Promise((resolve, reject) => {
      markReady = resolve;
      markFailed = reject;
    });
    createInterface({ input: this.#proc.stdout }).on('line', (line) => {
      let m: WireOut;
      try {
        m = JSON.parse(line) as WireOut;
      } catch {
        o.onStderr?.(`(stdout) ${line}`);
        return;
      }
      if ('ready' in m) markReady();
      else if ('push' in m) o.onPush(m.push);
      else {
        const p = this.#pending.get(m.id);
        if (!p) return;
        this.#pending.delete(m.id);
        if ('error' in m) p.reject(new Error(m.error));
        else p.resolve(m.result);
      }
    });
    createInterface({ input: this.#proc.stderr }).on('line', (line) => o.onStderr?.(line));
    this.#proc.on('error', (e) => markFailed(e));
    this.#proc.on('exit', (code) => {
      this.#exited = true;
      markFailed(new Error(`백엔드가 끝났습니다 (종료 코드 ${code})`));
      for (const p of this.#pending.values()) p.reject(new Error('백엔드가 끝났습니다'));
      this.#pending.clear();
      o.onExit(code);
    });
  }

  get exited(): boolean {
    return this.#exited;
  }

  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    if (this.#exited) return Promise.reject(new Error('백엔드가 실행 중이 아닙니다'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.#proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  /** 진행 중인 실행을 중단하고 끝낸다 (다음에 열면 이어 감). 시간 안에 안 끝나면 강제 종료 */
  async shutdown(timeoutMs = 15_000): Promise<void> {
    if (this.#exited) return;
    const exited = new Promise<void>((r) => this.#proc.once('exit', () => r()));
    const id = this.#next++;
    this.#proc.stdin.write(`${JSON.stringify({ id, method: 'app.shutdown', params: {} })}\n`);
    const t = setTimeout(() => {
      if (!this.#exited && this.#proc.pid) spawn('taskkill', ['/PID', String(this.#proc.pid), '/T', '/F'], { windowsHide: true });
    }, timeoutMs);
    await exited;
    clearTimeout(t);
  }
}
