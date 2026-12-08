// 화면 진입점: 상태를 들고, 백엔드 알림을 받아 게시판·장면·상세를 갱신한다.
// 화면은 엔진 상태만 그린다 (ui-concept 1절). 처음 열 때는 저장된 이벤트로 장면을 복원한다.
import type { GateKind, Project, RunStatus, StageKind, StoredEvent } from '@hq/core';
import { AGENT_DUTY_TEXT, STAGE_TEXT, agentText, clock, describeStored, placeText, roundsOf, runLook, tokenText, waitedText, type RoundOf } from '../shared/labels.js';
import { AGENTS, type RoleOverride } from '../shared/agents.js';
import { characterOf, dutyOfLook, rosterIndex, ROSTER } from '../shared/crowd.js';
import { runMatches, searchWords } from '../shared/run-search.js';
import { windowTitle } from '../shared/attention.js';
import { nextWaiting, type WaitingGate } from '@hq/service/protocol';
import type { Push, RunDetail, RunSummary, TryOutState, TypicalTimes } from '@hq/service/protocol';
import { buildScene, DEFAULT_ROLES, DUTIES, initialScene, isWorking, MESSAGE_KEEP_MS, messageShown, nextDuties, reduceScene, ROOM_LABEL, startRoles, type DutyContext, type Pose, type SceneState } from '../shared/scene.js';
import { api } from './api.js';
import { openAddProject, openAgentsCheck, openEditProject, openGuildSettings, openLedger, openNewRun, SKILL_TARGET_TEXT } from './dialogs.js';
import { $, errorText, h, morph, replace } from './dom.js';
import { Hall, type BusyMembers, type PartyRow } from './hall.js';
import { HqView } from './hq-view.js';
import { detailHead, diffTab, drivingChip, dropDelegationBox, gateKey, gatePanel, reportTab, specTab, stagesTab, statusBadge, TABS, updateTryOut, type PanelCtx, type TabId } from './panels.js';
import { icon } from './pixel/view.js';
import { progressView } from './progress-view.js';
import { Portrait } from './voxel/portrait.js';
import { memberOf, namesFor, pickedMember, POSE_ICON, POSE_TEXT, rememberCrew, skinOf } from './skin.js';
import { setUsage, usageSlot } from './usage-view.js';
import './style.css';
// 제목 왼쪽의 문장은 작업 표시줄·시작 메뉴와 같은 앱 아이콘 그대로 (make-icon.mjs가 그림)
import appIcon from '../../assets/icon.png';

const GATE_OF: Partial<Record<RunStatus, GateKind>> = { awaiting_design_approval: 'design', awaiting_final_approval: 'final', escalated: 'escalation' };

const state = {
  projects: [] as Project[],
  runs: [] as RunSummary[],
  filter: localStorage.getItem('hq.filter') ?? '',
  selected: null as string | null,
  detail: null as RunDetail | null,
  scene: initialScene() as SceneState,
  tab: 'log' as TabId,
  gateKey: '',
  /** 결재를 기다리는 의뢰 (모든 거래처) */
  waiting: [] as WaitingGate[],
  /** 이 결재에서 가운데 탭을 이미 바꿨는지 (같은 결재에서 길드장이 고른 탭은 그대로 둔다) */
  autoTabKey: '',
  backendDown: false,
  /** 게시판을 한 번이라도 읽었는지. 그 전에는 빈 게시판 쪽지와 처음 쓰는 순서를 그리지 않는다 (앱을 열 때 잠깐 보이지 않게) */
  loaded: false,
  /** 거래처 필터와 상관없이 의뢰가 하나라도 있는지 (처음 쓰는 순서를 보일지) */
  anyRun: false,
  /** 게시판 찾기 (저장하지 않음) */
  query: '',
  /** 거래처마다 지난 의뢰에서 보통 걸린 시간 (진행 줄). 읽은 시각과 함께 (at 0: 낡아서 다시 읽을 것) */
  typical: new Map<string, { times: TypicalTimes; at: number }>(),
  /** 거래처마다 보통 시간을 읽은 차례. 읽는 사이에 낡으면 늦게 온 옛 값을 버린다 */
  typicalRev: new Map<string, number>(),
  /** 보통 시간을 읽는 중인 거래처와 그 차례 */
  typicalLoading: new Map<string, number>(),
};

/** 오른쪽 패널의 한 칸으로 스크롤하고 깜빡인다 */
function flashInto(el: HTMLElement | null | undefined): void {
  el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  el?.classList.remove('flash');
  void el?.offsetWidth;
  el?.classList.add('flash');
}

let placeMemo: { detail: RunDetail; roundOf: RoundOf } | null = null;
/**
 * 고른 의뢰에서 작업 한 번의 자리 글 ("단계 2 · 2회차", 나누지 않은 의뢰는 "2회차", 처음이면 빈 글).
 * 엔진 회차는 의뢰 전체로 이어 세므로 작업 기록으로 단계 안의 번호를 센다. 상세를 다시 읽으면 다시 센다
 */
function placeOf(kind: StageKind, round: number): string {
  const d = state.detail;
  if (!d) return '';
  if (placeMemo?.detail !== d) placeMemo = { detail: d, roundOf: roundsOf(d.stages, d.run.step) };
  return placeText(placeMemo.roundOf(kind, round), d.run.stepCount > 1);
}

const view = new HqView(
  // 길드원을 누르면 그 의뢰를 고르고 오른쪽 길드원 카드로
  (m) => {
    const flash = () => flashInto(els.crew.querySelector<HTMLElement>(`[data-look="${CSS.escape(m.look)}"]`));
    if (m.runId && m.runId !== state.selected) void select(m.runId).then(flash);
    else flash();
  },
  // 길드장(나)이나 결재 종을 누르면 결재 패널로. 고른 의뢰에 결재가 없으면 다음 결재로
  () => {
    if (state.detail?.gate) flashInto(els.gate.querySelector<HTMLElement>('.gate'));
    else {
      const next = state.waiting[0];
      if (next) void select(next.runId).then(() => flashInto(els.gate.querySelector<HTMLElement>('.gate')));
    }
  },
  (runId) => hall.setHover(runId),
  (round) => placeOf('verify', round),
);
// 홀: 모든 거래처의 진행 중인 의뢰를 함께 그린다. 첫 화면의 길드원 판도 홀을 따라 다시 그린다
const hall = new Hall(
  view,
  () => ({
    selected: state.selected,
    filter: state.filter,
    selectedScene: state.detail ? state.scene : null,
    waiting: state.waiting.length,
  }),
  () => renderBoard(),
);

// ---------------------------------------------------------------- 뼈대

