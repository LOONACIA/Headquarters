// 고른 의뢰의 상세: 본부 화면 위 줄, 머리, 결재 패널, 진행 줄과 보통 시간, 탭
import { STAGE_TEXT, agentText, clock } from '../../shared/labels.js';
import { api } from '../api.js';
import { errorText, h, replace } from '../dom.js';
import { detailHead, diffTab, dropDelegationBox, gateKey, gatePanel, reportTab, specTab, stagesTab, statusBadge, TABS } from '../panels.js';
import { progressView } from '../progress-view.js';
import { namesFor } from '../skin.js';
import { ctx } from './actions.js';
import { shortGoal } from './board.js';
import { renderCrew } from './crew.js';
import { logLines, placeOf } from './log.js';
import { els, state } from './state.js';
import { renderNext } from './waiting.js';
import { renderBoard, renderSteps, welcomePanel } from './welcome.js';


export function renderBanner(): void {
  const d = state.detail;
  const sc = state.scene;
  if (!d) {
    replace(els.banner, h('span', { class: 'hint' }, '의뢰를 고르면 길드원이 일하는 모습을 볼 수 있습니다.'));
    return;
  }
  const place = sc.stage ? placeOf(sc.stage.kind, sc.stage.round) : '';
  const stage = sc.stage ? `${STAGE_TEXT[sc.stage.kind]}${place ? ` ${place}` : ''}` : '';
  replace(
    els.banner,
    statusBadge(d.run),
    h('span', { class: 'banner-goal', title: d.run.goal }, shortGoal(d.run.goal)),
    stage ? h('span', { class: 'chip' }, stage) : null,
    sc.status === 'paused_usage_limit' && sc.limit
      ? h('span', { class: 'chip warn' }, `${namesFor(d.run.id, sc).member(sc.limit.agent)} 휴식 · ${agentText(sc.limit.agent)} 한도${sc.limit.resetAt ? ` ~${clock(sc.limit.resetAt)}` : ''}`)
      : null,
  );
}

/**
 * 오른쪽 칸이 고른 의뢰의 것이 아니면(다른 카드를 눌러 그 의뢰를 읽는 중) 누르지 못하게 막는다.
 * 막지 않으면 카드를 누르자마자 누른 결재 단추가 앞 의뢰에 간다 (A를 고르고 보상 수령을 눌렀는데 C가 머지됨, 2026-12-09 검토).
 * 읽기가 실패해도 풀지 않는다: 앞 의뢰의 결재 단추가 고른 의뢰의 것처럼 남으면 안 된다 (다시 누르거나 다음 상세 읽기에 풀림)
 */
export function syncDetailLock(): void {
  const stale = state.detail !== null && state.detail.run.id !== state.selected;
  els.detail.inert = stale;
  els.detail.classList.toggle('stale', stale);
}

export function renderHead(): void {
  syncDetailLock();
  const d = state.detail;
  if (!d) {
    replace(els.head, welcomePanel());
    renderBoard();
    renderSteps();
    replace(els.progress);
    replace(els.gate);
    replace(els.crew);
    replace(els.next);
    replace(els.tabs);
    replace(els.tabBody, h('p', { class: 'empty' }, '의뢰를 고르면 기록과 의뢰서, 감정서, 변경을 여기서 볼 수 있습니다.'));
    return;
  }
  const head = detailHead(d, state.projects.find((p) => p.id === d.run.projectId), ctx);
  // 머리를 새로 그리면 그 안의 포커스가 사라진다: 새 머리의 같은 단추로 돌려놓고, 단추가 없어졌으면(위임 거두기 등) 제목으로
  const active = document.activeElement;
  const focusKey = active instanceof HTMLElement && els.head.contains(active) && !els.progress.contains(active) ? headFocusKey(active) : null;
  // 진행 줄은 제목 바로 아래 (거래처·회차 위). 같은 칸을 옮겨 붙이고 내용만 다시 그린다
  const meta = head.querySelector('dl.meta');
  if (meta) meta.before(els.progress);
  else head.append(els.progress);
  replace(els.head, head);
  if (focusKey) {
    const same = [...head.querySelectorAll<HTMLElement>('button, a, summary')].find((x) => headFocusKey(x) === focusKey && !(x as HTMLButtonElement).disabled);
    const title = head.querySelector<HTMLElement>('h2.goal');
    if (same) same.focus();
    else if (title) {
      title.tabIndex = -1;
      title.focus();
    }
  }
  renderProgress();
  renderNext();
  renderCrew();
  const key = gateKey(d);
  if (key !== state.gateKey) {
    state.gateKey = key;
    gateTypedKey = '';
    replace(els.gate, gatePanel(d, ctx));
  } else if (!d.run.delegated) dropDelegationBox(els.gate);
}

