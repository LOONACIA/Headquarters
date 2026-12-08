// 화면 진입점: 뼈대를 그리고 백엔드 알림을 받기 시작한다. 상태를 들고 게시판·장면·상세를 갱신하는 일은 app/ 아래에 칸마다 있다.
// 화면은 엔진 상태만 그린다 (ui-concept 1절). 처음 열 때는 저장된 이벤트로 장면을 복원한다.
//   app/state.ts      상태와 고정된 칸 (다른 app/ 모듈을 가져오지 않음)
//   app/layout.ts     뼈대, 단축키          app/board.ts     의뢰 게시판
//   app/selection.ts  의뢰 고르기·상세 읽기  app/detail.ts    고른 의뢰의 상세(머리·결재·진행·탭)
//   app/welcome.ts    고른 의뢰가 없을 때    app/crew.ts      길드원 카드와 그림
//   app/waiting.ts    결재 대기               app/push.ts      백엔드 알림과 시작
//   app/scene-view.ts 본부 화면과 홀          app/log.ts       기록 줄
//   app/actions.ts    여러 칸에서 부르는 일   app/toast.ts     알림
import { api } from './api.js';
import { renderBanner, renderHead } from './app/detail.js';
import { layout } from './app/layout.js';
import { boot, onPush } from './app/push.js';
import { hall } from './app/scene-view.js';
import { select } from './app/selection.js';
import { state } from './app/state.js';
import './style.css';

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
