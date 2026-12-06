// 게시판 찾기
import { describe, expect, it } from 'vitest';
import { runMatches, searchWords } from '../src/shared/run-search.js';

describe('게시판 찾기', () => {
  it('낱말로 나누고 소문자로', () => {
    expect(searchWords('  장바구니  Total ')).toEqual(['장바구니', 'total']);
    expect(searchWords('   ')).toEqual([]);
  });
  it('낱말을 모두 담아야 맞음 (필드를 가로질러도)', () => {
    const fields = ['장바구니 합계를 고쳐 줘', '20261207-ab12', 'fix/cart-total', '스튜디오 슬롯', '의뢰 완료'];
    expect(runMatches(searchWords('장바구니'), fields)).toBe(true);
    expect(runMatches(searchWords('CART 슬롯'), fields)).toBe(true);
    expect(runMatches(searchWords('ab12 완료'), fields)).toBe(true);
    expect(runMatches(searchWords('장바구니 철회'), fields)).toBe(false);
  });
  it('빈 찾기는 모두 맞음, 빈 필드는 건너뜀', () => {
    expect(runMatches([], ['x'])).toBe(true);
    expect(runMatches(['x'], [null, undefined, 'xy'])).toBe(true);
  });
});
