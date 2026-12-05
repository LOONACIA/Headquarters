// 끝난 자식이 남긴 손자 프로세스 정리 (M7에서 발견: Codex 명령 실행기가 worktree를 붙잡음)
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { descendantsOf, DescendantWatch, listProcesses, parseProcessList } from '../src/orphans.js';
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
  it('목록을 읽고, 끝난 부모를 거쳐도 자손을 찾고, 오래된 PID는 건너뛴다', () => {
    const list = parseProcessList(['10 1 1000 root.exe', '11 10 2000 child.exe', '12 99 2500 orphan.exe', '13 12 2600 grandchild.exe', '14 11 100 reused.exe', 'garbage'].join('\r\n'));
    expect(list).toHaveLength(5);
    // 99는 이미 끝난 중간 프로세스 (목록에 없음). 기록해 둔 PID로 넘기면 그 자식을 찾는다
    expect(descendantsOf(list, [10], 1500).map((p) => p.pid)).toEqual([11]);
    expect(descendantsOf(list, [10, 99], 1500).map((p) => p.pid).sort()).toEqual([11, 12, 13]);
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
    expect(r.reaped?.some((x) => x.endsWith(` ${grandchild}`))).toBe(true);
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