const HQ_HEIGHT_KEY = 'hq.viewHeight';
/** 본부 화면과 아래 탭 사이의 손잡이: 끌어서 본부 화면 높이를 바꾸고(기억함), 두 번 누르면 처음 크기로 */
function hqSplitter(target: HTMLElement): HTMLElement {
  const apply = (px: number | null) => {
    if (px === null) {
      target.style.removeProperty('height');
      target.style.removeProperty('max-height');
      target.style.removeProperty('aspect-ratio');
      return;
    }
    const max = (target.parentElement?.clientHeight ?? innerHeight) - 160;
    const v = Math.round(Math.max(180, Math.min(max, px)));
    Object.assign(target.style, { height: `${v}px`, maxHeight: 'none', aspectRatio: 'auto' });
  };
  const saved = Number(localStorage.getItem(HQ_HEIGHT_KEY));
  if (saved > 0) requestAnimationFrame(() => apply(saved));
  const bar = h('div', { class: 'hq-split', role: 'separator', 'aria-orientation': 'horizontal', title: '끌어서 본부 화면 크기 바꾸기 (두 번 누르면 처음 크기)' });
  bar.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const h0 = target.getBoundingClientRect().height;
    // 끌었을 때만 높이를 정한다. 누르기만 하면(두 번 누르기의 첫 번째도) 화면 비율 맞춤을 그대로 둔다
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - y0) < 3) return;
      moved = true;
      apply(h0 + ev.clientY - y0);
    };
    const up = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
      if (moved) localStorage.setItem(HQ_HEIGHT_KEY, String(Math.round(target.getBoundingClientRect().height)));
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  });
  bar.addEventListener('dblclick', () => {
    localStorage.removeItem(HQ_HEIGHT_KEY);
    apply(null);
  });
  return bar;
}

const els = {
  list: h('div', { class: 'run-list' }),
  search: h('input', { class: 'input small run-search', type: 'search', placeholder: '의뢰 찾기 (Ctrl+F)', 'aria-label': '의뢰 찾기', spellcheck: 'false' }) as HTMLInputElement,
  filter: h('select', { class: 'input small', title: '거래처' }) as HTMLSelectElement,
  banner: h('div', { class: 'banner' }),
  detail: h('div', { class: 'detail' }),
  head: h('div'),
  /** 진행 줄 (설계 → 결재 → 구현 → 시험 → 감정 → 결재 → 완료) */
  progress: h('div', { class: 'progress-slot' }),
  gate: h('div'),
  crew: h('div', { class: 'crew' }),
  tabs: h('div', { class: 'tabs' }),
  tabBody: h('div', { class: 'tab-body' }),
  toasts: h('div', { class: 'toasts' }),
  down: h('div', { class: 'down-banner' }),
  footer: h('div', { class: 'side-foot' }),
  /** 게시판 머리의 "결재 대기 N" */
  inbox: h('div', { class: 'inbox' }),
  /** 제목 표시줄의 "결재 N" (창 틀의 제목 "(N) Headquarters" 대신) */
  titleWaiting: h('div', { class: 'title-waiting' }),
  /** 결재가 없는 의뢰를 볼 때 다른 결재로 가는 줄 */
  next: h('div', { class: 'next-gate-slot' }),
};

function layout(): void {
  const app = $('#app');
  replace(
    app,
    // 창 틀의 제목 띠 대신 그리는 길드 본부 제목 띠: 끌어서 창을 옮기고, 두 번 누르면 최대화 (오른쪽 단추는 운영체제가 그림)
    h(
      'header',
      { class: 'titlebar' },
      h('div', { class: 'brand' }, h('img', { class: 'crest', src: appIcon, alt: '' }), h('b', null, 'Headquarters'), h('small', null, '모험가 길드 본부')),
      els.titleWaiting,
    ),
    h(
      'aside',
      { class: 'side' },
      h(
        'div',
        { class: 'side-tools' },
        h('button', { class: 'btn primary', id: 'new-run', title: '새 의뢰 (Ctrl+N)', onclick: () => openNewRun(state.projects, state.filter || null, (r) => void afterCreate(r), toast, { busy: () => hall.busy() }) }, icon('pin'), '새 의뢰'),
        h('button', { class: 'btn', id: 'add-project', onclick: () => openAddProject((p) => void afterAddProject(p), toast) }, icon('castle'), '거래처 등록'),
      ),
      h(
        'div',
        { class: 'side-filter' },
        els.filter,
        h('button', { class: 'btn small', id: 'edit-project', title: '고른 거래처의 설치 명령·검사·완료 방식 고치기', onclick: () => void editProject() }, icon('gear'), '거래처 설정'),
        h('button', { class: 'btn small', id: 'ledger', title: '장부: 의뢰마다 결과·결재 수·시간·비용', onclick: () => void openLedger(state.projects.find((p) => p.id === state.filter) ?? null, (runId) => void select(runId), toast) }, icon('coin'), '장부'),
      ),
      h('div', { class: 'side-search' }, els.search),
      h('div', { class: 'side-head' }, h('div', { class: 'side-title' }, '의뢰 게시판'), els.inbox),
      els.list,
      els.footer,
    ),
    h('main', { class: 'center' }, els.down, els.banner, view.el, hqSplitter(view.el), h('div', { class: 'center-bottom' }, els.tabs, els.tabBody)),
    h('section', { class: 'right' }, els.detail),
    els.toasts,
  );
  // Ctrl+N: 새 의뢰 (다른 대화창이 열려 있으면 하지 않음)
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'n' || e.key === 'N') && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      document.getElementById('new-run')?.click();
    }
  });
  // Ctrl+F: 게시판 찾기. 찾는 칸에서 Esc는 지우기, 한 번 더 누르면 게시판으로
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'f' || e.key === 'F') && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      els.search.focus();
      els.search.select();
    }
  });
  els.search.oninput = () => {
    state.query = els.search.value;
    renderList();
  };
  els.search.onkeydown = (e) => {
    // 한글 조합 중의 Enter·Esc는 입력기 몫 (조합을 끝내는 Enter로 카드를 고르지 않게)
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (els.search.value) {
        els.search.value = '';
        state.query = '';
        renderList();
      } else els.search.blur();
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      // 찾은 첫 카드로 (Enter는 그 카드를 고름)
      const first = els.list.querySelector<HTMLElement>('.run-card');
      if (!first) return;
      e.preventDefault();
      first.focus();
      if (e.key === 'Enter') first.click();
    }
  };
  els.filter.onchange = () => {
    state.filter = els.filter.value;
    localStorage.setItem('hq.filter', state.filter);
    renderFilter();
    hall.render();
    void loadRuns();
  };
  replace(els.detail, els.head, els.next, els.gate, els.crew);
}

/** 고른 거래처(목록에서 하나를 골랐거나, 거래처가 하나뿐일 때)의 설정 고치기 */
/** 거래처 설정 창: projectId가 없으면 위 목록에서 고른 거래처 */
async function editProject(projectId?: string): Promise<void> {
  // 앱을 연 뒤 CLI(hq project edit)로 고친 설정을 덮어쓰지 않게, 열 때마다 백엔드에서 다시 읽는다
  try {
    await loadProjects();
  } catch (e) {
    toast('error', errorText(e));
    return;
  }
  const p = state.projects.find((x) => x.id === (projectId ?? state.filter)) ?? (state.projects.length === 1 ? state.projects[0] : undefined);
  if (!p) {
    toast('warn', state.projects.length ? '위 목록에서 거래처를 하나 고르세요' : '먼저 거래처(대상 저장소)를 등록하세요');
    return;
  }
  openEditProject(
    p,
    (updated) => {
      state.projects = state.projects.map((x) => (x.id === updated.id ? updated : x));
      renderFilter();
    },
    toast,
    (id) => void afterRemoveProject(id),
  );
}

