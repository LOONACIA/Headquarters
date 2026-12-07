// 기록 한 줄: 엔진의 영어 값(결과, 결재, 개발 서버 상태)을 한국어로 보여 준다
import { describe as group, expect, it } from 'vitest';
import { describe, describeStored, josa, particle, shortRunPaths, stepsOfStages, waitedText } from '../src/shared/labels.js';
import type { HqEvent } from '@hq/core';

group('기록 문구', () => {
  it('단계 결과를 한국어로', () => {
    expect(describe({ type: 'stage.ended', stage: 'implement', role: 'implement', agent: 'codex', round: 1, outcome: 'interrupted' })).toBe('구현 끝: 중단');
    expect(describe({ type: 'stage.ended', stage: 'verify', role: 'verify', agent: 'antigravity', round: 1, outcome: 'pass' })).toBe('감정 끝: 합격');
  });

  it('다른 버전이 남긴 모르는 이벤트는 기록에 빈 줄로 남기지 않는다', () => {
    const unknown = { type: 'future.thing', detail: 'x' } as unknown as HqEvent;
    expect(describeStored({ id: 1, runId: 'r', ts: 1, event: unknown })).toBeNull();
  });

  it('결재에서 고른 것을 한국어로 (호출 응답 포함)', () => {
    expect(describe({ type: 'gate.decided', gate: 'design', round: 1, action: 'approve' })).toBe('설계 결재: 승인');
    expect(describe({ type: 'gate.decided', gate: 'final', round: 1, action: 'merge' })).toBe('최종 결재: 보상 수령(머지)');
    expect(describe({ type: 'gate.decided', gate: 'escalation', round: 1, action: 'retry_stage' })).toBe('길드장 호출: 같은 단계 다시');
  });

  it('개발 서버 상태를 한국어로', () => {
    expect(describe({ type: 'devserver', state: 'stopped', url: 'http://127.0.0.1:5199/' })).toBe('개발 서버 내림: http://127.0.0.1:5199/');
  });

  it('이름 뒤 조사는 받침에 맞춘다', () => {
    expect(describe({ type: 'gate.waiting', gate: 'design', round: 1 })).toBe('설계 결재를 기다림');
    expect(describe({ type: 'gate.waiting', gate: 'escalation', round: 1 })).toBe('길드장 호출을 기다림');
    expect(describe({ type: 'limit.paused', agent: '도른' })).toBe('도른이 여관에서 휴식');
    expect(describe({ type: 'limit.paused', agent: '미라' })).toBe('미라가 여관에서 휴식');
    expect(particle('엘린', '이', '가')).toBe('이');
    // 한글이 아니면 끝 글자 소리로: 4(사) → 가, 1(일) → 이, request → 를
    expect(josa('20261206-b144', '이', '가')).toBe('20261206-b144가');
    expect(josa('20261206-6a61', '이', '가')).toBe('20261206-6a61이');
    expect(josa('hq/20261206-fake-request', '을', '를')).toBe('hq/20261206-fake-request를');
  });
});

group('결재 기다린 시간', () => {
  it('10분부터 분·시간·일로', () => {
    const min = 60_000;
    expect(waitedText(9 * min + 59_000)).toBeNull();
    expect(waitedText(10 * min)).toBe('10분째');
    expect(waitedText(59 * min)).toBe('59분째');
    expect(waitedText(60 * min)).toBe('1시간째');
    expect(waitedText(7 * 60 * min + 30 * min)).toBe('7시간째');
    expect(waitedText(49 * 60 * min)).toBe('2일째');
  });
});

group('증거의 의뢰 폴더 경로 줄이기', () => {
  it('역슬래시·슬래시 모두, 문장 속에서도', () => {
    expect(shortRunPaths('C:\\Users\\me\\AppData\\Roaming\\Headquarters\\runs\\20261206-bb4e\\e2e\\round-4\\AC-5.png')).toBe('…\\e2e\\round-4\\AC-5.png');
    expect(shortRunPaths('스크린샷 C:/Users/me/AppData/Roaming/Headquarters/runs/20261206-3e83/e2e/round-1/AC-2.png 확인')).toBe('스크린샷 …/e2e/round-1/AC-2.png 확인');
  });
  it('의뢰 폴더가 아니면 그대로 (null)', () => {
    expect(shortRunPaths('src/runs/20261206-bb4e/a.ts')).toBeNull();
    expect(shortRunPaths('npm test 통과')).toBeNull();
    // 작업 사본 안의 기록 폴더(이름이 의뢰 id 모양이 아님)
    expect(shortRunPaths('C:\\wt\\.headquarters\\runs\\20261206-counter\\spec.md')).toBeNull();
  });
  it('앞에 이어 붙은 경로를 삼키지 않고, file:/// 주소의 드라이브만 줄인다', () => {
    expect(shortRunPaths('L:\\work\\app\\src\\cart.ts:12,C:\\Users\\me\\AppData\\Roaming\\Headquarters\\runs\\20261206-bb4e\\e2e\\round-1\\AC-1.png')).toBe('L:\\work\\app\\src\\cart.ts:12,…\\e2e\\round-1\\AC-1.png');
    expect(shortRunPaths('file:///C:/Users/me/AppData/Roaming/Headquarters/runs/20261206-bb4e/e2e/round-1/AC-1.png')).toBe('file:///…/e2e/round-1/AC-1.png');
  });
});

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
