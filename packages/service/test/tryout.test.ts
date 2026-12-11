// 직접 써 보기: 최종 결재를 기다리는 의뢰의 작업 폴더에서 개발 서버를 띄우고, 결재·철회 전에 끈다
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { acquireDevServerPort, appPaths, Engine, killProcesses, listProcesses, portInUse, Store, TryOuts } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents } from '../src/fake-agents.js';
import { HqService } from '../src/service.js';
import type { Push, TryOutState } from '../src/protocol/rpc.js';

beforeAll(() => {
  process.env.HQ_FAKE_DELAY_MS = '0';
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

// 작업 폴더의 hq-fake.md를 그대로 돌려주는 작은 서버 (어느 폴더에서 떴는지 응답으로 안다)
const SERVE = `import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
createServer((q, s) => s.end(existsSync('hq-fake.md') ? readFileSync('hq-fake.md') : 'none')).listen(Number(process.argv[2]), '127.0.0.1');
// 둘째 인자가 있으면 그만큼 뒤에 스스로 끝난다 (오류로 죽은 개발 서버)
if (process.argv[3]) setTimeout(() => process.exit(3), Number(process.argv[3]));
`;
// 연결은 받지만 응답하지 않는 서버 (첫 컴파일 중인 개발 서버): 띄우는 중에 머문다
const SLOW = `import net from 'node:net';
net.createServer(() => {}).listen(Number(process.argv[2]), '127.0.0.1');
`;
// 앱: pid를 적고 정해진 시간 동안 산다. 감정의 앱 창 찍기(써 보기가 아닌 APPDATA)에서는 바로 끝난다
const APP = `import { writeFileSync } from 'node:fs';
if (!/try-out/.test(process.env.APPDATA ?? '')) process.exit(0);
writeFileSync('app.pid', String(process.pid));
setTimeout(() => {}, Number(process.argv[2] ?? 60000));
`;
// 실행기: 앱을 떼어 띄우고 곧바로 끝난다 (Squirrel `Update.exe --processStart app.exe`처럼). 부모·자식 연결로는 앱을 찾지 못한다
const LAUNCH = `import { spawn } from 'node:child_process';
spawn(process.execPath, process.argv.slice(2), { detached: true, stdio: 'ignore' }).unref();
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function toFinalGate(o: { devServer?: boolean; devCommand?: (port: number) => string; desktopApp?: string } = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const url = `http://127.0.0.1:${port}/`;
  const t = makeTempRepo({ 'README.md': '# 샘플\n', 'serve.mjs': SERVE, 'slow.mjs': SLOW, 'app.mjs': APP, 'launch.mjs': LAUNCH });
  const paths = appPaths(t.hqHome);
  const store = Store.open(paths.db);
  const pushes: Push[] = [];
  const service = new HqService({ store, paths, adapters: createFakeAgents(), version: '0.0.0-test', fakeAgents: true, concurrency: 1, push: (p) => pushes.push(p), engine: { isAlive: (pid: number) => pid === process.pid } });
  cleanups.push(async () => {
    await service.close();
    store.close();
    t.cleanup();
  });
  const draft = await service.call('projects.inspect', { path: t.repo });
  const config = {
    ...(o.devServer === false ? {} : { devServer: { command: o.devCommand?.(port) ?? `node serve.mjs ${port}`, url } }),
    ...(o.desktopApp ? { desktopApp: { command: o.desktopApp } } : {}),
  };
  const project = await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config });
  const run = await service.call('runs.create', { projectId: project.id, goal: '써 볼 파일을 만들어 줘' });
  await service.driver.whenIdle();
  await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
  await service.driver.whenIdle();
  const detail = await service.call('runs.get', { runId: run.id });
  expect(detail.run.status).toBe('awaiting_final_approval');
  const states = () => pushes.flatMap((p) => (p.type === 'tryout' && p.state.runId === run.id ? [p.state] : []));
  const until = async (fn: (s: TryOutState) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const s = (await service.call('runs.get', { runId: run.id })).tryOut;
      if (s && fn(s)) return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`기다리던 상태가 오지 않음: ${JSON.stringify(states().at(-1))}`);
  };
  return { t, store, service, run, url, port, worktree: detail.run.worktreePath!, states, until };
}