/** 거래처를 지운 뒤: 그 거래처를 고르고 있었으면 모든 거래처로, 보던 의뢰가 그 거래처 것이면 닫는다 */
async function afterRemoveProject(id: string): Promise<void> {
  if (state.filter === id) {
    state.filter = '';
    localStorage.setItem('hq.filter', '');
  }
  if (state.detail?.run.projectId === id) await select(null);
  await loadProjects();
  await loadRuns();
}

// ---------------------------------------------------------------- 알림

/** action: 알림 안의 버튼 (누르면 알림을 닫고 실행). 버튼이 있으면 오래 둔다 */
export function toast(level: 'info' | 'warn' | 'error', message: string, action?: { label: string; id?: string; run: () => void }): void {
  const button = action
    ? h(
        'button',
        {
          class: 'btn small toast-action',
          type: 'button',
          ...(action.id ? { id: action.id } : {}),
          onclick: (e: Event) => {
            e.stopPropagation();
            t.remove();
            action.run();
          },
        },
        action.label,
      )
    : null;
  const t = h('div', { class: `toast ${level}`, onclick: () => t.remove() }, message, button);
  els.toasts.append(t);
  while (els.toasts.childElementCount > 3) els.toasts.firstElementChild?.remove();
  window.setTimeout(() => t.remove(), action ? 30_000 : level === 'error' ? 12_000 : level === 'warn' ? 8_000 : 4_000);
}

/** 설치한 스킬이 이전 것이면(앱의 스킬 글이나 hq 경로가 바뀜) 앱을 열 때 알리고 버튼으로 그곳들을 업데이트 */
function checkSkill(): void {
  api.call('skill.status', {}).then(
    (list) => {
      const old = list.filter((s) => s.state === 'outdated');
      if (!old.length) return;
      const names = old.map((s) => SKILL_TARGET_TEXT[s.target]).join(', ');
      toast('warn', `스킬 "hq"가 이전 것입니다 (${names}). 새 세션이 바뀐 사용법을 쓰려면 업데이트하세요.`, {
        label: '업데이트',
        id: 'skill-update',
        run: () =>
          void old
            .reduce<Promise<unknown>>((p, s) => p.then(() => api.call('skill.install', { target: s.target })), Promise.resolve())
            .then(
              () => toast('info', `스킬 "hq"를 업데이트했습니다 (${names}). 새 세션부터 씁니다`),
              (e: unknown) => toast('error', `스킬 업데이트 실패: ${errorText(e)}`),
            ),
      });
    },
    () => {}, // 빌드 전 등: 길드 설정에서 다시 볼 수 있음
  );
}

const ctx: PanelCtx = {
  toast,
  refresh: () => scheduleDetail(0),
  select: (runId) => void select(runId),
  // 그 의뢰가 접수할 때 거래처 설정과 다르게 고른 역할도 (접수 이벤트에 남음). 고르지 않은 역할은 지금 거래처 설정대로
  repost: (run) =>
    openNewRun(state.projects, run.projectId, (r) => void afterCreate(r), toast, {
      goal: run.goal,
      roles: pickedRoles(run.id === state.detail?.run.id ? logEvents : []),
      busy: () => hall.busy(),
    }),
  openAgents: () => void openAgentsCheck(toast),
  editProject: (projectId) => void editProject(projectId),
  decided: (runId) => {
    // 받은 편지함처럼: 결재를 하나 끝내면 오래 기다린 다음 결재를 연다 (토스트를 읽을 틈을 두고)
    window.setTimeout(() => {
      const next = nextWaiting(state.waiting, runId);
      if (!next || state.selected !== runId) return;
      const rest = state.waiting.filter((w) => w.runId !== runId).length;
      toast('info', `다음 결재로 넘어왔습니다 (남은 결재 ${rest}건). 방금 의뢰는 게시판에서 다시 열 수 있습니다`);
      void goNext();
    }, 700);
  },
};

// ---------------------------------------------------------------- 게시판

function renderFilter(): void {
  replace(els.filter, h('option', { value: '' }, '모든 거래처'), state.projects.map((p) => h('option', { value: p.id, selected: p.id === state.filter }, p.name)));
  if (state.filter && !state.projects.some((p) => p.id === state.filter)) state.filter = '';
  els.filter.value = state.filter;
  // 이름이 길면 칸에서 잘리므로 전체 이름과 저장소 경로를 풍선 도움말로
  const cur = state.projects.find((p) => p.id === state.filter);
  els.filter.title = cur ? `거래처: ${cur.name}\n${cur.repoPath}` : '거래처: 모두';
}

function shortGoal(goal: string): string {
  const first = goal.split('\n')[0] ?? goal;
  return first.length > 70 ? `${first.slice(0, 68)}…` : first;
}

