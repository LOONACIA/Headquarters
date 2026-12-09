// driveRun: CLI와 데스크톱 진행기가 함께 쓰는 진행 규칙 (게이트, 사용 한도 자동 재개, 중단)
import { describe, expect, it } from 'vitest';
import { driveRun, Engine } from '@hq/core';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, type Harness } from './harness.js';

const OTHER_PID = 424_242;

/** 다른 hq 프로세스의 엔진 (같은 DB, 다른 pid) */
function otherProcess(h: Harness): Engine {
  return new Engine({ store: h.store, adapters: {}, paths: h.engine.paths, pid: OTHER_PID, isAlive: (pid) => pid === process.pid || pid === OTHER_PID });
}

describe('driveRun', { timeout: 30_000 }, () => {
  it('결재에서 멈추고, 결정 뒤 다시 부르면 다음 결재까지 간다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '수량 세기');
    const first = await driveRun(h.engine, run.id);
    expect(first).toMatchObject({ kind: 'gate', gate: 'design', run: { status: 'awaiting_design_approval' } });
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const second = await driveRun(h.engine, run.id);
    expect(second).toMatchObject({ kind: 'gate', gate: 'final' });
  });

  it('최종 결재 뒤에는 끝(ended)으로 돌려준다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '수량 세기');
    await driveRun(h.engine, run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await driveRun(h.engine, run.id);
    h.engine.submitDecision(run.id, 'final', { action: 'cancel' });
    const stop = await driveRun(h.engine, run.id);
    expect(stop).toMatchObject({ kind: 'ended', run: { status: 'cancelled' } });
  });

  it('사용 한도에 걸리면 재개 시각을 알리고 기다렸다가 이어 간다', async () => {
    const h = harness({
      design: (_req, call) => (call === 1 ? { outcome: 'limit', limit: { resetAt: Date.now() + 1_000, detail: '5시간 한도' } } : { structured: DESIGN }),
    });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    const waits: number[] = [];
    const stop = await driveRun(h.engine, run.id, { resumeMarginMs: 0, onWaitResume: (r, at) => (expect(r.status).toBe('paused_usage_limit'), waits.push(at)) });
    expect(stop).toMatchObject({ kind: 'gate', gate: 'design' });
    expect(waits).toHaveLength(1);
    expect(h.claude.requests).toHaveLength(2);
    expect(h.events.map((e) => e.type)).toContain('limit.resumed');
  });

  it('재개 시각을 모르면 기다리지 않고 paused로 돌려준다', async () => {
    const h = harness({ design: () => ({ outcome: 'limit', limit: { detail: '한도' } }) });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    let waited = false;
    const stop = await driveRun(h.engine, run.id, { onWaitResume: () => (waited = true) });
    expect(stop).toMatchObject({ kind: 'paused', run: { status: 'paused_usage_limit', pausedUntil: null } });
    expect(waited).toBe(false);
    expect(h.claude.requests).toHaveLength(1);
  });

  it('재개를 기다리는 중에 중단 신호가 오면 waiting으로 돌려주고 상태는 그대로', async () => {
    const h = harness({ design: () => ({ outcome: 'limit', limit: { resetAt: Date.now() + 60_000, detail: '한도' } }) });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    const ac = new AbortController();
    const stop = await driveRun(h.engine, run.id, { signal: ac.signal, onWaitResume: () => setTimeout(() => ac.abort(), 50) });
    expect(stop).toMatchObject({ kind: 'interrupted', waiting: true, run: { status: 'paused_usage_limit' } });
  });

  it('재개를 기다리는 동안 다른 곳에서 취소하면 끝(ended)으로 돌려준다', async () => {
    const h = harness({ design: () => ({ outcome: 'limit', limit: { resetAt: Date.now() + 60_000, detail: '한도' } }) });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    const stop = await driveRun(h.engine, run.id, { onWaitResume: () => void setTimeout(() => otherProcess(h).requestCancel(run.id), 50) });
    expect(stop).toMatchObject({ kind: 'ended', run: { status: 'cancelled' } });
  });

  it('쉬는 틈에 멈추기: 도는 단계는 끝까지 하고 다음 단계 전에 멈추며, 다시 부르면 그다음 단계부터 이어 간다', async () => {
    const pause = new AbortController();
    const h = harness({
      // 구현 중에 멈추라고 함: 구현은 끝까지 하고(중단 없음) 검사 단계를 시작하지 않아야 한다
      implement: async (req) => {
        pause.abort();
        await new Promise((r) => setTimeout(r, 100));
        return { structured: IMPLEMENTED, act: () => implementItemCount(req) };
      },
    });
    const run = h.engine.createRun('sample', '수량 세기');
    await driveRun(h.engine, run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const stop = await driveRun(h.engine, run.id, { pause: pause.signal });
    expect(stop).toMatchObject({ kind: 'interrupted', waiting: false });
    const stages = h.store.listStages(run.id);
    expect(stages.filter((s) => s.kind === 'implement').map((s) => s.status)).toEqual(['succeeded']);
    expect(stages.filter((s) => s.status === 'interrupted' || s.status === 'running')).toEqual([]);
    expect(stages.some((s) => s.kind === 'checks' || s.kind === 'verify')).toBe(false);
    expect(h.codex.requests).toHaveLength(1);
    // 새 엔진(다음 프로세스)이 이어 가면 구현을 다시 하지 않고 최종 결재까지
    const next = await driveRun(h.reopen(), run.id);
    expect(next).toMatchObject({ kind: 'gate', gate: 'final' });
    expect(h.codex.requests).toHaveLength(1);
  });

  it('쉬는 틈에 멈추기는 사용 한도 재개를 기다리는 중이면 바로 멈추고 상태는 그대로', async () => {
    const h = harness({ design: () => ({ outcome: 'limit', limit: { resetAt: Date.now() + 60_000, detail: '한도' } }) });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    const pause = new AbortController();
    const stop = await driveRun(h.engine, run.id, { pause: pause.signal, onWaitResume: () => setTimeout(() => pause.abort(), 50) });
    expect(stop).toMatchObject({ kind: 'interrupted', waiting: true, run: { status: 'paused_usage_limit' } });
  });

  it('이미 중단 신호가 온 채로 부르면 진행하지 않고 interrupted로 돌려준다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '수량 세기');
    const ac = new AbortController();
    ac.abort();
    const stop = await driveRun(h.engine, run.id, { signal: ac.signal });
    expect(stop).toMatchObject({ kind: 'interrupted', waiting: false, run: { status: 'queued' } });
    expect(h.claude.requests).toHaveLength(0);
  });
});
