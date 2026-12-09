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
 * paused: 사용 한도로 멈췄는데 재개 시각을 몰라 사람이 재개해야 함 (설계 결정 64). 시각을 알아 저절로 재개하는 멈춤은 알리지 않는다. reason: 한도 메시지
 */
export type Notice =
  | { kind: 'gate'; runId: string; gate: GateKind; title: string; reason?: string }
  | { kind: 'done' | 'failed' | 'paused'; runId: string; title: string; reason?: string }
  /** 결재를 위임받은 세션이 취소함 (reason: 세션의 근거) */
  | { kind: 'cancelled'; runId: string; title: string; reason?: string }
  | { kind: 'delivered'; runId: string; title: string; url: string }
  | { kind: 'returned'; runId: string; title: string; url: string };

/** 알림 글 틀의 자리: 결재는 결재 종류마다 */
export type NoticeTemplateKey = `gate:${GateKind}` | Exclude<Notice['kind'], 'gate'>;

/**
 * 알림 글 틀. 자리는 {title}(의뢰 제목)과 {reason}(까닭, 한 줄로 줄임). reasonBody는 까닭이 있을 때의 본문이고, 없거나 까닭이 없으면 body.
 * 화면이 자기 말로 짓고, 엔진을 떼어 돌리면 붙어 있는 동안 엔진에 맡겨 둔다. 화면이 없을 때 엔진이 이 틀로 Windows 알림을 짓는다 (engine-detach.md 3.5절)
 */
export interface NoticeTemplate {
  title: string;
  body: string;
  reasonBody?: string;
}

export type NoticeTemplates = Record<NoticeTemplateKey, NoticeTemplate>;

/** 소리를 낼 알림: 길드장이 할 일이 생겼을 때만 (결재, 돌려보낸 납품) */
export const noticeSound = (n: Notice): boolean => n.kind === 'gate' || n.kind === 'returned';

const oneLine = (s: string, max = 120): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** 알림에 쓰는 글 틀의 자리 */
export function noticeKey(n: Notice): NoticeTemplateKey {
  return n.kind === 'gate' ? `gate:${n.gate}` : n.kind;
}

/** 틀로 알림 글을 짓는다 */
export function fillNotice(templates: NoticeTemplates, n: Notice): { title: string; body: string } {
  const t = templates[noticeKey(n)];
  const reason = 'reason' in n && n.reason ? oneLine(n.reason) : '';
  const fill = (s: string) => s.replace(/\{(title|reason)\}/g, (_m, k: string) => (k === 'title' ? n.title : reason));
  return { title: fill(t.title), body: fill(reason && t.reasonBody ? t.reasonBody : t.body) };
}

/** 맡긴 글 틀이 모양이 맞는지 (파이프로 받은 값) */
export function isNoticeTemplates(v: unknown, keys: readonly NoticeTemplateKey[]): v is NoticeTemplates {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return keys.every((k) => {
    const t = r[k] as Record<string, unknown> | undefined;
    return typeof t === 'object' && t !== null && typeof t.title === 'string' && typeof t.body === 'string' && (t.reasonBody === undefined || typeof t.reasonBody === 'string');
  });
}

/** 다음에 볼 결재: 오래 기다린 것부터. 지금 보는 실행은 뺀다 */
export function nextWaiting(waiting: readonly WaitingGate[], current: string | null): WaitingGate | null {
  return [...waiting].filter((w) => w.runId !== current).sort((a, b) => a.since - b.since || a.runId.localeCompare(b.runId))[0] ?? null;
}

/** 목록이 바뀌었는지 (알림을 줄이려고 비교) */
export function sameWaiting(a: readonly WaitingGate[], b: readonly WaitingGate[]): boolean {
  return a.length === b.length && a.every((w, i) => w.runId === b[i]?.runId && w.gate === b[i]?.gate && w.title === b[i]?.title);
}
