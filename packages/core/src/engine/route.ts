// 검증 결과 라우팅 (설계 3.2절). 순수 함수만 둔다.
import type { Criterion, VerifyResult } from '../schemas.js';

export interface RouteInput {
  checksPassed: boolean;
  /** normalizeResults를 거친 결과 */
  results: readonly VerifyResult[];
  /** 이번 구현 회차에서 blocked 재검증을 이미 했는가 */
  reverifiedThisAttempt: boolean;
  designReturns: number;
  maxDesignReturns: number;
  implRetries: number;
  maxImplRetries: number;
}

export type RouteDecision =
  | { action: 'final' }
  | { action: 'reverify'; blocked: string[] }
  | { action: 'redesign'; specDefects: string[] }
  | { action: 'retry_implement'; failures: string[] }
  | { action: 'escalate'; reason: string };

export function route(i: RouteInput): RouteDecision {
  const blocked = i.results.filter((r) => r.verdict === 'blocked').map((r) => r.id);
  const specDefects = i.results.filter((r) => r.verdict === 'fail' && r.defect === 'spec').map((r) => r.id);
  const implDefects = i.results.filter((r) => r.verdict === 'fail' && r.defect === 'implementation').map((r) => r.id);

  // 1. blocked는 이번 구현에 대해 한 번만 다시 검증한다 (구현 재시도 횟수 차감 없음)
  if (blocked.length > 0 && !i.reverifiedThisAttempt) return { action: 'reverify', blocked };
  // 2. 스펙 결함은 설계로. 설계 복귀를 다 썼으면 구현 재시도로는 못 고치므로 사람에게
  if (specDefects.length > 0) {
    return i.designReturns < i.maxDesignReturns
      ? { action: 'redesign', specDefects }
      : { action: 'escalate', reason: `스펙 결함(${specDefects.join(', ')})이 있는데 설계 복귀를 모두 썼습니다` };
  }
  // 3. 구현 결함(또는 검사 실패)은 재시도. 재검증 뒤에도 blocked가 남아 있어도 구현 결함이 있으면 여기로 온다
  if (implDefects.length > 0 || !i.checksPassed) {
    const failures = [...(i.checksPassed ? [] : ['정해진 검사']), ...implDefects];
    return i.implRetries < i.maxImplRetries
      ? { action: 'retry_implement', failures }
      : { action: 'escalate', reason: `구현 재시도(${i.maxImplRetries}회)를 모두 썼습니다: ${failures.join(', ')}` };
  }
  // 4. 모두 통과
  if (blocked.length === 0) return { action: 'final' };
  // 5. 재검증 뒤에도 blocked만 남음
  return { action: 'escalate', reason: `다시 검증해도 판단할 수 없는 기준이 남았습니다: ${blocked.join(', ')}` };
}

/** 정해진 검사가 실패하면 검증 없이 바로 구현 재시도 (설계 7.1절) */
export function routeChecksFailure(implRetries: number, maxImplRetries: number, failed: readonly string[]): RouteDecision {
  return implRetries < maxImplRetries
    ? { action: 'retry_implement', failures: failed.map((f) => `검사 ${f}`) }
    : { action: 'escalate', reason: `구현 재시도(${maxImplRetries}회)를 모두 썼습니다: 검사 ${failed.join(', ')} 실패` };
}

/**
 * 검증자 출력 정규화 (②계획 프롬프트 절):
 * 빠진 기준은 blocked, fail이 아닌 항목의 defect는 none, fail인데 defect가 none이면 implementation.
 * 기준에 없는 ID는 버린다.
 */
export function normalizeResults(criteria: readonly Criterion[], results: readonly VerifyResult[]): VerifyResult[] {
  const byId = new Map<string, VerifyResult>();
  for (const r of results) if (!byId.has(r.id)) byId.set(r.id, r);
  return criteria.map((c) => {
    const r = byId.get(c.id);
    if (!r) return { id: c.id, verdict: 'blocked', defect: 'none', reason: '검증 결과에 이 기준이 없습니다', evidence: [] };
    if (r.verdict !== 'fail') return { ...r, defect: 'none' };
    return r.defect === 'none' ? { ...r, defect: 'implementation' } : r;
  });
}

export function countVerdicts(results: readonly VerifyResult[]): { pass: number; fail: number; blocked: number } {
  return {
    pass: results.filter((r) => r.verdict === 'pass').length,
    fail: results.filter((r) => r.verdict === 'fail').length,
    blocked: results.filter((r) => r.verdict === 'blocked').length,
  };
}
