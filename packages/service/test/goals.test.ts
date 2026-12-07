// 새 의뢰 창: "---" 줄로 의뢰 여러 건을 나눈다
import { describe, expect, it } from 'vitest';
import { goalHeadline, splitGoals } from '../src/protocol/goals.js';

describe('의뢰 나누기', () => {
  it('"---"만 있는 줄로 나누고, 빈 의뢰는 버린다', () => {
    const text = ['수업 목록을 보여 줘.', '정원도 함께.', '---', '', '예약 기능을 넣어 줘.', '  ----  ', '---', '취소와 대기 명단'].join('\r\n');
    expect(splitGoals(text)).toEqual(['수업 목록을 보여 줘.\n정원도 함께.', '예약 기능을 넣어 줘.', '취소와 대기 명단']);
  });

  it('줄 안의 ---나 마크다운 목록은 경계가 아니다', () => {
    expect(splitGoals('가격은 10,000원 --- 20,000원\n- 목록 하나\n--- 끝')).toHaveLength(1);
    expect(splitGoals('  \n')).toEqual([]);
  });

  it('목록 제목은 첫 줄에서 마크다운 제목 기호를 뺀다', () => {
    expect(goalHeadline('## 1. 수업 등록과 목록\n자세한 내용')).toBe('1. 수업 등록과 목록');
    expect(goalHeadline('가'.repeat(80), 10)).toBe(`${'가'.repeat(9)}…`);
  });
});
