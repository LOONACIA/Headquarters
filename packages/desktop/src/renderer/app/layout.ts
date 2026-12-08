// 뼈대: 제목 띠, 게시판·본부 화면·상세 칸, 본부 화면 높이 손잡이, 단축키
// 제목 왼쪽의 문장은 작업 표시줄·시작 메뉴와 같은 앱 아이콘 그대로 (make-icon.mjs가 그림)
import appIcon from '../../../assets/icon.png';
import { openAddProject, openLedger, openNewRun } from '../dialogs.js';
import { $, h, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import { afterAddProject, afterCreate, editProject } from './actions.js';
import { loadRuns, renderFilter, renderList } from './board.js';
import { hall, view } from './scene-view.js';
import { select } from './selection.js';
import { els, state } from './state.js';
import { toast } from './toast.js';


export const HQ_HEIGHT_KEY = 'hq.viewHeight';
/** 본부 화면과 아래 탭 사이의 손잡이: 끌어서 본부 화면 높이를 바꾸고(기억함), 두 번 누르면 처음 크기로 */
export function hqSplitter(target: HTMLElement): HTMLElement {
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

export function layout(): void {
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
