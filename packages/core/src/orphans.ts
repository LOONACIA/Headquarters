// 끝난 자식 프로세스가 남긴 손자 프로세스 정리 (Windows).
// M7에서 발견: Codex의 명령 실행기(codex-command-runner)와 그 아래 프로세스가 Codex가 끝난 뒤에도 남아
// worktree를 현재 폴더로 붙잡는다. 그러면 worktree를 지울 수 없고(EBUSY), 프로세스가 계속 쌓인다.
// 중간 프로세스가 먼저 끝나면 부모 연결이 끊기므로, 실행 중에 자손 목록을 가끔 기록해 두고 끝날 때 살아 있는 것을 종료한다.
import { spawn } from 'node:child_process';

export interface ProcInfo {
  pid: number;
  ppid: number;
  /** 시작 시각 (ms) */
  created: number;
  name: string;
}

const LIST_PS =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.Name }";
const SAMPLE_END = '@@hq-sample-end';
const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];

/** 지금 도는 프로세스 목록. Windows가 아니거나 읽지 못하면 빈 목록 */
export function listProcesses(timeoutMs = 20_000): Promise<ProcInfo[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    let out = '';
    const ps = spawn('powershell.exe', [...PS_ARGS, LIST_PS], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => ps.kill(), timeoutMs);
    ps.stdout.setEncoding('utf8');
    ps.stdout.on('data', (d: string) => (out += d));
    ps.on('error', () => (clearTimeout(timer), resolve([])));
    ps.on('close', () => {
      clearTimeout(timer);
      resolve(parseProcessList(out));
    });
  });
}

export function parseProcessList(text: string): ProcInfo[] {
  const list: ProcInfo[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+) (\d+) (-?\d+) (.*)$/.exec(line.trim());
    if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), created: Number(m[3]), name: m[4] ?? '' });
  }
  return list;
}

/**
 * roots에서 내려가는 자손 (roots 자신은 빼고). sinceMs 이전에 시작한 프로세스는 PID 재사용으로 보고 건너뛴다.
 * 부모가 이미 끝났어도 ParentProcessId는 남으므로, 끝난 root의 자식도 찾는다.
 */
export function descendantsOf(list: readonly ProcInfo[], roots: Iterable<number>, sinceMs: number): ProcInfo[] {
  const byParent = new Map<number, ProcInfo[]>();
  for (const p of list) {
    if (p.created < sinceMs - 1000 || p.pid === p.ppid) continue;
    const arr = byParent.get(p.ppid) ?? [];
    arr.push(p);
    byParent.set(p.ppid, arr);
  }
  const out = new Map<number, ProcInfo>();
  const queue = [...roots];
  const seen = new Set(queue);
  while (queue.length) {
    const pid = queue.shift() as number;
    for (const c of byParent.get(pid) ?? []) {
      if (seen.has(c.pid)) continue;
      seen.add(c.pid);
      out.set(c.pid, c);
      queue.push(c.pid);
    }
  }
  return [...out.values()];
}

function taskkill(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    k.on('error', () => resolve());
    k.on('close', () => resolve());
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

/** 한 자식 프로세스의 자손을 지켜보다가, 끝난 뒤 남은 것을 종료한다 */
export class DescendantWatch {
  readonly #root: number;
  readonly #since: number;
  /** 본 적 있는 자손: pid → 시작 시각 */
  readonly #known = new Map<number, number>();
  #timer: NodeJS.Timeout | undefined;
  #sampler: ProcessSampler | undefined;
  #stopped = false;

  /**
   * firstMs 뒤부터 everyMs 간격으로 자손을 기록한다. 짧게 끝나는 명령은 기록 없이 끝날 때 한 번만 본다.
   * 간격이 짧을수록 금방 끝나는 중간 프로세스(테스트 워커 등) 아래의 손자를 놓치지 않는다.
   */
  constructor(root: number, sinceMs: number, o: { firstMs?: number; everyMs?: number } = {}) {
    this.#root = root;
    this.#since = sinceMs;
    if (process.platform !== 'win32') return;
    this.#timer = setTimeout(() => {
      if (!this.#stopped) this.#sampler = new ProcessSampler(o.everyMs ?? 3_000, (list) => this.#record(list));
    }, o.firstMs ?? 3_000);
    this.#timer.unref?.();
  }

  #record(list: readonly ProcInfo[]): void {
    for (const p of descendantsOf(list, [this.#root, ...this.#known.keys()], this.#since)) this.#known.set(p.pid, p.created);
  }

  /** 기록해 둔 자손과 지금의 자손 가운데 살아 있는 것 (기록은 멈추지 않는다) */
  async alive(): Promise<ProcInfo[]> {
    if (process.platform !== 'win32') return [];
    return this.#alive(await listProcesses());
  }

  /** 기록을 멈추고, 아직 살아 있는 자손을 종료한다. 종료한 프로세스를 돌려준다 */
  async reap(): Promise<ProcInfo[]> {
    this.stop();
    if (process.platform !== 'win32') return [];
    const targets = this.#alive(await listProcesses());
    for (const p of targets) await taskkill(p.pid);
    return targets;
  }

  #alive(list: readonly ProcInfo[]): ProcInfo[] {
    const alive = new Map(list.map((p) => [p.pid, p]));
    const targets = new Map<number, ProcInfo>();
    // 기록해 둔 자손 가운데 같은 프로세스(시작 시각이 같음)가 아직 살아 있는 것
    for (const [pid, created] of this.#known) {
      const p = alive.get(pid);
      if (p && Math.abs(p.created - created) < 2000) targets.set(pid, p);
    }
    for (const p of descendantsOf(list, [this.#root, ...this.#known.keys()], this.#since)) targets.set(p.pid, p);
    targets.delete(process.pid);
    return [...targets.values()];
  }

  /** 기록만 멈춘다 (정리하지 않음) */
  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#sampler?.stop();
  }
}
