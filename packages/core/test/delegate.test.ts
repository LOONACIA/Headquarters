// 결재 위임 (설계 결정 56): 의뢰를 붙인 세션이 사람 대신 결재할 수 있는 범위.
// 머지·PR·취소는 어느 결재에서도 받지 않고, 일을 되돌려 보내는 결정은 의뢰마다 3번까지, 위임을 거두면 아무것도 받지 않는다.
import { describe, expect, it } from 'vitest';
import { delegableActions, delegateHandles, gateStopKey, MAX_DELEGATED_RETURNS, runBrief, type HqEvent } from '@hq/core';
import { harness, type Harness } from './harness.js';

const NEVER = ['merge', 'pr', 'cancel'];

/** 지금 결재의 표시 (세션이 hq wait로 받은 stop.key) */
const keyOf = (h: Harness, id: string) => gateStopKey(h.store, h.store.getRun(id)!)!;
const decide = (h: Harness, id: string, action: string, extra: { feedback?: string; key?: string } = {}) =>
  h.engine.decideAsDelegate(id, { key: extra.key ?? keyOf(h, id), action, note: `근거: ${action}`, ...(extra.feedback ? { feedback: extra.feedback } : {}) });
/** 머지·PR·취소는 어떤 내용으로 보내도 받지 않고, 결정도 남지 않는다 */
const refusesHumanOnly = (h: Harness, id: string) => {
  for (const action of NEVER) expect(() => decide(h, id, action, { feedback: '고칠 점' }), action).toThrow(/고를 수 없는 행동/);
  expect(h.engine.decidedGate(id)).toBeUndefined();
};
const decidedEvents = (events: HqEvent[]) => events.flatMap((e) => (e.type === 'gate.decided' ? [`${e.gate}:${e.action}:${e.by ?? 'human'}`] : []));

