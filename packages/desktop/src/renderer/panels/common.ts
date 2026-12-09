// 의뢰 상세의 칸들이 함께 쓰는 것: 화면 쪽 일(PanelCtx), 결재하는 동안 버튼 잠그기, 상태 배지.
import { runLook } from '../../shared/labels.js';
import { goalHeadline, type Decision, type RunDetail } from '@hq/service/protocol';
import { api } from '../api.js';
import type { AskSubject } from '../dialogs/modal.js';
import { errorText, h } from '../dom.js';

export interface PanelCtx {
  toast(level: 'info' | 'warn' | 'error', message: string): void;
  /** 결정 뒤 상세를 다시 읽는다 */
  refresh(): void;
  /** 다른 의뢰를 고른다 */
  select?(runId: string): void;
  /** 끝난 의뢰의 내용으로 새 의뢰 창을 연다 */
  repost?(run: RunDetail['run']): void;
  /** 에이전트 상태 창을 연다 */
  openAgents?(): void;
  /** 거래처 설정 창을 연다 */
  editProject?(projectId: string): void;
  /** 결재를 전달함 (다른 결재가 기다리면 그쪽으로 넘어간다) */
  decided?(runId: string): void;
}

const TERMINAL = new Set(['done', 'cancelled', 'failed']);

export function isTerminalStatus(status: string): boolean {
  return TERMINAL.has(status);
}

/** 버튼을 누르는 동안 막고, 오류는 알림으로 */
export async function act(btn: HTMLButtonElement | null, ctx: PanelCtx, fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  const scope = btn?.closest<HTMLElement>('.gate, .detail-actions, dialog');
  const buttons = scope ? [...scope.querySelectorAll('button')] : btn ? [btn] : [];
  const prev = buttons.map((b) => b.disabled);
  buttons.forEach((b) => (b.disabled = true));
  // 그동안 새로 그려지는 칸(직접 써 보기)의 버튼도 잠그게 표시. 성공하면 패널을 새로 그려서 지울 필요가 없다
  scope?.setAttribute('data-busy', '');
  btn?.classList.add('busy');
  try {
    await fn();
    if (done) ctx.toast('info', done);
    ctx.refresh();
    return true;
  } catch (e) {
    ctx.toast('error', errorText(e));
    buttons.forEach((b, i) => (b.disabled = prev[i] ?? false));
    scope?.removeAttribute('data-busy');
    return false;
  } finally {
    btn?.classList.remove('busy');
  }
}

export async function decide(ctx: PanelCtx, runId: string, d: Decision) {
  const r = await api.call('runs.decide', { runId, ...d });
  ctx.decided?.(runId);
  return r;
}

/** 결재·철회 확인 상자에 적을 의뢰 (상자만 보고도 어느 의뢰를 머지·철회하는지 알게) */
export function askSubject(run: Pick<RunDetail['run'], 'goal' | 'id'>): AskSubject {
  return { title: goalHeadline(run.goal, 80), id: run.id };
}

/** 상태 배지. PR로 납품한 완료 실행은 PR 결과(검수 중, 돌려보냄 등)로 */
export function statusBadge(r: RunDetail['run']): HTMLElement {
  const look = runLook(r);
  return h('span', { class: `badge tone-${look.tone}`, title: look.hint ?? null }, look.text);
}
