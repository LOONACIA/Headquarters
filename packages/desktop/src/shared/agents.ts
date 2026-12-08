// 거래처 설정의 역할 배정·모델 칸이 쓰는 에이전트 정보. 목록·기본값·저장 규칙은 엔진의 것(@hq/core/agents)을 그대로 쓴다.
// 화면 번들에도 들어가므로 엔진 전체(@hq/core)가 아니라 의존이 없는 그 파일만 가져온다.
import { AGENT_IDS, DEFAULT_AGENT_MODELS, DEFAULT_AGENT_ROLES, roleDiff, rolesProblem, RUN_ROLES, WRITE_AGENTS, type RoleOverride } from '@hq/core/agents';

export { roleDiff, rolesProblem, RUN_ROLES, type RoleOverride };

export const AGENTS = AGENT_IDS;

/** 작업 사본에 쓸 수 있는 에이전트 (구현 후보). 지금은 셋 다 (agy는 S11, 2026-12-07) */
export const WRITERS: readonly string[] = WRITE_AGENTS;

/** 모델을 비웠을 때 쓰는 모델 (없으면 각 CLI의 기본 모델) */
export const DEFAULT_MODELS: Readonly<Record<string, string>> = DEFAULT_AGENT_MODELS as Readonly<Record<string, string>>;

export const DEFAULT_ROLES = DEFAULT_AGENT_ROLES;

export interface Roles {
  design: string;
  implement: string;
  verify: string;
}

export function isDefaultRoles(r: Roles): boolean {
  return sameRoles(r, DEFAULT_ROLES);
}

function sameRoles(a: Roles, b: Roles): boolean {
  return a.design === b.design && a.implement === b.implement && a.verify === b.verify;
}

/**
 * 기본 조합 말고 실제 에이전트로 머지까지 지나간 역할 배정
 * - 도른 설계 · 엘린 구현 · 미라 감정 (2026-12-07, `check:desktop-live --roles design=codex,implement=claude-code`로 머지)
 * - 엘린 설계 · 미라 구현 · 도른 감정 (2026-12-07, 설계 결정 50. `check:desktop-live --roles implement=antigravity,verify=codex`로 머지)
 * - 설계만 Codex 또는 Antigravity, 나머지는 기본 (2026-12-08, `check:desktop-live --roles design=codex`, `--roles design=antigravity`로 머지)
 */
export const TESTED_ROLES: readonly Roles[] = [
  { design: 'codex', implement: 'claude-code', verify: 'antigravity' },
  { design: 'claude-code', implement: 'antigravity', verify: 'codex' },
  { design: 'codex', implement: 'codex', verify: 'antigravity' },
  { design: 'antigravity', implement: 'codex', verify: 'antigravity' },
];

export function isTestedRoles(r: Roles): boolean {
  return TESTED_ROLES.some((t) => sameRoles(r, t));
}