describe('직접 써 보기', { timeout: 60_000 }, () => {
  it('작업 폴더에서 개발 서버를 띄우고, 머지하기 전에 끈다', async () => {
    const { service, run, url, worktree, states, until } = await toFinalGate();
    expect(existsSync(worktree)).toBe(true);
    const first = await service.call('runs.tryOut', { runId: run.id });
    expect(first).toMatchObject({ kind: 'web', status: 'starting', url });
    // 띄우는 중에 다시 눌러도 하나만
    expect((await service.call('runs.tryOut', { runId: run.id })).startedAt).toBe(first.startedAt);
    await until((s) => s.status === 'running');
    // 이 의뢰의 작업 폴더에서 떴다 (구현이 만든 파일을 돌려줌)
    expect(await (await fetch(url)).text()).toContain('써 볼 파일을 만들어 줘');

    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
    expect(await portInUse(url)).toBe(false);
    expect((await service.call('runs.get', { runId: run.id })).tryOut).toMatchObject({ status: 'stopped', reason: 'decided' });
    await service.driver.whenIdle();
    const after = await service.call('runs.get', { runId: run.id });
    expect(after.run.status).toBe('done');
    // 서버가 폴더를 붙잡지 않아서 엔진이 작업 폴더를 지웠다
    expect(existsSync(worktree)).toBe(false);
    expect(states().map((s) => s.status)).toEqual(['starting', 'running', 'stopped']);
  });

  it('멈추기, 철회 전 끄기, 최종 결재가 아니면 거절', async () => {
    const { service, run, url, until } = await toFinalGate();
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    await service.call('runs.stopTryOut', { runId: run.id });
    expect(await portInUse(url)).toBe(false);
    expect((await service.call('runs.get', { runId: run.id })).tryOut).toMatchObject({ status: 'stopped', reason: 'manual' });

    // 다시 띄울 수 있다
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'cancel' } });
    expect(await portInUse(url)).toBe(false);
    await service.driver.whenIdle();
    await expect(service.call('runs.tryOut', { runId: run.id })).rejects.toThrow(/최종 결재를 기다리는 실행만/);
  });

  it('띄우는 중에 결재해도 서버가 남지 않는다', async () => {
    const { service, run, url } = await toFinalGate();
    await service.call('runs.tryOut', { runId: run.id });
    // 준비되기를 기다리지 않고 바로 결재
    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
    expect(await portInUse(url)).toBe(false);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await portInUse(url)).toBe(false);
  });

  it('개발 서버가 뜨지 못하면 실패와 이유', async () => {
    const { service, run, until } = await toFinalGate();
    // 같은 포트를 누가 이미 쓰고 있으면 엔진과 같은 이유로 실패한다
    const { createServer } = await import('node:http');
    const busy = createServer((_q, s) => s.end('other'));
    const detail = await service.call('runs.get', { runId: run.id });
    const port = Number(new URL(detail.run.config.devServer!.url).port);
    await new Promise<void>((r) => busy.listen(port, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => busy.close(() => r())));
    await service.call('runs.tryOut', { runId: run.id });
    const s = await until((x) => x.status === 'failed');
    expect(s).toMatchObject({ reason: 'failed', note: expect.any(String) });
  });

  it('설정에 개발 서버도 앱도 없으면 거절', async () => {
    const { service, run } = await toFinalGate({ devServer: false });
    await expect(service.call('runs.tryOut', { runId: run.id })).rejects.toThrow(/개발 서버나 데스크톱 앱/);
    expect((await service.call('runs.get', { runId: run.id })).tryOut).toBeNull();
  });

  it('데스크톱 앱: 띄우고, 앱이 스스로 끝나면 꺼짐으로', async () => {
    const { service, run, until } = await toFinalGate({ devServer: false, desktopApp: 'node -e "setTimeout(() => {}, 600)"' });
    expect(await service.call('runs.tryOut', { runId: run.id })).toMatchObject({ kind: 'app', url: null });
    const s = await until((x) => x.status === 'stopped');
    expect(s.reason).toBe('exited');
  });

  it('끄는 중에 철회해도 끄기가 끝난 뒤에 진행하고, 끄는 동안 다시 띄우지 않는다', async () => {
    const { service, run, worktree } = await toFinalGate({ devCommand: (port) => `node slow.mjs ${port}` });
    await service.call('runs.tryOut', { runId: run.id });
    await sleep(1500);
    expect((await service.call('runs.get', { runId: run.id })).tryOut?.status).toBe('starting');
    const stopping = service.call('runs.stopTryOut', { runId: run.id });
    await expect(service.call('runs.tryOut', { runId: run.id })).rejects.toThrow(/끄는 중/);
    // 같은 끄기를 기다린 뒤 철회한다: 서버가 폴더를 붙잡지 않아 엔진이 작업 폴더를 지운다
    await service.call('runs.cancel', { runId: run.id });
    await stopping;
    await service.driver.whenIdle();
    expect((await service.call('runs.get', { runId: run.id })).run.status).toBe('cancelled');
    expect(existsSync(worktree)).toBe(false);
  });

  it('결재를 처리하는 동안에는 띄우지 않는다', async () => {
    const { service, run, url, until } = await toFinalGate();
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    const deciding = service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
    await expect(service.call('runs.tryOut', { runId: run.id })).rejects.toThrow(/결재를 처리하는 중/);
    await deciding;
    await expect(service.call('runs.tryOut', { runId: run.id })).rejects.toThrow(/결재를 처리하는 중|최종 결재를 기다리는 실행만/);
    await service.driver.whenIdle();
    expect(await portInUse(url)).toBe(false);
    expect((await service.call('runs.get', { runId: run.id })).run.status).toBe('done');
  });

  it('개발 서버가 스스로 끝나면 실패로 바꾸고 포트 차례를 돌려준다', async () => {
    const { service, run, url, until } = await toFinalGate({ devCommand: (port) => `node serve.mjs ${port} 1500` });
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    const s = await until((x) => x.status !== 'running');
    expect(s).toMatchObject({ status: 'failed', reason: 'failed' });
    await sleep(1000);
    // 같은 주소의 감정이 기다리지 않는다
    let waited = false;
    const release = await acquireDevServerPort(url, { onWait: () => (waited = true) });
    release();
    expect(waited).toBe(false);
  });

  it('다시 최종 결재로 오면 지난 회차의 끈 이유를 지운다', async () => {
    const { service, run, until } = await toFinalGate();
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'rework', feedback: '한 줄 더' } });
    expect((await service.call('runs.get', { runId: run.id })).tryOut?.reason).toBe('decided');
    await service.driver.whenIdle();
    const again = await service.call('runs.get', { runId: run.id });
    expect(again.run.status).toBe('awaiting_final_approval');
    await until((s) => s.note === null);
    expect(again.tryOut?.status).toBe('stopped');
  });

  it('다른 프로세스(CLI)에서 철회해도 끄고, 남은 작업 폴더를 지운다', async () => {
    const { t, service, run, url, worktree, until } = await toFinalGate();
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    const paths = appPaths(t.hqHome);
    const store2 = Store.open(paths.db);
    cleanups.push(() => store2.close());
    const engine2 = new Engine({ store: store2, paths, adapters: createFakeAgents() });
    expect(engine2.requestCancel(run.id)).toMatchObject({ state: 'cancelled' });
    const s = await until((x) => x.status === 'stopped');
    expect(s.reason).toBe('elsewhere');
    for (let i = 0; i < 50 && (await portInUse(url)); i++) await sleep(100);
    expect(await portInUse(url)).toBe(false);
    for (let i = 0; i < 50 && existsSync(worktree); i++) await sleep(100);
    expect(existsSync(worktree)).toBe(false);
  });

  it.runIf(process.platform === 'win32')('실행기형 앱 명령: 실행기가 앱을 띄우고 곧바로 끝나도 앱이 남으면 켜진 것으로, 결재하면 그 앱도 끈다', async () => {
    const { service, run, worktree, until } = await toFinalGate({ devServer: false, desktopApp: 'node launch.mjs app.mjs 60000' });
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    const pidFile = path.join(worktree, 'app.pid');
    for (let i = 0; i < 50 && !existsSync(pidFile); i++) await sleep(100);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await sleep(3000);
    // 명령(cmd)은 이미 끝났지만 앱이 살아 있다
    expect(alive(pid)).toBe(true);
    expect((await service.call('runs.get', { runId: run.id })).tryOut?.status).toBe('running');
    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'cancel' } });
    expect(alive(pid)).toBe(false);
    await service.driver.whenIdle();
    expect(existsSync(worktree)).toBe(false);
  });

  it.runIf(process.platform === 'win32')('실행기형 앱 명령: 띄운 앱을 닫으면 꺼짐으로', async () => {
    const { service, run, until } = await toFinalGate({ devServer: false, desktopApp: 'node launch.mjs app.mjs 2500' });
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    await sleep(1500);
    expect((await service.call('runs.get', { runId: run.id })).tryOut?.status).toBe('running');
    const s = await until((x) => x.status === 'stopped');
    expect(s.reason).toBe('exited');
  });
});

