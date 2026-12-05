// 엔진 이벤트를 터미널 한 줄로 (hq run, hq log). 이 출력이 ③ 화면용 이벤트 설계를 확인하는 수단이다.
import { STATUS_LABEL, type HqEvent, type StageKind, type StoredEvent } from '@hq/core';

const STAGE_LABEL: Record<StageKind, string> = {
  prepare: '준비',
  design: '설계',
  setup: '설치',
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
      return `● 상태: ${STATUS_LABEL[e.status]}${e.reason ? ` — ${e.reason}` : ''}`;
    case 'stage.started':
      return `▶ ${STAGE_LABEL[e.stage]} 시작${e.round ? ` (${e.round}회차)` : ''}${e.agent ? ` — ${e.agent}` : ''}`;
    case 'stage.ended': {
      const mark = ['ok', 'pass', 'merged'].includes(e.outcome) ? '✓' : e.outcome === 'interrupted' ? '⏹' : '✗';
      return `${mark} ${STAGE_LABEL[e.stage]} 끝: ${e.outcome}${e.detail ? ` — ${e.detail}` : ''}`;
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
      return `✔ ${GATE_LABEL[e.gate]}: ${e.action}`;
    case 'check.result':
      return `${e.passed ? '✓' : '✗'} 검사 ${e.name}: 종료 코드 ${e.exitCode} (${(e.durationMs / 1000).toFixed(1)}초)`;
    case 'verify.result':
      return `⚖ 검증 ${e.round}회차: pass ${e.pass}, fail ${e.fail}, blocked ${e.blocked}`;
    case 'limit.paused':
      return `⏸ ${e.agent} 사용 한도${e.resetAt ? ` — 재개 ${new Date(e.resetAt).toLocaleString()}` : ''}`;
    case 'limit.resumed':
      return '▶ 사용 한도 해제, 재개';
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
