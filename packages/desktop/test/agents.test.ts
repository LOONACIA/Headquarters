import { AGENT_IDS, DEFAULT_AGENT_MODELS, ProjectConfigSchema } from '@hq/core';
import { describe, expect, it } from 'vitest';
import { AGENTS, DEFAULT_MODELS, DEFAULT_ROLES, isDefaultRoles, isTestedRoles, rolesProblem, TESTED_ROLES } from '../src/shared/agents.js';

describe('화면의 길드원 정보', () => {
  it('코어와 같다 (길드원 목록, 기본 모델, 기본 역할)', () => {
    expect([...AGENTS]).toEqual([...AGENT_IDS]);
    expect(DEFAULT_MODELS).toEqual({ ...DEFAULT_AGENT_MODELS });
    expect(ProjectConfigSchema.parse({}).roles).toEqual(DEFAULT_ROLES);
  });

  it('구현은 쓸 수 있는 길드원만 (지금은 셋 다)', () => {
    expect(rolesProblem(DEFAULT_ROLES)).toBeNull();
    expect(rolesProblem({ design: 'codex', implement: 'claude-code', verify: 'claude-code' })).toBeNull();
    expect(rolesProblem({ design: 'claude-code', implement: 'antigravity', verify: 'codex' })).toBeNull();
    expect(rolesProblem({ design: 'claude-code', implement: 'some-reader', verify: 'codex' })).toMatch(/구현을 맡지 못합니다/);
    expect(isDefaultRoles(DEFAULT_ROLES)).toBe(true);
    expect(isDefaultRoles({ ...DEFAULT_ROLES, verify: 'claude-code' })).toBe(false);
  });

  it('시험해 지나간 조합 (기본 조합 말고)', () => {
    expect(isTestedRoles({ design: 'codex', implement: 'claude-code', verify: 'antigravity' })).toBe(true);
    expect(isTestedRoles({ design: 'claude-code', implement: 'antigravity', verify: 'codex' })).toBe(true);
    expect(isTestedRoles(DEFAULT_ROLES)).toBe(false);
    expect(isTestedRoles({ design: 'codex', implement: 'claude-code', verify: 'codex' })).toBe(false);
    // 시험한 조합은 모두 저장할 수 있는 배정이다
    for (const r of TESTED_ROLES) expect(rolesProblem(r)).toBeNull();
  });
});
