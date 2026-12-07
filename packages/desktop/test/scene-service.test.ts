// 길드 장면은 서비스가 보내는 이벤트만으로 그린다: 서비스(@hq/service)를 가짜 길드원으로 돌려 장면을 복원해 본다.
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appPaths, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents, HqService, type Push } from '@hq/service';
import { buildScene, initialScene } from '../src/shared/scene.js';

beforeAll(() => {
  process.env.HQ_FAKE_DELAY_MS = '0';
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function setup() {
  const t = makeTempRepo({ 'README.md': '# 샘플\n' });
  const paths = appPaths(t.hqHome);
  const store = Store.open(paths.db);
  const pushes: Push[] = [];
  const service = new HqService({
    store,
    paths,
    adapters: createFakeAgents(),
    version: '0.0.0-test',
    fakeAgents: true,
    concurrency: 1,
    push: (p) => pushes.push(p),
    engine: { isAlive: (pid: number) => pid === process.pid },
    skillsDir: path.join(t.root, 'claude-skills'),
  });
  cleanups.push(async () => {
    await service.close();
    store.close();
    t.cleanup();
  });
  const draft = await service.call('projects.inspect', { path: t.repo });
  const project = await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
  /** 목표를 붙여 최종 결재까지 */
  const toFinal = async (goal: string) => {
    const run = await service.call('runs.create', { projectId: project.id, goal });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    expect((await service.call('runs.get', { runId: run.id })).run.status).toBe('awaiting_final_approval');
    return run;
  };
  return { service, pushes, toFinal };
}

describe('서비스 이벤트로 그리는 길드 장면', { timeout: 60_000 }, () => {
  it('머지까지 간 의뢰를 저장된 이벤트로 복원하면 모두 주점에서 축하한다', async () => {
    const { service, toFinal } = await setup();
    const run = await toFinal('가짜 의뢰');
    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
    await service.driver.whenIdle();
    const scene = buildScene(initialScene({ runId: run.id }), await service.call('runs.events', { runId: run.id }));
    expect(scene.status).toBe('done');
    expect(Object.values(scene.agents).every((a) => a.room === 'vault' && a.pose === 'celebrating')).toBe(true);
  });

  it('사용 한도로 쉬는 동안 도른은 여관에 있다', async () => {
    const { pushes, toFinal } = await setup();
    const run = await toFinal('[휴식] 쉬었다가 해 줘');
    const stored = pushes.flatMap((p) => (p.type === 'event' && p.event.runId === run.id ? [p.event] : []));
    const paused = stored.findIndex((e) => e.event.type === 'limit.paused');
    expect(paused).toBeGreaterThan(-1);
    expect(buildScene(initialScene({ runId: run.id }), stored.slice(0, paused + 1)).agents['codex']).toMatchObject({ room: 'inn', pose: 'resting' });
  });
});
