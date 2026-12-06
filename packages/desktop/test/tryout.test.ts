// 직접 써 보기: 최종 결재를 기다리는 의뢰의 작업 폴더에서 개발 서버를 띄우고, 결재·철회 전에 끈다
import { existsSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appPaths, portInUse, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents } from '../src/backend/fake-agents.js';
import { HqService } from '../src/backend/service.js';
import type { Push, TryOutState } from '../src/shared/rpc.js';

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
`;

async function toFinalGate(o: { devServer?: boolean; desktopApp?: string } = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const url = `http://127.0.0.1:${port}/`;
  const t = makeTempRepo({ 'README.md': '# 샘플\n', 'serve.mjs': SERVE });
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
    ...(o.devServer === false ? {} : { devServer: { command: `node serve.mjs ${port}`, url } }),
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
    expect(Date.parse(first.stopsAt) - Date.parse(first.startedAt)).toBe(30 * 60_000);

    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
    expect(await portInUse(url)).toBe(false);
    expect((await service.call('runs.get', { runId: run.id })).tryOut).toMatchObject({ status: 'stopped', note: '결재해서 껐습니다' });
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
    expect((await service.call('runs.get', { runId: run.id })).tryOut).toMatchObject({ status: 'stopped', note: '길드장이 껐습니다' });

    // 다시 띄울 수 있다
    await service.call('runs.tryOut', { runId: run.id });
    await until((s) => s.status === 'running');
    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'cancel' } });
    expect(await portInUse(url)).toBe(false);
    await service.driver.whenIdle();
    await expect(service.call('runs.tryOut', { runId: run.id })).rejects.toThrow(/최종 결재를 기다리는 의뢰만/);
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
    const { t, service, run, until } = await toFinalGate();
    // 같은 포트를 누가 이미 쓰고 있으면 엔진과 같은 이유로 실패한다
    const { createServer } = await import('node:http');
    const busy = createServer((_q, s) => s.end('other'));
    const detail = await service.call('runs.get', { runId: run.id });
    const port = Number(new URL(detail.run.config.devServer!.url).port);
    await new Promise<void>((r) => busy.listen(port, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => busy.close(() => r())));
    await service.call('runs.tryOut', { runId: run.id });
    const s = await until((x) => x.status === 'failed');
    expect(s.note).toMatch(/이미 .*쓰고 있어/);
    expect(t.repo).toBeTruthy();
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
    expect(s.note).toBe('앱을 닫았습니다');
  });
});
