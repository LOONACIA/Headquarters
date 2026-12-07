// 사용 한도로 다른 에이전트에게 넘기기 (설계 11절). 순수 함수와 길드 설정만 둔다.
// 담당이 한도에 걸리면 리셋까지 쉬는 대신, 같은 단계를 다른 에이전트가 새 세션으로 이어받는다.
// 넘긴 역할은 의뢰가 끝날 때까지 넘겨받은 에이전트가 맡는다 (돌아가면 세션이 또 끊김).

export type HandoverRole = 'design' | 'implement' | 'verify';

/** 길드 설정 (설정 키 LIMIT_HANDOVER_SETTING_KEY) */
export interface LimitHandoverSettings {
  /** 한도에 걸리면 다른 에이전트에게 넘긴다 (기본 켬) */
  enabled: boolean;
  /** 길드장이 직접 쓰는 에이전트. 이 에이전트에게는 사용률이 OWNER_USAGE_CAP 아래일 때만 넘긴다 (길드장 몫을 남김) */
  ownerAgents: string[];
}

export const LIMIT_HANDOVER_SETTING_KEY = 'limitHandover';
export const DEFAULT_LIMIT_HANDOVER: Readonly<LimitHandoverSettings> = Object.freeze({ enabled: true, ownerAgents: ['claude-code'] });
/** 길드장이 직접 쓰는 에이전트에게 넘길 수 있는 사용률 상한(%). 구독 사용량의 창(5시간, 주간 등) 가운데 가장 높은 것과 비교한다 */
export const OWNER_USAGE_CAP = 80;

/** 저장된 값을 읽는다. 모르는 모양이면 기본값 */
export function parseLimitHandover(v: unknown): LimitHandoverSettings {
  if (typeof v !== 'object' || v === null) return { ...DEFAULT_LIMIT_HANDOVER, ownerAgents: [...DEFAULT_LIMIT_HANDOVER.ownerAgents] };
  const o = v as Record<string, unknown>;
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : DEFAULT_LIMIT_HANDOVER.enabled,
    ownerAgents: Array.isArray(o.ownerAgents) ? o.ownerAgents.filter((a): a is string => typeof a === 'string') : [...DEFAULT_LIMIT_HANDOVER.ownerAgents],
  };
}

/** 아직 막혀 있는 에이전트 (풀리는 시각을 모르는 것은 막힌 채로 본다) */
export function stillLimited(limited: Readonly<Record<string, number | null>>, now: number): string[] {
  return Object.entries(limited)
    .filter(([, until]) => until === null || until > now)
    .map(([agent]) => agent);
}

/**
 * 한도에 걸린 역할을 넘겨받을 에이전트 후보 (앞이 먼저). 비면 넘기지 않고 쉰다.
 * - 지금 담당과 막힌 에이전트는 뺀다.
 * - 감정: 이 의뢰에서 구현을 맡았던 에이전트와 지금 구현 담당은 뺀다 (자기 코드를 자기가 감정하지 않음, 서로 다른 모델이 확인한다는 가설).
 * - 구현: 지금 감정 담당은 뺀다 (같은 까닭).
 * - 설계: 감정 담당을 뒤로 미룬다 (자기 의뢰서로 감정하면 스펙 결함을 덜 본다).
 * 길드장이 처음부터 같은 에이전트에게 구현과 감정을 맡겼으면 그 배정은 그대로 두고, 넘길 때만 이 규칙을 지킨다.
 */
export function handoverCandidates(i: {
  role: HandoverRole;
  /** 지금 역할 배정 */
  roles: Readonly<Record<HandoverRole, string>>;
  /** 부를 수 있는 에이전트 (순서대로) */
  agents: readonly string[];
  /** 지금 막혀 있다고 아는 에이전트 (방금 걸린 담당 포함) */
  limited: readonly string[];
  /** 이 의뢰에서 구현을 맡았던 에이전트 */
  coders: readonly string[];
}): string[] {
  const out = i.agents.filter((a) => a !== i.roles[i.role] && !i.limited.includes(a));
  if (i.role === 'verify') return out.filter((a) => a !== i.roles.implement && !i.coders.includes(a));
  if (i.role === 'implement') return out.filter((a) => a !== i.roles.verify);
  return [...out.filter((a) => a !== i.roles.verify), ...out.filter((a) => a === i.roles.verify)];
}
