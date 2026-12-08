// 나눈 의뢰의 단계 표: 줄마다 몇째 단계인지, 엔진 회차를 단계 안의 회차로
import type { StageKind } from '@hq/core';
import { describe as group, expect, it } from 'vitest';
import { roundsOf, stepsOfStages } from '../src/shared/labels.js';

group('나눈 의뢰의 단계 표: 줄마다 몇째 단계인지', () => {
  // 구현·시험 회차는 구현 횟수, 감정 회차는 감정 횟수라 회차 번호로는 알 수 없다 (검토에서 찾음)
  const st = (kind: string, step?: number) => ({ kind, output: step === undefined ? null : { step } });
  it('1단계에서 시험이 실패해 다시 구현해도 그 줄들은 1단계', () => {
    // 구현1 → 시험1 실패 → 구현2 → 시험2 → 감정1 합격(1단계) → 구현3 → 시험3 → 감정2 합격(2단계)
    const stages = [st('prepare'), st('design'), st('implement'), st('checks'), st('implement'), st('checks'), st('verify', 1), st('implement'), st('checks'), st('verify', 2)];
    expect(stepsOfStages(stages, 2)).toEqual([null, null, 1, 1, 1, 1, 1, 2, 2, 2]);
  });
  it('감정 불가로 다시 감정해도 다음 단계의 구현은 다음 단계', () => {
    // 구현1 → 감정1 감정 불가(1단계) → 감정2 합격(1단계) → 구현2 → 감정3(2단계)
    const stages = [st('implement'), st('checks'), st('verify', 1), st('verify', 1), st('implement'), st('checks'), st('verify', 2)];
    expect(stepsOfStages(stages, 2)).toEqual([1, 1, 1, 1, 2, 2, 2]);
  });
  it('감정서가 없는 감정(오류)은 같은 단계의 뒤 감정을, 진행 중인 마지막 줄들은 지금 단계를 따른다', () => {
    const stages = [st('implement'), st('verify'), st('verify', 1), st('implement'), st('checks')];
    expect(stepsOfStages(stages, 2)).toEqual([1, 1, 1, 2, 2]);
  });
  it('설계 복귀 앞에서 감정 없이 끝난 줄은 알 수 없음(null), 복귀 뒤는 감정서를 따른다', () => {
    const stages = [st('implement'), st('verify', 1), st('implement'), st('checks'), st('design'), st('implement'), st('verify', 2)];
    expect(stepsOfStages(stages, 2)).toEqual([1, 1, null, null, null, 2, 2]);
  });
});

group('단계 안의 회차: 엔진 회차는 의뢰 전체로 이어 세고, 화면은 단계마다 1부터', () => {
  const st = (kind: StageKind, round: number, step?: number) => ({ kind, round, output: step === undefined ? null : { step } });
  it('구현·감정 번호는 단계가 바뀌면 1부터, 시험은 그 구현의 번호, 설계 복귀 앞의 모르는 줄은 복귀 뒤 단계', () => {
    // 단계 1: 구현1(시험 실패) → 구현2 → 감정1 합격. 단계 2: 구현3(시험 실패, 길드장 호출에서 다시 설계) → 설계 복귀 → 구현4 → 감정2 불합격 → 구현5 → 감정3
    // 구현3은 감정 없이 설계로 돌아가 단계를 알 수 없다: 앞의 감정(단계 1 합격)이 아니라 복귀 뒤 단계를 따라야 한다
    const stages = [
      st('design', 1),
      st('implement', 1), st('checks', 1), st('implement', 2), st('checks', 2), st('verify', 1, 1),
      st('implement', 3), st('checks', 3),
      st('design', 2),
      st('implement', 4), st('checks', 4), st('verify', 2, 2), st('implement', 5), st('checks', 5), st('verify', 3, 2),
    ];
    const of = roundsOf(stages, 2);
    const at = (kind: StageKind, round: number) => {
      const p = of(kind, round);
      return p && [p.step, p.nth];
    };
    expect([1, 2, 3, 4, 5].map((r) => at('implement', r))).toEqual([[1, 1], [1, 2], [2, 1], [2, 2], [2, 3]]);
    expect([1, 2, 3, 4, 5].map((r) => at('checks', r))).toEqual([[1, 1], [1, 2], [2, 1], [2, 2], [2, 3]]);
    expect([1, 2, 3].map((r) => at('verify', r))).toEqual([[1, 1], [2, 1], [2, 2]]);
    // 설계는 단계와 상관없이 엔진의 설계 회차
    expect(of('design', 2)).toEqual({ step: null, nth: 2 });
    // 상세를 다시 읽기 전에 온 다음 회차는 지금 단계에서 이어 센다
    expect(at('implement', 6)).toEqual([2, 4]);
  });
  it('다음 단계로 막 넘어가 기록에 없는 회차는 그 단계의 처음', () => {
    const stages = [st('implement', 1), st('checks', 1), st('verify', 1, 1)];
    expect(roundsOf(stages, 2)('implement', 2)).toEqual({ step: 2, nth: 1 });
  });
});
