// 결재 대기와 알림거리: 서비스는 무엇을 알릴지만 데이터로 보낸다 (알림 글은 화면이 짓는다).
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appPaths, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents } from '../src/fake-agents.js';
import { nextWaiting, type WaitingGate } from '../src/protocol/attention.js';
import type { Push } from '../src/protocol/rpc.js';
import { HqService } from '../src/service.js';

beforeAll(() => {
  process.env.HQ_FAKE_DELAY_MS = '0';
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const w = (runId: string, since: number, gate: WaitingGate['gate'] = 'design'): WaitingGate => ({ runId, projectId: 'p', gate, title: `목표 ${runId}`, since });

describe('결재 대기', () => {
  it('다음 결재는 오래 기다린 것부터, 지금 보는 실행은 빼고', () => {
    const list = [w('b', 300), w('a', 100), w('c', 200)];
    expect(nextWaiting(list, null)?.runId).toBe('a');
    expect(nextWaiting(list, 'a')?.runId).toBe('c');
    expect(nextWaiting([w('a', 1)], 'a')).toBeNull();
    expect(nextWaiting([], null)).toBeNull();
  });
});

describe('서비스의 결재 대기와 알림거리', { timeout: 60_000 }, () => {
  it('결재를 기다리면 목록과 알림거리를 보내고, 결재하면 목록에서 빼고, 완료를 알린다. 취소는 알리지 않는다', async () => {
    const t = makeTempRepo({ 'README.md': '# 샘플\n' });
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
    const project = await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
    expect(await service.call('runs.attention', {})).toEqual([]);

    const a = await service.call('runs.create', { projectId: project.id, goal: '첫 목표: 안내 파일\n\n자세한 내용' });
    await service.driver.whenIdle();
    const b = await service.call('runs.create', { projectId: project.id, goal: '둘째 목표' });
    await service.driver.whenIdle();

    const waiting = await service.call('runs.attention', {});
    expect(waiting.map((x) => [x.runId, x.gate, x.title])).toEqual([
      [a.id, 'design', '첫 목표: 안내 파일'],
      [b.id, 'design', '둘째 목표'],
    ]);
    const attention = () => pushes.flatMap((p) => (p.type === 'attention' ? [p.waiting.map((x) => x.runId)] : []));
    expect(attention().at(-1)).toEqual([a.id, b.id]);
    const notices = () => pushes.flatMap((p) => (p.type === 'notice' ? [p.notice] : []));
    expect(notices()).toEqual([
      { kind: 'gate', runId: a.id, gate: 'design', title: '첫 목표: 안내 파일' },
      { kind: 'gate', runId: b.id, gate: 'design', title: '둘째 목표' },
    ]);

    // 결재하면 바로 목록에서 빠진다 (진행기가 돌기 전에도)
    await service.call('runs.decide', { runId: a.id, gate: 'design', decision: { action: 'approve' } });
    expect(attention().at(-1)).toEqual([b.id]);
    await service.driver.whenIdle();
    expect((await service.call('runs.attention', {})).map((x) => [x.runId, x.gate])).toEqual([
      [b.id, 'design'],
      [a.id, 'final'],
    ]);
    await service.call('runs.decide', { runId: a.id, gate: 'final', decision: { action: 'merge' } });
    await service.driver.whenIdle();
    expect(notices().map((n) => [n.kind, n.runId, 'gate' in n ? n.gate : null])).toEqual([
      ['gate', a.id, 'design'],
      ['gate', b.id, 'design'],
      ['gate', a.id, 'final'],
      ['done', a.id, null],
    ]);
    await service.call('runs.decide', { runId: b.id, gate: 'design', decision: { action: 'cancel' } });
    await service.driver.whenIdle();
    expect(notices()).toHaveLength(4);
    expect(attention().at(-1)).toEqual([]);
  });
});
