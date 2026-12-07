// 기록 한 줄: 엔진의 영어 값(결과, 결재, 개발 서버 상태)을 한국어로 보여 준다
import { describe as group, expect, it } from 'vitest';
import { describe, describeStored, josa, particle, shortRunPaths, stepOfRound, waitedText } from '../src/shared/labels.js';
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
  });
});

group('나눈 의뢰의 회차가 몇째 단계인지', () => {
  it('앞 단계가 합격한 회차 다음부터 그 단계가 합격한 회차까지', () => {
    // 1단계는 2회차에 합격(1회차 불합격), 2단계는 3회차, 3단계는 아직
    const steps = [{ passedRound: 2 }, { passedRound: 3 }, { passedRound: null }];
    expect([1, 2, 3, 4, 5].map((r) => stepOfRound(steps, r))).toEqual([1, 1, 2, 3, 3]);
  });
  it('모든 단계가 합격한 뒤의 회차는 null', () => {
    expect(stepOfRound([{ passedRound: 1 }, { passedRound: 2 }], 3)).toBeNull();
  });
});
