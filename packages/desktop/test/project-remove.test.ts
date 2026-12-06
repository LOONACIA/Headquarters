// 데스크톱 백엔드의 거래처 지우기: 끝나지 않은 의뢰가 있으면 거절, 철회한 뒤에는 지운다
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appPaths, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents } from '../src/backend/fake-agents.js';
import { HqService } from '../src/backend/service.js';

beforeAll(() => {
  process.env.HQ_FAKE_DELAY_MS = '0';
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

describe('데스크톱 백엔드의 거래처 지우기', { timeout: 60_000 }, () => {
  it('결재를 기다리는 의뢰가 있으면 거절하고, 철회한 뒤에는 거래처와 기록을 지운다', async () => {
    const t = makeTempRepo({ 'README.md': '# 샘플\n' });
    const paths = appPaths(t.hqHome);
    const store = Store.open(paths.db);
    const service = new HqService({ store, paths, adapters: createFakeAgents(), version: '0.0.0-test', fakeAgents: true, concurrency: 1, push: () => {}, engine: { isAlive: (pid: number) => pid === process.pid } });
    cleanups.push(async () => {
      await service.close();
      store.close();
      t.cleanup();
    });
    const draft = await service.call('projects.inspect', { path: t.repo });
    const project = await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
    const run = await service.call('runs.create', { projectId: project.id, goal: '가짜 파일을 만들어 줘' });
    await service.driver.whenIdle();
    expect((await service.call('runs.get', { runId: run.id })).gateView?.gate).toBe('design');

    await expect(service.call('projects.remove', { id: project.id })).rejects.toThrow(/끝나지 않은 의뢰 1건/);
    expect(await service.call('projects.list', {})).toHaveLength(1);

    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'cancel' } });
    await service.driver.whenIdle();
    expect((await service.call('runs.get', { runId: run.id })).run.status).toBe('cancelled');

    expect(await service.call('projects.remove', { id: project.id })).toEqual({ runs: 1, worktrees: 0, warnings: [] });
    expect(await service.call('projects.list', {})).toEqual([]);
    expect(await service.call('runs.list', {})).toEqual([]);
    // 같은 저장소를 다시 등록할 수 있다
    expect((await service.call('projects.inspect', { path: t.repo })).existing).toBeFalsy();
  });
});
