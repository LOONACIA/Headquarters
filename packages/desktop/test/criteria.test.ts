// 2회차 설계 결재: 직전 회차와 비교해 새 기준, 바뀐 기준, 빠진 기준을 찾는다
import { describe, expect, it } from 'vitest';
import { criteriaChanges } from '../src/shared/criteria.js';

const c = (id: string, desc: string, verify: 'test' | 'e2e' | 'review' = 'test') => ({ id, desc, verify });

describe('criteriaChanges', () => {
  it('새 기준, 바뀐 기준(설명이나 확인 방법), 빠진 기준', () => {
    const before = [c('AC-1', '목록을 보여 준다'), c('AC-2', '마감이면 0석'), c('AC-3', '예약 버튼', 'e2e'), c('AC-4', '사라질 기준')];
    const now = [c('AC-1', '목록을 보여 준다 '), c('AC-2', '마감이면 마감 배지만'), c('AC-3', '예약 버튼', 'review'), c('AC-5', '새로 생긴 기준')];
    const r = criteriaChanges(now, before);
    expect([...r.mark.entries()]).toEqual([
      ['AC-2', 'changed'],
      ['AC-3', 'changed'],
      ['AC-5', 'new'],
    ]);
    expect(r.removed).toEqual(['AC-4']);
  });

  it('그대로면 표시가 없다', () => {
    const same = [c('AC-1', 'a'), c('AC-2', 'b')];
    expect(criteriaChanges(same, same)).toEqual({ mark: new Map(), removed: [] });
  });
});
