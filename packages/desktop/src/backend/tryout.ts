// 직접 써 보기: 최종 결재를 기다리는 의뢰의 작업 폴더(worktree)에서 거래처의 개발 서버나 데스크톱 앱을 띄운다.
// - 작업 폴더는 설치 명령까지 끝난 채로 최종 결재 동안 남아 있다. 결재하면 엔진이 그 폴더를 머지·정리하므로,
//   결재·철회 전에 반드시 끈다 (Windows에서는 켜 둔 프로세스가 폴더를 붙잡아 지우지 못한다).
// - 개발 서버는 엔진의 감정과 같은 포트 차례(acquireDevServerPort)를 쓴다. 써 보는 동안 같은 주소의 감정은 기다린다.
//   그래서 오래 잊고 두지 않게 정해진 시간이 지나면 저절로 끈다.
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { acquireDevServerPort, cleanEnv, gateOf, killTree, startDevServer, type Run } from '@hq/core';
import type { TryOutState } from '../shared/rpc.js';

export const TRY_OUT_MAX_MS = 30 * 60_000;

interface Entry {
  state: TryOutState;
  abort: AbortController;
  /** 띄우는 중인 일 (멈출 때 이것이 끝나기를 기다린 뒤 끈다) */
  launching: Promise<void>;
  stop?: () => Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
}

export interface TryOutsOptions {
  /** 의뢰마다 출력 기록을 둘 폴더 */
  logDir: (runId: string) => string;
  onChange: (state: TryOutState) => void;
  maxMs?: number;
}

const live = (s: TryOutState) => s.status === 'starting' || s.status === 'running';

/** 이 의뢰를 무엇으로 써 볼 수 있는지 (거래처 설정의 개발 서버, 없으면 데스크톱 앱) */
export function tryOutKind(run: Run): TryOutState['kind'] | null {
  return run.config.devServer ? 'web' : run.config.desktopApp ? 'app' : null;
}

export class TryOuts {
  readonly #o: TryOutsOptions;
  readonly #entries = new Map<string, Entry>();

  constructor(o: TryOutsOptions) {
    this.#o = o;
  }

  get(runId: string): TryOutState | null {
    return this.#entries.get(runId)?.state ?? null;
  }

  start(run: Run): TryOutState {
    if (gateOf(run.status) !== 'final') throw new Error('최종 결재를 기다리는 의뢰만 직접 써 볼 수 있습니다');
    const kind = tryOutKind(run);
    if (!kind) throw new Error('거래처 설정에 개발 서버나 데스크톱 앱 명령이 없습니다');
    if (!run.worktreePath || !existsSync(run.worktreePath)) throw new Error('이 의뢰의 작업 폴더가 없습니다');
    const cur = this.#entries.get(run.id);
    if (cur && live(cur.state)) return cur.state;
    const now = Date.now();
    const maxMs = this.#o.maxMs ?? TRY_OUT_MAX_MS;
    const entry: Entry = {
      state: { runId: run.id, kind, status: 'starting', url: run.config.devServer?.url ?? null, startedAt: new Date(now).toISOString(), stopsAt: new Date(now + maxMs).toISOString(), note: null },
      abort: new AbortController(),
      launching: Promise.resolve(),
    };
    this.#entries.set(run.id, entry);
    entry.launching = (kind === 'web' ? this.#web(run, entry) : this.#app(run, entry)).then(() => {
      if (entry.state.status === 'running') entry.timer = setTimeout(() => void this.stop(run.id, `${Math.round(maxMs / 60_000)}분이 지나 저절로 껐습니다`), maxMs);
    });
    this.#o.onChange(entry.state);
    return entry.state;
  }

  /** 끈다. 띄우는 중이면 그 일이 정리될 때까지 기다린다 (돌아오면 작업 폴더를 붙잡은 프로세스가 없다) */
  async stop(runId: string, note: string | null = null): Promise<void> {
    const e = this.#entries.get(runId);
    if (!e || !live(e.state)) return;
    clearTimeout(e.timer);
    e.abort.abort();
    this.#set(e, { status: 'stopped', note });
    await e.launching.catch(() => {});
    await e.stop?.().catch(() => {});
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#entries.keys()].map((id) => this.stop(id)));
  }

  #set(e: Entry, patch: Partial<TryOutState>): void {
    e.state = { ...e.state, ...patch };
    this.#o.onChange(e.state);
  }

  async #web(run: Run, e: Entry): Promise<void> {
    const dev = run.config.devServer!;
    const signal = e.abort.signal;
    let release: (() => void) | undefined;
    try {
      release = await acquireDevServerPort(dev.url, { signal, onWait: () => this.#set(e, { note: '같은 주소의 개발 서버를 다른 의뢰의 감정이 쓰고 있어 끝나기를 기다립니다' }) });
      const dir = this.#o.logDir(run.id);
      mkdirSync(dir, { recursive: true });
      const server = await startDevServer({
        command: dev.command,
        url: dev.url,
        cwd: run.worktreePath!,
        logFile: path.join(dir, `devserver-${Date.now()}.log`),
        timeoutMs: run.config.timeouts.devServerSec * 1000,
        signal,
      });
      const r = release;
      release = undefined;
      e.stop = async () => {
        await server.stop();
        r();
      };
      if (signal.aborted) return;
      this.#set(e, { status: 'running', note: null });
    } catch (err) {
      release?.();
      if (signal.aborted) return;
      this.#set(e, { status: 'failed', note: err instanceof Error ? err.message : String(err) });
    }
  }

  async #app(run: Run, e: Entry): Promise<void> {
    const command = run.config.desktopApp!.command;
    const dir = this.#o.logDir(run.id);
    mkdirSync(dir, { recursive: true });
    const log = createWriteStream(path.join(dir, `app-${Date.now()}.log`));
    log.write(`$ ${command}\n`);
    const env = cleanEnv(process.env);
    const child: ChildProcess =
      process.platform === 'win32'
        ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], { cwd: run.worktreePath!, env, windowsHide: true, windowsVerbatimArguments: true })
        : spawn('/bin/sh', ['-c', command], { cwd: run.worktreePath!, env, detached: true });
    child.stdout?.on('data', (d: Buffer) => log.write(d));
    child.stderr?.on('data', (d: Buffer) => log.write(d));
    child.stdin?.end();
    let exited = false;
    const ended = new Promise<void>((resolve) => {
      child.once('error', (err) => {
        exited = true;
        if (live(e.state)) this.#set(e, { status: 'failed', note: err.message });
        resolve();
      });
      child.once('exit', (code) => {
        exited = true;
        // 길드장이 앱 창을 닫으면 여기로 온다
        if (live(e.state)) {
          clearTimeout(e.timer);
          this.#set(e, { status: 'stopped', note: code ? `앱이 끝났습니다 (종료 코드 ${code})` : '앱을 닫았습니다' });
        }
        resolve();
      });
    });
    e.stop = async () => {
      if (!exited && child.pid !== undefined) await killTree(child.pid);
      await Promise.race([ended, new Promise((r) => setTimeout(r, 5_000))]);
      await new Promise<void>((r) => log.end('\n[직접 써 보기 끝]\n', () => r()));
    };
    if (live(e.state) && !e.abort.signal.aborted) this.#set(e, { status: 'running', note: null });
  }
}
