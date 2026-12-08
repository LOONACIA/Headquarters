// 결재 위임 (설계 결정 56): 의뢰를 붙인 세션이 사람 대신 결재할 수 있는 범위.
// 머지·PR·취소는 전부 맡긴 실행(결정 58)에서만 받고, 머지·PR은 막는 까닭이 없을 때 거래처의 완료 방식 하나만 받는다.
// 일을 되돌려 보내는 결정은 의뢰마다 3번까지, 위임을 거두면 아무것도 받지 않는다.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { completionBlockers, delegableActions, delegateHandles, gateStopKey, MAX_DELEGATED_RETURNS, runBrief, type CompletionFacts, type HqEvent, type VerifyOutput } from '@hq/core';
import { git } from '../src/git.js';
import { harness, IMPLEMENTED, implementItemCount, type Harness } from './harness.js';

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
    expect(runBrief(h.store, h.store.getRun(run.id)!).delegate).toEqual({ returnsLeft: MAX_DELEGATED_RETURNS, all: false });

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
    expect(delegableActions({ escalation: { from: 'implementing', kind: 'stage_error' }, stageInput: {}, delegatedAll: false }, 'escalation', all)).toEqual(all.filter((a) => a !== 'cancel'));
    // 머지하려고 기본 브랜치를 합치다 충돌을 푸는 중에 막힌 호출도 사람의 머지에서 나왔다
    const sync = { target: 'main', behind: 1, commits: ['abc'], conflicts: ['src/cart.js'], direct: false };
    for (const [escalation, stageInput] of [
      [{ from: 'completing', kind: 'stage_error' }, {}],
      [{ from: 'completing', kind: 'merge' }, {}],
      [{ from: 'awaiting_final_approval', kind: 'stage_error' }, {}],
      [{ from: 'implementing', kind: 'stage_error' }, { sync }],
    ] as const) {
      expect(delegableActions({ escalation, stageInput, delegatedAll: false }, 'escalation', all), JSON.stringify(escalation)).toEqual(['final']);
      expect(delegableActions({ escalation, stageInput, delegatedAll: true }, 'escalation', all), JSON.stringify(escalation)).toEqual(['final', 'cancel']);
    }
    // 앱이 알리지 않는 것은 세션이 맡아 정하는 결재뿐: 최종 결재와, 최종 결재로 돌려보내기밖에 없는 결재는 알린다
    expect(delegateHandles('design', ['approve', 'revise'])).toBe(true);
    expect(delegateHandles('escalation', ['retry_implement', 'final'])).toBe(true);
    for (const [gate, actions] of [['final', ['rework']], ['final', ['rework', 'cancel']], ['escalation', ['final']], ['escalation', ['final', 'cancel']], ['escalation', []]] as const) {
      expect(delegateHandles(gate, actions), `${gate} ${actions.join(',')}`).toBe(false);
    }
    expect(delegateHandles('final', ['rework', 'merge', 'cancel'])).toBe(true);
    // 전부 맡기지 않은 실행: 완료를 고를 수 있는 사정이어도 머지·PR·취소는 없다
    const ready = { action: 'merge' as const, blockers: [] };
    for (const gate of ['design', 'final', 'escalation'] as const) {
      for (const action of NEVER) expect(delegableActions({ escalation: null, stageInput: {}, delegatedAll: false }, gate, all, ready)).not.toContain(action);
    }
  });

  it('전부 맡김: 머지·PR은 막는 까닭이 없을 때 거래처의 완료 방식 하나만, 취소는 어느 결재에서나', () => {
    const base = { escalation: null, stageInput: {}, delegatedAll: true };
    expect(delegableActions(base, 'design', [])).toEqual(['approve', 'revise', 'cancel']);
    expect(delegableActions(base, 'final', [], { action: 'merge', blockers: [] })).toEqual(['rework', 'merge', 'cancel']);
    expect(delegableActions(base, 'final', [], { action: 'pr', blockers: [] })).toEqual(['rework', 'pr', 'cancel']);
    expect(delegableActions(base, 'final', [], { action: 'merge', blockers: ['주의할 파일'] })).toEqual(['rework', 'cancel']);
    expect(delegableActions(base, 'final', [], null)).toEqual(['rework', 'cancel']);

    // 막는 까닭은 하나하나 따로 잡힌다: 깨끗하면 없고, 어느 하나만 걸려도 그것 하나
    const clean: CompletionFacts = {
      completion: 'merge',
      finalUnpassed: false,
      report: {
        verdict: 'pass',
        results: [{ id: 'AC-1', verdict: 'pass', defect: null, reason: '', evidence: [] }],
        checks: [{ name: 'test', command: 'npm test', exitCode: 0, newFailures: [] }],
      } as unknown as CompletionFacts['report'],
      steps: [{ step: 1, passed: true }],
      commits: 1,
      risky: [],
      conflicts: [],
      synced: false,
      moved: false,
      remote: null,
      completionFailed: null,
    };
    expect(completionBlockers(clean)).toEqual([]);
    const report = clean.report!;
    const one: [string, Partial<CompletionFacts>][] = [
      ['통과하지 못한 채', { finalUnpassed: true }],
      ['보고서가 없', { report: null }],
      ['판정', { report: { ...report, verdict: 'blocked' } }],
      ['AC-2', { report: { ...report, results: [...report.results, { ...report.results[0]!, id: 'AC-2', verdict: 'fail' }] } }],
      ['새로 실패한 검사', { report: { ...report, checks: [{ ...report.checks[0]!, newFailures: ['장바구니 합계'] }] } }],
      ['단계', { steps: [{ step: 1, passed: true }, { step: 2, passed: false }] }],
      ['바뀐 것이 없', { commits: 0 }],
      ['.env', { risky: ['.env'] }],
      ['확인하지 못했', { conflicts: null }],
      ['src/cart.js', { conflicts: ['src/cart.js'] }],
      ['충돌을 구현 담당에게', { synced: true }],
      ['감정한 뒤에 브랜치가', { moved: true }],
      ['원격', { completion: 'pr', remote: null }],
      ['앞서 완료 처리가 막혔', { completionFailed: '저장소에 커밋하지 않은 변경이 있어 머지하지 않았습니다' }],
    ];
    for (const [word, change] of one) {
      const got = completionBlockers({ ...clean, ...change });
      expect(got, word).toHaveLength(1);
      expect(got[0], word).toContain(word);
    }
    expect(completionBlockers({ ...clean, completion: 'pr', remote: 'https://example.invalid/r.git' })).toEqual([]);
  });

  it('전부 맡김: 세션의 머지는 반영되고, 거두면 반영 전 머지는 하지 않으며, 세션의 취소는 사유에 남는다', async () => {
    const h = harness();
    // 전부 맡기지 않은 실행은 최종 결재에서 머지를 받지 않는다
    const gates = h.engine.createRun('sample', '맡긴 의뢰', { delegated: true });
    await h.engine.advance(gates.id);
    decide(h, gates.id, 'approve');
    await h.engine.advance(gates.id);
    expect(h.engine.delegatedCompletion(gates.id)).toBeNull();
    expect(() => decide(h, gates.id, 'merge')).toThrow(/전부 맡긴 실행/);

    const run = h.engine.createRun('sample', '전부 맡긴 의뢰', { delegatedAll: true });
    expect(h.store.getRun(run.id)).toMatchObject({ delegated: true, delegatedAll: true });
    expect(runBrief(h.store, h.store.getRun(run.id)!).delegate).toEqual({ returnsLeft: MAX_DELEGATED_RETURNS, all: true });
    await h.engine.advance(run.id);
    expect(h.engine.delegatedActions(run.id)).toEqual(['approve', 'revise', 'cancel']);
    decide(h, run.id, 'approve');
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
    expect(h.engine.delegatedCompletion(run.id)).toEqual({ action: 'merge', blockers: [] });
    expect(h.engine.delegatedActions(run.id)).toEqual(['rework', 'merge', 'cancel']);
    expect(() => decide(h, run.id, 'pr')).toThrow(/완료 방식은 merge/);
    expect(() => decide(h, run.id, 'merge', { feedback: '고칠 점' })).toThrow(/feedback을 쓰지 않습니다/);

    // 거두면 차례를 기다리던 머지는 지워지고 사람의 결재를 기다린다
    const mainBefore = git(h.t.repo, 'rev-parse', 'main');
    decide(h, run.id, 'merge');
    h.engine.revokeDelegation(run.id);
    expect(h.store.getRun(run.id)).toMatchObject({ delegated: false, delegatedAll: false });
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
    expect(git(h.t.repo, 'rev-parse', 'main')).toBe(mainBefore);

    // 다시 전부 맡긴 의뢰: 세션이 머지하면 기본 브랜치에 들어간다
    const merged = h.engine.createRun('sample', '전부 맡긴 둘째 의뢰', { delegatedAll: true });
    await h.engine.advance(merged.id);
    decide(h, merged.id, 'approve');
    await h.engine.advance(merged.id);
    decide(h, merged.id, 'merge');
    await h.engine.advance(merged.id);
    expect(h.store.getRun(merged.id)!.status).toBe('done');
    expect(git(h.t.repo, 'rev-parse', 'main')).not.toBe(mainBefore);
    expect(h.events.find((e) => e.type === 'gate.decided' && e.action === 'merge')).toMatchObject({ by: 'session', note: '근거: merge' });

    // 세션의 취소: 누가 왜 했는지 사유에 남는다
    const dropped = h.engine.createRun('sample', '전부 맡긴 셋째 의뢰', { delegatedAll: true });
    await h.engine.advance(dropped.id);
    decide(h, dropped.id, 'cancel');
    await h.engine.advance(dropped.id);
    expect(h.store.getRun(dropped.id)).toMatchObject({ status: 'cancelled', statusReason: '결재를 위임받은 세션이 설계 결재에서 취소 (근거: 근거: cancel)' });
  });

  it('전부 맡김: 세션의 머지가 막혀 돌아온 최종 결재는 세션이 다시 머지하지 못하고 사람에게 알린다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '전부 맡긴 의뢰', { delegatedAll: true });
    await h.engine.advance(run.id);
    decide(h, run.id, 'approve');
    await h.engine.advance(run.id);
    // 길드장이 저장소에서 일하는 중 (커밋하지 않은 변경): 머지가 막힌다
    writeFileSync(path.join(h.t.repo, 'src', 'cart.js'), '// 길드장이 고치는 중\n');
    decide(h, run.id, 'merge');
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
    expect(h.engine.delegatedCompletion(run.id)!.blockers).toEqual([expect.stringContaining('앞서 완료 처리가 막혔습니다: 저장소에 커밋하지 않은 변경이 있어')]);
    const actions = h.engine.delegatedActions(run.id);
    expect(actions).toEqual(['rework', 'cancel']);
    expect(delegateHandles('final', actions)).toBe(false);
    expect(() => decide(h, run.id, 'merge')).toThrow(/지금은 세션이 merge할 수 없습니다/);
  });

  it('전부 맡김: 사람이 보지 않은 코드는 세션이 머지하지 못한다 (구현 담당이 푼 충돌은 고쳐 오게 한 뒤에도, 감정 뒤에 더한 커밋)', async () => {
    const SYNC = '기본 브랜치(main)와 합치기';
    const keepBoth = (text: string) => text.replace(/^<{7}[^\n]*\n([\s\S]*?)^={7}\r?\n([\s\S]*?)^>{7}[^\n]*\n/gm, (_m, ours: string, theirs: string) => ours + theirs);
    const h = harness({
      implement: (req) => ({
        structured: IMPLEMENTED,
        act: req.prompt.includes(SYNC)
          ? (r) => writeFileSync(path.join(r.cwd, 'src', 'cart.js'), keepBoth(readFileSync(path.join(r.cwd, 'src', 'cart.js'), 'utf8')))
          : req.prompt.includes('주석 한 줄')
            ? (r) => writeFileSync(path.join(r.cwd, 'src', 'note.js'), '// 주석\n')
            : implementItemCount,
      }),
    });
    const blockers = (id: string) => h.engine.delegatedCompletion(id)!.blockers;
    const run = h.engine.createRun('sample', '전부 맡긴 의뢰', { delegatedAll: true });
    await h.engine.advance(run.id);
    decide(h, run.id, 'approve');
    await h.engine.advance(run.id);
    // main의 같은 자리에 다른 커밋: 충돌로 세션은 머지하지 못하고, 사람이 머지를 골라 구현 담당이 충돌을 푼다
    writeFileSync(path.join(h.t.repo, 'src', 'cart.js'), `${readFileSync(path.join(h.t.repo, 'src', 'cart.js'), 'utf8')}\nexport const DISCOUNT_RATE = 0;\n`);
    git(h.t.repo, 'commit', '-qam', '할인 추가');
    expect(blockers(run.id)).toEqual(['기본 브랜치와 충돌합니다: src/cart.js']);
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
    // 세션이 고쳐 오게 해 다시 감정에 합격해도, 구현 담당이 푼 합치기 커밋은 브랜치에 남아 사람이 본다
    decide(h, run.id, 'rework', { feedback: '주석 한 줄 더해 주세요' });
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.status).toBe('awaiting_final_approval');
    expect(blockers(run.id)).toEqual([expect.stringContaining('충돌을 구현 담당에게 맡긴 적이 있습니다')]);
    expect(() => decide(h, run.id, 'merge')).toThrow(/고를 수 없는 행동/);

    // 감정 뒤에 작업 사본에 더한 커밋 (세션이나 사용자가 직접 고침): 감정받지 않은 코드
    const other = h.engine.createRun('sample', '전부 맡긴 둘째 의뢰', { delegatedAll: true });
    await h.engine.advance(other.id);
    decide(h, other.id, 'approve');
    await h.engine.advance(other.id);
    expect(blockers(other.id)).toEqual([]);
    const wt = h.store.getRun(other.id)!.worktreePath!;
    writeFileSync(path.join(wt, 'src', 'cart.js'), 'export function total() { return -1; }\n');
    git(wt, 'commit', '-qam', '직접 고침');
    expect(blockers(other.id)).toEqual(['감정한 뒤에 브랜치가 바뀌었습니다 (감정받지 않은 커밋)']);
    expect(() => decide(h, other.id, 'merge')).toThrow(/고를 수 없는 행동/);
  });

  it('전부 맡김: 감정에 떨어진 호출에서 세션이 최종 결재로 보내도 머지하지 못한다', async () => {
    const fail: VerifyOutput = {
      results: [
        { id: 'AC-1', verdict: 'fail', defect: 'implementation', reason: '틀림', evidence: [] },
        { id: 'AC-2', verdict: 'pass', defect: 'none', reason: '', evidence: [] },
      ],
      notes: '',
    };
    const h = harness({ verify: () => ({ structured: fail }) }, { maxImplRetries: 0 });
    const run = h.engine.createRun('sample', '전부 맡긴 의뢰', { delegatedAll: true });
    await h.engine.advance(run.id);
    decide(h, run.id, 'approve');
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.status).toBe('escalated');
    decide(h, run.id, 'final');
    await h.engine.advance(run.id);
    expect(h.engine.delegatedCompletion(run.id)!.blockers).toEqual([
      '검사나 검증을 통과하지 못한 채 최종 결재에 왔습니다',
      '검증 판정이 통과가 아닙니다 (fail)',
      '통과하지 못한 기준이 있습니다: AC-1',
    ]);
    expect(() => decide(h, run.id, 'merge')).toThrow(/고를 수 없는 행동/);
  });
});
