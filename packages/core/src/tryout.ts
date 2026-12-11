// 직접 써 보기: 최종 결재를 기다리는 실행의 작업 폴더(worktree)에서 프로젝트의 개발 서버나 데스크톱 앱을 띄운다.
// - 작업 폴더는 설치 명령까지 끝난 채로 최종 결재 동안 남아 있다. 결재하면 엔진이 그 폴더를 머지·정리하므로,
//   결재·취소 전에 반드시 끈다 (Windows에서는 켜 둔 프로세스가 폴더를 붙잡아 지우지 못한다). 이 규칙은 엔진이 지킨다(Engine.decide·cancel·advance).
// - 끄기는 한 번만 시작하고, 누가 다시 불러도 같은 일이 끝나기를 기다린다. 끄는 동안에는 다시 띄우지 않는다.
// - 개발 서버는 엔진의 검증과 같은 포트 차례(acquireDevServerPort)를 쓴다. 써 보는 동안 같은 주소의 검증은 기다린다.
//   그래서 오래 잊고 두지 않게 정해진 시간이 지나면 저절로 끄고, 서버가 스스로 끝나도 바로 차례를 돌려준다.
// - 띄운 프로세스의 pid를 실행 폴더에 적어 두고 끄면 지운다. 앱이 비정상으로 끝나 남은 것은 다음에 시작할 때 정리한다.
// - 데스크톱 앱 명령은 Windows 작업 개체 안에서 띄운다(win-job.ts). 실행기가 앱을 띄우고 곧바로 끝나도 그 앱이 모두 닫혀야 꺼진 것으로 보고, 끌 때 함께 끈다.
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { acquireDevServerPort, startDevServer } from './e2e/devserver.js';
import { gateOf } from './engine/machine.js';
import { DescendantWatch, descendantsOf, killProcesses, leftoversOf, listProcesses } from './orphans.js';
import { appEnv } from './proc.js';
import type { Run } from './store.js';
import { jobLauncher, spawnAppCommand } from './win-job.js';

export const TRY_OUT_MAX_MS = 30 * 60_000;

/** 직접 써 보기 상태: 최종 결재를 기다리는 실행의 작업 폴더에서 띄운 개발 서버(web)나 데스크톱 앱(app) */
export interface TryOutState {
  runId: string;
  kind: 'web' | 'app';
  status: 'starting' | 'running' | 'stopped' | 'failed';
  /** 개발 서버 주소 (web) */
  url: string | null;
  startedAt: string;
  /** 이때 저절로 끈다 */
  stopsAt: string;
  /** 꺼진 까닭 (켜져 있거나 띄우는 중이면 null). 화면은 이것으로 자기 말을 고르고, 없는 말은 note를 보여 준다 */
  reason: TryOutReason | null;
  /** 기다리는 이유, 끈 이유, 실패 이유 (엔진 용어로 쓴 설명. 종료 코드나 오류 내용이 들어 있다) */
  note: string | null;
  /** 상태 순번 (클수록 새 것). 화면은 늦게 온 옛 상태로 새 상태를 덮지 않는다 */
  rev: number;
}

/**
 * 꺼진 까닭: manual 사람이 끔, decided 결재해서, cancelled 취소해서, left 최종 결재를 떠나서,
 * elsewhere 다른 프로세스에서 결재·취소해서, expired 정해진 시간이 지나서, exited 띄운 것이 스스로 끝나서(닫음),
 * failed 띄우지 못했거나 오류로 끝나서, shutdown 앱을 꺼서
 */
export type TryOutReason = 'manual' | 'decided' | 'cancelled' | 'left' | 'elsewhere' | 'expired' | 'exited' | 'failed' | 'shutdown';

