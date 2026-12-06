// 구독 사용량 추적: 언제 다시 읽는지, 읽지 못하면 무엇을 남기는지, 화면에 알리는지 (보여 주기만, 진행은 막지 않음).
import { afterEach, describe, expect, it } from 'vitest';
import { appPaths, Store, type SubscriptionUsage } from '@hq/core';
import { FakeAdapter, makeTempRepo } from '@hq/core/testing';
import { createFakeAgents } from '../src/backend/fake-agents.js';
import { HqService } from '../src/backend/service.js';
import { UsageTracker } from '../src/backend/usage.js';
import type { Push } from '../src/shared/rpc.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function agent(id: string, read: (n: number) => SubscriptionUsage | Error) {
  const a = new FakeAdapter(id, () => ({}));
  let calls = 0;
  a.readUsage = () => {
    calls += 1;
    const r = read(calls);
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  };
  return { a, calls: () => calls };
}

const usage = (agentId: string, used: number, checkedAt = 0): SubscriptionUsage => ({ agent: agentId, ok: true, checkedAt, windows: [{ label: '5시간', usedPercent: used, resetsAt: null }] });

describe('UsageTracker', () => {
  it('처음과 오래됐을 때만 읽고, 다시 확인은 바로 읽는다', async () => {
    let now = 1_000;
    const claude = agent('claude-code', (n) => usage('claude-code', n * 10, now));
    const plain = new FakeAdapter('antigravity', () => ({}));
    const changes: SubscriptionUsage[][] = [];
    const t = new UsageTracker({ adapters: { 'claude-code': claude.a, antigravity: plain }, onChange: (u) => changes.push(u), now: () => now, staleMs: 600_000, minIntervalMs: 60_000, periodMs: 0 });
    expect(t.agents()).toEqual(['claude-code']);
    expect(t.list()).toEqual([]);

    expect(await t.current()).toEqual([usage('claude-code', 10, 1_000)]);
    now += 300_000;
    await t.current();
    expect(claude.calls()).toBe(1);
    now += 300_000;
    expect((await t.current())[0]?.windows[0]?.usedPercent).toBe(20);
    // 최근에 물었으면 건너뛰고, force면 바로
    await t.refresh();
    expect(claude.calls()).toBe(2);
    await t.refresh({ force: true });
    expect(claude.calls()).toBe(3);
    expect(changes.map((c) => c[0]?.windows[0]?.usedPercent)).toEqual([10, 20, 30]);
  });

  it('동시에 물으면 한 번만 읽는다', async () => {
    let release: () => void = () => {};
    const a = new FakeAdapter('codex', () => ({}));
    let calls = 0;
    a.readUsage = () => ((calls += 1), new Promise((r) => (release = () => r(usage('codex', 5)))));
    const t = new UsageTracker({ adapters: { codex: a }, onChange: () => {}, periodMs: 0 });
    const both = Promise.all([t.refresh({ force: true }), t.refresh({ force: true }), t.current()]);
    await sleep(0);
    release();
    await both;
    expect(calls).toBe(1);
  });

  it('읽지 못하면 앞서 읽은 값은 남기고 오류를 붙인다. 처음부터 못 읽으면 오류만', async () => {
    const codex = agent('codex', (n) => (n === 1 ? usage('codex', 40, 7) : n === 2 ? new Error('app-server 없음') : { agent: 'codex', ok: false, windows: [], checkedAt: 9, error: '로그인 필요' }));
    const agy = agent('antigravity', () => new Error('agy 없음'));
    const t = new UsageTracker({ adapters: { codex: codex.a, antigravity: agy.a }, onChange: () => {}, periodMs: 0 });
    await t.refresh({ force: true });
    await t.refresh({ force: true, agents: ['codex'] });
    expect(t.list()).toEqual([
      { agent: 'codex', ok: false, checkedAt: 7, windows: [{ label: '5시간', usedPercent: 40, resetsAt: null }], error: 'app-server 없음' },
      { agent: 'antigravity', ok: false, windows: [], checkedAt: expect.any(Number), error: 'agy 없음' },
    ]);
    await t.refresh({ force: true, agents: ['codex'] });
    expect(t.list()[0]).toMatchObject({ ok: false, checkedAt: 7, error: '로그인 필요', windows: [{ usedPercent: 40 }] });
  });

  it('단계가 끝나면 잠시 뒤 그 길드원만 한 번 읽는다', async () => {
    const claude = agent('claude-code', () => usage('claude-code', 1));
    const codex = agent('codex', () => usage('codex', 1));
    const t = new UsageTracker({ adapters: { 'claude-code': claude.a, codex: codex.a }, onChange: () => {}, afterStageMs: 20, minIntervalMs: 0, periodMs: 0 });
    cleanups.push(() => t.stop());
    t.afterStage('codex');
    t.afterStage('codex');
    t.afterStage('unknown');
    await sleep(80);
    expect([claude.calls(), codex.calls()]).toEqual([0, 1]);
  });
});

describe('데스크톱 백엔드의 구독 사용량', { timeout: 60_000 }, () => {
  it('agents.usage로 읽고, 다시 확인하면 화면에 알리고, 단계가 끝나면 그 길드원을 다시 읽는다', async () => {
    process.env.HQ_FAKE_DELAY_MS = '0';
    const t = makeTempRepo({ 'README.md': '# 샘플\n' });
    const paths = appPaths(t.hqHome);
    const store = Store.open(paths.db);
    const pushes: Push[] = [];
    const adapters = createFakeAgents();
    const reads: string[] = [];
    for (const [id, a] of Object.entries(adapters)) {
      const read = a.readUsage!.bind(a);
      a.readUsage = () => (reads.push(id), read());
    }
    const service = new HqService({ store, paths, adapters, version: '0.0.0-test', fakeAgents: true, concurrency: 1, push: (p) => pushes.push(p), usage: { afterStageMs: 10, minIntervalMs: 0 }, engine: { isAlive: (pid: number) => pid === process.pid } });
    cleanups.push(async () => {
      await service.close();
      store.close();
      t.cleanup();
    });

    const first = await service.call('agents.usage', {});
    expect(first.map((u) => [u.agent, u.windows.map((w) => `${w.label} ${w.usedPercent}`)])).toEqual([
      ['claude-code', ['5시간 35', '주간 62']],
      ['codex', ['5시간 12', '주간 86']],
      ['antigravity', ['5시간 0', '주간 8']],
    ]);
    await service.call('agents.usage', {});
    expect(reads).toHaveLength(3);
    await service.call('agents.usage', { refresh: true });
    expect(reads).toHaveLength(6);
    // 바뀐 것이 있을 때만 화면에 알린다 (가짜 값은 읽은 시각만 바뀜)
    const pushed = pushes.flatMap((p) => (p.type === 'usage' ? [p.usage] : []));
    expect(pushed.length).toBeGreaterThanOrEqual(1);
    expect(pushed.at(-1)?.map((u) => u.agent)).toEqual(['claude-code', 'codex', 'antigravity']);

    // 의뢰를 붙이면 엘린의 설계 단계가 끝난 뒤 엘린만 다시 읽는다
    reads.length = 0;
    const draft = await service.call('projects.inspect', { path: t.repo });
    await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
    await service.call('runs.create', { projectId: draft.id, goal: '사용량 점검' });
    for (let i = 0; i < 100 && !reads.includes('claude-code'); i++) await sleep(50);
    expect(reads).toContain('claude-code');
  });
});