/** 길드장이 입력한 결재 패널의 열쇠 (미리 채운 칸은 값으로 가를 수 없어 입력 이벤트로 본다. 한글 조합 중에도 input이 온다) */
let gateTypedKey = '';
els.gate.addEventListener('input', () => (gateTypedKey = state.gateKey));

/** 결재 패널에 길드장이 쓰는 중인 글이 있나 (지금 패널에 입력했거나 글 칸에 포커스) */
export function gateInputInProgress(panel: HTMLElement): boolean {
  if (gateTypedKey !== '' && gateTypedKey === state.gateKey) return true;
  const a = document.activeElement;
  return panel.contains(a) && (a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && (a.type === 'text' || a.type === 'search')));
}

/** 머리를 새로 그린 뒤 같은 단추를 찾는 표시 (단추는 매번 새로 만든다) */
export function headFocusKey(el: HTMLElement): string {
  return `${el.tagName}#${el.id}:${el.textContent ?? ''}`;
}

export function renderProgress(): void {
  const d = state.detail;
  if (!d) {
    replace(els.progress);
    return;
  }
  const typical = state.typical.get(d.run.projectId)?.times ?? null;
  replace(els.progress, progressView({ detail: d, events: state.logEvents, scene: state.scene, waiting: state.waiting, typical, now: Date.now() }));
}

/** 진행 줄의 "보통 N분": 거래처마다 10분에 한 번만 다시 읽는다 (의뢰가 끝나면 바로 다시: staleTypical) */
export function loadTypical(projectId: string): void {
  const had = state.typical.get(projectId);
  if (had && Date.now() - had.at < 600_000) return;
  const rev = state.typicalRev.get(projectId) ?? 0;
  state.typicalLoading.set(projectId, rev);
  const done = () => {
    if (state.typicalLoading.get(projectId) === rev) state.typicalLoading.delete(projectId);
  };
  void api.call('projects.typicalTimes', { projectId }).then(
    (times) => {
      done();
      if ((state.typicalRev.get(projectId) ?? 0) !== rev) return;
      state.typical.set(projectId, { times, at: Date.now() });
      if (state.detail?.run.projectId === projectId) renderProgress();
    },
    done, // 못 읽으면 보통 시간 없이 보인다
  );
}

/**
 * 거래처의 의뢰가 끝나 보통 시간이 바뀌었을 수 있다: 다시 읽을 때까지 지금 값을 보이고, 그 거래처를 보고 있으면 바로 읽는다.
 * 제 의뢰가 모자라 모든 거래처로 센 거래처(scope all)도 이 의뢰를 셈에 넣으므로 함께.
 * 끝난 의뢰의 거래처를 모르면(게시판 필터 밖의 의뢰) 모두. 처음 읽는 중인 거래처는 어느 쪽으로 셀지 아직 모르니 함께
 */
export function staleTypical(projectId: string | null): void {
  for (const [id, had] of state.typical) if (id !== projectId && (projectId === null || had.times.scope === 'all')) staleOne(id);
  for (const id of [...state.typicalLoading.keys()]) if (id !== projectId && !state.typical.has(id)) staleOne(id);
  if (projectId !== null) staleOne(projectId);
}

export function staleOne(projectId: string): void {
  state.typicalRev.set(projectId, (state.typicalRev.get(projectId) ?? 0) + 1);
  const had = state.typical.get(projectId);
  if (had) had.at = 0;
  if (state.detail?.run.projectId === projectId) loadTypical(projectId);
}
// 진행 줄의 "N분째"는 분 단위라 20초마다 다시 그려도 늦어야 20초
setInterval(renderProgress, 20_000);

export function renderTabs(): void {
  if (!state.detail) return;
  replace(
    els.tabs,
    TABS.map(([id, label]) => h('button', { class: `tab${state.tab === id ? ' active' : ''}`, dataset: { tab: id }, onclick: () => ((state.tab = id), renderTabs(), void renderTabBody()) }, label)),
  );
}

export async function renderTabBody(): Promise<void> {
  const d = state.detail;
  if (!d) return;
  const runId = d.run.id;
  const tab = state.tab;
  if (tab === 'log') {
    replace(els.tabBody, h('div', { class: 'log' }, logLines()));
    els.tabBody.scrollTop = els.tabBody.scrollHeight;
    return;
  }
  replace(els.tabBody, h('p', { class: 'hint' }, '읽는 중…'));
  try {
    const body = tab === 'spec' ? await specTab(runId) : tab === 'report' ? await reportTab(d) : tab === 'diff' ? await diffTab(runId) : stagesTab(d);
    if (state.selected === runId && state.tab === tab) replace(els.tabBody, body);
  } catch (e) {
    replace(els.tabBody, h('p', { class: 'empty' }, errorText(e)));
  }
}
