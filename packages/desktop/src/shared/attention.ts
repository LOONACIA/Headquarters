// 길드장이 봐야 할 것의 길드 말: 창 제목, 트레이 글, Windows 알림 글.
// 무엇을 알릴지는 서비스가 데이터(Notice, WaitingGate)로 보낸다. 여기서는 말만 짓는다.
import type { GateKind } from '@hq/core';
import { nextWaiting, type Notice, type WaitingGate } from '@hq/service/protocol';

export const GATE_NOTICE_TEXT: Record<GateKind, { label: string; body: string }> = {
  design: { label: '설계 결재', body: '의뢰서를 읽고 승인하거나 수정을 요청하세요.' },
  final: { label: '최종 결재', body: '감정서와 변경을 보고 보상을 받으세요.' },
  escalation: { label: '길드장 호출', body: '길드원이 스스로 풀지 못했습니다. 다음에 할 일을 골라 주세요.' },
};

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

/** Windows 알림 글 */
export function noticeText(n: Notice): { title: string; body: string } {
  if (n.kind === 'gate') {
    const t = GATE_NOTICE_TEXT[n.gate];
    return { title: `${t.label} · ${n.title}`, body: n.gate === 'escalation' && n.reason ? oneLine(n.reason) : t.body };
  }
  if (n.kind === 'done') return { title: `의뢰 완료 · ${n.title}`, body: n.reason ? oneLine(n.reason) : '보상을 받았습니다.' };
  if (n.kind === 'delivered') return { title: `납품함 · ${n.title}`, body: '의뢰인이 납품 요청서(PR)를 검수합니다. 머지되면 의뢰 완료입니다.' };
  if (n.kind === 'returned') return { title: `돌려보냄 · ${n.title}`, body: '의뢰인이 납품 요청서(PR)를 머지하지 않고 닫았습니다.' };
  if (n.kind === 'cancelled') return { title: `세션이 의뢰를 철회함 · ${n.title}`, body: n.reason ? `근거: ${oneLine(n.reason)}` : '결재를 위임받은 세션이 철회했습니다.' };
  return { title: `의뢰 실패 · ${n.title}`, body: n.reason ? oneLine(n.reason) : '기록을 확인해 주세요.' };
}
