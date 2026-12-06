// 길드 본부 단면도: 장면 모델(SceneState)을 3층 건물 도트 그림으로 그린다 (ui-concept 4~6절).
// 배경은 한 장의 도트 그림(pixel/building)이고, 길드원·소품은 그 위에 얹는 도트 캔버스다.
// 길드원 위치가 바뀌면 걸어서 옮기고(CSS 전환 + 걷기 프레임), 산출물 전달은 아이템이 방 사이를 날아간다.
import type { StoredEvent } from '@hq/core';
import { AGENT_DUTY_TEXT, ARTIFACT_TEXT, GATE_TEXT, clock, josa } from '../shared/labels.js';
import { ROOM_LABEL, type AgentScene, type Handoff, type RoomId, type SceneState } from '../shared/scene.js';
import { h, replace } from './dom.js';
import { ANCHORS, drawBuilding, FLOOR_H, ROOM_ART } from './pixel/building.js';
import type { Pix } from './pixel/engine.js';
import { bellFrames, chestPix, flagFrames, flameFrames, forgeFrames, lampPix } from './pixel/props.js';
import { FOOT_Y, FRAME } from './pixel/sprites.js';
import { ART, CharacterSprite, clip, icon, pixCanvas, Sprite } from './pixel/view.js';
import { agentName, ITEM_ICON, POSE_ICON, POSE_TEXT, skinOf } from './skin.js';

export const STAGE_W = 1000;
export const STAGE_H = 640;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 방 위치 (무대 px) = 도트 위치 × 2 */
const ROOMS = Object.fromEntries(Object.entries(ROOM_ART).map(([id, r]) => [id, { x: r.x * ART, y: r.y * ART, w: r.w * ART, h: r.h * ART }])) as Record<RoomId, Rect>;

/** 방 안에서 길드원이 서는 자리 (방 너비 비율). 여관은 침대 자리 */
const SLOTS: Record<RoomId, number[]> = {
  office: [0.5, 0.64, 0.78, 0.92],
  inn: [...ANCHORS.beds.map((x) => x / ROOM_ART.inn.w), 0.88],
  strategy: [0.62, 0.84, 0.4],
  workshop: [0.64, 0.86, 0.42],
  appraisal: [0.6, 0.84, 0.38],
  reception: [0.66, 0.86, 0.46],
  testing: [0.68, 0.88, 0.48],
  vault: [0.36, 0.6, 0.84],
};

const AGENT_W = FRAME * ART;
const BUBBLE_MS = 25_000;
const WALK_MS = 1400;

interface AgentEl {
  root: HTMLElement;
  char: CharacterSprite;
  icon: HTMLElement;
  bubble: HTMLElement;
  name: HTMLElement;
  detail: HTMLElement;
  room: RoomId | null;
  pose: AgentScene['pose'];
  walking: boolean;
  walkTimer: number | undefined;
  bubbleTs: number;
  bubbleTimer: number | undefined;
}

/** 방 안 도트 좌표에 놓는 절대 위치 스타일 */
function at(x: number, y: number): string {
  return `left:${x * ART}px;top:${y * ART}px`;
}

/** 프레임을 도는 작은 그림 */
function anim(key: string, cls: string, w: number, h: number, make: () => { frames: Pix[]; ms: number[] }): Sprite {
  const sp = new Sprite(w, h, cls);
  sp.play(key, () => clip(key, make));
  return sp;
}

function chest(i: number, open: boolean): HTMLElement {
  const el = pixCanvas(chestPix(open), 'chest');
  el.style.left = `${16 + (i % 3) * 44}px`;
  el.style.bottom = `${16 + Math.floor(i / 3) * 26}px`;
  return el;
}

export class HqView {
  readonly el: HTMLElement;
  readonly #stage: HTMLElement;
  readonly #rooms = new Map<RoomId, HTMLElement>();
  readonly #agents = new Map<string, AgentEl>();
  readonly #dyn: Record<string, HTMLElement> = {};
  #gm: CharacterSprite | null = null;
  #bell: Sprite | null = null;
  #lamp: Sprite | null = null;
  #scene: SceneState | null = null;
  #onAgentClick: (agent: string) => void;

