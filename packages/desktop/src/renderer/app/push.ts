// 백엔드 알림 받기와 시작(boot): 이벤트를 홀·게시판·상세에 나눠 준다
import type { StoredEvent } from '@hq/core';
import type { Push } from '@hq/service/protocol';
import { reduceScene } from '../../shared/scene.js';
import { api } from '../api.js';
import { errorText, h, replace } from '../dom.js';
import { updateTryOut } from '../panels.js';
import { icon } from '../pixel/view.js';
import { setUsage } from '../usage-view.js';
import { checkSkill } from './actions.js';
import { loadProjects, loadRuns, renderFooter, renderList, scheduleList } from './board.js';
import { renderCrew } from './crew.js';
import { gateInputInProgress, renderBanner, renderHead, renderProgress, staleTypical } from './detail.js';
import { logLine } from './log.js';
import { hall } from './scene-view.js';
import { DETAIL_EVENTS, scheduleDetail, select, takeEarly, tryOutSeen } from './selection.js';
import { els, GATE_OF, state } from './state.js';
import { toast } from './toast.js';
import { setWaiting } from './waiting.js';


export function onEvent(se: StoredEvent): void {
  const summary = state.runs.find((x) => x.run.id === se.runId);
  hall.event(se, summary);
  // 의뢰가 끝나면 그 거래처의 보통 시간을 다음에 다시 읽는다
  if (se.event.type === 'run.status' && se.event.status === 'done') staleTypical(summary?.run.projectId ?? null);
  if (!summary) scheduleList();
  else if (se.event.type === 'run.status') {
    summary.run = { ...summary.run, status: se.event.status, statusReason: se.event.reason ?? null };
    summary.gate = GATE_OF[se.event.status] ?? null;
    renderList();
  } else if (se.event.type === 'pr.created') {
    // PR로 납품함: 곧 올 완료에서 게시판이 "의뢰 완료"가 아니라 검수 중으로 묶는다 (엔진은 PR 주소와 열림을 적은 뒤 이 이벤트를 낸다)
    summary.run = { ...summary.run, prUrl: se.event.url, prState: 'open' };
    renderList();
  } else if (se.event.type === 'pr.state') {
    // 의뢰인이 머지하거나 닫음: 게시판의 결과와 묶음이 바뀐다
    summary.run = { ...summary.run, prState: se.event.state, prStateAt: se.event.at ?? null, prCheckError: null };
    renderList();
    if (se.runId === state.selected) renderBanner();
  }
  // 차례 잇기: 이 의뢰를 앞 의뢰로 둔 의뢰의 표시(앞 의뢰 기다림, 기다리지 않고 시작)는 앞 의뢰가 끝나거나 PR 상태가 바뀌면 낡는다
  if (se.event.type === 'run.status' || se.event.type === 'pr.state') {
    if (state.runs.some((x) => x.after?.runId === se.runId)) scheduleList();
    if (state.detail?.after?.runId === se.runId && state.detail.run.id === state.selected) scheduleDetail();
  }
  if (takeEarly(se)) return;
  if (se.runId !== state.selected || se.id <= state.scene.lastEventId) return;
  state.scene = reduceScene(state.scene, se);
  if (se.event.type === 'artifact.handoff') {
    const last = state.scene.handoffs.find((x) => x.eventId === se.id);
    if (last) hall.fly(last);
  }
  hall.render();
  state.logEvents.push(se);
  if (state.tab === 'log') {
    const box = els.tabBody.querySelector('.log');
    // 고른 의뢰의 장면은 방금 이 이벤트를 넣었으니 그 직무 배정이 이 줄의 것이다
    const line = logLine(se, state.scene);
    if (box && line) {
      const sc = els.tabBody;
      const atBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60;
      box.append(line);
      if (atBottom) sc.scrollTop = sc.scrollHeight;
    }
  }
  renderBanner();
  renderCrew();
  if (se.event.type === 'run.status' || se.event.type.startsWith('stage.') || se.event.type.startsWith('gate.') || se.event.type.startsWith('limit.')) renderProgress();
  if (DETAIL_EVENTS.has(se.event.type)) scheduleDetail();
}

