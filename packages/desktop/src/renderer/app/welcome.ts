// 고른 의뢰가 없을 때 오른쪽 칸: 환영, 처음 쓰는 순서, 길드원 판(일하는 파티와 명단)
import { AGENTS } from '../../shared/agents.js';
import { characterOf, rosterIndex, ROSTER } from '../../shared/crowd.js';
import { AGENT_DUTY_TEXT, agentText, runLook } from '../../shared/labels.js';
import { DUTIES, type SceneState } from '../../shared/scene.js';
import { h, replace } from '../dom.js';
import type { BusyMembers, PartyRow } from '../hall.js';
import { icon } from '../pixel/view.js';
import { POSE_TEXT, skinOf } from '../skin.js';
import { usageSlot } from '../usage-view.js';
import { shortGoal } from './board.js';
import { boardSprite, rosterSprite } from './crew.js';
import { hall } from './scene-view.js';
import { select } from './selection.js';
import { els, state } from './state.js';


/** 처음 쓰는 길드장을 위한 순서. 게시판에 의뢰가 하나도 없을 때만 환영 패널에 보인다 */
export function renderSteps(): void {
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

/** 첫 화면 길드원 판: 일하는 파티(의뢰마다 세 길드원)와 직무별 명단. 홀이 바뀔 때마다 부르지만 보이는 것이 같으면 다시 그리지 않는다 */
let boardKey = '';

/** 고른 의뢰가 없을 때의 오른쪽 칸. 붙인 뒤 renderBoard·renderSteps로 채운다 (길드원 판은 새 칸이라 다시 그리게 boardKey를 비움) */
export function welcomePanel(): HTMLElement {
  boardKey = '';
  return h(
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
  );
}
/** 마지막 파티 카드가 사라져 renderBoard가 포커스를 판에 둠 (판을 떠나면 풀림) */
let boardHeld = false;

export function renderBoard(): void {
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
export function sceneBadge(sc: SceneState): HTMLElement {
  const look = runLook({ status: sc.status ?? 'queued', prUrl: sc.prUrl, prState: sc.prState, finishedAt: sc.finishedAt });
  return h('span', { class: `badge tone-${look.tone}`, title: look.hint ?? null }, look.text);
}

/** 일하는 파티 하나: 맡은 의뢰(상태, 목표)와 세 길드원(이름 아래는 일하는 에이전트). 누르면 그 의뢰를 고른다 */
export function partyCard(row: PartyRow): HTMLElement {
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
export function roster(busy: BusyMembers): HTMLElement {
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