function renderList(): void {
  renderSteps();
  if (!state.loaded) return;
  if (!state.runs.length) {
    const has = state.projects.length > 0;
    // 빈 게시판의 쪽지에서 바로 다음 할 일로 (위쪽 단추와 같은 일)
    replace(
      els.list,
      h(
        'div',
        { class: 'empty' },
        h('p', null, has ? '아직 의뢰가 없습니다. 새 의뢰를 붙이세요.' : '먼저 거래처(대상 저장소)를 등록하세요.'),
        h('button', { class: 'btn small primary', type: 'button', onclick: () => document.getElementById(has ? 'new-run' : 'add-project')?.click() }, icon(has ? 'pin' : 'castle'), has ? '새 의뢰 붙이기' : '거래처 등록하기'),
      ),
    );
    return;
  }
  const card = (s: RunSummary) => {
    const r = s.run;
    const project = state.projects.find((p) => p.id === r.projectId);
    return h(
      'div',
      {
        class: `run-card tone-${runLook(r).tone}${r.id === state.selected ? ' selected' : ''}${s.gate ? ' needs-gate' : ''}`,
        dataset: { run: r.id },
        onclick: () => void select(r.id),
        onkeydown: cardKey,
        // 마우스를 올리면 본부 화면에서 그 의뢰의 길드원만 또렷하게
        onmouseenter: () => hall.setHover(r.id),
        onmouseleave: () => hall.setHover(null),
        // 의뢰 글은 툴팁으로 띄우지 않는다: 긴 의뢰는 툴팁이 화면을 덮는다 (고르면 오른쪽에 다 보임, 2026-12-09 길드장)
        // 키보드로도: Tab으로 오고 Enter·스페이스로 고르고 ↑↓로 옮긴다
        tabindex: 0,
        role: 'button',
        'aria-current': r.id === state.selected ? 'true' : null,
      },
      h(
        'div',
        { class: 'run-top' },
        statusBadge(r),
        s.gate ? h('span', { class: 'gate-dot', title: '결재가 필요합니다' }, icon('bell')) : null,
        s.gate ? waitAge(r.id) : null,
        s.driving === 'running' ? h('span', { class: 'spinner', title: '진행 중' }) : null,
        drivingChip(s),
        r.kind === 'solo' ? h('span', { class: 'chip solo', title: '걷어낸 비교 실험의 기록' }, '단독') : null,
        r.stepCount > 1 && !FINISHED.has(r.status) ? h('span', { class: 'chip step', title: '의뢰를 단계로 나눠 단계마다 구현·감정합니다' }, `단계 ${r.step}/${r.stepCount}`) : null,
      ),
      h('div', { class: 'run-goal' }, shortGoal(r.goal)),
      h('div', { class: 'run-meta' }, h('span', { class: 'mono' }, r.id), h('span', { class: 'run-project', title: project?.name ?? r.projectId }, project?.name ?? r.projectId)),
    );
  };
  // 끝난 의뢰(완료·철회·실패)는 아래에 따로 모은다. 접어 두면 다음에도 접힌 채로 연다.
  // PR로 납품하고 의뢰인이 아직 머지하지 않은 의뢰는 그 사이에 "의뢰인 검수 중"으로 (끝난 의뢰에 묻히지 않게, 머지되면 끝난 의뢰로)
  // 진행 중인 의뢰는 붙인 순서(처리하는 순서)로, 끝난 의뢰는 최근 것부터
  const words = searchWords(state.query);
  const hit = (s: RunSummary) => matchesSearch(words, s);
  const now = Date.now();
  const reviewing = (s: RunSummary) => runLook(s.run, now).outcome === 'reviewing';
  const open = state.runs.filter((s) => !FINISHED.has(s.run.status) && hit(s)).reverse();
  const review = state.runs.filter((s) => reviewing(s) && hit(s));
  const finished = state.runs.filter((s) => FINISHED.has(s.run.status) && !reviewing(s) && hit(s));
  const reviewBox = review.length ? h('section', { class: 'run-review' }, h('p', { class: 'run-group', title: '납품 요청서(PR)를 냈고 의뢰인이 아직 머지하지 않았습니다. 머지되면 끝난 의뢰로 갑니다' }, `의뢰인 검수 중 ${review.length}건`), review.map(card)) : null;
  const fold = h('details', { class: 'run-finished', open: localStorage.getItem('hq.finishedFolded') !== '1' }, h('summary', null, `끝난 의뢰 ${finished.length}건`), finished.map(card)) as HTMLDetailsElement;
  fold.ontoggle = () => localStorage.setItem('hq.finishedFolded', fold.open ? '0' : '1');
  // 목록을 다시 그려도 머물던 카드(또는 "끝난 의뢰" 제목)에 그대로 머문다
  const act = document.activeElement as HTMLElement | null;
  const focused = act?.closest<HTMLElement>('.run-card')?.dataset.run ?? (act?.matches('.run-finished > summary') ? FOLD_FOCUS : undefined);
  if (words.length) {
    // 찾는 중에는 접지 않고 맞는 카드를 모두 (진행 중 먼저)
    const n = open.length + review.length + finished.length;
    replace(els.list, h('p', { class: 'search-note' }, n ? `찾은 의뢰 ${n}건` : `"${state.query.trim()}"에 맞는 의뢰가 없습니다`), open.map(card), review.map(card), finished.map(card));
  } else replace(els.list, open.map(card), reviewBox, finished.length ? fold : null);
  if (focused) {
    // 스크롤은 그대로 (마우스로 누른 카드도 포커스를 가져서, 굴려 둔 게시판이 튀어 오르면 안 됨).
    // 그 카드가 접힌 "끝난 의뢰"로 들어갔으면 접힌 칸 제목으로
    const el = focused === FOLD_FOCUS ? null : els.list.querySelector<HTMLElement>(`.run-card[data-run="${CSS.escape(focused)}"]`);
    // 찾는 중에 그 카드가 결과에서 빠지면 첫 카드나 찾는 칸으로 (포커스가 화면 밖으로 떨어지지 않게)
    const lost = words.length ? (els.list.querySelector<HTMLElement>('.run-card') ?? els.search) : els.list.querySelector<HTMLElement>('.run-finished > summary');
    const target = !el || folded(el) ? lost : el;
    target?.focus({ preventScroll: true });
  }
}

/** 게시판 찾기에 맞는 의뢰인지 (의뢰 내용, id, 브랜치, 거래처 이름, 상태 글씨) */
function matchesSearch(words: readonly string[], s: RunSummary): boolean {
  // 상태 글씨는 보이는 그대로 (PR로 납품한 의뢰는 "의뢰 완료"가 아니라 그 결과로 찾힌다)
  return runMatches(words, [s.run.goal, s.run.id, s.run.branch, state.projects.find((p) => p.id === s.run.projectId)?.name, runLook(s.run).text]);
}

/** 접힌 "끝난 의뢰" 안의 카드인지. 접힌 details 속은 content-visibility로 숨어서 offsetParent로는 알 수 없고 포커스도 받지 못한다 */
function folded(el: HTMLElement): boolean {
  return el.closest('details:not([open])') !== null;
}

/** 포커스가 '끝난 의뢰' 제목에 있었다는 표시 (의뢰 id와 겹치지 않는 값) */
const FOLD_FOCUS = '#fold';

function cardKey(e: KeyboardEvent): void {
  const el = e.currentTarget as HTMLElement;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    el.click();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    // 접힌 "끝난 의뢰" 안의 카드는 건너뛴다
    const cards = [...els.list.querySelectorAll<HTMLElement>('.run-card')].filter((c) => !folded(c));
    const next = cards[cards.indexOf(el) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  }
}

const FINISHED = new Set<string>(['done', 'cancelled', 'failed']);

function renderFooter(info: { fakeAgents: boolean; version: string } | null): void {
  replace(
    els.footer,
    h('button', { class: 'btn small ghost', onclick: () => void openAgentsCheck(toast) }, icon('crew'), '에이전트 상태'),
    h('button', { class: 'btn small ghost', id: 'guild-settings', title: '길드 설정: 동시에 진행할 의뢰 수', onclick: () => void openGuildSettings(toast) }, icon('gear'), '길드 설정'),
    info?.fakeAgents ? h('span', { class: 'chip warn', title: 'HQ_FAKE_AGENTS=1: 진짜 에이전트를 부르지 않고 가짜 에이전트가 정해진 답을 냅니다' }, '가짜 에이전트 모드') : null,
  );
}

async function loadProjects(): Promise<void> {
  state.projects = await api.call('projects.list', {});
  renderFilter();
}

