// 본부 홀: 진행 중인 모든 의뢰(모든 거래처)의 장면을 들고 길드원 무리를 그린다 (shared/crowd.ts).
// 의뢰마다 파티를 정해 기억하고(localStorage, 끝난 의뢰도 기록에서 이름을 맞추게), 무엇을 또렷하게 그릴지 고른다:
// 마우스를 올린 의뢰 > 고른 의뢰 > 거래처 필터. 홀에 없는(끝난, 차례를 기다리는) 의뢰는 고르거나 올려도 흐리게 하지 않는다.
import type { RunStatus, StoredEvent } from '@hq/core';
import type { RunSummary } from '@hq/service/protocol';
import { assignParties, layoutCrowd, type Focus } from '../shared/crowd.js';
import { buildScene, initialScene, reduceScene, type Handoff, type SceneState } from '../shared/scene.js';
import { api } from './api.js';
import type { HqView } from './hq-view.js';
import { PARTY } from './skin.js';

/** 홀에 나와 있는 의뢰의 상태. 접수만 하고 차례를 기다리는 의뢰와 끝난 의뢰는 빠진다 (끝나면 잠깐 주점에서 축하한다) */
export const STAGE_STATUSES: readonly RunStatus[] = [
  'designing',
  'awaiting_design_approval',
  'implementing',
  'checking',
  'verifying',
  'awaiting_final_approval',
  'completing',
  'escalated',
  'paused_usage_limit',
];
const ON_STAGE = new Set<RunStatus>(STAGE_STATUSES);
/** 끝난 의뢰의 파티가 주점에서 축하하는 시간 */
const CELEBRATE_MS = 60_000;
/** 게시판 카드나 길드원에 마우스를 올리고 이만큼 머물러야 그 의뢰를 또렷하게 (훑을 때 깜빡이지 않게) */
const HOVER_MS = 140;
const PARTY_KEY = 'hq.parties';
const KEEP_PARTIES = 300;

interface Entry {
  projectId: string;
  createdAt: string;
  goal: string;
  /** 기록을 불러오는 동안은 null (그동안 온 이벤트는 early에) */
  scene: SceneState | null;
  early: StoredEvent[];
  leaveTimer?: ReturnType<typeof setTimeout>;
}

export interface HallContext {
  selected: string | null;
  /** 게시판 거래처 필터 (없으면 '') */
  filter: string;
  /** 고른 의뢰의 장면 (상세를 불러온 뒤) */
  selectedScene: SceneState | null;
  /** 결재를 기다리는 의뢰 수 (모든 거래처) */
  waiting: number;
}

/** 첫 화면 길드원 판의 한 줄: 파티와 그 파티가 맡은 의뢰 (없으면 쉬는 중) */
export interface PartyRow {
  party: number;
  run: { runId: string; projectId: string; goal: string; scene: SceneState } | null;
}

// 지난번에 정한 파티 (앱을 다시 열어도 의뢰 도중에 길드원이 바뀌지 않게)
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(PARTY_KEY) ?? '{}') as Record<string, number>)) if (Number.isInteger(v) && v >= 0) PARTY.set(k, v);
} catch {
  // 망가진 기록은 버린다
}

export class Hall {
  readonly #runs = new Map<string, Entry>();
  readonly #view: HqView;
  readonly #ctx: () => HallContext;
  #hover: string | null = null;
  #hoverTimer: ReturnType<typeof setTimeout> | undefined;
  #drawTimer: ReturnType<typeof setTimeout> | undefined;
  /** 처음 읽은 의뢰들의 장면을 모두 놓았는지. 그 전에는 걷지 않고 바로 세운다 (앱을 열 때 모두 정문으로 들어오지 않게) */
  #settled = false;
  #refreshed = false;
  readonly #onChange: () => void;

  /** onChange: 홀을 다시 그릴 때마다 (첫 화면의 길드원 판) */
  constructor(view: HqView, ctx: () => HallContext, onChange: () => void = () => {}) {
    this.#view = view;
    this.#ctx = ctx;
    this.#onChange = onChange;
  }

