// 거래처 설정의 역할 배정·모델 칸이 쓰는 길드원 정보 (화면 번들에도 들어가서 코어를 가져오지 않는다).
// 코어(agent.ts)와 같은지 test/agents.test.ts가 확인한다.

export const AGENTS = ['claude-code', 'codex', 'antigravity'] as const;

/** 작업 사본에 쓸 수 있는 길드원. agy 어댑터는 읽기 전용만 지원해서 구현을 맡지 못한다 */
export const WRITERS: readonly string[] = ['claude-code', 'codex'];

/** 모델을 비웠을 때 쓰는 모델 (없으면 각 CLI의 기본 모델) */
export const DEFAULT_MODELS: Readonly<Record<string, string>> = { antigravity: 'gemini-4-neon-medium' };

export const DEFAULT_ROLES = { design: 'claude-code', implement: 'codex', verify: 'antigravity' } as const;

export interface Roles {
  design: string;
  implement: string;
  verify: string;
}

/** 저장할 수 없는 역할 배정이면 그 까닭 */
export function rolesProblem(r: Roles): string | null {
  if (!WRITERS.includes(r.implement)) return `${r.implement}는 읽기 전용으로만 일해서 구현을 맡지 못합니다`;
  return null;
}

export function isDefaultRoles(r: Roles): boolean {
  return sameRoles(r, DEFAULT_ROLES);
}

function sameRoles(a: Roles, b: Roles): boolean {
  return a.design === b.design && a.implement === b.implement && a.verify === b.verify;
}

/** 기본 조합 말고 실제 길드원으로 머지까지 지나간 역할 배정 (2026-12-07 시험, 문서 overnight-2026-12-07.md ⑦) */
export const TESTED_ROLES: readonly Roles[] = [{ design: 'codex', implement: 'claude-code', verify: 'antigravity' }];

export function isTestedRoles(r: Roles): boolean {
  return TESTED_ROLES.some((t) => sameRoles(r, t));
}
