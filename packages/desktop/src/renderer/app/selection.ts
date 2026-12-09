// 의뢰 고르기와 상세 다시 읽기: 기록을 받은 뒤 상세를 읽고, 그사이 온 이벤트를 이어 붙인다
import type { StoredEvent } from '@hq/core';
import type { RunDetail, TryOutState } from '@hq/service/protocol';
import { searchWords } from '../../shared/run-search.js';
import { buildScene, initialScene, reduceScene, startRoles } from '../../shared/scene.js';
import { api } from '../api.js';
import { errorText } from '../dom.js';
import { gateKey, type TabId } from '../panels.js';
import { rememberCrew } from '../skin.js';
import { matchesSearch, renderList } from './board.js';
import { loadTypical, renderBanner, renderHead, renderTabBody, renderTabs, syncDetailLock } from './detail.js';
import { refreshLogLines } from './log.js';
import { hall, view } from './scene-view.js';
import { els, state } from './state.js';
import { toast } from './toast.js';


/** select()가 의뢰 기록을 불러오는 동안 온 그 의뢰의 이벤트. 불러온 기록 뒤에 이어 붙인다.
 * 전에는 그사이 온 이벤트가 앞 의뢰의 장면에 들어갔다가 버려져, 접수하자마자 연 의뢰의 기록에서 몇 줄이 빠졌다 */
let loading: { runId: string; early: StoredEvent[] } | null = null;

/** 고른 의뢰를 불러오는 중이면 그 의뢰의 이벤트를 모아 둔다 (불러온 기록 뒤에 이어 붙임). 모았으면 true */
export function takeEarly(se: StoredEvent): boolean {
  if (!loading || se.runId !== loading.runId) return false;
  loading.early.push(se);
  return true;
}

export async function select(runId: string | null): Promise<void> {
  state.selected = runId;
  // 그 의뢰를 읽을 때까지 앞 의뢰의 상세(결재 패널, 철회 단추)는 누를 수 없게
  syncDetailLock();
  state.gateKey = '';
  // 찾는 중에 결과에 없는 의뢰를 고르면 (알림, 다음 결재, 새 의뢰, 장부) 찾기를 지워 그 카드가 보이게
  if (runId && state.query) {
    const s = state.runs.find((x) => x.run.id === runId);
    if (!s || !matchesSearch(searchWords(state.query), s)) {
      els.search.value = '';
      state.query = '';
    }
  }
  renderList();
  const load = runId ? { runId, early: [] as StoredEvent[] } : null;
  loading = load;
  view.cancelFlights();
  if (!runId) {
    state.detail = null;
    state.scene = initialScene();
    state.logEvents = [];
    hall.render();
    renderBanner();
    renderHead();
    return;
  }
  try {
    // 기록을 받은 뒤에 상세를 묻는다. 함께 물으면 백엔드가 상세를 먼저 읽고 그 뒤의 결재 이벤트가 기록에만 들어갈 수 있는데,
    // 그 이벤트는 이미 받은 것이라 아래에서 건너뛰어 상세를 다시 묻지 않는다 (게시판은 결재 대기, 상세에는 결재 패널 없음).
    // 이 순서면 상세는 언제나 기록보다 새것이고, 기록 뒤에 온 이벤트는 아래에서 상세를 다시 묻게 한다
    const events = await api.call('runs.events', { runId });
    if (state.selected !== runId) return;
    const d = await api.call('runs.get', { runId });
    if (state.selected !== runId) return;
    if (loading === load) loading = null;
    rememberCrew(d.run);
    state.detail = withLatestTryOut(d);
    state.logEvents = events;
    const r = d.run;
    state.scene = buildScene(initialScene({ runId, roles: startRoles(r.config.roles, events) }), events);
    let stale = false;
    for (const se of load?.early ?? []) {
      if (se.id <= state.scene.lastEventId) continue;
      state.scene = reduceScene(state.scene, se);
      state.logEvents.push(se);
      stale ||= DETAIL_EVENTS.has(se.event.type);
    }
    // 불러온 상세보다 새 상태가 왔으면 다시 묻는다
    if (stale) scheduleDetail();
    hall.render();
    applyGateTab(d);
    renderBanner();
    renderHead();
    loadTypical(r.projectId);
    renderTabs();
    await renderTabBody();
  } catch (e) {
    if (loading === load) loading = null;
    toast('error', errorText(e));
  }
}

/** 결재를 기다리는 의뢰를 열면 가운데에 그 결재에 필요한 문서를 펼친다 (결재마다 한 번만) */
export const GATE_TAB: Record<string, TabId> = { design: 'spec', final: 'report', escalation: 'log' };
export function applyGateTab(d: RunDetail): boolean {
  if (!d.gate) return false;
  const key = gateKey(d);
  if (key === state.autoTabKey) return false;
  state.autoTabKey = key;
  const tab = GATE_TAB[d.gate];
  if (!tab || tab === state.tab) return false;
  state.tab = tab;
  return true;
}

let detailTimer: number | undefined;
export function scheduleDetail(ms = 250): void {
  window.clearTimeout(detailTimer);
  detailTimer = window.setTimeout(() => void refreshDetail(), ms);
}

export async function refreshDetail(): Promise<void> {
  const runId = state.selected;
  if (!runId) return;
  try {
    const d = withLatestTryOut(await api.call('runs.get', { runId }));
    if (state.selected !== runId) return;
    state.detail = d;
    const switched = applyGateTab(d);
    const i = state.runs.findIndex((x) => x.run.id === runId);
    if (i >= 0) state.runs[i] = { run: d.run, gate: d.gate, driving: d.driving, ...(d.decided ? { decided: d.decided } : {}), ...(d.after ? { after: d.after } : {}) };
    renderList();
    renderBanner();
    renderHead();
    if (switched) {
      renderTabs();
      void renderTabBody();
    } else if (state.tab === 'stages' || state.tab === 'report' || state.tab === 'spec') void renderTabBody();
    else if (state.tab === 'log') refreshLogLines();
  } catch (e) {
    toast('error', errorText(e));
  }
}

export const DETAIL_EVENTS = new Set(['run.status', 'gate.waiting', 'gate.decided', 'run.delegate', 'verify.result', 'stage.ended', 'pr.created', 'pr.state']);

/** 직접 써 보기: 의뢰마다 마지막으로 받은 상태 (상세를 불러오는 동안 온 알림이 사라지지 않게) */
export const tryOutSeen = new Map<string, TryOutState>();

/** 불러온 상세와 알림으로 받은 상태 가운데 새 것 */
export function withLatestTryOut(d: RunDetail): RunDetail {
  const seen = tryOutSeen.get(d.run.id);
  return seen && (!d.tryOut || seen.rev > d.tryOut.rev) ? { ...d, tryOut: seen } : d;
}