interface Entry {
  state: TryOutState;
  abort: AbortController;
  /** 띄우는 중인 일 (끌 때 이것이 끝나기를 기다린 뒤 정리한다) */
  launching: Promise<void>;
  /** 띄운 것을 끄고 남은 자손까지 정리 */
  teardown?: () => Promise<void>;
  /** pid 기록의 aliveBy를 늘리는 타이머 (#keepPid) */
  beat?: ReturnType<typeof setInterval>;
  /** 끄는 일 (한 번만 시작). 풀리면 작업 폴더를 붙잡은 프로세스가 없다 */
  stopping?: Promise<void>;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export interface TryOutsOptions {
  /** 실행마다 출력 기록·pid 기록을 둘 폴더 */
  logDir: (runId: string) => string;
  onChange: (state: TryOutState) => void;
  maxMs?: number;
  /** 띄우고 바로 끝나는 앱 명령에서 띄운 앱이 닫혔는지 보는 간격 (작업 개체 없이 띄웠을 때) */
  pollMs?: number;
  /** 앱을 보이지 않는 데스크톱에서 띄운다. 숨긴 앱으로 하는 점검용이다 (사람이 써 보려면 보여야 한다) */
  hidden?: boolean;
}

const live = (s: TryOutState) => s.status === 'starting' || s.status === 'running';
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 콘솔 프로그램에 딸려 뜨는 창 관리자. 앱이 남았는지 볼 때 세지 않는다 */
const CONSOLE_HOST = /^conhost\.exe$/i;

interface PidRecord {
  pid: number;
  /** 띄운 시각 (ms). 이보다 먼저 시작한 프로세스는 pid 재사용으로 보고 건드리지 않는다 */
  since: number;
  /**
   * 띄운 프로세스가 이 시각까지는 이 pid를 쥐고 있었다 (살아 있는 동안 PID_BEAT_MS마다, 끝나면 끝난 때 적는다.
   * 그동안 libuv가 핸들을 쥐어 PID가 남에게 가지 않는다). 엔진이 죽으면 띄운 프로세스(cmd, 작업 개체 도우미)는 libuv의 작업 개체로
   * 함께 끝나고 그 아래(개발 서버, 실행기가 띄운 앱)는 남는다. 그 pid를 부모로 가진 프로세스 가운데 since~aliveBy에 시작한 것은 그것의 자식이다
   */
  aliveBy?: number;
}
const PID_BEAT_MS = 5_000;
const mtime = (file: string) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
};

/** 이 실행을 무엇으로 써 볼 수 있는지 (프로젝트 설정의 개발 서버, 없으면 데스크톱 앱) */
export function tryOutKind(run: Run): TryOutState['kind'] | null {
  return run.config.devServer ? 'web' : run.config.desktopApp ? 'app' : null;
}

export class TryOuts {
  readonly #o: TryOutsOptions;
  readonly #entries = new Map<string, Entry>();
  /** 상태 순번: 화면이 늦게 온 옛 상태로 새 상태를 덮지 않게. 백엔드를 다시 띄워도 앞으로만 가게 시각에서 시작 */
  #rev = Date.now();

  constructor(o: TryOutsOptions) {
    this.#o = o;
  }

  get(runId: string): TryOutState | null {
    return this.#entries.get(runId)?.state ?? null;
  }

