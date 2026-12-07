// 본부 홀: 진행 중인 모든 의뢰(모든 거래처)의 장면을 들고 길드원 무리를 그린다 (shared/crowd.ts).
// 의뢰가 홀에 나오면 길드장이 고르지 않은 직무를 쉬는 길드원으로 채워 의뢰 기록에 남기고(runs.setCrew, 의뢰 도중에 바뀌지 않게),
// 무엇을 또렷하게 그릴지 고른다: 마우스를 올린 의뢰 > 고른 의뢰 > 거래처 필터.
// 홀에 없는(끝난, 차례를 기다리는) 의뢰는 고르거나 올려도 흐리게 하지 않는다.
import type { RunStatus, StoredEvent } from '@hq/core';
import type { RunSummary } from '@hq/service/protocol';
import { assignCrews, layoutCrowd, type Crew, type CrewPick, type Focus } from '../shared/crowd.js';
import { buildScene, DUTIES, initialScene, reduceScene, startRoles, type Handoff, type SceneState } from '../shared/scene.js';
import { api } from './api.js';
import type { HqView } from './hq-view.js';
import { CREW, legacyCrew } from './skin.js';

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

interface Entry {
  projectId: string;
  createdAt: string;
  goal: string;
  /** 의뢰 기록에 남은 파티 (채우기 전에는 길드장이 고른 직무만) */
  crew: CrewPick;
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

/** 첫 화면 길드원 판의 파티 하나: 홀에 나온 의뢰와 그 파티 */
export interface PartyRow {
  runId: string;
  projectId: string;
  goal: string;
  scene: SceneState;
  crew: Crew;
}

/** 일하거나 의뢰를 기다리는 길드원: 그 의뢰. queued면 순서를 기다리는 의뢰가 골라 둔 길드원 */
export type BusyMembers = ReadonlyMap<string, { runId: string; goal: string; queued: boolean }>;

export class Hall {
  readonly #runs = new Map<string, Entry>();
  /** 순서를 기다리는 의뢰 (홀에 나오기 전). 길드장이 고른 길드원은 다른 의뢰가 채워 가지 않게 잡아 둔다 */
  #queued = new Map<string, { goal: string; crew: CrewPick }>();
  /** 홀에 나온 의뢰마다 파티 */
  #crews = new Map<string, Crew>();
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
    const [list] = await Promise.all([api.call('runs.list', { statuses: [...STAGE_STATUSES], limit: 100 }), this.#loadQueued()]);
    const ids = new Set(list.map((s) => s.run.id));
    for (const s of list) if (!this.#runs.has(s.run.id)) this.#add(s);
    for (const [id, e] of this.#runs) if (!ids.has(id) && !e.leaveTimer) this.#runs.delete(id);
    this.#refreshed = true;
    this.#assign();
    this.render();
  }

  /** 순서를 기다리는 의뢰를 다시 읽는다 (새 의뢰를 붙이거나 홀에 나올 때) */
  async #loadQueued(): Promise<void> {
    const list = await api.call('runs.list', { statuses: ['queued'], limit: 200 });
    this.#queued = new Map(list.map((s) => [s.run.id, { goal: s.run.goal, crew: s.run.crew }]));
  }

  #add(s: RunSummary): void {
    const r = s.run;
    // 파티는 가장 많이 아는 쪽으로: 게시판 요약(이벤트로 들어올 때는 순서를 기다릴 때 읽은 낡은 값일 수 있음)과
    // 순서를 기다리는 동안 잡아 둔 파티(백엔드에서 새로 읽었거나, 홀을 떠나 다시 기다리는 의뢰가 남긴 것)
    const held = this.#queued.get(r.id)?.crew ?? {};
    this.#queued.delete(r.id);
    const known = Object.keys(held).length > Object.keys(r.crew).length ? held : r.crew;
    const crew = Object.keys(known).length ? known : legacyCrew(r.id);
    const e: Entry = { projectId: r.projectId, createdAt: r.createdAt, goal: r.goal, crew, scene: null, early: [] };
    this.#runs.set(r.id, e);
    void api.call('runs.events', { runId: r.id }).then(
      (events) => {
        if (this.#runs.get(r.id) !== e) return;
        let scene = buildScene(initialScene({ runId: r.id, roles: startRoles(r.config.roles, events) }), events);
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
      if (status === 'queued' && !e)
        void this.#loadQueued().then(
          () => this.render(),
          () => {},
        );
      if (ON_STAGE.has(status) && !e) {
        if (summary) {
          this.#add({ ...summary, run: { ...summary.run, status } });
          this.#assign();
        } else void this.refresh().catch(() => {});
      } else if (e && status === 'done') {
        // 축하하고 나간다
        clearTimeout(e.leaveTimer);
        e.leaveTimer = setTimeout(() => this.#remove(se.runId), CELEBRATE_MS);
      } else if (e && status === 'queued') {
        // 홀을 떠나 다시 순서를 기다림 (길드장 호출의 "같은 단계 다시"가 준비부터 다시 할 때): 파티를 잡아 둔다.
        // 한 번 정한 파티는 의뢰가 끝날 때까지 그대로이고, 기다리는 동안 다른 의뢰가 그 길드원을 채워 가지 않게
        this.#queued.set(se.runId, { goal: e.goal, crew: e.crew });
        this.#remove(se.runId);
      } else if (e && !ON_STAGE.has(status)) this.#remove(se.runId);
      else if (!e && !ON_STAGE.has(status) && status !== 'queued' && this.#queued.delete(se.runId)) this.render();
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

  /** 파티를 정하고, 새로 채운 직무는 의뢰 기록에 남긴다 */
  #assign(): void {
    const reserved = new Set([...this.#queued.values()].flatMap((q) => Object.values(q.crew)));
    this.#crews = assignCrews(
      [...this.#runs].map(([runId, e]) => ({ runId, createdAt: e.createdAt, crew: e.crew })),
      reserved,
    );
    for (const [runId, crew] of this.#crews) {
      CREW.set(runId, crew);
      const e = this.#runs.get(runId);
      if (!e || DUTIES.every((d) => e.crew[d] === crew[d])) continue;
      e.crew = crew;
      void api.call('runs.setCrew', { runId, crew }).catch(() => {}); // 못 남기면 다음에 홀을 다시 읽을 때 같은 규칙으로 다시 채운다
    }
  }

  /** 홀에 나온 의뢰의 파티 (접수 순서, 장면을 아직 읽지 않은 의뢰는 빠짐) */
  parties(): PartyRow[] {
    return [...this.#runs]
      .flatMap(([runId, e]) => {
        const crew = this.#crews.get(runId);
        return e.scene && crew ? [{ runId, projectId: e.projectId, goal: e.goal, scene: e.scene, crew, createdAt: e.createdAt }] : [];
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.runId.localeCompare(b.runId))
      .map(({ createdAt: _, ...row }) => row);
  }

  /** 지금 고를 수 없는 길드원: 홀에 나온 의뢰의 파티와 순서를 기다리는 의뢰가 골라 둔 길드원 */
  busy(): BusyMembers {
    const out = new Map<string, { runId: string; goal: string; queued: boolean }>();
    for (const [runId, crew] of this.#crews) {
      const e = this.#runs.get(runId);
      if (e) for (const m of Object.values(crew)) out.set(m, { runId, goal: e.goal, queued: false });
    }
    for (const [runId, q] of this.#queued) for (const m of Object.values(q.crew)) if (!out.has(m)) out.set(m, { runId, goal: q.goal, queued: true });
    return out;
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
    const crowd = layoutCrowd(runs, this.#crews, focus);
    // 소품: 마우스를 올린 의뢰, 없으면 고른 의뢰
    const props = hover ? this.#runs.get(hover)!.scene : c.selectedScene;
    this.#view.show(crowd, props, c.waiting, this.#settled);
    if (this.#refreshed && runs.length === this.#runs.size) this.#settled = true;
    this.#onChange();
  }
}
