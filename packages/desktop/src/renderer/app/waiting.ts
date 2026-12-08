// 결재 대기: 제목 띠·게시판 머리의 결재 수, 기다린 시간 칩, 다음 결재로 가기
import { nextWaiting, type WaitingGate } from '@hq/service/protocol';
import { windowTitle } from '../../shared/attention.js';
import { waitedText } from '../../shared/labels.js';
import { h, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import { loadRuns, renderFilter, renderList } from './board.js';
import { renderProgress } from './detail.js';
import { hall } from './scene-view.js';
import { select } from './selection.js';
import { els, state } from './state.js';


export function setWaiting(list: WaitingGate[]): void {
  state.waiting = list;
  document.title = windowTitle(list.length);
  renderInbox();
  renderNext();
  renderProgress();
  renderList();
  hall.render();
}

/** 게시판 카드의 "결재 기다린 시간" 칩. 자리를 비웠다 돌아왔을 때 오래 기다린 결재가 눈에 띄게 (10분부터) */
export function waitAge(runId: string): HTMLElement | null {
  const w = state.waiting.find((x) => x.runId === runId);
  if (!w) return null;
  const text = waitedText(Date.now() - w.since);
  // 10분 전에는 비어 있어서 보이지 않는다 (.wait-age:empty)
  return h('span', { class: 'chip wait-age', dataset: { since: String(w.since) }, title: `${new Date(w.since).toLocaleString()}부터 결재를 기다립니다` }, text ?? '');
}

// 1분마다 칩 글씨만 고친다 (목록을 다시 그리지 않음)
setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('.wait-age')) {
    el.textContent = waitedText(Date.now() - Number(el.dataset.since)) ?? '';
  }
}, 60_000);

export function renderInbox(): void {
  const n = state.waiting.length;
  const titles = ['결재를 기다리는 의뢰 (오래 기다린 것부터)', ...state.waiting.map((w) => `· ${w.title}`)].join('\n');
  replace(els.titleWaiting, n ? h('button', { class: 'btn small inbox-btn title-chip', id: 'title-waiting', title: titles, onclick: () => void goNext() }, icon('bell'), `결재 ${n}`) : null);
  els.inbox.classList.toggle('show', n > 0);
  replace(
    els.inbox,
    n
      ? h(
          'button',
          { class: 'btn small inbox-btn', id: 'inbox', title: titles, onclick: () => void goNext() },
          icon('bell'),
          `결재 대기 ${n}`,
        )
      : null,
  );
}

/** 결재가 없는 의뢰를 보고 있을 때: 다른 결재가 기다리면 그쪽으로 가는 줄 */
export function renderNext(): void {
  const d = state.detail;
  const next = d && !d.gate ? nextWaiting(state.waiting, d.run.id) : null;
  const rest = state.waiting.filter((w) => w.runId !== d?.run.id).length;
  replace(
    els.next,
    next
      ? h(
          'div',
          { class: 'next-gate' },
          h('span', null, icon('bell'), ` 결재를 기다리는 의뢰 ${rest}건`),
          h('button', { class: 'btn small primary', id: 'next-gate', title: next.title, onclick: () => void goNext() }, `다음 결재: ${next.title} →`),
        )
      : null,
  );
}

/** 오래 기다린 결재부터 연다. 다른 거래처의 의뢰면 게시판을 모든 거래처로 */
export async function goNext(): Promise<void> {
  const w = nextWaiting(state.waiting, state.selected);
  if (!w) return;
  if (state.filter && state.filter !== w.projectId) {
    state.filter = '';
    localStorage.setItem('hq.filter', '');
    renderFilter();
    await loadRuns();
  }
  await select(w.runId);
}