  /** 띄우는 중이거나 켜져 있는 실행 */
  liveRuns(): string[] {
    return [...this.#entries].filter(([, e]) => live(e.state) && !e.stopping).map(([id]) => id);
  }

  start(run: Run): TryOutState {
    if (gateOf(run.status) !== 'final') throw new Error('최종 결재를 기다리는 실행만 직접 써 볼 수 있습니다');
    const kind = tryOutKind(run);
    if (!kind) throw new Error('프로젝트 설정에 개발 서버나 데스크톱 앱 명령이 없습니다');
    if (!run.worktreePath || !existsSync(run.worktreePath)) throw new Error('이 실행의 작업 폴더가 없습니다');
    const cur = this.#entries.get(run.id);
    if (cur && live(cur.state) && !cur.stopping) return cur.state;
    if (cur?.stopping && !cur.settled) throw new Error('앞서 띄운 것을 끄는 중입니다. 잠시 뒤에 다시 누르세요');
    const now = Date.now();
    const maxMs = this.#o.maxMs ?? TRY_OUT_MAX_MS;
    const entry: Entry = {
      state: { runId: run.id, kind, status: 'starting', url: run.config.devServer?.url ?? null, startedAt: new Date(now).toISOString(), stopsAt: new Date(now + maxMs).toISOString(), note: null, reason: null, rev: ++this.#rev },
      abort: new AbortController(),
      launching: Promise.resolve(),
      settled: false,
    };
    this.#entries.set(run.id, entry);
    entry.timer = setTimeout(() => void this.#finish(entry, { status: 'stopped', reason: 'expired', note: `${Math.round(maxMs / 60_000)}분이 지나 저절로 껐습니다` }), maxMs);
    entry.launching = (kind === 'web' ? this.#web(run, entry) : this.#app(run, entry)).catch((err: unknown) => {
      // 띄우는 코드가 던진 예외 (기록 폴더를 만들지 못함 등)
      void this.#finish(entry, { status: 'failed', reason: 'failed', note: message(err) });
    });
    this.#o.onChange(entry.state);
    return entry.state;
  }

  /** 끈다. 이미 끄는 중이면 그 일을 기다린다 (돌아오면 작업 폴더를 붙잡은 프로세스가 없다) */
  stop(runId: string, reason: TryOutReason = 'manual', note: string | null = null): Promise<void> {
    const e = this.#entries.get(runId);
    if (!e) return Promise.resolve();
    return this.#finish(e, { status: 'stopped', reason, note });
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.#entries.values()].map((e) => this.#finish(e, { status: 'stopped', reason: 'shutdown', note: null })));
  }

  /** 새 최종 결재: 지난 회차의 끈 이유·실패 이유를 지운다 (켜져 있으면 그대로) */
  forget(runId: string): void {
    const e = this.#entries.get(runId);
    if (!e || (live(e.state) && !e.stopping)) return;
    void (e.stopping ?? Promise.resolve()).then(() => {
      if (this.#entries.get(runId) === e && !live(e.state) && (e.state.note !== null || e.state.status === 'failed')) this.#set(e, { status: 'stopped', reason: null, note: null });
    });
  }

  /**
   * 앱이 비정상으로 끝나 남은 써 보기 프로세스를 정리한다 (pid 기록이 남은 실행). 정리한 수를 돌려준다.
   * 띄운 프로세스가 살아 있으면 그것과 그 아래, 끝났으면 그것이 pid를 쥐고 있던 동안(since~aliveBy) 띄운 자식과 그 아래를 끈다.
   * 그 뒤에 시작한 것은 그 PID를 받은 남의 프로세스의 자식일 수 있어 건드리지 않는다 (orphans.ts)
   */
  async recover(runIds: Iterable<string>): Promise<number> {
    const records: { file: string; rec: PidRecord }[] = [];
    for (const id of runIds) {
      const file = this.#pidFile(id);
      if (!existsSync(file)) continue;
      try {
        const rec = JSON.parse(readFileSync(file, 'utf8')) as PidRecord;
        if (Number.isInteger(rec.pid) && Number.isFinite(rec.since) && (rec.aliveBy === undefined || Number.isFinite(rec.aliveBy))) records.push({ file, rec });
        else rmSync(file, { force: true });
      } catch {
        rmSync(file, { force: true });
      }
    }
    if (!records.length) return 0;
    const list = await listProcesses();
    // 목록을 읽지 못했으면(시간 초과) 기록을 두고 다음에 다시 한다
    if (!list.length) return 0;
    let n = 0;
    for (const { file, rec } of records) {
      // aliveBy가 없는 옛 기록은 띄운 프로세스가 살아 있을 때 한 번만 썼으므로 파일을 쓴 때가 aliveBy다
      const until = rec.aliveBy ?? mtime(file);
      if (until === undefined) continue;
      const root = list.find((p) => p.pid === rec.pid && p.created >= rec.since - 1000 && p.created <= until);
      const targets = (root ? [root, ...descendantsOf(list, [root])] : leftoversOf(list, { pid: rec.pid, since: rec.since, until })).filter((p) => p.pid !== process.pid);
      await killProcesses(targets);
      n += targets.length;
      rmSync(file, { force: true });
    }
    return n;
  }

  #finish(e: Entry, patch: Partial<TryOutState>): Promise<void> {
    if (e.stopping) return e.stopping;
    clearTimeout(e.timer);
    clearInterval(e.beat);
    e.abort.abort();
    // 이미 실패로 끝났으면 그 이유를 남긴다
    if (live(e.state)) this.#set(e, patch);
    e.stopping = (async () => {
      await e.launching.catch(() => {});
      await e.teardown?.().catch(() => {});
      rmSync(this.#pidFile(e.state.runId), { force: true });
    })().finally(() => {
      e.settled = true;
    });
    return e.stopping;
  }

  #set(e: Entry, patch: Partial<TryOutState>): void {
    e.state = { ...e.state, ...patch, rev: ++this.#rev };
    this.#o.onChange(e.state);
  }

  #pidFile(runId: string): string {
    return path.join(this.#o.logDir(runId), 'pid.json');
  }

  /**
   * pid 기록을 남기고, 띄운 프로세스가 살아 있는 동안 aliveBy를 늘린다. 그것이 끝나면(exited) 끝난 때를 적고 멈춘다.
   * 끄기 시작하면(#finish) 기록을 지우므로 더 쓰지 않는다
   */
  #keepPid(e: Entry, runId: string, pid: number | undefined, since: number, exited: Promise<unknown>): void {
    if (pid === undefined) return;
    const write = () => {
      if (e.stopping) return;
      try {
        writeFileSync(this.#pidFile(runId), JSON.stringify({ pid, since, aliveBy: Date.now() } satisfies PidRecord));
      } catch {
        // 기록하지 못해도 써 보기는 된다 (비정상 종료 뒤 정리만 못 함)
      }
    };
    write();
    const beat = setInterval(write, PID_BEAT_MS);
    beat.unref?.();
    e.beat = beat;
    const last = () => {
      if (e.beat !== beat) return;
      clearInterval(beat);
      e.beat = undefined;
      write();
    };
    void exited.then(last, last);
  }

  async #web(run: Run, e: Entry): Promise<void> {
    const dev = run.config.devServer!;
    const signal = e.abort.signal;
    let release: (() => void) | undefined;
    try {
      release = await acquireDevServerPort(dev.url, { signal, onWait: () => this.#set(e, { note: '같은 주소의 개발 서버를 다른 실행의 검증이 쓰고 있어 끝나기를 기다립니다' }) });
      const dir = this.#o.logDir(run.id);
      mkdirSync(dir, { recursive: true });
      const since = Date.now();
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
      e.teardown = async () => {
        await server.stop();
        r();
      };
      this.#keepPid(e, run.id, server.pid, since, server.exited);
      if (signal.aborted) return;
      this.#set(e, { status: 'running', reason: null, note: null });
      // 서버가 스스로 끝나면 (오류, 사람이 콘솔을 닫음) 켜진 것으로 두지 않고 포트 차례를 바로 돌려준다
      void server.exited.then((x) => {
        const why = `개발 서버가 끝났습니다 (종료 코드 ${x.code ?? '없음'}${x.error ? `, ${x.error}` : ''})`;
        if (!e.stopping) void this.#finish(e, { status: x.code ? 'failed' : 'stopped', reason: x.code ? 'failed' : 'exited', note: why });
      });
    } catch (err) {
      release?.();
      if (signal.aborted) return;
      void this.#finish(e, { status: 'failed', reason: 'failed', note: message(err) });
    }
  }

  async #app(run: Run, e: Entry): Promise<void> {
    const command = run.config.desktopApp!.command;
    // Windows는 작업 개체 안에서 띄운다: 실행기형 명령(start "", Update.exe --processStart)이 띄운 앱도 작업 개체에 들어,
    // 그 앱이 모두 닫혀야 끝나고 끌 때 함께 끝난다. 도우미는 처음 한 번 컴파일한다
    const launcher = await jobLauncher();
    if (e.abort.signal.aborted) return;
    const dir = this.#o.logDir(run.id);
    // 앱 자료 폴더 환경 변수는 이 실행 전용 폴더로 (엔진의 앱 창 찍기와 같다). 바뀐 코드가 사람의 실제 자료를 고치지 않게.
    // 이 환경 변수를 직접 읽는 앱만 따른다. .NET·Electron·Win32 앱은 실제 폴더를 쓴다
    const appData = path.join(dir, 'appdata');
    mkdirSync(path.join(appData, 'Roaming'), { recursive: true });
    mkdirSync(path.join(appData, 'Local'), { recursive: true });
    const log = createWriteStream(path.join(dir, `app-${Date.now()}.log`));
    log.on('error', () => {});
    log.write(`$ ${command}\n`);
    // 숨긴 점검은 작업 개체(숨은 데스크톱) 없이는 띄우지 않는다 (아래에서 까닭과 함께 실패를 적는다)
    if (launcher.problem && !this.#o.hidden) log.write(`[작업 개체 없이 띄웁니다: ${launcher.problem}]\n`);
    const env = appEnv(appData);
    const since = Date.now();
    // 숨긴 점검이면 숨은 데스크톱에서만 띄운다 (못 하면 띄우지 않고 실패: 길드장 화면에 창을 띄우지 않는다)
    let app: ReturnType<typeof spawnAppCommand>;
    try {
      app = spawnAppCommand(command, { cwd: run.worktreePath!, env, launcher: launcher.exe, hidden: this.#o.hidden ? 'only' : false });
    } catch (err) {
      const why = launcher.problem ? `${message(err)} (${launcher.problem})` : message(err);
      log.end(`[${why}]\n`);
      return void this.#finish(e, { status: 'failed', reason: 'failed', note: why });
    }
    app.child.stdout?.on('data', (d: Buffer) => log.writable && log.write(d));
    app.child.stderr?.on('data', (d: Buffer) => log.writable && log.write(d));
    // 작업 개체 없이 띄웠으면 (도우미를 준비하지 못함) 자손을 기록해 둔다: cmd가 띄우고 바로 끝나는 명령(start "")이 남긴 앱도 끌 때 찾는다.
    // 중간 실행기가 첫 기록 전에 끝나면 찾지 못한다
    const watch = !app.job && process.platform === 'win32' && app.pid !== undefined ? new DescendantWatch(app.pid, since, { firstMs: 1_000, everyMs: 3_000 }) : undefined;
    this.#keepPid(e, run.id, app.pid, since, app.exited);
    const pollMs = this.#o.pollMs ?? 3_000;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const openApps = async () => ((await watch?.alive()) ?? []).filter((p) => !CONSOLE_HOST.test(p.name));
    const ended = app.exited.then((x) => {
      watch?.rootExited();
      if (e.stopping) return;
      if (x.error) return void this.#finish(e, { status: 'failed', reason: 'failed', note: x.error });
      const closed = x.code ? `앱이 끝났습니다 (종료 코드 ${x.code})` : '앱을 닫았습니다';
      // 작업 개체면 이미 띄운 앱이 모두 닫혔다. 아니면 명령이 끝나도 띄운 앱이 남아 있는 동안 켜진 것으로 본다
      const check = async (): Promise<void> => {
        if (e.stopping) return;
        const rest = await openApps();
        if (e.stopping) return;
        if (!rest.length) return void this.#finish(e, { status: 'stopped', reason: 'exited', note: closed });
        poll = setTimeout(() => void check(), pollMs);
      };
      void check();
    });
    e.teardown = async () => {
      clearTimeout(poll);
      await app.stop();
      await watch?.reap();
      await Promise.race([ended, sleep(5_000)]);
      await new Promise<void>((r) => log.end('\n[직접 써 보기 끝]\n', () => r()));
    };
    if (live(e.state) && !e.stopping) this.#set(e, { status: 'running', reason: null, note: null });
  }
}
