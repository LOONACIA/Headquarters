// 단계로 나눈 의뢰 (설계 3.3절): 한 의뢰 안에서 구현·검사·감정을 단계마다 돈다.
// 단계가 1개인 의뢰와 이 기능 전의 의뢰(기준에 step이 없음)는 모두 단계 1이다.
import type { Criterion, StepPlan } from './schemas.js';

/** 기준의 단계 (없으면 1) */
export function stepOf(c: { step?: number | undefined }): number {
  return c.step ?? 1;
}

/** 설계의 단계 수 (나누지 않았으면 1) */
export function stepCountOf(d: { steps?: readonly StepPlan[] | undefined }): number {
  return Math.max(1, d.steps?.length ?? 0);
}

export function criteriaOfStep<T extends { step?: number | undefined }>(criteria: readonly T[], step: number): T[] {
  return criteria.filter((c) => stepOf(c) === step);
}

/** 설계 출력의 단계 규칙: 나누면 단계마다 기준이 하나 이상, 기준의 단계 번호는 1..n. 맞지 않으면 이유 */
export function stepProblem(d: { steps: readonly StepPlan[]; criteria: readonly Criterion[] }): string | null {
  const n = stepCountOf(d);
  if (n === 1) return null;
  const outside = d.criteria.filter((c) => stepOf(c) > n).map((c) => `${c.id}(단계 ${stepOf(c)})`);
  if (outside.length) return `단계는 ${n}개인데 그보다 큰 단계 번호를 쓴 기준이 있습니다: ${outside.join(', ')}`;
  const empty = Array.from({ length: n }, (_, i) => i + 1).filter((s) => criteriaOfStep(d.criteria, s).length === 0);
  if (empty.length) return `기준이 없는 단계가 있습니다: 단계 ${empty.join(', ')}`;
  return null;
}

/**
 * 다시 설계한 뒤 합격한 단계(1..passed)의 기준이 바뀐 가장 앞 단계. 바뀐 게 없으면 null.
 * 기준의 ID, 내용, 확인 방법이 같고 같은 단계에 있으면 그대로로 본다 (단계 이름과 목표 문구는 보지 않음)
 */
export function firstChangedStep(before: readonly Criterion[], after: readonly Criterion[], passed: number): number | null {
  const key = (c: Criterion) => JSON.stringify([c.id, c.desc.trim(), c.verify]);
  for (let s = 1; s <= passed; s++) {
    const a = criteriaOfStep(before, s).map(key).sort();
    const b = criteriaOfStep(after, s).map(key).sort();
    if (a.length !== b.length || a.some((x, i) => x !== b[i])) return s;
  }
  return null;
}
