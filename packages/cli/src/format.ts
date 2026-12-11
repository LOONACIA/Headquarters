// 엔진 이벤트를 터미널 한 줄로 (hq run, hq log). 이 출력이 ③ 화면용 이벤트 설계를 확인하는 수단이다.
import { STATUS_LABEL, type HqEvent, type PrState, type StageKind, type StoredEvent } from '@hq/core';

const STAGE_LABEL: Record<StageKind, string> = {
  prepare: '준비',
  design: '설계',
  setup: '설치',
  baseline: '기준선 검사',
  implement: '구현',
  checks: '정해진 검사',
  verify: '검증',
  complete: '완료 처리',
};

const ARTIFACT_LABEL: Record<string, string> = {
  spec: '의뢰서(spec)',
  build: '완성품(구현 커밋)',
  check_result: '시험 결과',
  e2e_tests: 'E2E 테스트',
  report: '감정서(report)',
};

/** 만든 PR의 상태 (hq status, hq log) */
export const PR_STATE_TEXT: Record<PrState, string> = { open: '열림', merged: '머지됨', closed: '머지하지 않고 닫힘' };

const GATE_LABEL: Record<string, string> = { design: '설계 결재', final: '최종 결재', escalation: '길드장 호출' };

const who = (s: string) => (s === 'guild-master' ? '길드장' : s);