describe('백엔드가 비정상으로 끝난 뒤', { timeout: 60_000 }, () => {
  it.runIf(process.platform === 'win32')('pid 기록이 남은 써 보기 프로세스를 정리한다 (띄운 프로세스가 끝났어도 그 동안 띄운 자식은 끄고, pid를 다시 받은 남의 프로세스는 건드리지 않는다)', async () => {
    const t = makeTempRepo({ 'README.md': '# 샘플\n' });
    cleanups.push(() => t.cleanup());
    const dir = (id: string) => path.join(t.hqHome, 'runs', id, 'try-out');
    const keep = (ms: number) => spawn(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { stdio: 'ignore' });
    // 분리된 자식(pid를 출력)을 띄우고 계속 도는 프로세스
    const withChild = () => {
      const p = spawn(process.execPath, ['-e', "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' }); console.log(c.pid); setTimeout(() => {}, 60000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
      const child = new Promise<number>((r) => p.stdout.once('data', (d: Buffer) => r(Number(String(d).trim()))));
      return { p, child };
    };
    // 기록보다 먼저 시작한 자식: 그 pid를 먼저 쓰던 남의 프로세스가 남긴 것으로 본다
    const early = withChild();
    const earlyChild = await early.child;
    await sleep(300);
    const since = Date.now();
    early.p.kill();
    // 남은 써 보기: 띄운 프로세스가 아직 살아 있음
    const leftover = keep(60_000);
    const other = keep(60_000);
    // 엔진과 함께 끝난 cmd 아래의 개발 서버: 띄운 프로세스는 끝났고 그 자식이 남음
    const dead = withChild();
    const server = await dead.child;
    await sleep(300);
    const aliveBy = Date.now();
    dead.p.kill();
    await sleep(300);
    // aliveBy 뒤에 시작한 프로세스와 그 자식: 끝난 프로세스의 pid를 다시 받은 남의 것으로 본다
    const reuser = withChild();
    const reuserChild = await reuser.child;
    // 분리된 자식은 핸들이 없어 그 pid를 남이 받았을 수 있다: pid와 시작 시각이 맞을 때만 끈다
    const parentOf = new Map([
      [server, dead.p.pid],
      [reuserChild, reuser.p.pid],
      [earlyChild, early.p.pid],
    ]);
    const detached = (await listProcesses()).filter((p) => parentOf.get(p.pid) === p.ppid);
    expect(detached).toHaveLength(3);
    cleanups.push(async () => {
      await killProcesses(detached);
      leftover.kill();
      other.kill();
      reuser.p.kill();
    });
    for (const [id, rec] of [
      ['r1', { pid: leftover.pid, since }],
      // 기록보다 먼저 시작한 프로세스: 같은 pid를 다시 받은 남의 프로세스로 본다
      ['r2', { pid: other.pid, since: Date.now() + 60_000 }],
      ['r3', { pid: dead.p.pid, since, aliveBy }],
      ['r4', { pid: reuser.p.pid, since, aliveBy }],
      ['r5', { pid: early.p.pid, since, aliveBy }],
    ] as const) {
      mkdirSync(dir(id), { recursive: true });
      writeFileSync(path.join(dir(id), 'pid.json'), JSON.stringify(rec));
    }
    await sleep(500);
    const tryOuts = new TryOuts({ logDir: dir, onChange: () => {} });
    expect(await tryOuts.recover(['r1', 'r2', 'r3', 'r4', 'r5', 'r6'])).toBe(2);
    await sleep(500);
    expect(alive(leftover.pid!)).toBe(false);
    expect(alive(server)).toBe(false);
    expect(alive(other.pid!)).toBe(true);
    expect(alive(reuser.p.pid!)).toBe(true);
    expect(alive(reuserChild)).toBe(true);
    expect(alive(earlyChild)).toBe(true);
    for (const id of ['r1', 'r2', 'r3', 'r4', 'r5']) expect(existsSync(path.join(dir(id), 'pid.json'))).toBe(false);
  });
});
