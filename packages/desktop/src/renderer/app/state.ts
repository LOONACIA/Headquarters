// 화면 상태와 고정된 칸들. 다른 app/ 모듈이 함께 읽고 고친다.
// 이 모듈은 다른 app/ 모듈을 가져오지 않는다 (서로 가져오는 모듈들보다 먼저 준비되게).
import type { GateKind, Project, RunStatus, StoredEvent } from '@hq/core';
import type { RunDetail, RunSummary, TypicalTimes, WaitingGate } from '@hq/service/protocol';
import { initialScene, type SceneState } from '../../shared/scene.js';
import { h } from '../dom.js';
import type { TabId } from '../panels.js';

export const GATE_OF: Partial<Record<RunStatus, GateKind>> = { awaiting_design_approval: 'design', awaiting_final_approval: 'final', escalated: 'escalation' };

export const state = {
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
  /** 고른 의뢰의 기록 (기록 탭, 진행 줄, 다시 붙이기의 역할) */
  logEvents: [] as StoredEvent[],
};

export const els = {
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
