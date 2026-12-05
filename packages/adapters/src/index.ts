/** 기본 어댑터 ID. 어느 역할에 어느 에이전트를 쓸지는 프로젝트 설정으로 정한다 (설계 4절). */
export const ADAPTER_IDS = ['claude-code', 'codex', 'antigravity'] as const;
export type AdapterId = (typeof ADAPTER_IDS)[number];
