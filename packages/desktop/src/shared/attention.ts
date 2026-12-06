// 길드장이 봐야 할 것: 결재를 기다리는 의뢰 목록, 다음 결재, Windows 알림 글.
// 백엔드가 만들어 화면과 주 프로세스(트레이·알림)에 같이 보낸다.
import type { GateKind, RunStatus } from '@hq/core';

/** 결재를 기다리는 의뢰 하나 */
export interface WaitingGate {
  runId: string;
  projectId: string;
  gate: GateKind;
  /** 의뢰 첫 줄 */
  title: string;
  /** 기다리기 시작한 때 (ms) */
  since: number;
}

/** Windows 알림 하나 (창을 보고 있지 않을 때만 띄운다) */
export interface Notice {
  kind: 'gate' | 'done' | 'failed';
  runId: string;
  title: string;
  body: string;
}

export const GATE_NOTICE_TEXT: Record<GateKind, { label: string; body: string }> = {
  design: { label: '설계 결재', body: '의뢰서를 읽고 승인하거나 수정을 요청하세요.' },
  final: { label: '최종 결재', body: '감정서와 변경을 보고 보상을 받으세요.' },
  escalation: { label: '길드장 호출', body: '길드원이 스스로 풀지 못했습니다. 다음에 할 일을 골라 주세요.' },
};

/** 다음에 볼 결재: 오래 기다린 것부터. 지금 보는 의뢰는 뺀다 */
export function nextWaiting(waiting: readonly WaitingGate[], current: string | null): WaitingGate | null {
  return [...waiting].filter((w) => w.runId !== current).sort((a, b) => a.since - b.since || a.runId.localeCompare(b.runId))[0] ?? null;
}

/** 창 제목: 결재가 밀려 있으면 앞에 건수 */
export function windowTitle(waiting: number): string {
  return waiting > 0 ? `(${waiting}) Headquarters — 길드 본부` : 'Headquarters — 길드 본부';
}

/** 트레이에 마우스를 올리면 보이는 글 */
export function trayTooltip(waiting: readonly WaitingGate[]): string {
  if (!waiting.length) return 'Headquarters — 길드 본부';
  const first = nextWaiting(waiting, null);
  return `Headquarters — 결재 대기 ${waiting.length}건${first ? `\n먼저: ${first.title}` : ''}`.slice(0, 127);
}

function oneLine(s: string, max = 120): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** 결재를 기다리기 시작함 */
export function gateNotice(runId: string, gate: GateKind, title: string, reason?: string): Notice {
  const t = GATE_NOTICE_TEXT[gate];
  return { kind: 'gate', runId, title: `${t.label} · ${title}`, body: gate === 'escalation' && reason ? oneLine(reason) : t.body };
}

/** 의뢰가 끝남: 완료와 실패만 알린다 (철회는 길드장이 한 일이라 알리지 않음) */
export function finishNotice(runId: string, status: RunStatus, title: string, reason?: string): Notice | null {
  if (status === 'done') return { kind: 'done', runId, title: `의뢰 완료 · ${title}`, body: reason ? oneLine(reason) : '보상을 받았습니다.' };
  if (status === 'failed') return { kind: 'failed', runId, title: `의뢰 실패 · ${title}`, body: reason ? oneLine(reason) : '기록을 확인해 주세요.' };
  return null;
}

/** 목록이 바뀌었는지 (알림을 줄이려고 비교) */
export function sameWaiting(a: readonly WaitingGate[], b: readonly WaitingGate[]): boolean {
  return a.length === b.length && a.every((w, i) => w.runId === b[i]?.runId && w.gate === b[i]?.gate && w.title === b[i]?.title);
}
