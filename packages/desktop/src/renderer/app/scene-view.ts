// 본부 화면(HqView)과 홀(Hall): 모든 거래처의 진행 중인 의뢰를 한 홀에 그린다
import { Hall } from '../hall.js';
import { HqView } from '../hq-view.js';
import { crewOnHallChange } from './crew.js';
import { placeOf } from './log.js';
import { select } from './selection.js';
import { els, state } from './state.js';
import { renderBoard } from './welcome.js';

/** 오른쪽 패널의 한 칸으로 스크롤하고 깜빡인다 */
export function flashInto(el: HTMLElement | null | undefined): void {
  el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  el?.classList.remove('flash');
  void el?.offsetWidth;
  el?.classList.add('flash');
}

export const view = new HqView(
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
export const hall = new Hall(
  view,
  () => ({
    selected: state.selected,
    filter: state.filter,
    selectedScene: state.detail ? state.scene : null,
    waiting: state.waiting.length,
  }),
  () => {
    renderBoard();
    crewOnHallChange();
  },
);
