// 끝난 자식이 남긴 손자 프로세스 정리 (M7에서 발견: Codex 명령 실행기가 worktree를 붙잡음)
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { descendantsOf, DescendantTracker, DescendantWatch, listProcesses, parseProcessList, type ProcInfo } from '../src/orphans.js';
import { spawnLines } from '../src/proc.js';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (f: () => boolean, ms = 10_000) => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 100));
  return f();
};

describe('자손 프로세스 찾기', () => {
  it('목록을 읽고, 살아 있는 루트에서 부모보다 늦게 시작한 자식만 따라간다', () => {
    const list = parseProcessList(['10 1 1000 root.exe', '11 10 2000 child.exe', '12 99 2500 orphan.exe', '13 12 2600 grandchild.exe', '14 11 100 reused.exe', 'garbage'].join('\r\n'));
    expect(list).toHaveLength(5);
    // 14는 pid 11을 먼저 쓰던 프로세스의 자식 (11보다 먼저 시작). 99는 끝나서 목록에 없으니 따라가지 않는다
    expect(descendantsOf(list, [{ pid: 10, created: 1000 }, { pid: 99, created: 900 }]).map((p) => p.pid)).toEqual([11]);
    // 시작 시각이 다르면 같은 pid라도 다른 프로세스다
    expect(descendantsOf(list, [{ pid: 10, created: 1500 }])).toEqual([]);
  });
});

// Windows는 PID를 금방 다시 쓴다 (2026-12-11: 끝난 자손의 PID를 받은 남의 프로세스 아래 Claude Code·Codex·Unity를 자손으로 잡아 껐다)
describe('PID를 다시 받은 남의 프로세스', () => {
  const P = (pid: number, ppid: number, created: number): ProcInfo => ({ pid, ppid, created, name: `p${pid}.exe` });
  const pids = (list: ProcInfo[]) => list.map((p) => p.pid).sort((a, b) => a - b);

  it('끝난 자손의 PID를 받은 프로세스와 그 자식은 고르지 않는다', () => {
    // 루트 10 → 자손 X(100). X가 끝나고, 무관한 Q가 pid 100을 받아 자식 R(200)을 띄운다
    const t = new DescendantTracker(10, 1000, 1000);
    expect(pids(t.observe([P(10, 1, 1000), P(100, 10, 1100)], 2000))).toEqual([100]);
    expect(t.observe([P(10, 1, 1000), P(100, 7, 5000), P(200, 100, 5100)], 6000)).toEqual([]);
  });

  it('중간 프로세스가 먼저 끝나도 끝나기 전에 본 손자는 고른다 (M7)', () => {
    // 루트 10 → 중간 100 → 손자 200. 중간이 끝나고 루트도 끝난 뒤 손자만 남는다
    const t = new DescendantTracker(10, 1000, 1000);
    t.observe([P(10, 1, 1000), P(100, 10, 1100), P(200, 100, 1200)], 2000);
    t.rootExited(4000);
    expect(pids(t.observe([P(200, 100, 1200)], 5000))).toEqual([200]);
  });

  it('어떤 순서로 생기고 끝나고 PID를 다시 받아도 고른 것은 모두 루트의 자손이고, 루트의 자식·고른 것의 자식·전에 고른 것은 살아 있으면 고른다', () => {
    type Sim = ProcInfo & { parent: Sim | undefined; mine: boolean; alive: boolean };
    for (let seed = 1; seed <= 300; seed++) {
      let s = seed;
      const rand = (n: number) => ((s = (s * 1103515245 + 12345) % 2147483648), s % n);
      const sims: Sim[] = [];
      let now = 0;
      // pid를 열두 개만 돌려 써서 다시 받는 일이 잦게
      const spawn = (parent: Sim | undefined, mine: boolean): Sim | undefined => {
        const used = new Set(sims.filter((p) => p.alive).map((p) => p.pid));
        const free = Array.from({ length: 12 }, (_, i) => i + 2).filter((pid) => !used.has(pid));
        if (!free.length) return undefined;
        const p: Sim = { pid: free[rand(free.length)]!, ppid: parent?.pid ?? 0, created: (now += 1 + rand(5)), name: 'x.exe', parent, mine, alive: true };
        sims.push(p);
        return p;
      };
      const system = spawn(undefined, false)!;
      for (let i = 0; i < 3; i++) spawn(system, false);
      const root = spawn(system, false)!;
      const t = new DescendantTracker(root.pid, root.created, root.created);
      const picked = new Set<Sim>();
      const check = () => {
        const alive = sims.filter((p) => p.alive);
        const got = t.observe(
          alive.map(({ pid, ppid, created, name }) => ({ pid, ppid, created, name })),
          now,
        );
        const gotSims = new Set(got.map((g) => alive.find((p) => p.pid === g.pid)!));
        for (const g of gotSims) expect(g.mine, `seed ${seed}: 남의 프로세스 ${g.pid}(${g.created})를 골랐다`).toBe(true);
        for (const p of alive) {
          const must = p.parent === root || (p.parent !== undefined && gotSims.has(p.parent)) || picked.has(p);
          if (must) expect(gotSims.has(p), `seed ${seed}: 자손 ${p.pid}(${p.created})를 놓쳤다`).toBe(true);
        }
        for (const g of gotSims) picked.add(g);
      };
      for (let step = 0; step < 300; step++) {
        const alive = sims.filter((p) => p.alive);
        const r = rand(10);
        if (r < 4) {
          const parent = alive[rand(alive.length)]!;
          spawn(parent, parent === root || parent.mine);
        } else if (r < 7) {
          const others = alive.filter((p) => p !== system);
          const v = others[rand(others.length)];
          if (!v) continue;
          v.alive = false;
          now += 1;
          // 루트의 PID는 Node가 'exit'를 알릴 때까지 다른 프로세스에 가지 않는다 (libuv가 핸들을 쥠)
          if (v === root) t.rootExited(now);
        } else check();
      }
      check();
    }
  });
});

