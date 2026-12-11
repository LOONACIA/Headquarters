// 끝난 자식 프로세스가 남긴 손자 프로세스 정리 (Windows).
// M7에서 발견: Codex의 명령 실행기(codex-command-runner)와 그 아래 프로세스가 Codex가 끝난 뒤에도 남아
// worktree를 현재 폴더로 붙잡는다. 그러면 worktree를 지울 수 없고(EBUSY), 프로세스가 계속 쌓인다.
// 중간 프로세스가 먼저 끝나면 부모 연결이 끊기므로, 실행 중에 자손 목록을 가끔 기록해 두고 끝날 때 살아 있는 것을 종료한다.
// 2026-12-11 사고: Windows는 PID를 금방 다시 쓴다(재 보니 cmd를 200번쯤 띄우는 동안). ParentProcessId만 따라가서, 끝난 자손의 PID를 받은
// 남의 프로세스 아래(사용자가 연 Claude Code 세션의 셸, Codex, Unity 에디터)를 자손으로 잡아 껐다.
// 그래서 프로세스는 pid와 시작 시각으로 알아보고, 살아 있는 부모 아래에서 부모보다 늦게 시작한 것만 자식으로 본다 (DescendantTracker).
import { spawn, spawnSync } from 'node:child_process';

export interface ProcInfo {
  pid: number;
  ppid: number;
  /** 시작 시각 (ms) */
  created: number;
  name: string;
}

const listPs = (filter = '') =>
  `Get-CimInstance Win32_Process${filter} | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.Name }`;
const LIST_PS = listPs();
const SAMPLE_END = '@@hq-sample-end';
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
/** 목록의 시작 시각과 이 프로세스의 Date.now()가 어긋날 수 있는 폭. 재 보니 몇 ms라 넉넉히 잡았다 */
const CLOCK_SLACK_MS = 1000;

/** 지금 도는 프로세스 목록. Windows가 아니거나 읽지 못하면(시간 초과 포함) 빈 목록 */
export function listProcesses(timeoutMs = 20_000): Promise<ProcInfo[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    const ps = spawn('powershell.exe', [...PS_ARGS, LIST_PS], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    // 중간에 끊긴 목록은 쓰지 않는다: 빠진 프로세스를 끝난 것으로 보게 된다
    const timer = setTimeout(() => ((timedOut = true), ps.kill()), timeoutMs);
    ps.stdout.setEncoding('utf8');
    ps.stdout.on('data', (d: string) => (out += d));
    ps.on('error', () => (clearTimeout(timer), resolve([])));
    ps.on('close', () => {
      clearTimeout(timer);
      resolve(timedOut ? [] : parseProcessList(out));
    });
  });
}

/** 한 프로세스 (동기). Windows가 아니거나 없으면 undefined */
export function processInfoSync(pid: number): ProcInfo | undefined {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid)) return undefined;
  const r = spawnSync('powershell.exe', [...PS_ARGS, listPs(` -Filter 'ProcessId=${pid}'`)], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  return parseProcessList(r.stdout ?? '').find((p) => p.pid === pid);
}

export function parseProcessList(text: string): ProcInfo[] {
  const list: ProcInfo[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+) (\d+) (-?\d+) (.*)$/.exec(line.trim());
    if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), created: Number(m[3]), name: m[4] ?? '' });
  }
  return list;
}

/** 로그용 한 줄: 이름 pid (부모 ppid, 시작 시각). 잘못 끈 일이 생기면 PID 재사용인지 따져 볼 수 있게 */
export function describeProcess(p: ProcInfo): string {
  const d = new Date(p.created);
  const two = (n: number) => String(n).padStart(2, '0');
  const time = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
  return `${p.name} ${p.pid} (부모 ${p.ppid}, ${time} 시작)`;
}

function childrenByParent(list: readonly ProcInfo[], sinceMs: number): Map<number, ProcInfo[]> {
  const byParent = new Map<number, ProcInfo[]>();
  for (const p of list) {
    if (p.created < sinceMs || p.pid === p.ppid) continue;
    const arr = byParent.get(p.ppid);
    if (arr) arr.push(p);
    else byParent.set(p.ppid, [p]);
  }
  return byParent;
}

