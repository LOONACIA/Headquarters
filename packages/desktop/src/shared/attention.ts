// 길드장이 봐야 할 것의 길드 말: 창 제목, 트레이 글, Windows 알림 글.
// 무엇을 알릴지는 서비스가 데이터(Notice, WaitingGate)로 보낸다. 여기서는 말만 짓는다.
import type { GateKind } from '@hq/core';
import { fillNotice, nextWaiting, type Notice, type NoticeTemplates, type WaitingGate } from '@hq/service/protocol';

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
export function trayTooltip(waiting: readonly WaitingGate[], o: { engine?: boolean } = {}): string {
  // engine: 떼어 돈 엔진의 트레이 (설계 결정 60, tray/tray.ts)
  const head = o.engine ? 'Headquarters 엔진' : 'Headquarters';
  if (!waiting.length) return o.engine ? `${head} — 돌고 있음` : `${head} — 길드 본부`;
  const first = nextWaiting(waiting, null);
  return `${head} — 결재 대기 ${waiting.length}건${first ? `\n먼저: ${first.title}` : ''}`.slice(0, 127);
}

/**
 * Windows 알림 글의 틀. 앱이 띄우는 알림도, 엔진을 떼어 돌릴 때 화면이 없어 엔진이 띄우는 알림도 이것으로 짓는다
 * (붙어 있는 동안 엔진에 맡겨 둔다, docs/engine-detach.md 3.5절). 자리는 {title}, {reason}
 */
export const NOTICE_TEMPLATES: NoticeTemplates = {
  'gate:design': { title: `${GATE_NOTICE_TEXT.design.label} · {title}`, body: GATE_NOTICE_TEXT.design.body },
  'gate:final': { title: `${GATE_NOTICE_TEXT.final.label} · {title}`, body: GATE_NOTICE_TEXT.final.body },
  'gate:escalation': { title: `${GATE_NOTICE_TEXT.escalation.label} · {title}`, body: GATE_NOTICE_TEXT.escalation.body, reasonBody: '{reason}' },
  done: { title: '의뢰 완료 · {title}', body: '보상을 받았습니다.', reasonBody: '{reason}' },
  delivered: { title: '납품함 · {title}', body: '의뢰인이 납품 요청서(PR)를 검수합니다. 머지되면 의뢰 완료입니다.' },
  returned: { title: '돌려보냄 · {title}', body: '의뢰인이 납품 요청서(PR)를 머지하지 않고 닫았습니다.' },
  cancelled: { title: '세션이 의뢰를 철회함 · {title}', body: '결재를 위임받은 세션이 철회했습니다.', reasonBody: '근거: {reason}' },
  failed: { title: '의뢰 실패 · {title}', body: '기록을 확인해 주세요.', reasonBody: '{reason}' },
  // 까닭(에이전트의 한도 메시지 원문)은 기록에 있다. 알림에는 할 일만
  paused: { title: '여관에서 휴식 · {title}', body: '사용 한도가 언제 풀리는지 몰라 저절로 이어 가지 않습니다. 한도가 풀리면 이어 가세요. 맡을 수 있는 다른 에이전트가 있으면 지금 맡길 수도 있습니다.' },
};

/** Windows 알림 글 */
export function noticeText(n: Notice): { title: string; body: string } {
  return fillNotice(NOTICE_TEMPLATES, n);
}
