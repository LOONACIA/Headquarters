import { describe, expect, it } from 'vitest';
import { AGENT_IDS, rolesProblem, WRITE_AGENTS } from '../src/agent.js';
import { ProjectConfigSchema } from '../src/schemas.js';

describe('역할 배정', () => {
  it('기본 배정은 저장할 수 있다', () => {
    expect(rolesProblem(ProjectConfigSchema.parse({}).roles)).toBeNull();
  });

  it('구현은 작업 사본에 쓸 수 있는 에이전트만', () => {
    expect(WRITE_AGENTS.every((a) => AGENT_IDS.includes(a))).toBe(true);
    expect(rolesProblem({ implement: 'claude-code' })).toBeNull();
    // agy도 구현을 맡는다 (S11: 작업 폴더 안 편집, 샌드박스 안 명령)
    expect(rolesProblem({ implement: 'antigravity' })).toBeNull();
    expect(rolesProblem({ implement: 'some-reader' })).toMatch(/작업 사본에 쓰지 못해 구현을 맡지 못합니다/);
  });
});
