// 완료 기준 비교 (순수 함수: 화면과 테스트가 함께 쓴다)
import type { Criterion } from '@hq/core';

/** 직전 회차와 비교한 기준별 변화: new(새로 생김), changed(설명이나 확인 방법이 바뀜). 그대로면 없음 */
export function criteriaChanges(now: readonly Criterion[], before: readonly Criterion[]): { mark: Map<string, 'new' | 'changed'>; removed: string[] } {
  const prev = new Map(before.map((c) => [c.id, c]));
  const mark = new Map<string, 'new' | 'changed'>();
  for (const c of now) {
    const p = prev.get(c.id);
    if (!p) mark.set(c.id, 'new');
    else if (p.desc.trim() !== c.desc.trim() || p.verify !== c.verify) mark.set(c.id, 'changed');
  }
  const ids = new Set(now.map((c) => c.id));
  return { mark, removed: before.filter((c) => !ids.has(c.id)).map((c) => c.id) };
}
