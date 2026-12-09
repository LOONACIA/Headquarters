// 사용 한도로 다른 에이전트에게 넘기기 (설계 11절). 순수 함수와 길드 설정만 둔다.
// 담당이 한도에 걸리면 리셋까지 쉬는 대신, 같은 단계를 다른 에이전트가 새 세션으로 이어받는다.
// 넘긴 역할은 넘겨받은 에이전트가 계속 맡는다 (돌아가면 세션이 또 끊김). 단, 단계로 나눈 의뢰의 다음 단계는 어차피 새 세션이라
// 그때 원래 담당이 풀렸으면 돌려준다 (설계 결정 64).
import type { UsageWindow } from '../agent.js';
import type { LimitMark } from '../store.js';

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

/**
 * 사용률이 cap 아래로 내려가는 시각: cap 이상인 창이 모두 리셋되는 때 (사용률은 창이 리셋될 때만 내려간다).
 * cap 이상인 창이 없거나, 그 가운데 리셋 시각을 모르거나 이미 지난 창이 있으면 null (다시 볼 때를 모름)
 */
export function usageDropsAt(windows: readonly UsageWindow[], cap: number, now: number): number | null {
  const over = windows.filter((w) => w.usedPercent >= cap);
  if (!over.length) return null;
  let at = 0;
  for (const w of over) {
    if (w.resetsAt === null || w.resetsAt <= now) return null;
    at = Math.max(at, w.resetsAt);
  }
  return at;
}

/**
 * 풀리는 시각을 모르는 한도를 막힌 것으로 보는 시간. 짧게 잡는다: 틀려서 아직 막힌 에이전트에게 넘기면 곧바로 다시 걸려 다음으로 넘어갈 뿐이지만,
 * 길게 잡아 풀린 에이전트를 빼면 넘겨받을 에이전트가 없어 의뢰가 쉰다
 */
export const UNKNOWN_LIMIT_MS = 60 * 60_000;

/** 막힌 것으로 보는 끝 (풀리는 시각, 모르면 걸린 뒤 UNKNOWN_LIMIT_MS) */
export function limitEndsAt(m: LimitMark): number {
  return m.until ?? m.at + UNKNOWN_LIMIT_MS;
}

/** 아직 막혀 있는 에이전트 (풀리는 시각을 모르는 것은 걸린 뒤 UNKNOWN_LIMIT_MS 동안) */
export function stillLimited(limited: Readonly<Record<string, LimitMark>>, now: number): string[] {
  return Object.entries(limited)
    .filter(([, m]) => limitEndsAt(m) > now)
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

type StepRole = 'implement' | 'verify';

/**
 * 한도가 풀렸다고 확실히 아는 에이전트: 풀리는 시각을 알고 그 시각이 지났다. 돌려주기(returnRoles)에 쓴다.
 * 시각을 모르는 한도는 UNKNOWN_LIMIT_MS가 지나도 넣지 않는다: 넘길 때는 틀려도 다음 후보로 넘어갈 뿐이지만, 돌려줄 때 틀리면
 * 지금 잘 맡고 있는 담당(사람이 고른 담당 포함)을 무르고 의뢰가 다시 쉰다. 기록이 없는 에이전트(기록 전의 의뢰, 쉬었다 재개해 지운 것)도 모른다
 */
export function surelyReleased(limited: Readonly<Record<string, LimitMark>>, now: number): string[] {
  return Object.entries(limited)
    .filter(([, m]) => m.until !== null && m.until <= now)
    .map(([agent]) => agent);
}

/**
 * 단계로 나눈 의뢰가 다음 단계로 갈 때 넘겼던 구현·감정을 원래 담당에게 돌려줄 배정 (설계 결정 64). 바꿀 것이 없으면 빈 객체.
 * 다음 단계의 구현·감정은 어차피 새 세션이라 돌려줘도 끊기는 세션이 없다. 원래 담당의 한도가 풀렸다고 확실히 알 때만 돌려준다(surelyReleased).
 * 돌려준 뒤에도 넘길 때의 규칙을 지킨다: 구현과 감정은 다른 에이전트가 맡고, 새로 감정을 맡는 에이전트는 이 의뢰에서 구현한 적이 없어야 한다.
 * 길드장이 처음부터 같은 에이전트에게 구현과 감정을 맡겼으면 그 배정으로 돌아가는 것은 된다
 */
export function returnRoles(i: {
  /** 지금 역할 배정 */
  roles: Readonly<Record<HandoverRole, string>>;
  /** 넘기기 전의 담당 (넘긴 적이 있는 역할만) */
  original: Readonly<Partial<Record<HandoverRole, string>>>;
  /** 한도가 풀렸다고 확실히 아는 에이전트 (surelyReleased) */
  released: readonly string[];
  /** 이 의뢰에서 구현을 맡았던 에이전트 */
  coders: readonly string[];
}): Partial<Record<StepRole, string>> {
  const back = (role: StepRole): string | undefined => {
    const o = i.original[role];
    return o && o !== i.roles[role] && i.released.includes(o) ? o : undefined;
  };
  const assigned = { implement: i.original.implement ?? i.roles.implement, verify: i.original.verify ?? i.roles.verify };
  const allowed = (implement: string, verify: string): boolean =>
    implement === verify
      ? assigned.implement === assigned.verify && implement === assigned.implement
      : verify === i.roles.verify || !i.coders.includes(verify);
  const implement = back('implement');
  const verify = back('verify');
  // 둘 다 돌려줄 수 없으면 하나씩
  const tries: Partial<Record<StepRole, string>>[] = [
    { ...(implement ? { implement } : {}), ...(verify ? { verify } : {}) },
    ...(implement && verify ? [{ implement }, { verify }] : []),
  ];
  return tries.find((t) => Object.keys(t).length > 0 && allowed(t.implement ?? i.roles.implement, t.verify ?? i.roles.verify)) ?? {};
}