  constructor(onAgentClick: (agent: string) => void = () => {}) {
    this.#onAgentClick = onAgentClick;
    this.#stage = h('div', { class: 'hq-stage', style: `width:${STAGE_W}px;height:${STAGE_H}px` });
    this.el = h('div', { class: 'hq-view' }, this.#stage);
    this.#build();
    new ResizeObserver(() => this.#fit()).observe(this.el);
  }

  #fit(): void {
    const { clientWidth: w, clientHeight: hh } = this.el;
    if (!w || !hh) return;
    const k = Math.min(w / STAGE_W, hh / STAGE_H);
    this.#stage.style.transform = `translate(${Math.round((w - STAGE_W * k) / 2)}px, ${Math.round((hh - STAGE_H * k) / 2)}px) scale(${k})`;
  }

  #build(): void {
    const art = drawBuilding();
    // 배경 한 장, 그리고 사람 앞에 오는 가구(길드장 책상)
    this.#stage.append(pixCanvas(art.back, 'hq-back'), pixCanvas(art.front, 'hq-front'), h('div', { class: 'roof' }, h('span', null, 'Headquarters 길드 본부')));
    for (const [id, r] of Object.entries(ROOMS) as [RoomId, Rect][]) {
      const room = h('div', { class: `room room-${id}`, style: `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`, dataset: { room: id } }, h('div', { class: 'room-label' }, ROOM_LABEL[id]));
      this.#rooms.set(id, room);
      this.#stage.append(room);
    }
    const room = (id: RoomId) => this.#rooms.get(id) as HTMLElement;

    // 집무실: 길드장, 결재 종, 촛불
    this.#gm = new CharacterSprite('guild-master', [], 'gm-body');
    this.#dyn.gm = h('div', { class: 'gm', title: '길드장 (당신)', style: at(ANCHORS.gm.x - FRAME / 2, ANCHORS.gm.feet - FOOT_Y) }, this.#gm.el);
    this.#dyn.gmName = h('div', { class: 'gm-name', style: at(ANCHORS.desk.x + ANCHORS.desk.w / 2 - 14, ANCHORS.desk.y + 14) }, '길드장');
    const still = bellFrames().still;
    this.#bell = new Sprite(still.w, still.h, 'bell-art');
    this.#dyn.bell = h('div', { class: 'bell', title: '결재 종', style: at(ANCHORS.bell.x - 8, ANCHORS.desk.y - still.h) }, this.#bell.el);
    this.#dyn.officeSign = h('div', { class: 'office-sign' });
    room('office').append(this.#dyn.gm, this.#dyn.gmName, this.#dyn.bell, this.#dyn.officeSign, this.#flame(ANCHORS.officeCandle));

    this.#dyn.innSign = h('div', { class: 'inn-sign' });
    room('inn').append(this.#dyn.innSign);

    room('strategy').append(this.#flame(ANCHORS.strategyCandle));

    const fire = anim('forge', 'forge-fire', 22, 14, () => ({ frames: forgeFrames(), ms: [140, 140, 140] }));
    fire.el.setAttribute('style', at(ANCHORS.forge.x, ANCHORS.forge.y + 7));
    this.#dyn.warn = h('div', { class: 'warn-sign' });
    room('workshop').append(fire.el, this.#dyn.warn);

    this.#dyn.stamp = h('div', { class: 'stamp' });
    room('appraisal').append(this.#dyn.stamp);

    this.#dyn.flags = h('div', { class: 'flags' });
    this.#lamp = new Sprite(12, 16, 'lamp-art');
    this.#dyn.lamp = h('div', { class: 'lamp', title: '개발 서버' }, this.#lamp.el);
    this.#dyn.e2e = h('div', { class: 'e2e-pins' });
    const bubbles = (
      [
        [18, 44],
        [32, 48],
        [47, 44],
      ] as const
    ).map(([x, y], i) => h('div', { class: `bubble b${i}`, style: at(x - 1, y - 3) }));
    room('testing').append(this.#dyn.flags, this.#dyn.lamp, this.#dyn.e2e, ...bubbles);

    this.#dyn.chests = h('div', { class: 'chests' });
    this.#dyn.pr = h('div', { class: 'pr-badge' }, icon('report'), h('span', null, '납품 요청서(PR)'));
    this.#dyn.done = h('div', { class: 'done-banner' }, icon('celebrating'), h('span', null, '의뢰 완료'), icon('celebrating'));
    room('vault').append(this.#dyn.chests, this.#dyn.pr, this.#dyn.done);

    this.#dyn.note = h('div', { class: 'quest-note' });
    room('reception').append(this.#dyn.note);
    this.#fit();
  }

  #flame(a: { x: number; y: number }): HTMLElement {
    const sp = anim('flame', 'flame', 5, 7, () => ({ frames: flameFrames(), ms: [180, 160, 200] }));
    sp.el.setAttribute('style', at(a.x - 2, a.y - 6));
    return sp.el;
  }

  /** 다른 실행을 고르거나 처음 열 때: 움직임 없이 그대로 놓는다 */
  reset(scene: SceneState, goal: string | null): void {
    for (const a of this.#agents.values()) a.root.remove();
    this.#agents.clear();
    for (const el of this.#stage.querySelectorAll('.item')) el.remove();
    this.#scene = scene;
    this.#dyn.note && replace(this.#dyn.note, goal ? [h('b', null, '의뢰'), h('span', null, goal)] : [h('b', null, '의뢰 게시판'), h('span', null, '왼쪽에서 의뢰를 고르거나 새 의뢰를 붙이세요')]);
    this.#render(scene, false);
  }

  update(scene: SceneState, ev?: StoredEvent): void {
    this.#scene = scene;
    this.#render(scene, true);
    if (ev?.event.type === 'artifact.handoff') {
      const last = scene.handoffs.find((x) => x.eventId === ev.id);
      if (last) this.#fly(last);
    }
  }

  #slotPos(room: RoomId, index: number): { x: number; y: number } {
    const r = ROOMS[room];
    const slots = SLOTS[room];
    const frac = slots[index % slots.length] ?? 0.5;
    const extra = Math.floor(index / slots.length) * 18;
    const floorTop = r.y + r.h - FLOOR_H * ART;
    // 도트 격자에 맞춘다 (화소 하나 = 2px)
    const snap = (v: number) => Math.round(v / ART) * ART;
    return { x: snap(r.x + r.w * frac - AGENT_W / 2 + extra), y: snap(floorTop + 4 * ART - FOOT_Y * ART) };
  }

  #render(scene: SceneState, animate: boolean): void {
    const byRoom = new Map<RoomId, AgentScene[]>();
    for (const a of Object.values(scene.agents)) {
      // 직무가 없는 길드원(한 에이전트가 두 직무를 맡아 남는 쪽)은 접수대에서 쉰다
      const list = byRoom.get(a.room) ?? [];
      list.push(a);
      byRoom.set(a.room, list);
    }
    for (const [room, list] of byRoom) {
      list.sort((x, y) => x.id.localeCompare(y.id));
      list.forEach((a, i) => this.#placeAgent(a, this.#slotPos(room, i), animate));
    }
    for (const [id, el] of this.#agents) if (!scene.agents[id]) (el.root.remove(), this.#agents.delete(id));
    // 길드원이 일하는 방, 그리고 길드원 없이 앱이 검사를 돌리는 동안의 시험장
    this.#rooms.forEach((el, id) => el.classList.toggle('active', Object.values(scene.agents).some((a) => a.room === id && a.pose !== 'idle') || (id === 'testing' && scene.status === 'checking')));
    this.#rooms.get('testing')?.classList.toggle('running', scene.status === 'checking');
    this.#renderProps(scene);
  }

  #placeAgent(a: AgentScene, pos: { x: number; y: number }, animate: boolean): void {
    let el = this.#agents.get(a.id);
    if (!el) {
      const iconBox = h('div', { class: 'agent-icon' });
      const bubble = h('div', { class: 'agent-bubble' });
      const name = h('div', { class: 'agent-name' });
      const detail = h('div', { class: 'agent-detail' });
      const char = new CharacterSprite(a.id, a.duties, 'agent-body');
      const root = h('div', { class: 'agent', dataset: { agent: a.id }, style: `left:${pos.x}px;top:${pos.y}px`, onclick: () => this.#onAgentClick(a.id) }, bubble, iconBox, char.el, name, detail);
      root.style.setProperty('--agent-color', skinOf(a.id).color);
      el = { root, char, icon: iconBox, bubble, name, detail, room: a.room, pose: a.pose, walking: false, walkTimer: undefined, bubbleTs: 0, bubbleTimer: undefined };
      replace(iconBox, icon(POSE_ICON[a.pose]));
      this.#agents.set(a.id, el);
      this.#stage.append(root);
      animate = false;
    }
    const cur = el;
    const moved = cur.room !== a.room;
    cur.room = a.room;
    cur.root.dataset.room = a.room;
    if (moved && animate) {
      cur.walking = true;
      window.clearTimeout(cur.walkTimer);
      cur.walkTimer = window.setTimeout(() => {
        cur.walking = false;
        cur.root.classList.remove('walking');
        cur.char.set(cur.pose);
      }, WALK_MS);
    }
    cur.root.style.transition = animate ? '' : 'none';
    cur.root.style.left = `${pos.x}px`;
    cur.root.style.top = `${pos.y}px`;
    if (!animate) requestAnimationFrame(() => (cur.root.style.transition = ''));
    cur.root.className = `agent pose-${a.pose}${cur.walking ? ' walking' : ''}`;
    if (cur.pose !== a.pose) replace(cur.icon, icon(POSE_ICON[a.pose]));
    cur.pose = a.pose;
    cur.char.set(cur.walking ? 'walk' : a.pose);
    const duty = a.duties.map((d) => AGENT_DUTY_TEXT[d] ?? d).join('·');
    // 직무는 따로 감싼다: 여관·보물고처럼 모여 있을 때는 이름만 보여 겹치지 않게 한다
    cur.name.replaceChildren(agentName(a.id), ...(duty ? [h('span', { class: 'duty' }, ` · ${duty}`)] : []));
    cur.detail.textContent = a.detail ?? '';
    cur.root.title = `${agentName(a.id)} (${a.id})\n${skinOf(a.id).bio}\n${POSE_TEXT[a.pose]}${a.detail ? `: ${a.detail}` : ''}${a.message ? `\n“${a.message.text}”` : ''}`;
    // 말풍선: 일하는 중인 길드원의 최근 메시지만 (쉬거나 축하할 때는 숨김. 보물고에서 겹치지 않게)
    const quiet = a.pose === 'idle' || a.pose === 'resting' || a.pose === 'celebrating';
    if (a.message && a.message.ts !== cur.bubbleTs && !quiet) {
      cur.bubbleTs = a.message.ts;
      const age = Date.now() - a.message.ts;
      if (age < BUBBLE_MS) {
        cur.bubble.textContent = a.message.text.length > 90 ? `${a.message.text.slice(0, 88)}…` : a.message.text;
        cur.bubble.classList.add('show');
        window.clearTimeout(cur.bubbleTimer);
        const bubble = cur.bubble;
        cur.bubbleTimer = window.setTimeout(() => bubble.classList.remove('show'), BUBBLE_MS - age);
      }
    }
    if (!a.message || quiet) cur.bubble.classList.remove('show');
  }

  #renderProps(sc: SceneState): void {
    const d = this.#dyn as Record<string, HTMLElement>;
    const ringing = sc.gate !== null;
    d.bell?.classList.toggle('ringing', ringing);
    this.#bell?.play(ringing ? 'bell-ring' : 'bell-still', () =>
      clip(ringing ? 'bell-ring' : 'bell-still', () => {
        const f = bellFrames();
        return ringing ? { frames: f.ring, ms: [130, 90, 130, 90] } : { frames: [f.still], ms: [1000] };
      }),
    );
    d.gm?.classList.toggle('alert', ringing);
    this.#gm?.set(ringing ? 'waiting' : 'idle');
    if (d.officeSign) {
      d.officeSign.textContent = sc.gate ? `${josa(GATE_TEXT[sc.gate], '을', '를')} 기다립니다` : '';
      d.officeSign.classList.toggle('show', ringing);
    }
    if (d.innSign) {
      replace(d.innSign, sc.limit ? [icon('clock'), h('span', null, sc.limit.resetAt ? `${clock(sc.limit.resetAt)}에 일어남` : '길드장이 깨워야 함')] : []);
      d.innSign.classList.toggle('show', sc.limit !== null);
    }
    if (d.stamp) {
      const v = sc.verdict;
      d.stamp.className = `stamp${v ? ` show ${v.fail ? 'fail' : v.blocked ? 'blocked' : 'pass'}` : ''}`;
      replace(d.stamp, v ? [h('b', null, v.fail ? '불합격' : v.blocked ? '감정 불가' : '합격'), h('small', null, `${v.round}회차 · 합격 ${v.pass} · 불합격 ${v.fail} · 불가 ${v.blocked}`)] : []);
    }
    if (d.flags) {
      replace(
        d.flags,
        sc.checks.map((c) => {
          const kind = c.baseline ? 'baseline' : c.passed ? 'pass' : 'fail';
          const flag = anim(`flag-${kind}`, 'flag-art', 16, 26, () => ({ frames: flagFrames(kind), ms: [420, 420] }));
          return h('div', { class: `flag ${c.passed ? 'pass' : 'fail'}${c.baseline ? ' baseline' : ''}`, title: `${c.baseline ? '사전 점검' : '검사'} ${c.name}: ${c.passed ? '통과' : '실패'}` }, flag.el, h('span', { class: 'flag-name' }, c.name));
        }),
      );
    }
    if (d.lamp && this.#lamp) {
      // 차례를 기다리는 동안은 아직 띄우지 않았으니 꺼진 등
      const st = sc.devServer === null || sc.devServer === 'waiting' ? 'off' : sc.devServer;
      d.lamp.className = `lamp ${st}`;
      const key = `lamp-${st}`;
      this.#lamp.play(key, () => clip(key, () => (st === 'starting' ? { frames: [lampPix(st, true), lampPix(st, false)], ms: [300, 300] } : { frames: [lampPix(st)], ms: [1000] })));
    }
    if (d.e2e) replace(d.e2e, sc.e2e.map((t) => h('span', { class: `pin ${t.pass ? 'pass' : 'fail'}`, title: `E2E ${t.id}: ${t.pass ? '통과' : '실패'}` }, t.id)));
    const done = sc.status === 'done';
    if (d.chests) replace(d.chests, Array.from({ length: done ? 5 : 1 }, (_, i) => chest(i, done)));
    this.#rooms.get('vault')?.classList.toggle('celebrate', done);
    d.pr?.classList.toggle('show', sc.prUrl !== null);
    if (d.warn) {
      replace(d.warn, sc.warnings.length ? [icon('warn'), h('span', null, sc.warnings.at(-1) ?? '')] : []);
      d.warn.classList.toggle('show', sc.warnings.length > 0);
    }
  }

  #center(room: RoomId): { x: number; y: number } {
    const r = ROOMS[room];
    return { x: r.x + r.w / 2, y: r.y + r.h * 0.42 };
  }

  #fly(hf: Handoff): void {
    const from = this.#center(hf.fromRoom);
    const to = this.#center(hf.toRoom);
    const item = h('div', { class: 'item' }, icon(ITEM_ICON[hf.artifact], 3, 'item-icon'), h('span', { class: 'item-label' }, ARTIFACT_TEXT[hf.artifact]));
    this.#stage.append(item);
    const lift = Math.min(from.y, to.y) - 70;
    const anim = item.animate(
      [
        { left: `${from.x}px`, top: `${from.y}px`, opacity: 0, transform: 'translate(-50%,-50%) scale(.6)' },
        { left: `${from.x}px`, top: `${from.y - 20}px`, opacity: 1, transform: 'translate(-50%,-50%) scale(1.1)', offset: 0.15 },
        { left: `${(from.x + to.x) / 2}px`, top: `${lift}px`, opacity: 1, transform: 'translate(-50%,-50%) scale(1.15)', offset: 0.55 },
        { left: `${to.x}px`, top: `${to.y}px`, opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.9 },
        { left: `${to.x}px`, top: `${to.y}px`, opacity: 0, transform: 'translate(-50%,-50%) scale(.8)' },
      ],
      { duration: 2400, easing: 'ease-in-out', fill: 'forwards' },
    );
    anim.onfinish = () => item.remove();
  }

  /** 현재 장면 (테스트용) */
  get scene(): SceneState | null {
    return this.#scene;
  }
}
