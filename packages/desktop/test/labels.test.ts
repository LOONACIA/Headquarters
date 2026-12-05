// 기록 한 줄: 엔진의 영어 값(결과, 결재, 개발 서버 상태)을 한국어로 보여 준다
import { describe as group, expect, it } from 'vitest';
import { describe } from '../src/shared/labels.js';

group('기록 문구', () => {
  it('단계 결과를 한국어로', () => {
    expect(describe({ type: 'stage.ended', stage: 'implement', role: 'implement', agent: 'codex', round: 1, outcome: 'interrupted' })).toBe('구현 끝: 중단');
    expect(describe({ type: 'stage.ended', stage: 'verify', role: 'verify', agent: 'antigravity', round: 1, outcome: 'pass' })).toBe('감정 끝: 합격');
  });

  it('결재에서 고른 것을 한국어로 (호출 응답 포함)', () => {
    expect(describe({ type: 'gate.decided', gate: 'design', round: 1, action: 'approve' })).toBe('설계 결재: 승인');
    expect(describe({ type: 'gate.decided', gate: 'final', round: 1, action: 'merge' })).toBe('최종 결재: 보상 수령(머지)');
    expect(describe({ type: 'gate.decided', gate: 'escalation', round: 1, action: 'retry_stage' })).toBe('길드장 호출: 같은 단계 다시');
  });

  it('개발 서버 상태를 한국어로', () => {
    expect(describe({ type: 'devserver', state: 'stopped', url: 'http://127.0.0.1:5199/' })).toBe('개발 서버 내림: http://127.0.0.1:5199/');
  });
});