  /** 홀에 나와 있는 의뢰를 백엔드에서 다시 읽는다 */
  async refresh(): Promise<void> {
    const list = await api.call('runs.list', { statuses: [...STAGE_STATUSES], limit: 100 });
    const ids = new Set(list.map((s) => s.run.id));
    for (const s of list) if (!this.#runs.has(s.run.id)) this.#add(s);
    for (const [id, e] of this.#runs) if (!ids.has(id) && !e.leaveTimer) this.#runs.delete(id);
    this.#refreshed = true;
    this.#assign();
    this.render();
  }

  #add(s: RunSummary): void {
    const r = s.run;
    const e: Entry = { projectId: r.projectId, createdAt: r.createdAt, goal: r.goal, scene: null, early: [] };
    this.#runs.set(r.id, e);
    void api.call('runs.events', { runId: r.id }).then(
      (events) => {
        if (this.#runs.get(r.id) !== e) return;
        let scene = buildScene(initialScene({ runId: r.id, roles: r.config.roles }), events);
        for (const se of e.early) if (se.id > scene.lastEventId) scene = reduceScene(scene, se);
        e.scene = scene;
        e.early = [];
        this.render();
      },
      () => this.#runs.delete(r.id),
    );
  }

  /** 백엔드 이벤트 (모든 의뢰). summary: 게시판이 아는 그 의뢰 (거래처 필터 때문에 없을 수 있다) */
  event(se: StoredEvent, summary: RunSummary | undefined): void {
    const e = this.#runs.get(se.runId);
    if (e) {
      if (e.scene) {
        if (se.id > e.scene.lastEventId) e.scene = reduceScene(e.scene, se);
      } else e.early.push(se);
    }
    if (se.event.type === 'run.status') {
      const status = se.event.status;
      if (ON_STAGE.has(status) && !e) {
        if (summary) {
          this.#add({ ...summary, run: { ...summary.run, status } });
          this.#assign();
        } else void this.refresh().catch(() => {});
      } else if (e && status === 'done') {
        // 축하하고 나간다
        clearTimeout(e.leaveTimer);
        e.leaveTimer = setTimeout(() => this.#remove(se.runId), CELEBRATE_MS);
      } else if (e && !ON_STAGE.has(status)) this.#remove(se.runId);
    }
    if (e || se.event.type === 'run.status') this.render();
  }

  #remove(runId: string): void {
    const e = this.#runs.get(runId);
    if (!e) return;
    clearTimeout(e.leaveTimer);
    this.#runs.delete(runId);
    this.#assign();
    this.render();
  }

  /** 파티를 정하고 기억한다 */
  #assign(): void {
    const next = assignParties(
      PARTY,
      [...this.#runs].map(([runId, e]) => ({ runId, createdAt: e.createdAt })),
    );
    for (const [id, p] of next) {
      PARTY.delete(id);
      PARTY.set(id, p);
    }
    while (PARTY.size > KEEP_PARTIES) PARTY.delete(PARTY.keys().next().value!);
    localStorage.setItem(PARTY_KEY, JSON.stringify(Object.fromEntries(PARTY)));
  }

  /**
   * 파티마다 맡은 의뢰 (그림이 있는 파티는 모두, 쉬는 파티 포함). others: 그림이 있는 파티보다 많아 견습생이 맡은 의뢰 수.
   * 장면을 아직 읽지 않은 의뢰는 빠진다
   */
  parties(slots: number): { rows: PartyRow[]; others: number } {
    const rows: PartyRow[] = Array.from({ length: slots }, (_, party) => ({ party, run: null }));
    let others = 0;
    for (const [runId, e] of this.#runs) {
      if (!e.scene) continue;
      const party = PARTY.get(runId) ?? 0;
      if (party < slots) rows[party]!.run = { runId, projectId: e.projectId, goal: e.goal, scene: e.scene };
      else others++;
    }
    return { rows, others };
  }

  /** 홀에 나와 있는 의뢰인지 */
  has(runId: string): boolean {
    return this.#runs.has(runId);
  }

  /** 게시판 카드나 길드원에 마우스를 올리거나 뗄 때 */
  setHover(runId: string | null): void {
    clearTimeout(this.#hoverTimer);
    this.#hoverTimer = setTimeout(() => {
      const next = runId && this.#runs.has(runId) ? runId : null;
      if (next === this.#hover) return;
      this.#hover = next;
      this.render();
    }, HOVER_MS);
  }

  /** 고른 의뢰의 산출물 아이템 (마우스를 올린 다른 의뢰가 또렷할 때도 고른 의뢰의 것을 날린다) */
  fly(h: Handoff): void {
    this.#view.fly(h);
  }

  /** 다시 그린다 (이벤트가 몰려도 한 번에) */
  render(): void {
    if (this.#drawTimer !== undefined) return;
    this.#drawTimer = setTimeout(() => {
      this.#drawTimer = undefined;
      this.#draw();
    }, 30);
  }

  #draw(): void {
    const c = this.#ctx();
    const on = (id: string | null) => (id && this.#runs.get(id)?.scene ? id : null);
    const hover = on(this.#hover);
    const run = hover ?? on(c.selected);
    const focus: Focus = run ? { runId: run } : c.filter ? { projectId: c.filter } : null;
    const runs = [...this.#runs].flatMap(([runId, e]) => (e.scene ? [{ runId, projectId: e.projectId, createdAt: e.createdAt, scene: e.scene }] : []));
    const crowd = layoutCrowd(runs, PARTY, focus);
    // 소품: 마우스를 올린 의뢰, 없으면 고른 의뢰
    const props = hover ? this.#runs.get(hover)!.scene : c.selectedScene;
    this.#view.show(crowd, props, c.waiting, this.#settled);
    if (this.#refreshed && runs.length === this.#runs.size) this.#settled = true;
    this.#onChange();
  }
}
