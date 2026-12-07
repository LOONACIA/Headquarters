// 구독 사용량 추적: 언제 다시 읽는지, 읽지 못하면 무엇을 남기는지 (보여 주기만, 진행은 막지 않음).
import { afterEach, describe, expect, it } from 'vitest';
import type { SubscriptionUsage } from '@hq/core';
import { FakeAdapter } from '@hq/core/testing';
import { UsageTracker } from '../src/usage.js';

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
});
