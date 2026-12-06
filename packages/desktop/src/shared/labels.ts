// 화면 문구 (길드 본부 용어, ui-concept 2절). 화면 번들에 엔진 코드가 들어가지 않게 여기 따로 둔다.
import type { ArtifactKind, EscalationAction, GateKind, HqEvent, RunStatus, StageKind, StoredEvent } from '@hq/core';

export const STATUS_TEXT: Record<RunStatus, string> = {
  queued: '의뢰 접수',
  designing: '전략 회의 중',
  awaiting_design_approval: '설계 결재 대기',
  implementing: '공방 작업 중',
  checking: '시험장 점검 중',
  verifying: '감정 중',
  awaiting_final_approval: '최종 결재 대기',
  completing: '보상 수령 중',
  done: '의뢰 완료',
  escalated: '길드장 호출',
  paused_usage_limit: '여관에서 휴식',
  cancelled: '의뢰 철회',
  failed: '의뢰 실패',
};

export type StatusTone = 'active' | 'gate' | 'done' | 'stopped' | 'rest';

export function statusTone(s: RunStatus): StatusTone {
  if (s === 'awaiting_design_approval' || s === 'awaiting_final_approval' || s === 'escalated') return 'gate';
  if (s === 'done') return 'done';
  if (s === 'cancelled' || s === 'failed') return 'stopped';
  if (s === 'paused_usage_limit') return 'rest';
  return 'active';
}

/** 단계·호출 기록의 상태와 결과 (모르는 값은 그대로 보인다) */
export const RESULT_TEXT: Record<string, string> = {
  running: '진행 중',
  succeeded: '성공',
  failed: '실패',
  interrupted: '중단',
  ok: '정상',
  pass: '합격',
  fail: '불합격',
  blocked: '판정 불가',
  error: '오류',
  spawn_error: '실행 못 함',
  limit: '사용 한도',
  timeout: '시간 초과',
  cancelled: '취소',
  cached: '이전 결과 재사용',
  conflict: '충돌',
  synced: '기본 브랜치 합침',
  'sync-conflict': '기본 브랜치와 충돌',
  merged: '머지',
  pr: 'PR',
  imported: '가져옴',
};
export const resultText = (v: string | null | undefined): string => (v ? (RESULT_TEXT[v] ?? v) : '');

export const GATE_TEXT: Record<GateKind, string> = { design: '설계 결재', final: '최종 결재', escalation: '길드장 호출' };

export const STAGE_TEXT: Record<StageKind, string> = {
  prepare: '준비',
  design: '설계',
  setup: '설치',
  baseline: '사전 점검',
  implement: '구현',
  checks: '시험',
  verify: '감정',
  complete: '완료 처리',
};

export const ARTIFACT_TEXT: Record<ArtifactKind, string> = {
  spec: '의뢰서',
  build: '완성품',
  check_result: '시험 결과표',
  e2e_tests: '시험 지침서',
  report: '감정서',
};

export const ESCALATION_ACTION_TEXT: Record<EscalationAction, { label: string; hint: string }> = {
  retry_implement: { label: '구현 다시', hint: '실패한 검사나 불합격 항목을 넘겨 공방에 다시 맡깁니다' },
  reverify: { label: '다시 감정', hint: '감정 불가 항목을 한 번 더 감정합니다' },
  redesign: { label: '다시 설계', hint: '전략실에 메모와 함께 의뢰서 수정을 맡깁니다' },
  final: { label: '최종 결재로', hint: '통과하지 못한 상태 그대로 최종 결재로 보냅니다' },
  retry_stage: { label: '같은 단계 다시', hint: '오류가 난 단계를 처음부터 다시 합니다' },
  cancel: { label: '의뢰 철회', hint: '의뢰를 철회합니다 (브랜치는 남김)' },
};

export const ESCALATION_KIND_TEXT: Record<string, string> = {
  stage_error: '단계 오류가 반복됨',
  checks: '정해진 검사를 통과하지 못함',
  verify: '감정에서 불합격',
  merge: '완료 처리(머지·PR)를 하지 못함',
};

/** 결재에서 고른 것 (호출 응답은 ESCALATION_ACTION_TEXT) */
export const DECISION_TEXT: Record<string, string> = { approve: '승인', revise: '수정 요청', cancel: '철회', merge: '보상 수령(머지)', pr: '납품(PR)', rework: '고쳐 오게 함' };
export function decisionText(action: string): string {
  return (ESCALATION_ACTION_TEXT as Record<string, { label: string } | undefined>)[action]?.label ?? DECISION_TEXT[action] ?? action;
}

export const DEVSERVER_TEXT: Record<string, string> = { waiting: '차례 기다림', starting: '띄우는 중', ready: '준비됨', failed: '실패', stopped: '내림' };
export const APP_WINDOW_TEXT: Record<string, string> = { starting: '띄우는 중', captured: '찍음', failed: '찍지 못함' };

export const AGENT_DUTY_TEXT: Record<string, string> = { design: '전략가', implement: '대장장이', verify: '감정사', solo: '단독 수행' };

