// 앱 밖에서 의뢰 넘기기(hq submit → 열린 앱이 맡음): 맡을 의뢰 고르기, 앱이 살아 있다는 표시, 붙인 쪽에 줄 요약
import { afterEach, describe, expect, it } from 'vitest';
import { ADOPT_MIN_AGE_MS, DESKTOP_ALIVE_STALE_MS, desktopAlive, markDesktopAlive, runBrief, runsToAdopt } from '@hq/core';
import { harness, type Harness } from './harness.js';

let h: Harness | undefined;
afterEach(() => {
  h = undefined;
});

describe('앱 밖에서 의뢰 넘기기', { timeout: 30_000 }, () => {
  it('맡을 의뢰: 접수만 됐고 아무 프로세스도 잡지 않았으며 붙인 지 조금 지난 것', async () => {
    h = harness();
    const fresh = h.engine.createRun('sample', '밖에서 붙인 의뢰');
    const owned = h.engine.createRun('sample', 'hq run이 잡은 의뢰');
    h.store.updateRun(owned.id, { ownerPid: 4242 });
    const started = h.engine.createRun('sample', '이미 시작한 의뢰');
    await h.engine.advance(started.id); // 설계 결재까지
    const now = Date.now();
    // 붙이자마자는 맡지 않는다 (hq run이 만들자마자 스스로 잡는 사이에 끼지 않게)
    expect(runsToAdopt(h.store, now).map((r) => r.id)).toEqual([]);
    expect(runsToAdopt(h.store, now + ADOPT_MIN_AGE_MS + 100).map((r) => r.id)).toEqual([fresh.id]);
  });

  it('앱이 살아 있다는 표시는 오래되면 없는 것으로', () => {
    h = harness();
    expect(desktopAlive(h.store)).toBeNull();
    markDesktopAlive(h.store, 1234, 1_000_000);
    expect(desktopAlive(h.store, 1_000_000 + 1_000)).toEqual({ pid: 1234, at: 1_000_000 });
    expect(desktopAlive(h.store, 1_000_000 + DESKTOP_ALIVE_STALE_MS + 1)).toBeNull();
  });

  it('요약: 앱을 기다림 → 설계 결재(결정 전·후) → 최종 결재와 마지막 감정', async () => {
    h = harness();
    const run = h.engine.createRun('sample', '밖에서 붙인 의뢰');
    expect(runBrief(h.store, h.store.getRun(run.id)!)).toMatchObject({ status: 'queued', waitingForApp: true, gate: null, decided: false, finished: false, report: null });

    await h.engine.advance(run.id);
    expect(runBrief(h.store, h.store.getRun(run.id)!)).toMatchObject({ status: 'awaiting_design_approval', waitingForApp: false, gate: 'design', decided: false });
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    // 결정했지만 아직 반영 전 (앱이 진행하면 반영)
    expect(runBrief(h.store, h.store.getRun(run.id)!)).toMatchObject({ gate: 'design', decided: true });

    await h.engine.advance(run.id);
    const b = runBrief(h.store, h.store.getRun(run.id)!);
    expect(b).toMatchObject({ status: 'awaiting_final_approval', gate: 'final', decided: false, report: { round: 1, verdict: 'pass', fail: 0, blocked: 0 } });
    expect(b.report?.pass).toBeGreaterThan(0);
    expect(b.branch).toBeTruthy();
    expect(b.worktreePath).toBeTruthy();
  });
});
