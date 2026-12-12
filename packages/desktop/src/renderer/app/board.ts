// 의뢰 게시판: 거래처 고르기, 카드 목록(진행 중·검수 중·끝난 의뢰), 찾기, 아래 단추 줄, 목록 읽기
import { goalHeadline, type RunSummary } from '@hq/service/protocol';
import { runLook } from '../../shared/labels.js';
import { runMatches, searchWords } from '../../shared/run-search.js';
import { api } from '../api.js';
import { openAgentsCheck, openGuildSettings } from '../dialogs.js';
import { errorText, h, replace } from '../dom.js';
import { drivingChip, statusBadge } from '../panels.js';
import { icon } from '../pixel/view.js';
import { rememberCrew } from '../skin.js';
import { hall } from './scene-view.js';
import { select } from './selection.js';
import { els, state } from './state.js';
import { toast } from './toast.js';
import { waitAge } from './waiting.js';
import { renderSteps } from './welcome.js';


export function renderFilter(): void {
  replace(els.filter, h('option', { value: '' }, '모든 거래처'), state.projects.map((p) => h('option', { value: p.id, selected: p.id === state.filter }, p.name)));
  if (state.filter && !state.projects.some((p) => p.id === state.filter)) state.filter = '';
  els.filter.value = state.filter;
  // 이름이 길면 칸에서 잘리므로 전체 이름과 저장소 경로를 풍선 도움말로
  const cur = state.projects.find((p) => p.id === state.filter);
  els.filter.title = cur ? `거래처: ${cur.name}\n${cur.repoPath}` : '거래처: 모두';
}

/** 카드·위 띠·파티 판에 보이는 의뢰 제목. 마크다운 제목 기호(# )는 뺀다: 장부·알림과 같은 제목 */
export function shortGoal(goal: string): string {
  return goalHeadline(goal, 70);
}

export function renderList(): void {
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
        // 키보드로도: Tab으로 오고 Enter·스페이스로 고르고 ↑↓로 옮긴다. Tab 순서에는 카드 하나만 둔다(rovingTab, 카드 수만큼 Tab을 누르지 않게)
        tabindex: -1,
        onfocus: rove,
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
  fold.ontoggle = () => {
    localStorage.setItem('hq.finishedFolded', fold.open ? '0' : '1');
    rovingTab();
  };
  // 목록을 다시 그려도 머물던 카드(또는 "끝난 의뢰" 제목)에 그대로 머문다
  const act = document.activeElement as HTMLElement | null;
  const focused = act?.closest<HTMLElement>('.run-card')?.dataset.run ?? (act?.matches('.run-finished > summary') ? FOLD_FOCUS : undefined);
  if (words.length) {
    // 찾는 중에는 접지 않고 맞는 카드를 모두 (진행 중 먼저)
    const n = open.length + review.length + finished.length;
    replace(els.list, h('p', { class: 'search-note' }, n ? `찾은 의뢰 ${n}건` : `"${state.query.trim()}"에 맞는 의뢰가 없습니다`), open.map(card), review.map(card), finished.map(card));
  } else replace(els.list, open.map(card), reviewBox, finished.length ? fold : null);
  rovingTab();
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
export function matchesSearch(words: readonly string[], s: RunSummary): boolean {
  // 상태 글씨는 보이는 그대로 (PR로 납품한 의뢰는 "의뢰 완료"가 아니라 그 결과로 찾힌다)
  return runMatches(words, [s.run.goal, s.run.id, s.run.branch, state.projects.find((p) => p.id === s.run.projectId)?.name, runLook(s.run).text]);
}

/** 접힌 "끝난 의뢰" 안의 카드인지. 접힌 details 속은 content-visibility로 숨어서 offsetParent로는 알 수 없고 포커스도 받지 못한다 */
export function folded(el: HTMLElement): boolean {
  return el.closest('details:not([open])') !== null;
}

/** 포커스가 '끝난 의뢰' 제목에 있었다는 표시 (의뢰 id와 겹치지 않는 값) */
export const FOLD_FOCUS = '#fold';

/** ↑↓나 마우스로 옮겨 간 카드 (그때 고른 의뢰가 그대로인 동안만 Tab 자리로 쓴다. 다른 의뢰를 고르면 고른 카드로) */
let roved: { run: string; selected: string | null } | null = null;

/**
 * 게시판 카드 가운데 Tab 순서에 둘 하나: 포커스가 있는 카드, ↑↓로 옮겨 간 카드, 고른 카드, 맨 위 카드 순 (접힌 칸 안은 빼고).
 * 목록을 다시 그릴 때와 "끝난 의뢰"를 펼치고 접을 때 (펼친 칸을 새로 만들면 toggle이 포커스를 되돌린 뒤에 늦게 온다)
 */
function rovingTab(): void {
  const all = [...els.list.querySelectorAll<HTMLElement>('.run-card')];
  const shown = all.filter((c) => !folded(c));
  const keep = roved && roved.selected === state.selected ? roved.run : null;
  const stop = shown.find((c) => c === document.activeElement) ?? shown.find((c) => c.dataset.run === keep) ?? shown.find((c) => c.dataset.run === state.selected) ?? shown[0];
  for (const c of all) c.tabIndex = c === stop ? 0 : -1;
}

/** ↑↓나 마우스로 옮겨 온 카드가 Tab 순서의 그 하나가 된다 (Shift+Tab으로 나갔다 돌아와도 그 카드로) */
function rove(e: FocusEvent): void {
  const el = e.currentTarget as HTMLElement;
  roved = { run: el.dataset.run ?? '', selected: state.selected };
  for (const c of els.list.querySelectorAll<HTMLElement>('.run-card')) c.tabIndex = c === el ? 0 : -1;
}

export function cardKey(e: KeyboardEvent): void {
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

export const FINISHED = new Set<string>(['done', 'cancelled', 'failed']);

export function renderFooter(info: { fakeAgents: boolean; version: string } | null): void {
  replace(
    els.footer,
    h('button', { class: 'btn small ghost', onclick: () => void openAgentsCheck(toast) }, icon('crew'), '에이전트 상태'),
    h('button', { class: 'btn small ghost', id: 'guild-settings', title: '길드 설정: 동시에 진행할 의뢰 수', onclick: () => void openGuildSettings(toast) }, icon('gear'), '길드 설정'),
    info?.fakeAgents ? h('span', { class: 'chip warn', title: 'HQ_FAKE_AGENTS=1: 진짜 에이전트를 부르지 않고 가짜 에이전트가 정해진 답을 냅니다' }, '가짜 에이전트 모드') : null,
  );
}

export async function loadProjects(): Promise<void> {
  state.projects = await api.call('projects.list', {});
  renderFilter();
}

export async function loadRuns(): Promise<void> {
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
export function scheduleList(ms = 300): void {
  window.clearTimeout(listTimer);
  listTimer = window.setTimeout(() => void loadRuns().catch((e: unknown) => toast('error', errorText(e))), ms);
}