const win = process.platform === 'win32';

describe.skipIf(!win)('끝난 뒤 남은 프로세스 종료 (Windows)', { timeout: 60_000 }, () => {
  // 자식은 분리된 손자를 띄우고 바로 끝난다. 손자는 계속 돈다
  const LEAVE_GRANDCHILD = `
    const { spawn } = require('node:child_process');
    const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    g.unref();
    console.log(String(g.pid));
  `;

  it('spawnLines(reapOrphans)는 자식이 끝난 뒤 남은 손자를 종료한다', async () => {
    let grandchild = 0;
    const p = spawnLines({ command: process.execPath, args: ['-e', LEAVE_GRANDCHILD], cwd: process.cwd(), reapOrphans: true, onLine: (l) => (grandchild = Number(l)) });
    const r = await p.exit;
    expect(grandchild).toBeGreaterThan(0);
    expect(r.reaped?.some((x) => x.includes(` ${grandchild} (부모 `))).toBe(true);
    expect(await waitFor(() => !alive(grandchild))).toBe(true);
  });

  it('중간 프로세스가 먼저 끝나도 실행 중에 기록해 둔 자손으로 찾는다', async () => {
    // 자식 → 중간(손자를 띄우고 2초 뒤 끝남) → 손자(계속). 자식은 중간이 끝난 뒤 1초 더 있다가 끝난다
    const MIDDLE = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
      g.unref();
      console.log(String(g.pid));
      setTimeout(() => process.exit(0), 2000);
    `;
    const CHILD = `
      const { spawn } = require('node:child_process');
      const m = spawn(process.execPath, ['-e', ${JSON.stringify(MIDDLE)}], { stdio: ['ignore', 'pipe', 'ignore'] });
      m.stdout.on('data', (d) => process.stdout.write(d));
      m.on('exit', () => setTimeout(() => process.exit(0), 1000));
    `;
    const t0 = Date.now();
    let out = '';
    const child = spawn(process.execPath, ['-e', CHILD], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    const watch = new DescendantWatch(child.pid as number, t0, { firstMs: 400, everyMs: 400 });
    await new Promise((r) => child.on('exit', r));
    watch.rootExited();
    const grandchild = Number(out.trim());
    expect(alive(grandchild)).toBe(true);
    const tReap = Date.now();
    const reaped = await watch.reap();
    expect(reaped.map((p) => p.pid)).toContain(grandchild);
    expect(await waitFor(() => !alive(grandchild))).toBe(true);
    // 기록용 PowerShell도 남지 않는다 (목록을 읽는 PowerShell 자신은 reap 뒤에 시작하므로 뺀다)
    const samplers = async () => (await listProcesses()).filter((p) => p.ppid === process.pid && /powershell/i.test(p.name) && p.created < tReap).length;
    let left = await samplers();
    for (let i = 0; i < 20 && left > 0; i++) {
      await new Promise((r) => setTimeout(r, 250));
      left = await samplers();
    }
    expect(left).toBe(0);
  });
});