/**
 * 받침에 맞는 조사만 돌려준다: particle('엘린', '이', '가') → '이', particle('미라', '이', '가') → '가'.
 * 한글이 아니면 끝 글자의 읽는 소리로 어림한다 (숫자 0·1·3·6·7·8, 영어 l·m·n은 받침이 있는 것으로).
 */
export function particle(word: string, withFinal: string, withoutFinal: string): string {
  const last = word.trim().slice(-1);
  const c = last.charCodeAt(0);
  const final = c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 !== 0 : /[013678lmnLMN]/.test(last);
  return final ? withFinal : withoutFinal;
}

/** 낱말 뒤에 받침에 맞는 조사를 붙인다: josa('설계 결재', '을', '를') → '설계 결재를' */
export const josa = (word: string, withFinal: string, withoutFinal: string): string => word + particle(word, withFinal, withoutFinal);

export const PARTY_TEXT: Record<string, string> = { 'guild-master': '길드장', checks: '시험장' };

export function clock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}초`;
  if (s < 3600) return `${Math.floor(s / 60)}분 ${s % 60}초`;
  return `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
}

/** 이벤트 한 줄 (기록 탭). 활동 이벤트는 너무 많아서 null */
export function describe(e: HqEvent, name: (agent: string) => string = (a) => a): string | null {
  switch (e.type) {
    case 'run.status':
      return `상태: ${STATUS_TEXT[e.status]}${e.reason ? ` — ${e.reason}` : ''}`;
    case 'stage.started':
      return `${STAGE_TEXT[e.stage]} 시작${e.round ? ` (${e.round}회차)` : ''}${e.agent ? ` — ${name(e.agent)}` : ''}`;
    case 'stage.ended':
      return `${STAGE_TEXT[e.stage]} 끝: ${resultText(e.outcome)}${e.detail ? ` — ${e.detail}` : ''}`;
    case 'agent.activity':
      return null;
    case 'agent.message':
      return `${name(e.agent)}: “${e.text}”`;
    case 'artifact.handoff':
      return `${ARTIFACT_TEXT[e.artifact]}: ${PARTY_TEXT[e.from] ?? name(e.from)} → ${PARTY_TEXT[e.to] ?? name(e.to)}`;
    case 'gate.waiting':
      return `${josa(GATE_TEXT[e.gate], '을', '를')} 기다림${e.reason ? ` — ${e.reason}` : ''}`;
    case 'gate.decided':
      return `${GATE_TEXT[e.gate]}: ${decisionText(e.action)}`;
    case 'check.result':
      return `${e.baseline ? '사전 점검' : '시험'} ${e.name}: ${e.passed ? '통과' : '실패'}${e.newFailures ? ` (새 실패 ${e.newFailures})` : ''}${e.baselineFailed ? ' (작업 전부터 실패)' : ''}`;
    case 'verify.result':
      return `감정 ${e.round}회차: 합격 ${e.pass} · 불합격 ${e.fail} · 감정 불가 ${e.blocked}`;
    case 'devserver':
      return `개발 서버 ${DEVSERVER_TEXT[e.state] ?? e.state}: ${e.url}${e.detail ? ` — ${e.detail}` : ''}`;
    case 'app.window':
      return `앱 첫 화면 ${APP_WINDOW_TEXT[e.state] ?? e.state}: ${e.command}${e.detail ? ` — ${e.detail}` : ''}`;
    case 'e2e.result':
      return `E2E ${e.id}: ${e.pass ? '통과' : '실패'}${e.error ? ` — ${e.error}` : ''}`;
    case 'pr.created':
      return `PR을 만듦: ${e.url}`;
    case 'limit.paused':
      return `${josa(name(e.agent), '이', '가')} 여관에서 휴식${e.resetAt ? ` (${new Date(e.resetAt).toLocaleString()}까지)` : ''}`;
    case 'limit.resumed':
      return '휴식을 마치고 다시 일함';
    case 'integrity.violation':
      return `경고: ${e.detail}`;
    case 'log':
      return e.message;
  }
}

export function describeStored(s: StoredEvent, name?: (agent: string) => string): { ts: number; text: string; level: 'info' | 'warn' | 'error' | 'good' } | null {
  const text = describe(s.event, name);
  // 다른 버전이 남긴 모르는 이벤트도 건너뛴다 (describe가 undefined를 돌려줌)
  if (text == null) return null;
  const e = s.event;
  const level =
    e.type === 'log'
      ? e.level
      : e.type === 'integrity.violation'
        ? 'warn'
        : (e.type === 'check.result' && !e.passed && !e.baseline) || (e.type === 'stage.ended' && ['error', 'fail', 'conflict'].includes(e.outcome))
          ? 'error'
          : (e.type === 'run.status' && e.status === 'done') || (e.type === 'verify.result' && e.fail === 0 && e.blocked === 0)
            ? 'good'
            : 'info';
  return { ts: s.ts, text, level };
}
