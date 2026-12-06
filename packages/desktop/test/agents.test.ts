import { AGENT_IDS, DEFAULT_AGENT_MODELS, ProjectConfigSchema } from '@hq/core';
import { describe, expect, it } from 'vitest';
import { AGENTS, DEFAULT_MODELS, DEFAULT_ROLES, isDefaultRoles, rolesProblem } from '../src/shared/agents.js';

describe('화면의 길드원 정보', () => {
  it('코어와 같다 (길드원 목록, 기본 모델, 기본 역할)', () => {
    expect([...AGENTS]).toEqual([...AGENT_IDS]);
    expect(DEFAULT_MODELS).toEqual({ ...DEFAULT_AGENT_MODELS });
    expect(ProjectConfigSchema.parse({}).roles).toEqual(DEFAULT_ROLES);
  });

  it('구현은 쓸 수 있는 길드원만', () => {
    expect(rolesProblem(DEFAULT_ROLES)).toBeNull();
    expect(rolesProblem({ design: 'codex', implement: 'claude-code', verify: 'claude-code' })).toBeNull();
    expect(rolesProblem({ design: 'claude-code', implement: 'antigravity', verify: 'codex' })).toMatch(/구현을 맡지 못합니다/);
    expect(isDefaultRoles(DEFAULT_ROLES)).toBe(true);
    expect(isDefaultRoles({ ...DEFAULT_ROLES, verify: 'claude-code' })).toBe(false);
  });
});