describe('결재 위임', { timeout: 60_000 }, () => {
  it('위임받은 세션: 설계 수정·승인, 고쳐 오게 하기는 되고 머지·PR·취소는 안 되며, 되돌려 보내기는 3번까지', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '밖에서 붙인 의뢰', { delegated: true });
    await h.engine.advance(run.id);
    expect(runBrief(h.store, h.store.getRun(run.id)!).delegate).toEqual({ returnsLeft: MAX_DELEGATED_RETURNS });

    // 설계 결재: 읽은 결재가 아니면 받지 않음, 근거가 없으면 받지 않음
    refusesHumanOnly(h, run.id);
    expect(() => decide(h, run.id, 'approve', { key: 'gate:design:0' })).toThrow(/다릅니다/);
    expect(() => h.engine.decideAsDelegate(run.id, { key: keyOf(h, run.id), action: 'approve', note: '  ' })).toThrow(/근거/);
    // 행동이 쓰지 않는 메모는 받지 않는다 (아무에게도 가지 않은 채 결재되지 않게)
    expect(() => decide(h, run.id, 'approve', { feedback: '이름을 바꿔' })).toThrow(/feedback을 쓰지 않습니다/);
    expect(decide(h, run.id, 'revise', { feedback: '기준을 하나 더' })).toEqual({ gate: 'design', action: 'revise', returnsLeft: 2 });
    // 반영 전 결정이 있으면 사람도 더 넣지 못한다
    expect(() => h.engine.submitDecision(run.id, 'design', { action: 'approve' })).toThrow(/이미 결재/);
    await h.engine.advance(run.id); // 다시 설계 → 설계 결재
    expect(decide(h, run.id, 'approve')).toEqual({ gate: 'design', action: 'approve', returnsLeft: 2 }); // 승인은 세지 않음
    await h.engine.advance(run.id); // 구현 → 검사 → 감정 → 최종 결재

    // 최종 결재: 고쳐 오게 하기만. 남은 2번을 쓰면 더는 되돌려 보내지 못하고 사람이 결재
    for (const left of [1, 0]) {
      expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
      refusesHumanOnly(h, run.id);
      expect(decide(h, run.id, 'rework', { feedback: '이름을 바꿔' }).returnsLeft).toBe(left);
      await h.engine.advance(run.id);
    }
    expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
    expect(() => decide(h, run.id, 'rework', { feedback: '한 번 더' })).toThrow(/3번을 다 썼습니다/);
    refusesHumanOnly(h, run.id);

    // 사람은 머지할 수 있다. 기록에는 누가 했는지와 세션의 근거가 남는다
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.status).toBe('done');
    expect(decidedEvents(h.events)).toEqual(['design:revise:session', 'design:approve:session', 'final:rework:session', 'final:rework:session', 'final:merge:human']);
    expect(h.events.find((e) => e.type === 'gate.decided' && e.by === 'session')).toMatchObject({ note: '근거: revise' });
  });

  it('사람의 결정이 들어온 결재 대기에는 그 결정을 반영한 뒤에도 세션의 결정을 받지 않는다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '밖에서 붙인 의뢰', { delegated: true });
    await h.engine.advance(run.id);
    decide(h, run.id, 'approve');
    await h.engine.advance(run.id);
    const key = keyOf(h, run.id);
    // 앱이 사람의 머지를 반영(consume)하고 아직 상태를 옮기기 전. 머지가 막히면 같은 회차의 최종 결재가 다시 열리는데,
    // 이 틈에 들어간 세션의 결정이 남으면 다시 열린 결재에 저절로 붙는다
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    h.store.consumeDecision(h.store.decisionsOf(run.id, 'final').at(-1)!.id);
    expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
    expect(() => decide(h, run.id, 'rework', { feedback: '세션이 고칠 점', key })).toThrow(/이미 결재/);
    expect(h.store.delegatedDecisions(run.id).map((d) => (d.decision as { action: string }).action)).toEqual(['approve']);
  });

  it('위임하지 않았거나 거둔 실행은 받지 않는다 (거둠은 한 번만 기록)', async () => {
    const h = harness();
    const plain = h.engine.createRun('sample', '앱에서 만든 의뢰');
    await h.engine.advance(plain.id);
    expect(() => decide(h, plain.id, 'approve')).toThrow(/맡기지 않았습니다/);
    expect(runBrief(h.store, h.store.getRun(plain.id)!).delegate).toBeNull();

    const run = h.engine.createRun('sample', '밖에서 붙인 의뢰', { delegated: true });
    await h.engine.advance(run.id);
    // 세션의 결정이 차례를 기다리는 동안 거두면 그 결정은 반영하지 않는다 (사람이 다시 결재)
    decide(h, run.id, 'revise', { feedback: '기준을 하나 더' });
    h.engine.revokeDelegation(run.id);
    h.engine.revokeDelegation(run.id);
    expect(() => decide(h, run.id, 'approve')).toThrow(/맡기지 않았습니다/);
    expect(h.engine.decidedGate(run.id)).toBeUndefined();
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)).toMatchObject({ status: 'awaiting_design_approval', designRound: 1 });
    expect(decidedEvents(h.events)).toEqual([]);
    expect(h.events.filter((e) => e.type === 'run.delegate')).toEqual([
      { type: 'run.delegate', delegated: true },
      { type: 'run.delegate', delegated: false },
    ]);
  });

  it('길드장 호출: 취소는 빼고, 완료 처리(사람이 고른 머지·PR)에서 온 호출은 최종 결재로 돌려보내기만. 세션이 그것밖에 못 하면 알린다', () => {
    const all = ['retry_stage', 'retry_implement', 'restart_step', 'reverify', 'redesign', 'final', 'cancel'] as const;
    expect(delegableActions({ escalation: { from: 'implementing', kind: 'stage_error' }, stageInput: {} }, 'escalation', all)).toEqual(all.filter((a) => a !== 'cancel'));
    // 머지하려고 기본 브랜치를 합치다 충돌을 푸는 중에 막힌 호출도 사람의 머지에서 나왔다
    const sync = { target: 'main', behind: 1, commits: ['abc'], conflicts: ['src/cart.js'], direct: false };
    for (const [escalation, stageInput] of [
      [{ from: 'completing', kind: 'stage_error' }, {}],
      [{ from: 'completing', kind: 'merge' }, {}],
      [{ from: 'awaiting_final_approval', kind: 'stage_error' }, {}],
      [{ from: 'implementing', kind: 'stage_error' }, { sync }],
    ] as const) {
      expect(delegableActions({ escalation, stageInput }, 'escalation', all), JSON.stringify(escalation)).toEqual(['final']);
    }
    // 앱이 알리지 않는 것은 세션이 맡아 정하는 결재뿐: 최종 결재와, 최종 결재로 돌려보내기밖에 없는 결재는 알린다
    expect(delegateHandles('design', ['approve', 'revise'])).toBe(true);
    expect(delegateHandles('escalation', ['retry_implement', 'final'])).toBe(true);
    for (const [gate, actions] of [['final', ['rework']], ['escalation', ['final']], ['escalation', []]] as const) expect(delegateHandles(gate, actions), `${gate} ${actions.join(',')}`).toBe(false);
    for (const gate of ['design', 'final', 'escalation'] as const) {
      for (const action of NEVER) expect(delegableActions({ escalation: null, stageInput: {} }, gate, all)).not.toContain(action);
    }
  });
});