/**
 * found에 든 (살아 있는) 프로세스에서 내려가며 자식을 더한다.
 * 부모보다 먼저 시작한 것은 같은 PID를 먼저 쓰던 프로세스의 자식이라 따라가지 않는다 (부모가 살아 있는 동안 그 PID는 부모의 것).
 */
function addChildren(byParent: ReadonlyMap<number, readonly ProcInfo[]>, found: Map<number, ProcInfo>): void {
  const queue = [...found.values()];
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i]!;
    for (const c of byParent.get(p.pid) ?? []) {
      if (c.created < p.created || found.has(c.pid) || c.pid === process.pid) continue;
      found.set(c.pid, c);
      queue.push(c);
    }
  }
}

/**
 * 살아 있는 roots(pid와 시작 시각이 목록과 같은 것)에서 내려가는 자손 (roots 자신은 빼고).
 * 목록에 없거나 시작 시각이 다른 root는 건너뛴다: 끝났거나 그 PID를 남이 받았다
 */
export function descendantsOf(list: readonly ProcInfo[], roots: Iterable<Pick<ProcInfo, 'pid' | 'created'>>): ProcInfo[] {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const found = new Map<number, ProcInfo>();
  for (const r of roots) {
    const p = byPid.get(r.pid);
    if (p?.created === r.created) found.set(p.pid, p);
  }
  const rootPids = [...found.keys()];
  addChildren(childrenByParent(list, -Infinity), found);
  for (const pid of rootPids) found.delete(pid);
  return [...found.values()];
}

/**
 * 끝난 프로세스가 남긴 것: 그 pid를 부모로 두고 since~until에 시작한 프로세스와 그 아래.
 * until은 그 프로세스가 아직 그 pid를 쥐고 있던 때(우리 핸들이 열려 있던 때)여야 한다. 그 뒤에 시작한 것은 그 PID를 받은 남의 프로세스의 자식일 수 있다
 */
export function leftoversOf(list: readonly ProcInfo[], ended: { pid: number; since: number; until: number }): ProcInfo[] {
  const tops = list.filter((p) => p.ppid === ended.pid && p.pid !== ended.pid && p.pid !== process.pid && p.created >= ended.since && p.created <= ended.until);
  return [...tops, ...descendantsOf(list, tops)];
}

/**
 * 한 루트 프로세스의 자손을 프로세스 목록으로 가려낸다 (입출력 없음. DescendantWatch가 목록을 넣는다).
 * - 새 자손은 살아 있는 자손 아래에서만 찾는다. 끝난 자손의 PID는 쓰지 않는다: 그 PID를 받은 남의 프로세스의 자식과 가릴 수 없다.
 *   끝난 자손의 자식은 그 부모가 살아 있을 때 목록에서 본 것만 자손이다 (본 것은 pid와 시작 시각으로 기억한다).
 * - 루트만은 끝난 뒤에도 자식을 찾는다 (바로 끝나는 명령이 띄운 프로세스: `start ""`, 분리된 손자).
 *   루트가 끝나기 전에 시작한 자식만. 루트가 끝난 때는 rootExited, 루트가 빠진 목록, 루트의 PID를 받은 프로세스의 시작 시각으로 안다.
 */
export class DescendantTracker {
  readonly #root: number;
  readonly #since: number;
  readonly #spawnedBy: number;
  /** 루트의 시작 시각 (목록에서 처음 알아본 때 채운다) */
  #rootCreated: number | undefined;
  /** 루트는 이 시각 전에 끝났다 */
  #rootGoneBy = Infinity;
  /** 고른 적 있는 자손: pid → 시작 시각 */
  readonly #known = new Map<number, number>();

  /** sinceMs는 루트를 띄우기 직전, spawnedByMs는 띄운 직후의 시각 */
  constructor(root: number, sinceMs: number, spawnedByMs: number) {
    this.#root = root;
    this.#since = sinceMs;
    this.#spawnedBy = spawnedByMs;
  }

