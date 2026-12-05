import { describe, expect, it } from 'vitest';
import type { HqEvent } from '@hq/core';
import { projectIdFrom } from '../src/commands/project.js';
import { describeEvent } from '../src/format.js';

describe('프로젝트 ID', () => {
  it('폴더 이름에서 영어 소문자 ID를 만든다', () => {
    expect(projectIdFrom('C:\\work\\My_Shop.Web', () => false)).toBe('my-shop-web');
    expect(projectIdFrom('C:\\작업\\샘플', () => false)).toBe('project');
    expect(projectIdFrom('/x/repo', (id) => id === 'repo' || id === 'repo-2')).toBe('repo-3');
  });
});

describe('이벤트 한 줄 출력', () => {
  const all: HqEvent[] = [
    { type: 'run.status', status: 'awaiting_design_approval', from: 'designing' },
    { type: 'stage.started', stage: 'implement', round: 1, role: 'implement', agent: 'codex' },
    { type: 'stage.ended', stage: 'checks', round: 1, outcome: 'fail', detail: 'test' },
    { type: 'agent.activity', agent: 'codex', activity: 'testing', detail: 'npm.cmd test' },
    { type: 'agent.message', agent: 'claude-code', text: '설계를 마쳤습니다' },
    { type: 'artifact.handoff', from: 'claude-code', to: 'guild-master', artifact: 'spec' },
    { type: 'gate.waiting', gate: 'final', round: 1 },
    { type: 'gate.decided', gate: 'design', round: 1, action: 'approve' },
    { type: 'check.result', name: 'test', passed: true, exitCode: 0, durationMs: 1234 },
    { type: 'verify.result', round: 1, pass: 2, fail: 0, blocked: 1 },
    { type: 'limit.paused', agent: 'codex', resetAt: Date.now() },
    { type: 'limit.resumed' },
    { type: 'integrity.violation', kind: 'agent_commit', detail: '커밋 되돌림' },
    { type: 'log', level: 'warn', message: '경고' },
  ];

  it('모든 이벤트 종류를 한 줄로 바꾼다', () => {
    for (const e of all) {
      const line = describeEvent(e);
      expect(line, e.type).toBeTruthy();
      expect(line).not.toContain('\n');
    }
  });

  it('길드 용어로 산출물 전달을 보여 준다', () => {
    expect(describeEvent({ type: 'artifact.handoff', from: 'claude-code', to: 'guild-master', artifact: 'spec' })).toBe('→ 의뢰서(spec): claude-code → 길드장');
    expect(describeEvent({ type: 'run.status', status: 'escalated', reason: '검사 실패' })).toBe('● 상태: 사람에게 넘김 — 검사 실패');
  });
});
