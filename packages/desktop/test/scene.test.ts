// 장면 모델: 이벤트 순서 → 누가 어느 방에서 무엇을 하는지 (③ U2)
import { describe, expect, it } from 'vitest';
import type { HqEvent, StoredEvent } from '@hq/core';
import { buildScene, initialScene, reduceScene, type SceneState } from '../src/shared/scene.js';

let id = 0;
const ev = (event: HqEvent): StoredEvent => ({ id: ++id, runId: 'r1', ts: 1_000 + id, event });
const play = (events: HqEvent[], base: SceneState = initialScene({ runId: 'r1' })) => buildScene(base, events.map(ev));
const where = (s: SceneState) => Object.fromEntries(Object.values(s.agents).map((a) => [a.id, `${a.room}/${a.pose}`]));

describe('장면 모델', () => {
  it('처음에는 길드원이 각자 직무의 방에서 쉰다', () => {
    const s = initialScene({ runId: 'r1' });
    expect(where(s)).toEqual({ 'claude-code': 'strategy/idle', codex: 'workshop/idle', antigravity: 'appraisal/idle' });
    expect(s.agents['claude-code']?.duties).toEqual(['design']);
  });

  it('설계 → 설계 결재: 전략가가 집무실 앞에서 기다리고 의뢰서가 길드장에게 간다', () => {
    const s = play([
      { type: 'run.status', status: 'designing' },
      { type: 'stage.started', stage: 'design', role: 'design', agent: 'claude-code', round: 1 },
      { type: 'agent.activity', agent: 'claude-code', activity: 'reading', detail: 'Read README.md' },
      { type: 'agent.message', agent: 'claude-code', text: '저장소를 읽었습니다' },
    ]);
    expect(where(s)['claude-code']).toBe('strategy/reading');
    expect(s.agents['claude-code']?.detail).toBe('Read README.md');
    expect(s.agents['claude-code']?.message?.text).toBe('저장소를 읽었습니다');
    expect(s.stage).toEqual({ kind: 'design', round: 1 });

    const g = play(
      [
        { type: 'stage.ended', stage: 'design', outcome: 'success' },
        { type: 'artifact.handoff', from: 'claude-code', to: 'guild-master', artifact: 'spec' },
        { type: 'run.status', status: 'awaiting_design_approval' },
        { type: 'gate.waiting', gate: 'design' },
      ],
      s,
    );
    expect(g.gate).toBe('design');
    expect(where(g)['claude-code']).toBe('office/waiting');
    expect(g.handoffs.at(-1)).toMatchObject({ artifact: 'spec', fromRoom: 'strategy', toRoom: 'office' });
  });

  it('승인 → 구현 → 검사 실패 → 결과표가 공방으로 → 검증 → 최종 결재 → 완료', () => {
    const s = play([
      { type: 'run.status', status: 'awaiting_design_approval' },
      { type: 'gate.decided', gate: 'design', action: 'approve' },
      { type: 'artifact.handoff', from: 'guild-master', to: 'codex', artifact: 'spec' },
      { type: 'run.status', status: 'implementing' },
      { type: 'stage.started', stage: 'implement', role: 'implement', agent: 'codex', round: 1 },
      { type: 'agent.activity', agent: 'codex', activity: 'editing', detail: 'src/a.ts' },
    ]);
    expect(where(s).codex).toBe('workshop/editing');
    expect(where(s)['claude-code']).toBe('strategy/idle');
    expect(s.handoffs.at(-1)).toMatchObject({ fromRoom: 'office', toRoom: 'workshop' });

    const c = play(
      [
        { type: 'stage.ended', stage: 'implement', outcome: 'success' },
        { type: 'artifact.handoff', from: 'codex', to: 'checks', artifact: 'build' },
        { type: 'run.status', status: 'checking' },
        { type: 'stage.started', stage: 'checks', round: 1 },
        { type: 'check.result', name: 'test', passed: false, exitCode: 1, newFailures: 2 },
        { type: 'check.result', name: 'build', passed: true, exitCode: 0 },
        { type: 'artifact.handoff', from: 'checks', to: 'codex', artifact: 'check_result' },
      ],
      s,
    );
    expect(c.checks).toEqual([
      { name: 'test', passed: false, baseline: false },
      { name: 'build', passed: true, baseline: false },
    ]);
    expect(c.handoffs.slice(-2).map((h) => `${h.fromRoom}>${h.toRoom}`)).toEqual(['workshop>testing', 'testing>workshop']);

    const v = play(
      [
        { type: 'stage.started', stage: 'checks', round: 2 },
        { type: 'check.result', name: 'test', passed: true, exitCode: 0 },
        { type: 'run.status', status: 'verifying' },
        { type: 'stage.started', stage: 'verify', role: 'verify', agent: 'antigravity', round: 1 },
        { type: 'agent.activity', agent: 'antigravity', activity: 'browsing' },
        { type: 'verify.result', round: 1, pass: 3, fail: 0, blocked: 0 },
        { type: 'stage.ended', stage: 'verify', outcome: 'pass' },
        { type: 'artifact.handoff', from: 'antigravity', to: 'guild-master', artifact: 'report' },
        { type: 'run.status', status: 'awaiting_final_approval' },
      ],
      c,
    );
    // 검사 새 회차는 깃발을 새로 꽂는다
    expect(v.checks).toEqual([{ name: 'test', passed: true, baseline: false }]);
    expect(v.verdict).toEqual({ round: 1, pass: 3, fail: 0, blocked: 0 });
    expect(v.gate).toBe('final');
    expect(where(v).antigravity).toBe('office/waiting');
    expect(v.handoffs.at(-1)).toMatchObject({ fromRoom: 'appraisal', toRoom: 'office' });

    const d = play([{ type: 'run.status', status: 'completing' }, { type: 'run.status', status: 'done' }], v);
    expect(d.gate).toBeNull();
    expect(Object.values(d.agents).every((a) => a.room === 'vault' && a.pose === 'celebrating')).toBe(true);
  });

  it('사용 한도: 여관에서 쉬고, 재개하면 제자리로', () => {
    const s = play([
      { type: 'stage.started', stage: 'implement', role: 'implement', agent: 'codex', round: 1 },
      { type: 'limit.paused', agent: 'codex', resetAt: 5_000 },
      { type: 'run.status', status: 'paused_usage_limit' },
    ]);
    expect(where(s).codex).toBe('inn/resting');
    expect(s.limit).toEqual({ agent: 'codex', resetAt: 5_000 });
    const r = play([{ type: 'limit.resumed', agent: 'codex' }, { type: 'run.status', status: 'implementing' }], s);
    expect(where(r).codex).toBe('workshop/idle');
    expect(r.limit).toBeNull();
  });

  it('길드장 호출: 종이 울리고 길드원은 제자리에서 기다린다', () => {
    const s = play([
      { type: 'stage.started', stage: 'verify', role: 'verify', agent: 'antigravity', round: 2 },
      { type: 'verify.result', round: 2, pass: 1, fail: 1, blocked: 0 },
      { type: 'run.status', status: 'escalated', reason: '구현 재시도를 모두 썼습니다' },
    ]);
    expect(s.gate).toBe('escalation');
    expect(s.statusReason).toBe('구현 재시도를 모두 썼습니다');
    expect(where(s).antigravity).toBe('appraisal/idle');
  });

  it('E2E와 개발 서버, 경고, PR', () => {
    const s = play([
      { type: 'stage.started', stage: 'verify', role: 'verify', agent: 'antigravity', round: 1 },
      { type: 'devserver', state: 'ready', url: 'http://127.0.0.1:5199' },
      { type: 'e2e.result', id: 'AC-4', pass: true, durationMs: 100 },
      { type: 'e2e.result', id: 'AC-5', pass: false, durationMs: 100, error: 'x' },
      { type: 'e2e.result', id: 'AC-4', pass: false, durationMs: 100 },
      { type: 'integrity.violation', kind: 'protected_files', detail: '의뢰서를 고쳐서 되돌렸습니다' },
      { type: 'pr.created', url: 'https://example.invalid/pr/1', branch: 'hq/x' },
    ]);
    expect(s.devServer).toBe('ready');
    expect(s.e2e).toEqual([
      { id: 'AC-5', pass: false },
      { id: 'AC-4', pass: false },
    ]);
    expect(s.warnings).toEqual(['의뢰서를 고쳐서 되돌렸습니다']);
    expect(s.prUrl).toBe('https://example.invalid/pr/1');
  });

  it('한 에이전트가 설계와 구현을 맡으면: 남는 길드원은 접수대, 구현을 넘기면 공방으로', () => {
    const base = initialScene({ runId: 'r1', roles: { design: 'claude-code', implement: 'claude-code', verify: 'antigravity' } });
    expect(where(base)).toEqual({ 'claude-code': 'strategy/idle', codex: 'reception/idle', antigravity: 'appraisal/idle' });
    expect(base.agents['claude-code']?.duties).toEqual(['design', 'implement']);
    expect(base.agents.codex?.duties).toEqual([]);
    const s = play([{ type: 'artifact.handoff', from: 'guild-master', to: 'claude-code', artifact: 'spec' }], base);
    expect(s.handoffs.at(-1)).toMatchObject({ toRoom: 'workshop' });
  });

  it('원래 상태를 바꾸지 않고, 아이템은 최근 6개만 남긴다', () => {
    const base = initialScene({ runId: 'r1' });
    const before = JSON.stringify(base);
    let s = reduceScene(base, ev({ type: 'agent.activity', agent: 'codex', activity: 'running' }));
    expect(JSON.stringify(base)).toBe(before);
    for (let i = 0; i < 10; i++) s = reduceScene(s, ev({ type: 'artifact.handoff', from: 'codex', to: 'checks', artifact: 'build' }));
    expect(s.handoffs).toHaveLength(6);
    expect(s.lastEventId).toBe(id);
  });
});