  /** 루트가 at에 끝났다 (Node의 'exit'. 그 전까지는 libuv가 핸들을 쥐어 루트의 PID가 다른 프로세스에 가지 않는다) */
  rootExited(at: number): void {
    this.#rootGoneBy = Math.min(this.#rootGoneBy, at);
  }

  /** at 시각이나 그 전에 읽은 목록 하나를 반영하고, 그 목록에서 살아 있는 자손을 돌려준다 (루트와 이 프로세스는 빼고) */
  observe(list: readonly ProcInfo[], at: number): ProcInfo[] {
    if (!list.length) return [];
    const byPid = new Map(list.map((p) => [p.pid, p]));
    const r = byPid.get(this.#root);
    const root = r && this.#isRoot(r) ? r : undefined;
    if (root) this.#rootCreated = root.created;
    // 루트가 목록에 없으면 이때까지 끝났다. 루트의 PID를 다른 프로세스가 가졌으면 그것이 시작하기 전에 끝났다
    else this.#rootGoneBy = Math.min(this.#rootGoneBy, at, r?.created ?? Infinity);
    const byParent = childrenByParent(list, this.#since - CLOCK_SLACK_MS);
    const found = new Map<number, ProcInfo>();
    // 전에 고른 자손 가운데 같은 프로세스(시작 시각이 같음)가 아직 살아 있는 것. 부모가 먼저 끝났어도 고른다 (M7)
    for (const [pid, created] of this.#known) {
      const p = byPid.get(pid);
      if (p?.created === created) found.set(pid, p);
    }
    // 루트의 자식. 루트가 끝났으면 루트가 살아 있던 동안 시작한 것만 (그 뒤의 것은 루트의 PID를 받은 남의 자식일 수 있다)
    const from = root?.created ?? this.#rootCreated ?? this.#since;
    const until = root ? Infinity : this.#rootGoneBy;
    for (const c of byParent.get(this.#root) ?? []) {
      if (c.created >= from && c.created < until && c.pid !== process.pid) found.set(c.pid, c);
    }
    addChildren(byParent, found);
    for (const p of found.values()) this.#known.set(p.pid, p.created);
    return [...found.values()];
  }

  #isRoot(p: ProcInfo): boolean {
    if (this.#rootCreated !== undefined) return p.created === this.#rootCreated;
    return p.created >= this.#since - CLOCK_SLACK_MS && p.created <= this.#spawnedBy + CLOCK_SLACK_MS && p.created < this.#rootGoneBy;
  }
}

/**
 * 고른 프로세스를 트리째 끈다 (taskkill /T /F). 끈 것을 돌려준다.
 * 하나씩 끄기 직전에 그 pid의 시작 시각을 다시 보아 목록과 다르면(그새 끝나서 PID를 남이 받음) 건드리지 않는다.
 * 부모부터 끈다: 부모의 /T가 자식까지 끄므로 자식 차례에는 대개 이미 끝나 있다.
 * taskkill /T는 부모보다 먼저 시작한 프로세스(같은 PID를 먼저 쓰던 프로세스의 자식)는 따라가지 않는다 (2026-12-11에 재 봄).
 */
export function killProcesses(targets: readonly ProcInfo[], timeoutMs = 60_000): Promise<ProcInfo[]> {
  if (process.platform !== 'win32' || !targets.length) return Promise.resolve([]);
  const sorted = [...targets].sort((a, b) => a.created - b.created);
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `foreach ($t in @(${sorted.map((p) => `'${p.pid}:${p.created}'`).join(',')})) {`,
    "  $id, $created = $t -split ':'",
    "  $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $id)",
    '  if ($p -and ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() -eq [long]$created) {',
    '    taskkill.exe /PID $id /T /F *> $null',
    '    $id',
    '  }',
    '}',
  ].join('\n');
  return new Promise((resolve) => {
    let out = '';
    const ps = spawn('powershell.exe', [...PS_ARGS, script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => ps.kill(), timeoutMs);
    const done = () => {
      clearTimeout(timer);
      const killed = new Set(out.split(/\r?\n/).map((l) => Number(l.trim())));
      resolve(sorted.filter((p) => killed.has(p.pid)));
    };
    ps.stdout.setEncoding('utf8');
    ps.stdout.on('data', (d: string) => (out += d));
    ps.on('error', done);
    ps.on('close', done);
  });
}

/**
 * 프로세스 목록을 일정 간격으로 계속 읽는 PowerShell 하나. 매번 PowerShell을 띄우는 것보다 가볍다.
 * 이 Node 프로세스가 죽으면 스스로 끝난다.
 */
class ProcessSampler {
  readonly #ps;
  #buf = '';

  constructor(everyMs: number, onSample: (list: ProcInfo[]) => void) {
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      `while ($true) {`,
      `  if (-not (Get-Process -Id ${process.pid})) { exit }`,
      `  ${LIST_PS}`,
      `  '${SAMPLE_END}'`,
      `  Start-Sleep -Milliseconds ${Math.max(500, Math.round(everyMs))}`,
      `}`,
    ].join('\n');
    this.#ps = spawn('powershell.exe', [...PS_ARGS, script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.#ps.on('error', () => {});
    this.#ps.stdout.setEncoding('utf8');
    this.#ps.stdout.on('data', (d: string) => {
      this.#buf += d;
      let i: number;
      while ((i = this.#buf.indexOf(SAMPLE_END)) >= 0) {
        const chunk = this.#buf.slice(0, i);
        this.#buf = this.#buf.slice(i + SAMPLE_END.length);
        onSample(parseProcessList(chunk));
      }
    });
    this.#ps.unref();
    (this.#ps.stdout as unknown as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.#ps.exitCode === null && this.#ps.pid !== undefined) this.#ps.kill();
  }
}

/** 한 자식 프로세스의 자손을 지켜보다가, 끝난 뒤 남은 것을 종료한다. 자식이 끝나면('exit') rootExited()를 부른다 */
export class DescendantWatch {
  readonly #tracker: DescendantTracker;
  #timer: NodeJS.Timeout | undefined;
  #sampler: ProcessSampler | undefined;
  #stopped = false;

  /**
   * root는 방금 띄운 자식, sinceMs는 띄우기 직전 시각.
   * firstMs 뒤부터 everyMs 간격으로 자손을 기록한다. 짧게 끝나는 명령은 기록 없이 끝날 때 한 번만 본다.
   * 간격이 짧을수록 금방 끝나는 중간 프로세스(테스트 워커 등) 아래의 손자를 놓치지 않는다.
   */
  constructor(root: number, sinceMs: number, o: { firstMs?: number; everyMs?: number } = {}) {
    this.#tracker = new DescendantTracker(root, sinceMs, Date.now());
    if (process.platform !== 'win32') return;
    this.#timer = setTimeout(() => {
      if (!this.#stopped) this.#sampler = new ProcessSampler(o.everyMs ?? 3_000, (list) => void this.#tracker.observe(list, Date.now()));
    }, o.firstMs ?? 3_000);
    this.#timer.unref?.();
  }

  /** 루트(지켜보는 자식)가 끝났다. 그 뒤에 루트의 PID를 받은 프로세스가 띄운 것을 루트의 자식으로 보지 않는다 */
  rootExited(): void {
    this.#tracker.rootExited(Date.now());
  }

  /** 기록해 둔 자손과 지금의 자손 가운데 살아 있는 것 (기록은 멈추지 않는다) */
  async alive(): Promise<ProcInfo[]> {
    if (process.platform !== 'win32') return [];
    const list = await listProcesses();
    return this.#tracker.observe(list, Date.now());
  }

  /** 기록을 멈추고, 아직 살아 있는 자손을 종료한다. 남아 있던 자손을 모두 돌려준다 (부모와 함께 끝난 것도. 로그용) */
  async reap(): Promise<ProcInfo[]> {
    this.stop();
    if (process.platform !== 'win32') return [];
    const targets = this.#tracker.observe(await listProcesses(), Date.now());
    await killProcesses(targets);
    return targets;
  }

  /** 기록만 멈춘다 (정리하지 않음) */
  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#sampler?.stop();
  }
}
