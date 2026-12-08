// 사람이 봐야 할 것: 결재를 기다리는 실행 목록과, 알림으로 띄울 일.
// 서비스는 무슨 일이 있었는지만 데이터로 보낸다. 알림 글(제목·본문)은 화면이 자기 말로 짓는다.
import type { GateKind } from '@hq/core';

/** 결재를 기다리는 실행 하나 */
export interface WaitingGate {
  runId: string;
  projectId: string;
  gate: GateKind;
  /** 목표 첫 줄 (goalHeadline) */
  title: string;
  /** 기다리기 시작한 때 (ms) */
  since: number;
}

/**
 * 알림으로 띄울 만한 일 (화면이 사람이 보고 있지 않을 때 띄운다).
 * gate: 결재를 기다리기 시작함 (reason: 사람 호출이면 엔진이 적은 까닭).
 * done·failed: 실행이 끝남 (reason: 엔진이 적은 까닭). 취소는 사람이 한 일이라 보내지 않는다.
 * delivered: PR로 납품하고 끝남 (의뢰인이 머지해야 완료). returned: 의뢰인이 PR을 머지하지 않고 닫음 (PR 따라가기가 발견)
 */
export type Notice =
  | { kind: 'gate'; runId: string; gate: GateKind; title: string; reason?: string }
  | { kind: 'done' | 'failed'; runId: string; title: string; reason?: string }
  /** 결재를 위임받은 세션이 취소함 (reason: 세션의 근거) */
  | { kind: 'cancelled'; runId: string; title: string; reason?: string }
  | { kind: 'delivered'; runId: string; title: string; url: string }
  | { kind: 'returned'; runId: string; title: string; url: string };

/** 다음에 볼 결재: 오래 기다린 것부터. 지금 보는 실행은 뺀다 */
export function nextWaiting(waiting: readonly WaitingGate[], current: string | null): WaitingGate | null {
  return [...waiting].filter((w) => w.runId !== current).sort((a, b) => a.since - b.since || a.runId.localeCompare(b.runId))[0] ?? null;
}

/** 목록이 바뀌었는지 (알림을 줄이려고 비교) */
export function sameWaiting(a: readonly WaitingGate[], b: readonly WaitingGate[]): boolean {
  return a.length === b.length && a.every((w, i) => w.runId === b[i]?.runId && w.gate === b[i]?.gate && w.title === b[i]?.title);
}