async function loadRuns(): Promise<void> {
  state.runs = await api.call('runs.list', { ...(state.filter ? { projectId: state.filter } : {}), limit: 200 });
  // 앱 밖(hq project add, 다른 에이전트)에서 등록한 거래처의 의뢰가 오면 거래처 목록도 다시 받는다 (이름·필터에 보이게)
  if (state.runs.some((s) => !state.projects.some((p) => p.id === s.run.projectId))) await loadProjects();
  for (const s of state.runs) rememberCrew(s.run);
  // 필터를 건 목록이 비어도 다른 거래처에 의뢰가 있으면 처음 쓰는 길드장이 아니다
  if (state.runs.length) state.anyRun = true;
  else if (!state.filter) state.anyRun = false;
  else if (!state.anyRun) state.anyRun = (await api.call('runs.list', { limit: 1 })).length > 0;
  state.loaded = true;
  renderList();
}

let listTimer: number | undefined;
function scheduleList(ms = 300): void {
  window.clearTimeout(listTimer);
  listTimer = window.setTimeout(() => void loadRuns().catch((e: unknown) => toast('error', errorText(e))), ms);
}

// ---------------------------------------------------------------- 선택한 의뢰

function renderBanner(): void {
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

/** 처음 쓰는 길드장을 위한 순서. 게시판에 의뢰가 하나도 없을 때만 환영 패널에 보인다 */
function renderSteps(): void {
  const el = document.querySelector<HTMLElement>('.welcome-steps');
  if (!el) return;
  el.hidden = !state.loaded || state.anyRun;
  if (el.hidden) return;
  const has = state.projects.length > 0;
  const step = (cls: string, title: string, text: string) => h('li', { class: cls }, h('b', null, title), h('span', null, text));
  replace(
    el,
    h('div', { class: 'steps-title' }, '처음이라면 이 순서로'),
    h(
      'ol',
      null,
      step(has ? 'done' : 'now', '거래처 등록', '일을 맡길 저장소 폴더를 고릅니다. 설치 명령과 검사는 저장소 파일을 보고 채워 둡니다.'),
      step(has ? 'now' : '', '새 의뢰 (Ctrl+N)', '원하는 것을 한두 문장으로 적어 게시판에 붙입니다.'),
      step('', '설계 결재', '전략가가 쓴 의뢰서와 완료 기준을 읽고 승인 도장을 찍습니다.'),
      step('', '최종 결재', '감정서와 변경을 보고 보상을 받으면(머지) 끝납니다.'),
    ),
  );
}

function renderHead(): void {
  const d = state.detail;
  if (!d) {
    replace(
      els.head,
      h(
        'div',
        { class: 'welcome' },
        h('h2', null, '어서 오세요, 길드장님'),
        h('p', null, '의뢰를 붙이면 길드원들이 처리합니다.'),
        h('div', { class: 'welcome-steps' }),
        h('h4', { class: 'crew-title' }, '길드원'),
        h('p', { class: 'hint board-hint' }, '의뢰마다 전략가·대장장이·감정사 한 명씩 파티를 꾸립니다. 새 의뢰에서 고르지 않으면 쉬는 길드원이 명단 앞 순서대로 맡습니다.'),
        h('div', { class: 'party-board', tabindex: -1, 'aria-label': '길드원 판', onblur: () => (boardHeld = false) }),
        h('h4', { class: 'crew-title' }, '구독 사용량'),
        h(
          'div',
          { class: 'welcome-usage' },
          AGENTS.map((a) => h('div', { class: 'usage-row', dataset: { agent: a } }, h('b', null, agentText(a)), usageSlot(a))),
        ),
        h('p', { class: 'hint' }, '결재가 필요할 때는 ', icon('bell'), ' 표시와 Windows 알림으로 알려 드립니다.'),
      ),
    );
    boardKey = '';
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
function gateInputInProgress(panel: HTMLElement): boolean {
  if (gateTypedKey !== '' && gateTypedKey === state.gateKey) return true;
  const a = document.activeElement;
  return panel.contains(a) && (a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && (a.type === 'text' || a.type === 'search')));
}

/** 머리를 새로 그린 뒤 같은 단추를 찾는 표시 (단추는 매번 새로 만든다) */
function headFocusKey(el: HTMLElement): string {
  return `${el.tagName}#${el.id}:${el.textContent ?? ''}`;
}

/** 첫 화면 길드원 판: 일하는 파티(의뢰마다 세 길드원)와 직무별 명단. 홀이 바뀔 때마다 부르지만 보이는 것이 같으면 다시 그리지 않는다 */
let boardKey = '';
/** 마지막 파티 카드가 사라져 renderBoard가 포커스를 판에 둠 (판을 떠나면 풀림) */
let boardHeld = false;

function renderBoard(): void {
  const el = els.head.querySelector<HTMLElement>('.party-board');
  if (!el) return;
  const rows = hall.parties();
  const busy = hall.busy();
  const key = JSON.stringify([
    rows.map((r) => [r.runId, r.goal, r.crew, r.scene.status, r.scene.roles, DUTIES.map((d) => r.scene.members[d].pose)]),
    [...busy].map(([m, b]) => [m, b.goal, b.queued]),
    state.projects.map((p) => p.name),
  ]);
  if (key === boardKey) return;
  boardKey = key;
  // 명단보다 많은 의뢰가 한 직무를 함께 쓰면 견습생이 맡는다 (명단에는 없다)
  const apprentices = rows.reduce((n, r) => n + DUTIES.filter((d) => rosterIndex(r.crew[d]) >= ROSTER).length, 0);
  // 다시 그려도 키보드로 머물던 파티 카드에 그대로 (길드원 몸짓이 바뀔 때마다 다시 그려서, 되돌리지 않으면 포커스가 사라진다).
  // 그 의뢰가 홀을 떠났으면 같은 자리의 카드로. 카드가 하나도 남지 않으면 판에 두었다가(Tab이 이어지게) 카드가 다시 생기면 첫 카드로
  const cards = () => [...el.querySelectorAll<HTMLElement>('.party-card')];
  const was = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('.party-card') : null;
  // 판 자신에 포커스가 있어도 renderBoard가 둔 것일 때만 카드로 옮긴다 (판의 빈 곳을 마우스로 눌러 생긴 포커스를 보이지 않게 카드로 옮겨
  // Space·Enter가 그 의뢰를 열지 않게)
  const waiting = boardHeld && document.activeElement === el;
  const at = was ? cards().indexOf(was) : -1;
  replace(
    el,
    rows.length ? h('h5', { class: 'board-sub' }, `일하는 파티 ${rows.length}`) : null,
    rows.map(partyCard),
    h('h5', { class: 'board-sub' }, '명단'),
    roster(busy),
    apprentices ? h('p', { class: 'hint' }, `견습생 ${apprentices}명도 일하고 있습니다 (명단의 길드원이 모두 바쁠 때 맡음).`) : null,
  );
  if (was || waiting) {
    const now = cards();
    const next = (was ? (now.find((c) => c.dataset.run === was.dataset.run) ?? now[Math.min(at, now.length - 1)]) : now[0]) ?? el;
    next.focus({ preventScroll: true });
    boardHeld = next === el;
  }
}

/** 파티 카드의 상태: 장면이 아는 상태와 PR 결과로 (게시판 카드와 같은 글과 색) */
function sceneBadge(sc: SceneState): HTMLElement {
  const look = runLook({ status: sc.status ?? 'queued', prUrl: sc.prUrl, prState: sc.prState, finishedAt: sc.finishedAt });
  return h('span', { class: `badge tone-${look.tone}`, title: look.hint ?? null }, look.text);
}

/** 일하는 파티 하나: 맡은 의뢰(상태, 목표)와 세 길드원(이름 아래는 일하는 에이전트). 누르면 그 의뢰를 고른다 */
function partyCard(row: PartyRow): HTMLElement {
  const project = state.projects.find((p) => p.id === row.projectId);
  const pick = () => void select(row.runId);
  return h(
    'div',
    {
      class: 'party-card busy',
      dataset: { run: row.runId },
      role: 'button',
      tabindex: 0,
      // 게시판 카드처럼 의뢰 글 전체는 툴팁에 넣지 않는다 (긴 의뢰는 툴팁이 화면을 덮음)
      title: `${project ? `${project.name} · ` : ''}누르면 이 의뢰를 봅니다`,
      onclick: pick,
      onkeydown: (e: KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        pick();
      },
      onmouseenter: () => hall.setHover(row.runId),
      onmouseleave: () => hall.setHover(null),
    },
    h('div', { class: 'party-head' }, sceneBadge(row.scene), h('span', { class: 'party-goal' }, shortGoal(row.goal))),
    h(
      'div',
      { class: 'party-members' },
      DUTIES.map((duty) => {
        const look = row.crew[duty];
        const skin = skinOf(look);
        const m = row.scene.members[duty];
        return h(
          'div',
          { class: `party-member pose-${m.pose}`, dataset: { duty, look }, style: `--agent-color:${skin.color}`, title: `${skin.name} (${AGENT_DUTY_TEXT[duty]}): ${skin.bio}\n${agentText(m.agent)}로 일함 · ${POSE_TEXT[m.pose]}` },
          h('div', { class: 'crew-avatar' }, boardSprite(look, m.pose).el),
          h('b', null, skin.name),
          h('span', { class: 'agent-mark' }, agentText(m.agent)),
        );
      }),
    ),
  );
}

/** 직무별 명단: 일하거나 순서를 기다리는 의뢰가 골라 둔 길드원은 흐리게 (마우스를 올리면 그 의뢰) */
function roster(busy: BusyMembers): HTMLElement {
  return h(
    'div',
    { class: 'guild-roster' },
    DUTIES.map((duty) =>
      h(
        'div',
        { class: 'roster-row', dataset: { duty } },
        h('span', { class: 'roster-duty' }, AGENT_DUTY_TEXT[duty]),
        Array.from({ length: ROSTER }, (_, n) => {
          const look = characterOf(duty, n);
          const skin = skinOf(look);
          const b = busy.get(look);
          const doing = b ? (b.queued ? `순서를 기다리는 의뢰에 골라 둠: ${shortGoal(b.goal)}` : `일하는 중: ${shortGoal(b.goal)}`) : '쉬는 중';
          return h(
            'div',
            { class: `roster-member${b ? ' busy' : ''}`, dataset: { look }, style: `--agent-color:${skin.color}`, title: `${skin.name} (${AGENT_DUTY_TEXT[duty]}): ${skin.bio}\n${doing}` },
            h('div', { class: 'roster-avatar' }, rosterSprite(look).el),
            h('span', null, skin.name),
          );
        }),
      ),
    ),
  );
}

/**
 * 길드원 그림: 맵과 같은 복셀 모델의 초상. 다시 그릴 때마다 새로 만들지 않고 같은 캔버스를 옮긴다.
 * 길드원 판과 길드원 카드는 함께 보이지 않지만 칸이 달라 따로 둔다
 */
const crewSprites = new Map<string, Portrait>();
function sprite(key: string, look: string, pose: Pose, scale?: number): Portrait {
  let sp = crewSprites.get(key);
  if (!sp) {
    sp = new Portrait(look, dutyOfLook(look), 'crew-sprite', scale);
    crewSprites.set(key, sp);
  }
  sp.set(pose);
  return sp;
}
const crewSprite = (look: string, pose: Pose) => sprite(`crew|${look}`, look, pose);
const boardSprite = (look: string, pose: Pose) => sprite(`board|${look}`, look, pose);
// 명단은 작게 (1배)
const rosterSprite = (look: string) => sprite(`roster|${look}`, look, 'idle', 1);

function renderProgress(): void {
  const d = state.detail;
  if (!d) {
    replace(els.progress);
    return;
  }
  const typical = state.typical.get(d.run.projectId)?.times ?? null;
  replace(els.progress, progressView({ detail: d, events: logEvents, scene: state.scene, waiting: state.waiting, typical, now: Date.now() }));
}

/** 진행 줄의 "보통 N분": 거래처마다 10분에 한 번만 다시 읽는다 (의뢰가 끝나면 바로 다시: staleTypical) */
function loadTypical(projectId: string): void {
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
function staleTypical(projectId: string | null): void {
  for (const [id, had] of state.typical) if (id !== projectId && (projectId === null || had.times.scope === 'all')) staleOne(id);
  for (const id of [...state.typicalLoading.keys()]) if (id !== projectId && !state.typical.has(id)) staleOne(id);
  if (projectId !== null) staleOne(projectId);
}

function staleOne(projectId: string): void {
  state.typicalRev.set(projectId, (state.typicalRev.get(projectId) ?? 0) + 1);
  const had = state.typical.get(projectId);
  if (had) had.at = 0;
  if (state.detail?.run.projectId === projectId) loadTypical(projectId);
}

/** 길드원 카드의 말이 사라질 때 다시 그린다 (일이 끝난 길드원의 말은 MESSAGE_KEEP_MS 뒤에 숨김) */
let crewMsgTimer: ReturnType<typeof setTimeout> | undefined;

function renderCrew(): void {
  const d = state.detail;
  const sc = state.scene;
  clearTimeout(crewMsgTimer);
  if (!d) {
    replace(els.crew);
    return;
  }
  const now = Date.now();
  const fading = DUTIES.flatMap((duty) => {
    const m = sc.members[duty];
    return m.message && !isWorking(m.pose) && messageShown(m, now) ? [m.message.ts + MESSAGE_KEEP_MS - now] : [];
  });
  if (fading.length) crewMsgTimer = setTimeout(renderCrew, Math.min(...fading) + 50);
  // 토큰: 입력(캐시 읽기 포함)과 출력의 합. 에이전트를 부를 때마다 앞 내용을 다시 보내므로 대부분이 캐시 읽기라 따로 적는다
  const usage = (duty: string) => {
    const list = d.attempts.filter((a) => a.role === duty);
    if (!list.length) return h('div', { class: 'hint' }, '아직 호출 없음');
    const sum = (f: (a: (typeof list)[number]) => number | null) => list.reduce((n, a) => n + (f(a) ?? 0), 0);
    const input = sum((a) => a.inputTokens);
    const cached = sum((a) => a.cachedInputTokens);
    const output = sum((a) => a.outputTokens);
    const cost = sum((a) => a.costUsd);
    return h(
      'div',
      { class: 'hint', title: `입력 ${input.toLocaleString()} (그중 캐시 읽기 ${cached.toLocaleString()}) · 출력 ${output.toLocaleString()}\n캐시 읽기는 앞에서 보낸 내용을 다시 읽은 것입니다 (API 요금으로는 새 입력보다 훨씬 쌈)` },
      `호출 ${list.length}회 · 토큰 ${tokenText(input + output)}${cached ? ` (캐시 ${tokenText(cached)})` : ''}${cost ? ` · $${cost.toFixed(2)}` : ''}`,
    );
  };
  // 이벤트마다 다시 그리므로 요소는 그대로 두고 바뀐 글·속성만 고친다 (일하는 동안 하는 일·말 위의 툴팁이 꺼지지 않게)
  morph(
    els.crew,
    h('h4', { class: 'crew-title' }, '길드원'),
    DUTIES.map((duty) => {
      // 이 의뢰를 맡은 파티의 그 직무 길드원 (길드장이 고르거나 쉬는 길드원이 맡음). 호출은 그 직무의 것, 구독 사용량은 일하는 에이전트의 것
      const a = sc.members[duty];
      const look = memberOf(duty, d.run.id);
      // 정해진 길드원이 없는 직무를 엘린·도른·미라(다른 의뢰에서 일하는 중일 수 있음)로 보이지 않게.
      // 순서를 기다리는 의뢰는 홀에 나올 때 쉬는 길드원이 맡는다. 끝난 의뢰는 그 직무의 호출이 없으면 아무도 맡지 않았다
      // (호출이 있으면 파티를 남기기 전의 의뢰라 첫 파티였다)
      const picked = pickedMember(duty, d.run.id);
      const finished = d.run.status === 'done' || d.run.status === 'cancelled' || d.run.status === 'failed';
      const undecided = !picked && d.run.status === 'queued';
      const nobody = !picked && finished && !d.attempts.some((x) => x.role === duty);
      const skin = undecided
        ? { ...skinOf(look), name: '자동', bio: '순서가 오면 쉬는 길드원 가운데 명단 앞 사람이 맡습니다' }
        : nobody
          ? { ...skinOf(look), name: '없음', bio: '이 직무의 일을 하기 전에 끝난 의뢰입니다' }
          : skinOf(look);
      // 소개는 그림과 이름에만: 카드 전체에 걸면 하는 일·말 위에서도 소개가 떠서 그 글을 툴팁으로 볼 수 없다
      const bio = `${skin.name} (${AGENT_DUTY_TEXT[duty]}): ${skin.bio}`;
      return h(
        'div',
        { class: `crew-card pose-${a.pose}${undecided || nobody ? ' undecided' : ''}`, dataset: { duty, look: undecided || nobody ? '' : look, agent: a.agent }, style: `--agent-color:${skin.color}` },
        h('div', { class: 'crew-avatar', title: bio }, crewSprite(look, a.pose).el),
        h(
          'div',
          { class: 'crew-info' },
          h(
            'div',
            { class: 'crew-name' },
            h('b', { title: bio }, skin.name),
            h('span', { class: 'hint' }, ` ${AGENT_DUTY_TEXT[duty]} · ${ROOM_LABEL[a.room]} `),
            h('span', { class: 'agent-mark', title: `${agentText(a.agent)}로 일합니다 (${a.agent})` }, agentText(a.agent)),
          ),
          // 하는 일은 한 줄로 잘리므로 툴팁에 전부
          h('div', { class: 'crew-pose', title: a.detail ? `${POSE_TEXT[a.pose]}: ${a.detail}` : null }, icon(POSE_ICON[a.pose]), ` ${POSE_TEXT[a.pose]}`, a.detail ? h('span', { class: 'mono' }, ` ${a.detail}`) : null),
          // 마지막 말: 일하는 동안은 계속, 일이 끝나면 잠깐 뒤에 숨긴다 (끝난 의뢰에 지난 말이 남지 않게)
          a.message && messageShown(a, now) ? h('div', { class: 'crew-msg', title: a.message.text }, `“${a.message.text}”`) : null,
          usage(duty),
          usageSlot(a.agent),
        ),
      );
    }),
  );
}

function renderTabs(): void {
  if (!state.detail) return;
  replace(
    els.tabs,
    TABS.map(([id, label]) => h('button', { class: `tab${state.tab === id ? ' active' : ''}`, dataset: { tab: id }, onclick: () => ((state.tab = id), renderTabs(), void renderTabBody()) }, label)),
  );
}

let logEvents: StoredEvent[] = [];

/** 의뢰가 접수할 때 거래처 설정과 다르게 고른 역할 (접수 이벤트의 roles. 없으면 거래처 설정대로 붙인 의뢰) */
function pickedRoles(events: readonly StoredEvent[]): RoleOverride {
  for (const se of events) if (se.event.type === 'run.status' && se.event.status === 'queued') return se.event.roles ?? {};
  return {};
}

/** 기록 한 줄. ctx: 이 이벤트를 지난 뒤의 직무 배정 (에이전트의 일을 그때 그 직무를 맡은 길드원 이름으로) */
function logLine(se: StoredEvent, ctx: DutyContext): HTMLElement | null {
  // 자리 글(단계·회차)은 고른 의뢰의 작업 기록으로 센다: 기록 탭과 실시간 줄은 모두 고른 의뢰의 것
  const x = describeStored(se, { ...namesFor(se.runId, ctx), place: se.runId === state.detail?.run.id ? placeOf : undefined });
  return x ? h('div', { class: `log-line ${x.level}` }, h('span', { class: 'mono ts' }, clock(x.ts)), h('span', null, x.text)) : null;
}

/** 고른 의뢰의 기록 전체: 처음부터 직무 배정을 따라가며 */
function logLines(): (HTMLElement | null)[] {
  let ctx: DutyContext = { roles: startRoles(state.detail?.run.config.roles ?? DEFAULT_ROLES, logEvents), active: null };
  return logEvents.map((se) => {
    ctx = nextDuties(ctx, se.event);
    return logLine(se, ctx);
  });
}

/**
 * 상세를 다시 읽은 뒤 기록 탭에서 글이 바뀐 줄만 바꾼다 (스크롤과 다른 줄은 그대로).
 * 실시간 줄의 자리 글은 그때 가진 상세로 센다: 단계가 합격해 엔진이 다음 단계 구현을 곧바로 시작하면
 * 상세가 아직 앞 단계라 "단계 1 · 2회차"로 나온다 (상세를 다시 읽으면 "단계 2")
 */
function refreshLogLines(): void {
  const box = els.tabBody.querySelector('.log');
  if (!box) return;
  const fresh = logLines().filter((x) => x !== null);
  const old = [...box.children];
  // 줄 수가 다르면 어느 줄이 어느 이벤트인지 모른다: 그대로 둔다
  if (fresh.length !== old.length) return;
  fresh.forEach((line, i) => {
    const was = old[i];
    if (was && was.textContent !== line.textContent) was.replaceWith(line);
  });
}

async function renderTabBody(): Promise<void> {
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

/** select()가 의뢰 기록을 불러오는 동안 온 그 의뢰의 이벤트. 불러온 기록 뒤에 이어 붙인다.
 * 전에는 그사이 온 이벤트가 앞 의뢰의 장면에 들어갔다가 버려져, 접수하자마자 연 의뢰의 기록에서 몇 줄이 빠졌다 */
let loading: { runId: string; early: StoredEvent[] } | null = null;

async function select(runId: string | null): Promise<void> {
  state.selected = runId;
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
    logEvents = [];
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
    logEvents = events;
    const r = d.run;
    state.scene = buildScene(initialScene({ runId, roles: startRoles(r.config.roles, events) }), events);
    let stale = false;
    for (const se of load?.early ?? []) {
      if (se.id <= state.scene.lastEventId) continue;
      state.scene = reduceScene(state.scene, se);
      logEvents.push(se);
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
const GATE_TAB: Record<string, TabId> = { design: 'spec', final: 'report', escalation: 'log' };
function applyGateTab(d: RunDetail): boolean {
  if (!d.gate) return false;
  const key = gateKey(d);
  if (key === state.autoTabKey) return false;
  state.autoTabKey = key;
  const tab = GATE_TAB[d.gate];
  if (!tab || tab === state.tab) return false;
  state.tab = tab;
  return true;
}

// ---------------------------------------------------------------- 결재 대기

function setWaiting(list: WaitingGate[]): void {
  state.waiting = list;
  document.title = windowTitle(list.length);
  renderInbox();
  renderNext();
  renderProgress();
  renderList();
  hall.render();
}

/** 게시판 카드의 "결재 기다린 시간" 칩. 자리를 비웠다 돌아왔을 때 오래 기다린 결재가 눈에 띄게 (10분부터) */
function waitAge(runId: string): HTMLElement | null {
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
// 진행 줄의 "N분째"는 분 단위라 20초마다 다시 그려도 늦어야 20초
setInterval(renderProgress, 20_000);

function renderInbox(): void {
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
function renderNext(): void {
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
async function goNext(): Promise<void> {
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

let detailTimer: number | undefined;
function scheduleDetail(ms = 250): void {
  window.clearTimeout(detailTimer);
  detailTimer = window.setTimeout(() => void refreshDetail(), ms);
}

async function refreshDetail(): Promise<void> {
  const runId = state.selected;
  if (!runId) return;
  try {
    const d = withLatestTryOut(await api.call('runs.get', { runId }));
    if (state.selected !== runId) return;
    state.detail = d;
    const switched = applyGateTab(d);
    const i = state.runs.findIndex((x) => x.run.id === runId);
    if (i >= 0) state.runs[i] = { run: d.run, gate: d.gate, driving: d.driving };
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

async function afterCreate(run: { id: string; goal: string }): Promise<void> {
  // 의뢰인이 정문으로 들어와 창구에 의뢰를 낸다 (본부 화면의 연출)
  view.visit(run.goal);
  await loadRuns();
  await select(run.id);
}

async function afterAddProject(p: Project): Promise<void> {
  await loadProjects();
  state.filter = p.id;
  localStorage.setItem('hq.filter', p.id);
  renderFilter();
  await loadRuns();
}

// ---------------------------------------------------------------- 백엔드 알림

const DETAIL_EVENTS = new Set(['run.status', 'gate.waiting', 'gate.decided', 'run.delegate', 'verify.result', 'stage.ended', 'pr.created', 'pr.state']);

function onEvent(se: StoredEvent): void {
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
  if (loading && se.runId === loading.runId) {
    loading.early.push(se);
    return;
  }
  if (se.runId !== state.selected || se.id <= state.scene.lastEventId) return;
  state.scene = reduceScene(state.scene, se);
  if (se.event.type === 'artifact.handoff') {
    const last = state.scene.handoffs.find((x) => x.eventId === se.id);
    if (last) hall.fly(last);
  }
  hall.render();
  logEvents.push(se);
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

/** 직접 써 보기: 의뢰마다 마지막으로 받은 상태 (상세를 불러오는 동안 온 알림이 사라지지 않게) */
const tryOutSeen = new Map<string, TryOutState>();

/** 불러온 상세와 알림으로 받은 상태 가운데 새 것 */
function withLatestTryOut(d: RunDetail): RunDetail {
  const seen = tryOutSeen.get(d.run.id);
  return seen && (!d.tryOut || seen.rev > d.tryOut.rev) ? { ...d, tryOut: seen } : d;
}

function onPush(p: Push): void {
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
  } else if (p.message === 'backend:ready') {
    // 새 백엔드는 지난 백엔드의 써 보기를 모른다
    tryOutSeen.clear();
    state.backendDown = false;
    els.down.classList.remove('show');
    void boot();
  } else if (p.message.startsWith('focus:')) {
    void select(p.message.slice('focus:'.length));
  } else {
    if (p.level === 'error' && p.message.includes('백엔드가')) {
      state.backendDown = true;
      replace(els.down, h('span', null, icon('warn'), ` ${p.message}`), h('button', { class: 'btn small', onclick: () => void api.restartBackend().then(() => toast('info', '백엔드를 다시 시작했습니다'), (e: unknown) => toast('error', errorText(e))) }, '다시 시작'));
      els.down.classList.add('show');
    }
    toast(p.level, p.message);
  }
}

// ---------------------------------------------------------------- 시작

let booted = false;
async function boot(): Promise<void> {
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
      await select(first?.run.id ?? null);
      checkSkill();
    } else if (state.selected) await select(state.selected);
  } catch (e) {
    toast('error', `백엔드에 연결하지 못했습니다: ${errorText(e)}`);
  }
}

layout();
api.onPush(onPush);
hall.render();
// Esc: 고른 의뢰를 풀고 첫 화면으로 (본부 화면에 모든 길드원이 또렷하게. 입력 중이거나 창이 열려 있으면 그쪽 몫)
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || !state.selected) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('dialog'))) return;
  if (document.querySelector('dialog[open]')) return;
  void select(null);
});
renderBanner();
renderHead();
void boot();
document.title = `Headquarters — 길드 본부`;
// 제목 표시줄: 창이 뒤로 가면 흐리게 (운영체제 창 틀처럼). macOS는 왼쪽 위 신호등 단추 자리를 비운다
const syncFocus = () => document.documentElement.classList.toggle('inactive', !document.hasFocus());
window.addEventListener('focus', syncFocus);
window.addEventListener('blur', syncFocus);
syncFocus();
if (/Mac/.test(navigator.platform)) document.documentElement.classList.add('mac');
