// 앱 밖에서 의뢰 넘기기(hq submit → 열린 앱이 맡음): 맡을 의뢰 고르기, 앱이 살아 있다는 표시, 붙인 쪽에 줄 요약과 멈춤
import { afterEach, describe, expect, it } from 'vitest';
import { ADOPT_MIN_AGE_MS, DESKTOP_ALIVE_STALE_MS, desktopAlive, markDesktopAlive, requestDesktopQuit, runBrief, runsToAdopt, STALL_AFTER_MS, takeDesktopQuit } from '@hq/core';
import { harness, type Harness } from './harness.js';

let h: Harness | undefined;
afterEach(() => {
  h = undefined;
});

const brief = (id: string, now?: number) => runBrief(h!.store, h!.store.getRun(id)!, now);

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

  it('앱이 살아 있다는 표시는 오래되면 없는 것으로, 맡은 의뢰 목록도 함께', () => {
    h = harness();
    expect(desktopAlive(h.store)).toBeNull();
    markDesktopAlive(h.store, 1234, 1_000_000, ['a']);
    expect(desktopAlive(h.store, 1_000_000 + 1_000)).toEqual({ pid: 1234, at: 1_000_000, holding: ['a'] });
    expect(desktopAlive(h.store, 1_000_000 + DESKTOP_ALIVE_STALE_MS + 1)).toBeNull();
  });

  it('끄라는 요청은 적힌 앱만 가져가고 한 번만: 나중에 연 앱은 지난 요청에 꺼지지 않는다', () => {
    h = harness();
    requestDesktopQuit(h.store, 1234, 1_000);
    expect(takeDesktopQuit(h.store, 5678)).toBeNull();
    expect(takeDesktopQuit(h.store, 1234)).toEqual({ pid: 1234, at: 1_000 });
    expect(takeDesktopQuit(h.store, 1234)).toBeNull();
    // 엔진까지 끄라는 요청은 그 뜻을 함께 가져간다 (떼어 돈 엔진이 화면만 끌지 함께 끝날지 가름)
    requestDesktopQuit(h.store, 1234, 2_000, { engine: true });
    expect(takeDesktopQuit(h.store, 1234)).toEqual({ pid: 1234, at: 2_000, engine: true });
    // 받지 않겠다고 하면(전할 화면이 아직 없음) 지우지 않고 두어 나중에 가져간다
    requestDesktopQuit(h.store, 1234, 3_000);
    expect(takeDesktopQuit(h.store, 1234, () => false)).toBeNull();
    expect(takeDesktopQuit(h.store, 1234, (r) => r.at === 3_000)).toEqual({ pid: 1234, at: 3_000 });
  });

  it('요약: 앱을 기다림 → 설계 결재(결정 전·후) → 최종 결재와 마지막 감정', async () => {
    h = harness();
    markDesktopAlive(h.store, process.pid);
    const run = h.engine.createRun('sample', '밖에서 붙인 의뢰');
    expect(brief(run.id)).toMatchObject({ status: 'queued', waitingForApp: true, appRunning: true, gate: null, decided: false, finished: false, report: null, stop: null });

    await h.engine.advance(run.id);
    const atDesign = brief(run.id);
    expect(atDesign).toMatchObject({ status: 'awaiting_design_approval', waitingForApp: false, gate: 'design', decided: false, stop: { kind: 'gate' } });
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    // 결정했지만 아직 반영 전 (앱이 진행하면 반영): 멈춤이 아님
    expect(brief(run.id)).toMatchObject({ gate: 'design', decided: true, stop: null });

    await h.engine.advance(run.id);
    const b = brief(run.id);
    expect(b).toMatchObject({ status: 'awaiting_final_approval', gate: 'final', decided: false, stop: { kind: 'gate' }, report: { round: 1, verdict: 'pass', fail: 0, blocked: 0 } });
    expect(b.stop?.key).not.toBe(atDesign.stop?.key);
    expect(b.report?.pass).toBeGreaterThan(0);
    expect(b.branch).toBeTruthy();
    expect(b.worktreePath).toBeTruthy();
  });

  it('결정을 소비했지만 상태를 옮기기 전(엔진의 git 작업 중)에도 결정한 것으로 본다', async () => {
    h = harness();
    markDesktopAlive(h.store, process.pid);
    const run = h.engine.createRun('sample', '의뢰');
    await h.engine.advance(run.id);
    const key = brief(run.id).stop?.key;
    // 엔진의 #applyDesignDecision처럼: 결정을 소비하고 gate.decided를 남긴 뒤, 상태는 아직 그대로
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const pending = h.store.pendingDecision(run.id, 'design', 1)!;
    h.store.consumeDecision(pending.id);
    h.store.insertEvent(run.id, { type: 'gate.decided', gate: 'design', round: 1, action: 'approve' });
    expect(brief(run.id)).toMatchObject({ status: 'awaiting_design_approval', gate: 'design', decided: true, stop: null });
    expect(key).toBeTruthy();
  });

  it('사람이 봐야 하는 멈춤: 앱 닫힘, 다른 프로세스가 진행 중이면 아님, 재개 시각 모르는 휴식, 아무도 진행하지 않음', () => {
    h = harness();
    const run = h.engine.createRun('sample', '의뢰');
    // 앱이 닫혀 있음
    expect(brief(run.id).stop).toEqual({ kind: 'app_closed', key: 'app_closed' });
    // 다른 프로세스(hq run)가 heartbeat를 보내며 진행 중이면 앱이 닫혀 있어도 멈춤이 아님
    h.store.updateRun(run.id, { ownerPid: 4242, heartbeatAt: Date.now() });
    expect(brief(run.id).stop).toBeNull();
    h.store.updateRun(run.id, { ownerPid: null, heartbeatAt: null });

    // 앱은 열렸는데 맡지 않은 채 오래 지남 → stalled. 앱이 쥐고 있으면(차례 대기 등) 아님
    const later = Date.now() + STALL_AFTER_MS + 1_000;
    markDesktopAlive(h.store, process.pid, later, []);
    expect(brief(run.id, later).stop?.kind).toBe('stalled');
    expect(brief(run.id, Date.now()).stop).toBeNull(); // 붙인 지 얼마 안 됨
    markDesktopAlive(h.store, process.pid, later, [run.id]);
    expect(brief(run.id, later).stop).toBeNull();

    // 사용 한도: 재개 시각을 알면 기다리고(앱이 스스로 재개), 모르면 멈춤
    h.store.updateRun(run.id, { status: 'paused_usage_limit', pausedUntil: later + 60_000 });
    expect(brief(run.id, later)).toMatchObject({ stop: null, pausedUntil: later + 60_000 });
    h.store.updateRun(run.id, { pausedUntil: null });
    expect(brief(run.id, later).stop?.kind).toBe('paused');
  });
});