export function onPush(p: Push): void {
  if (p.type === 'event') onEvent(p.event);
  else if (p.type === 'driver') {
    const s = state.runs.find((x) => x.run.id === p.runId);
    if (s) {
      s.driving = p.driving;
      renderList();
    } else scheduleList(); // 밖(hq submit)에서 붙인 의뢰를 앱이 맡음
    // 다른 의뢰를 불러오는 중이면 state.detail은 아직 앞 의뢰다
    if (p.runId === state.selected && state.detail?.run.id === p.runId) {
      state.detail = { ...state.detail, driving: p.driving };
      renderHead();
    }
  } else if (p.type === 'usage') {
    setUsage(p.usage);
  } else if (p.type === 'attention') {
    setWaiting(p.waiting);
  } else if (p.type === 'notice') {
    // Windows 알림은 주 프로세스가 띄운다 (창을 보고 있지 않을 때). 돌려보낸 납품은 앱 안에서도 알린다: 끝난 의뢰를 다시 들여다보지 않아도 알게
    if (p.notice.kind === 'returned') toast('warn', `의뢰인이 납품을 돌려보냈습니다 (PR을 머지하지 않고 닫음): ${p.notice.title}`);
    // 세션이 철회한 의뢰도: 길드장이 고른 것이 아니라서
    else if (p.notice.kind === 'cancelled') toast('warn', `결재를 위임받은 세션이 의뢰를 철회했습니다: ${p.notice.title}${p.notice.reason ? ` (근거: ${p.notice.reason})` : ''}`);
    // 재개 시각을 모르는 휴식: 길드장이 이어 가야 한다 (설계 결정 64)
    else if (p.notice.kind === 'paused') toast('warn', `사용 한도가 언제 풀리는지 몰라 쉽니다. 풀리면 [이어 가기], 맡을 수 있는 다른 에이전트가 있으면 지금 맡길 수도 있습니다: ${p.notice.title}`);
  } else if (p.type === 'decided') {
    // 밖(hq decide)에서 결재가 들어옴: 카드의 결재 대기와 결재 패널을 "결재함 · 차례 기다림"으로.
    // 길드장이 결재 패널에 쓰는 중이면 패널을 지우지 않고 알리기만 한다 (쓰던 글을 잃지 않게. 거두면 그 글로 직접 결재)
    scheduleList();
    if (p.runId === state.selected) {
      if (gateInputInProgress(els.gate)) toast('warn', '결재를 위임받은 세션이 이 결재를 했습니다. 쓰던 글은 그대로 두었습니다. 직접 결재하려면 먼저 [위임 거두기]를 누르세요');
      else scheduleDetail();
    }
  } else if (p.type === 'pr') {
    // 주기 확인이 PR을 확인함: 확인 시각과 "상태를 읽지 못함"은 상세에만 있다 (실패는 이벤트가 없다)
    if (p.runId === state.selected) scheduleDetail();
  } else if (p.type === 'tryout') {
    // 의뢰를 여는 동안 온 상태도 남겨 두고, 늦게 온 옛 상태로 덮지 않는다
    const seen = tryOutSeen.get(p.state.runId);
    if (seen && seen.rev > p.state.rev) return;
    tryOutSeen.set(p.state.runId, p.state);
    if (state.detail?.run.id === p.state.runId) state.detail = { ...state.detail, tryOut: p.state };
    updateTryOut(p.state);
  } else if (p.type === 'quit') {
    // 주 프로세스가 받아 앱을 끈다 (화면에는 오지 않음)
  } else if (p.type === 'engine') {
    // 떼어 돈 엔진이 쉬는 틈에 다시 켜는 중 (화면을 고쳐 다시 켰는데 엔진은 옛 빌드였음, docs/engine-detach.md 3.8절).
    // 그동안 결재는 받지만 반영은 새 엔진이 한다. 끝나면 주 프로세스가 새 엔진에 붙고 backend:ready가 온다
    replace(
      els.down,
      h('span', null, icon('warn'), ' 엔진을 새 빌드로 바꾸는 중입니다. 진행 중인 단계가 끝나면 새 엔진으로 다시 붙습니다 (그동안 새 단계는 시작하지 않음)'),
      h('button', { class: 'btn small', title: '진행 중인 단계는 중단되고 새 엔진이 그 단계를 다시 합니다', onclick: () => void api.restartEngineNow().catch((e: unknown) => toast('error', errorText(e))) }, '지금 바꾸기'),
    );
    els.down.classList.add('show', 'info');
  } else if (p.message === 'backend:ready') {
    // 새 백엔드는 지난 백엔드의 써 보기를 모른다
    tryOutSeen.clear();
    state.backendDown = false;
    els.down.classList.remove('show', 'info');
    void boot();
  } else if (p.message.startsWith('focus:')) {
    // 알림을 눌러 앱을 열었음: 첫 시작 전이면 시작이 고를 의뢰로
    const runId = p.message.slice('focus:'.length);
    if (booted) void select(runId);
    else focusFirst = runId;
  } else {
    if (p.level === 'error' && p.message.includes('백엔드가')) {
      state.backendDown = true;
      els.down.classList.remove('info');
      replace(els.down, h('span', null, icon('warn'), ` ${p.message}`), h('button', { class: 'btn small', onclick: () => void api.restartBackend().then(() => toast('info', '백엔드를 다시 시작했습니다'), (e: unknown) => toast('error', errorText(e))) }, '다시 시작'));
      els.down.classList.add('show');
    }
    toast(p.level, p.message);
  }
}

let booted = false;
/** 첫 시작에서 고를 의뢰 (엔진의 알림을 눌러 열었을 때) */
let focusFirst: string | null = null;
export async function boot(): Promise<void> {
  try {
    const info = await api.call('app.info', {});
    renderFooter(info);
    // 구독 사용량은 에이전트마다 몇 초 걸려 기다리지 않는다 (오면 카드에 채움)
    void api.call('agents.usage', {}).then(setUsage, () => setUsage([]));
    void api.call('runs.attention', {}).then(setWaiting, () => {});
    await loadProjects();
    await loadRuns();
    void hall.refresh().catch(() => {});
    if (!booted) {
      booted = true;
      const first = state.runs.find((x) => x.gate) ?? state.runs.find((x) => x.driving) ?? null;
      await select(focusFirst ?? first?.run.id ?? null);
      focusFirst = null;
      checkSkill();
    } else if (state.selected) await select(state.selected);
  } catch (e) {
    toast('error', `백엔드에 연결하지 못했습니다: ${errorText(e)}`);
  }
}
