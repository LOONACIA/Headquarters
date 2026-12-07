// 결재 대기와 알림의 길드 말: 창 제목·트레이 글, Windows 알림 글, 길드장 호출의 쉬운 말 풀이.
// 무엇을 알릴지(결재 대기 목록, 알림거리)는 서비스가 정한다 (packages/service/test/attention.test.ts).
import { describe, expect, it } from 'vitest';
import type { WaitingGate } from '@hq/service/protocol';
import { noticeText, trayTooltip, windowTitle } from '../src/shared/attention.js';
import { escalationAdvice } from '../src/shared/labels.js';

const w = (runId: string, since: number, gate: WaitingGate['gate'] = 'design'): WaitingGate => ({ runId, projectId: 'p', gate, title: `의뢰 ${runId}`, since });

describe('결재 대기', () => {
  it('창 제목과 트레이 글에 결재 대기 수', () => {
    expect(windowTitle(0)).toBe('Headquarters — 길드 본부');
    expect(windowTitle(3)).toBe('(3) Headquarters — 길드 본부');
    expect(trayTooltip([])).toBe('Headquarters — 길드 본부');
    expect(trayTooltip([w('b', 2), w('a', 1)])).toBe('Headquarters — 결재 대기 2건\n먼저: 의뢰 a');
    // Windows 트레이 글은 128자까지
    expect(trayTooltip([{ ...w('a', 1), title: '가'.repeat(300) }]).length).toBeLessThanOrEqual(127);
  });

  it('알림 글: 제목에 의뢰 제목, 길드장 호출은 엔진이 적은 까닭을 한 줄로', () => {
    expect(noticeText({ kind: 'gate', runId: 'r1', gate: 'design', title: '장바구니 쿠폰' })).toEqual({ title: '설계 결재 · 장바구니 쿠폰', body: '의뢰서를 읽고 승인하거나 수정을 요청하세요.' });
    expect(noticeText({ kind: 'gate', runId: 'r1', gate: 'escalation', title: '장바구니 쿠폰', reason: '구현 단계가 2번\n실패했습니다' }).body).toBe('구현 단계가 2번 실패했습니다');
    expect(noticeText({ kind: 'gate', runId: 'r1', gate: 'final', title: 'x', reason: '무시됨' }).body).toBe('감정서와 변경을 보고 보상을 받으세요.');
    expect(noticeText({ kind: 'done', runId: 'r1', title: '쿠폰' })).toEqual({ title: '의뢰 완료 · 쿠폰', body: '보상을 받았습니다.' });
    expect(noticeText({ kind: 'failed', runId: 'r1', title: '쿠폰', reason: '준비 실패' })).toEqual({ title: '의뢰 실패 · 쿠폰', body: '준비 실패' });
  });
});

describe('길드장 호출 풀이', () => {
  const all = ['retry_implement', 'reverify', 'redesign', 'final', 'retry_stage', 'cancel'] as const;
  it('단계 오류: 원인 코드에 따라 풀이하고 같은 단계 다시를 권한다', () => {
    const a = escalationAdvice('stage_error', '구현 단계가 2번 실패했습니다: codex agent_error: 가짜 오류', ['retry_stage', 'cancel']);
    expect(a).toMatchObject({ recommend: 'retry_stage', checkAgents: true });
    expect(a.explain).toMatch(/로그인/);
    expect(escalationAdvice('stage_error', '설계 단계가 2번 실패했습니다: claude-code no_output', all)).toMatchObject({ recommend: 'retry_stage', checkAgents: false });
    expect(escalationAdvice('stage_error', null, ['cancel']).recommend).toBeNull();
  });
  it('단계 오류: 준비(작업 사본 만들기) 실패는 길드원이 아니라 저장소 쪽을 보라고 한다', () => {
    const a = escalationAdvice('stage_error', "준비 단계가 2번 실패했습니다: git rev-parse refs/heads/trunk 실패: fatal: ambiguous argument 'refs/heads/trunk'", ['retry_stage', 'cancel']);
    expect(a).toMatchObject({ recommend: 'retry_stage', checkAgents: false });
    // 앱의 거래처 설정은 기본 브랜치를 바꾸지 못하고 다음 의뢰부터라 단추를 두지 않는다
    expect(a.checkProject).toBeFalsy();
    expect(a.explain).toMatch(/기본 브랜치/);
  });
  it('단계 오류: 개발 서버 주소를 다른 프로그램이 쓰면 그 주소와 거래처 설정을 알린다 (그대로 다시 하면 같은 오류)', () => {
    const taken = escalationAdvice(
      'stage_error',
      '검증 단계가 2번 실패했습니다: 개발 서버: 다른 프로그램이 이미 127.0.0.1:5199를 쓰고 있어 개발 서버를 띄우지 않았습니다. 그 프로그램을 끄거나 프로젝트 설정의 개발 서버 주소(포트)를 바꾸세요.',
      all,
    );
    expect(taken).toMatchObject({ recommend: 'retry_stage', checkAgents: false, checkProject: true });
    expect(taken.explain).toMatch(/127\.0\.0\.1:5199/);
    expect(taken.explain).toMatch(/그대로 다시 하면 같은 오류/);
    // 거래처 설정을 고쳐도 이 의뢰에는 적용되지 않는다 (접수할 때의 설정을 씀)
    expect(taken.explain).toMatch(/의뢰를 다시 붙여야/);
    expect(taken.explain).not.toMatch(/주소를 바꾼 뒤 같은 단계를 다시/);
    const other = escalationAdvice('stage_error', '검증 단계가 2번 실패했습니다: 개발 서버: 개발 서버가 60초 안에 http://127.0.0.1:5199/에서 응답하지 않았습니다', all);
    expect(other).toMatchObject({ checkProject: true });
    expect(other.explain).toMatch(/개발 서버 명령·주소가 틀렸다면.*의뢰를 다시 붙여야/);
  });
  it('검사·감정·머지: 고를 수 있는 것 가운데 권한다', () => {
    expect(escalationAdvice('checks', '구현 재시도(3회)를 모두 썼습니다: 검사 test 실패', all).recommend).toBe('retry_implement');
    expect(escalationAdvice('verify', '스펙 결함(AC-2)이 있는데 설계 복귀를 모두 썼습니다', all).recommend).toBe('redesign');
    expect(escalationAdvice('verify', '다시 검증해도 판단할 수 없는 기준이 남았습니다: AC-1', ['final', 'cancel']).recommend).toBe('final');
    expect(escalationAdvice('merge', '기본 브랜치가 아닙니다', all).recommend).toBe('retry_stage');
  });
});