export function clock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function describeEvent(e: HqEvent): string | undefined {
  switch (e.type) {
    case 'run.status':
      return `● 상태: ${STATUS_LABEL[e.status]}${e.reason ? ` — ${e.reason}` : ''}${e.roles && Object.keys(e.roles).length ? ` · 이 실행만 ${Object.entries(e.roles).map(([r, a]) => `${r}=${a}`).join(', ')}` : ''}${e.after ? ` · 앞 실행 ${e.after} 뒤에` : ''}${e.attachments?.length ? ` · 첨부 ${e.attachments.join(', ')}` : ''}`;
    case 'stage.started':
      return `▶ ${STAGE_LABEL[e.stage]} 시작${e.round ? ` (${e.round}번째)` : ''}${e.agent ? ` — ${e.agent}` : ''}`;
    case 'stage.ended': {
      // 기준선 실패(failing)와 캐시 재사용(cached)은 오류가 아니라 사전 점검 결과
      const mark = ['ok', 'pass', 'merged', 'cached'].includes(e.outcome) ? '✓' : e.outcome === 'interrupted' ? '⏹' : e.outcome === 'failing' ? '·' : '✗';
      const label = e.stage === 'baseline' && e.outcome === 'failing' ? 'failing (작업 전부터 실패, 새 실패만 결함으로 봄)' : e.outcome;
      return `${mark} ${STAGE_LABEL[e.stage]} 끝: ${label}${e.detail ? ` — ${e.detail}` : ''}`;
    }
    case 'agent.activity':
      return `  ${e.agent.padEnd(11)} ${e.activity.padEnd(9)} ${e.detail ?? ''}`.trimEnd();
    case 'agent.message':
      return `  ${e.agent.padEnd(11)} 💬 ${e.text}`;
    case 'artifact.handoff':
      return `→ ${ARTIFACT_LABEL[e.artifact] ?? e.artifact}: ${who(e.from)} → ${who(e.to)}${e.ref ? ` (${e.ref})` : ''}`;
    case 'gate.waiting':
      return `⏳ ${GATE_LABEL[e.gate]} 대기${e.reason ? ` — ${e.reason}` : ''}`;
    case 'gate.decided':
      return `✔ ${GATE_LABEL[e.gate]}: ${e.action}${e.by === 'session' ? ` (위임받은 세션${e.note ? ` — ${e.note}` : ''})` : ''}`;
    case 'run.delegate':
      if (!e.delegated) return '✋ 결재 위임을 거둠 (이제 사람만 결재)';
      return e.all ? '✋ 결재를 붙인 세션에 전부 맡김 (머지·PR은 조건이 맞을 때, 취소도)' : '✋ 결재를 붙인 세션에 맡김 (머지·PR·취소는 사람이)';
    case 'check.result': {
      const time = `${(e.durationMs / 1000).toFixed(1)}초`;
      if (e.baseline) return `${e.passed ? '✓' : '·'} 기준선 ${e.name}: 종료 코드 ${e.exitCode} (${time})${e.passed ? '' : ' — 작업 전부터 실패'}`;
      const extra = e.passed && e.baselineFailed && e.exitCode !== 0 ? ' — 기준선의 실패뿐이라 통과로 봄' : !e.passed && e.newFailures ? ` — 새 실패 ${e.newFailures}개` : '';
      return `${e.passed ? '✓' : '✗'} 검사 ${e.name}: 종료 코드 ${e.exitCode} (${time})${extra}`;
    }
    case 'verify.result':
      return `⚖ 검증 ${e.round}번째: pass ${e.pass}, fail ${e.fail}, blocked ${e.blocked}`;
    case 'devserver': {
      const label = { waiting: '차례 기다림', starting: '띄우는 중', ready: '준비됨', failed: '실패', stopped: '끔' }[e.state];
      return `${e.state === 'failed' ? '✗' : '◌'} 개발 서버 ${label}: ${e.url}${e.detail ? ` — ${e.detail}` : ''}`;
    }
    case 'app.window': {
      const label = { starting: '띄우는 중', captured: '찍음', failed: '찍지 못함' }[e.state];
      return `${e.state === 'failed' ? '✗' : '◌'} 앱 첫 화면 ${label}: ${e.command}${e.detail ? ` — ${e.detail}` : ''}`;
    }
    case 'e2e.result':
      return `${e.pass ? '✓' : '✗'} E2E ${e.id} (${(e.durationMs / 1000).toFixed(1)}초)${e.error ? ` — ${e.error}` : ''}`;
    case 'pr.created':
      return `⇪ PR 만듦: ${e.url} (${e.branch})`;
    case 'pr.state':
      return `⇪ PR ${PR_STATE_TEXT[e.state]}: ${e.url}${e.at ? ` (${new Date(e.at).toLocaleString()})` : ''}`;
    case 'limit.paused':
      return `⏸ ${e.agent} 사용 한도${e.resetAt ? ` — 재개 ${new Date(e.resetAt).toLocaleString()}` : ''}`;
    case 'limit.resumed':
      return '▶ 사용 한도 해제, 재개';
    case 'limit.handover': {
      const until = e.resetAt ? ` (${e.from} 재개 ${new Date(e.resetAt).toLocaleString()})` : '';
      // 설계 결정 64: 사람이 쉬는 실행을 다른 에이전트로 재개함, 다음 단계에서 원래 담당에게 돌려줌
      if (e.cause === 'chosen') return `⇄ ${e.from} 사용 한도로 쉬는 중 — 사람이 ${STAGE_LABEL[e.role]}을(를) ${e.to}에게 맡겨 재개${until}`;
      if (e.cause === 'returned') return `⇄ 다음 단계부터 ${STAGE_LABEL[e.role]}을(를) 원래 담당 ${e.to}에게 돌려줌 (그동안 ${e.from}이(가) 맡음)`;
      return `⇄ ${e.from} 사용 한도 — ${e.to}가 ${STAGE_LABEL[e.role]}을(를) 이어받음${until}`;
    }
    case 'integrity.violation':
      return `⚠ 무결성(${e.kind}): ${e.detail}`;
    case 'log':
      return `${e.level === 'error' ? '✗' : e.level === 'warn' ? '!' : '·'} ${e.message}`;
  }
}

export function formatStored(e: StoredEvent): string | undefined {
  const text = describeEvent(e.event);
  return text === undefined ? undefined : `${clock(e.ts)}  ${text}`;
}
