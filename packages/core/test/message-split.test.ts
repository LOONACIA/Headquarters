// 말풍선: 에이전트 말 뒤에 붙은 구조화 출력(JSON)을 떼어 낸다 (agy는 말과 JSON을 한 메시지로 보냄)
import { describe, expect, it } from 'vitest';
import { splitTrailingJson } from '@hq/core';

describe('splitTrailingJson', () => {
  it('말 뒤에 붙은 JSON을 떼어 낸다', () => {
    const r = splitTrailingJson('모든 기준을 확인했습니다. 최종 판정을 제출합니다.{"notes":"","results":[{"id":"AC-1","verdict":"pass"}]}');
    expect(r).toEqual({ prose: '모든 기준을 확인했습니다. 최종 판정을 제출합니다.', hasJson: true });
  });

  it('코드 울타리로 감싼 JSON도 떼어 낸다', () => {
    const r = splitTrailingJson('결과입니다.\n```json\n{"tests":[]}\n```');
    expect(r).toEqual({ prose: '결과입니다.', hasJson: true });
  });

  it('JSON만 있으면 말은 비어 있다', () => {
    expect(splitTrailingJson('  {"a":1}  ')).toEqual({ prose: '', hasJson: true });
    expect(splitTrailingJson('[1,2]')).toEqual({ prose: '', hasJson: true });
  });

  it('말 속의 괄호는 JSON으로 보지 않는다', () => {
    const text = '[AC-3] 기준을 보고 {name, phone} 입력을 확인하겠습니다.';
    expect(splitTrailingJson(text)).toEqual({ prose: text, hasJson: false });
  });
});
