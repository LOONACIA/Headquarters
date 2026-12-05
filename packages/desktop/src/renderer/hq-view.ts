// 길드 본부 단면도: 장면 모델(SceneState)을 3층 건물 그림으로 그린다 (ui-concept 4~6절).
// 길드원 위치가 바뀌면 걸어서 옮기고(CSS 전환), 산출물 전달은 아이템이 방 사이를 날아간다.
import type { StoredEvent } from '@hq/core';
import { AGENT_DUTY_TEXT, ARTIFACT_TEXT, GATE_TEXT, clock } from '../shared/labels.js';
import { ROOM_LABEL, type AgentScene, type Handoff, type RoomId, type SceneState } from '../shared/scene.js';
import { h, replace, s } from './dom.js';
import { agentName, characterSvg, guildMasterSvg, ITEM_ICON, POSE_ICON, POSE_TEXT, skinOf } from './skin.js';

export const STAGE_W = 1000;
export const STAGE_H = 640;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ROOMS: Record<RoomId, Rect> = {
  office: { x: 20, y: 34, w: 560, h: 178 },
  inn: { x: 596, y: 34, w: 384, h: 178 },
  strategy: { x: 20, y: 232, w: 312, h: 190 },
  workshop: { x: 344, y: 232, w: 312, h: 190 },
  appraisal: { x: 668, y: 232, w: 312, h: 190 },
  reception: { x: 20, y: 442, w: 312, h: 178 },
  testing: { x: 344, y: 442, w: 312, h: 178 },
  vault: { x: 668, y: 442, w: 312, h: 178 },
};

/** 방 안에서 길드원이 서는 자리 (방 너비 비율) */
const SLOTS: Record<RoomId, number[]> = {
  office: [0.5, 0.64, 0.78, 0.92],
  inn: [0.2, 0.44, 0.68, 0.88],
  strategy: [0.62, 0.84, 0.4],
  workshop: [0.64, 0.86, 0.42],
  appraisal: [0.6, 0.84, 0.38],
  reception: [0.66, 0.86, 0.46],
  testing: [0.68, 0.88, 0.48],
  vault: [0.36, 0.6, 0.84],
};

const AGENT_W = 96;
const SVG_H = 84;
const BUBBLE_MS = 25_000;
const WALK_MS = 1400;

interface AgentEl {
  root: HTMLElement;
  icon: HTMLElement;
  bubble: HTMLElement;
  name: HTMLElement;
  detail: HTMLElement;
  room: RoomId | null;
  bubbleTs: number;
  bubbleTimer: number | undefined;
}

function wood(w: number, y: number, hgt: number) {
  return s(
    'g',
    null,
    s('rect', { x: 0, y, width: w, height: hgt, fill: '#7A5236' }),
    ...Array.from({ length: Math.ceil(w / 46) }, (_, i) => s('line', { x1: i * 46 + 12, y1: y, x2: i * 46 + 12, y2: y + hgt, stroke: '#5E3E28', 'stroke-width': 1.5 })),
    s('rect', { x: 0, y, width: w, height: 3, fill: '#5E3E28' }),
  );
}

function windowArt(x: number, y: number) {
  return s(
    'g',
    null,
    s('rect', { x, y, width: 44, height: 40, rx: 20, fill: '#9CC8E6', stroke: '#5E3E28', 'stroke-width': 4 }),
    s('line', { x1: x + 22, y1: y, x2: x + 22, y2: y + 40, stroke: '#5E3E28', 'stroke-width': 3 }),
    s('line', { x1: x, y1: y + 22, x2: x + 44, y2: y + 22, stroke: '#5E3E28', 'stroke-width': 3 }),
  );
}

/** 방마다 가구 (정적) */
function roomArt(id: RoomId, r: Rect): SVGSVGElement {
  const W = r.w;
  const H = r.h;
  const floor = H - 22;
  const parts: SVGElement[] = [wood(W, floor, 22)];
  switch (id) {
    case 'office':
      parts.push(
        s('rect', { x: 150, y: 24, width: 120, height: 70, rx: 4, fill: '#B23A48', stroke: '#6E1F2A', 'stroke-width': 3 }),
        s('path', { d: 'M196 40 L210 30 L224 40 L224 62 L210 74 L196 62 Z', fill: '#F2C94C', stroke: '#8A6A12', 'stroke-width': 2 }),
        // 책상
        s('rect', { x: 40, y: floor - 46, width: 150, height: 14, rx: 3, fill: '#8B5E3C', stroke: '#4E3422', 'stroke-width': 2 }),
        s('rect', { x: 50, y: floor - 32, width: 12, height: 32, fill: '#6B4529' }),
        s('rect', { x: 168, y: floor - 32, width: 12, height: 32, fill: '#6B4529' }),
        s('rect', { x: 140, y: floor - 58, width: 28, height: 12, rx: 2, fill: '#FBF3DC', stroke: '#B79A6A', 'stroke-width': 1 }),
        windowArt(W - 70, 22),
      );
      break;
    case 'inn':
      for (const bx of [24, 196]) {
        parts.push(
          s('rect', { x: bx, y: floor - 34, width: 150, height: 26, rx: 6, fill: '#C9A27E', stroke: '#6B4529', 'stroke-width': 2 }),
          s('rect', { x: bx + 4, y: floor - 44, width: 142, height: 14, rx: 6, fill: '#F4F1EA', stroke: '#B8B0A0', 'stroke-width': 1 }),
          s('rect', { x: bx + 60, y: floor - 46, width: 86, height: 18, rx: 6, fill: '#7FA7C9', stroke: '#4D7394', 'stroke-width': 1 }),
          s('rect', { x: bx, y: floor - 60, width: 10, height: 52, rx: 3, fill: '#6B4529' }),
        );
      }
      parts.push(s('circle', { cx: W - 40, cy: 44, r: 18, fill: '#F4E9D0', stroke: '#6B4529', 'stroke-width': 3 }), s('path', { d: `M${W - 40} 34 L${W - 40} 44 L${W - 32} 48`, stroke: '#3B2A33', 'stroke-width': 2, fill: 'none' }));
      break;
    case 'strategy':
      parts.push(
        s('rect', { x: 18, y: 22, width: 120, height: 78, rx: 3, fill: '#EAD9B5', stroke: '#8B5E3C', 'stroke-width': 4 }),
        s('path', { d: 'M30 80 Q50 40 70 66 T120 40', stroke: '#B5651D', 'stroke-width': 2, fill: 'none', 'stroke-dasharray': '4 3' }),
        s('circle', { cx: 120, cy: 40, r: 5, fill: '#C0392B' }),
        s('rect', { x: 24, y: floor - 36, width: 120, height: 12, rx: 3, fill: '#8B5E3C', stroke: '#4E3422', 'stroke-width': 2 }),
        s('rect', { x: 34, y: floor - 24, width: 10, height: 24, fill: '#6B4529' }),
        s('rect', { x: 124, y: floor - 24, width: 10, height: 24, fill: '#6B4529' }),
        s('path', { d: `M40 ${floor - 36} L60 ${floor - 46} L100 ${floor - 46} L120 ${floor - 36} Z`, fill: '#F6E3B4', stroke: '#B79A6A', 'stroke-width': 1 }),
      );
      break;
    case 'workshop':
      parts.push(
        s('rect', { x: 16, y: 30, width: 86, height: floor - 30, rx: 6, fill: '#5A4A48', stroke: '#2E2524', 'stroke-width': 3 }),
        s('rect', { class: 'forge-fire', x: 30, y: floor - 52, width: 58, height: 34, rx: 12, fill: '#E76F51' }),
        s('rect', { x: 26, y: 20, width: 66, height: 14, rx: 3, fill: '#3E3332' }),
        s('path', { d: `M118 ${floor} L126 ${floor - 30} L170 ${floor - 30} L178 ${floor} Z`, fill: '#4B5563', stroke: '#1F2933', 'stroke-width': 2 }),
        s('path', { d: `M108 ${floor - 30} L188 ${floor - 30} Q186 ${floor - 46} 160 ${floor - 46} L126 ${floor - 46} Q112 ${floor - 44} 108 ${floor - 30} Z`, fill: '#6B7280', stroke: '#1F2933', 'stroke-width': 2 }),
      );
      break;
    case 'appraisal':
      parts.push(
        s('rect', { x: 20, y: floor - 40, width: 130, height: 12, rx: 3, fill: '#5C4B8A', stroke: '#2E2550', 'stroke-width': 2 }),
        s('rect', { x: 30, y: floor - 28, width: 10, height: 28, fill: '#3E3266' }),
        s('rect', { x: 130, y: floor - 28, width: 10, height: 28, fill: '#3E3266' }),
        s('line', { x1: 85, y1: floor - 40, x2: 85, y2: floor - 96, stroke: '#8A6A12', 'stroke-width': 3 }),
        s('line', { x1: 55, y1: floor - 90, x2: 115, y2: floor - 90, stroke: '#8A6A12', 'stroke-width': 3 }),
        s('path', { d: `M45 ${floor - 70} L65 ${floor - 70} L55 ${floor - 90} Z`, fill: 'none', stroke: '#8A6A12', 'stroke-width': 1.5 }),
        s('path', { d: `M105 ${floor - 70} L125 ${floor - 70} L115 ${floor - 90} Z`, fill: 'none', stroke: '#8A6A12', 'stroke-width': 1.5 }),
        s('ellipse', { cx: 55, cy: floor - 70, rx: 12, ry: 3, fill: '#F2C94C' }),
        s('ellipse', { cx: 115, cy: floor - 70, rx: 12, ry: 3, fill: '#F2C94C' }),
      );
      break;
    case 'reception':
      parts.push(
        s('rect', { x: 16, y: 20, width: 140, height: 92, rx: 4, fill: '#A0714F', stroke: '#5E3E28', 'stroke-width': 4 }),
        s('rect', { x: 26, y: 30, width: 36, height: 30, fill: '#FBF3DC', transform: 'rotate(-4 44 45)' }),
        s('rect', { x: 110, y: 66, width: 34, height: 36, fill: '#F6E3B4', transform: 'rotate(5 127 84)' }),
        s('rect', { x: 170, y: floor - 44, width: 120, height: 44, rx: 4, fill: '#8B5E3C', stroke: '#4E3422', 'stroke-width': 2 }),
        s('rect', { x: 164, y: floor - 50, width: 132, height: 10, rx: 3, fill: '#6B4529' }),
      );
      break;
    case 'testing':
      parts.push(
        s('rect', { x: 18, y: floor - 30, width: 110, height: 30, rx: 4, fill: '#6B7B8C', stroke: '#2F3B48', 'stroke-width': 2 }),
        s('rect', { class: 'flask', x: 30, y: floor - 58, width: 16, height: 28, rx: 4, fill: '#9AD1D4', stroke: '#2F3B48', 'stroke-width': 1.5 }),
        s('rect', { class: 'flask', x: 56, y: floor - 50, width: 12, height: 20, rx: 3, fill: '#F4A261', stroke: '#2F3B48', 'stroke-width': 1.5 }),
        s('circle', { class: 'flask', cx: 92, cy: floor - 44, r: 12, fill: '#C5E1A5', stroke: '#2F3B48', 'stroke-width': 1.5 }),
        ...[38, 62, 92].map((x, i) => s('circle', { class: `bubble b${i}`, cx: x, cy: floor - 62, r: 3, fill: '#E8F6F7', stroke: '#2F3B48', 'stroke-width': 1 })),
      );
      break;
    case 'vault':
      parts.push(
        s('circle', { cx: W - 50, cy: 70, r: 40, fill: '#9AA3AD', stroke: '#4B5563', 'stroke-width': 5 }),
        s('circle', { cx: W - 50, cy: 70, r: 10, fill: '#6B7280', stroke: '#374151', 'stroke-width': 3 }),
        ...[0, 60, 120, 180, 240, 300].map((a) => s('line', { x1: W - 50, y1: 70, x2: W - 50 + Math.cos((a * Math.PI) / 180) * 30, y2: 70 + Math.sin((a * Math.PI) / 180) * 30, stroke: '#374151', 'stroke-width': 3 })),
      );
      break;
  }
  return s('svg', { class: 'room-art', viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true' }, ...parts);
}

function chest(i: number): HTMLElement {
  return h('div', { class: 'chest', style: `left:${20 + (i % 3) * 52}px; bottom:${22 + Math.floor(i / 3) * 34}px` });
}

export class HqView {
  readonly el: HTMLElement;
  readonly #stage: HTMLElement;
  readonly #rooms = new Map<RoomId, HTMLElement>();
  readonly #agents = new Map<string, AgentEl>();
  readonly #dyn: Record<string, HTMLElement> = {};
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
    this.#stage.style.transform = `translate(${(w - STAGE_W * k) / 2}px, ${(hh - STAGE_H * k) / 2}px) scale(${k})`;
  }

  #build(): void {
    // 지붕과 층 바닥
    this.#stage.append(
      h('div', { class: 'roof' }, h('span', null, '⚜ Headquarters 길드 본부 ⚜')),
      h('div', { class: 'floor-slab', style: 'top:222px' }),
      h('div', { class: 'floor-slab', style: 'top:432px' }),
      h('div', { class: 'floor-slab', style: 'top:626px' }),
    );
    for (const [id, r] of Object.entries(ROOMS) as [RoomId, Rect][]) {
      const room = h('div', { class: `room room-${id}`, style: `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`, dataset: { room: id } }, roomArt(id, r), h('div', { class: 'room-label' }, ROOM_LABEL[id]));
      this.#rooms.set(id, room);
      this.#stage.append(room);
    }
    const office = this.#rooms.get('office') as HTMLElement;
    this.#dyn.gm = h('div', { class: 'gm', title: '길드장 (당신)' }, guildMasterSvg(), h('div', { class: 'agent-name' }, '길드장'));
    this.#dyn.bell = h('div', { class: 'bell', title: '결재 종' }, '🔔');
    this.#dyn.officeSign = h('div', { class: 'office-sign' });
    office.append(this.#dyn.gm, this.#dyn.bell, this.#dyn.officeSign);

    const inn = this.#rooms.get('inn') as HTMLElement;
    this.#dyn.innSign = h('div', { class: 'inn-sign' });
    inn.append(this.#dyn.innSign);

    const appraisal = this.#rooms.get('appraisal') as HTMLElement;
    this.#dyn.stamp = h('div', { class: 'stamp' });
    appraisal.append(this.#dyn.stamp);

    const testing = this.#rooms.get('testing') as HTMLElement;
    this.#dyn.flags = h('div', { class: 'flags' });
    this.#dyn.lamp = h('div', { class: 'lamp', title: '개발 서버' });
    this.#dyn.e2e = h('div', { class: 'e2e-pins' });
    testing.append(this.#dyn.flags, this.#dyn.lamp, this.#dyn.e2e);

    const vault = this.#rooms.get('vault') as HTMLElement;
    this.#dyn.chests = h('div', { class: 'chests' });
    this.#dyn.pr = h('div', { class: 'pr-badge' }, '📨 납품 요청서(PR)');
    vault.append(this.#dyn.chests, this.#dyn.pr);

    const reception = this.#rooms.get('reception') as HTMLElement;
    this.#dyn.note = h('div', { class: 'quest-note' });
    reception.append(this.#dyn.note);

    const workshop = this.#rooms.get('workshop') as HTMLElement;
    this.#dyn.warn = h('div', { class: 'warn-sign' });
    workshop.append(this.#dyn.warn);
    this.#fit();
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
    return { x: r.x + r.w * frac - AGENT_W / 2 + extra, y: r.y + r.h - 22 - SVG_H + 4 };
  }

  #render(scene: SceneState, animate: boolean): void {
    const byRoom = new Map<RoomId, AgentScene[]>();
    for (const a of Object.values(scene.agents)) {
      // 직무가 없는 길드원(단독 실행에서 쉬는 쪽)은 접수대에서 쉰다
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
      const icon = h('div', { class: 'agent-icon' });
      const bubble = h('div', { class: 'agent-bubble' });
      const name = h('div', { class: 'agent-name' });
      const detail = h('div', { class: 'agent-detail' });
      const root = h('div', { class: 'agent', dataset: { agent: a.id }, style: `left:${pos.x}px;top:${pos.y}px`, onclick: () => this.#onAgentClick(a.id) }, bubble, icon, h('div', { class: 'agent-body' }, characterSvg(a.id, a.duties)), name, detail);
      root.style.setProperty('--agent-color', skinOf(a.id).color);
      el = { root, icon, bubble, name, detail, room: a.room, bubbleTs: 0, bubbleTimer: undefined };
      this.#agents.set(a.id, el);
      this.#stage.append(root);
      animate = false;
    }
    const moved = el.room !== a.room;
    el.room = a.room;
    el.root.dataset.room = a.room;
    if (moved && animate) {
      el.root.classList.add('walking');
      window.setTimeout(() => el?.root.classList.remove('walking'), WALK_MS);
    }
    el.root.style.transition = animate ? '' : 'none';
    el.root.style.left = `${pos.x}px`;
    el.root.style.top = `${pos.y}px`;
    if (!animate) requestAnimationFrame(() => el && (el.root.style.transition = ''));
    el.root.className = `agent pose-${a.pose}${el.root.classList.contains('walking') ? ' walking' : ''}`;
    el.icon.textContent = POSE_ICON[a.pose];
    const duty = a.duties.map((d) => AGENT_DUTY_TEXT[d] ?? d).join('·');
    el.name.textContent = `${agentName(a.id)}${duty ? ` · ${duty}` : ''}`;
    el.detail.textContent = a.detail ?? '';
    el.root.title = `${agentName(a.id)} (${a.id})\n${skinOf(a.id).bio}\n${POSE_TEXT[a.pose]}${a.detail ? `: ${a.detail}` : ''}${a.message ? `\n“${a.message.text}”` : ''}`;
    // 말풍선: 일하는 중인 길드원의 최근 메시지만 (쉬거나 축하할 때는 숨김. 보물고에서 겹치지 않게)
    const quiet = a.pose === 'idle' || a.pose === 'resting' || a.pose === 'celebrating';
    if (a.message && a.message.ts !== el.bubbleTs && !quiet) {
      el.bubbleTs = a.message.ts;
      const age = Date.now() - a.message.ts;
      if (age < BUBBLE_MS) {
        el.bubble.textContent = a.message.text.length > 90 ? `${a.message.text.slice(0, 88)}…` : a.message.text;
        el.bubble.classList.add('show');
        window.clearTimeout(el.bubbleTimer);
        const bubble = el.bubble;
        el.bubbleTimer = window.setTimeout(() => bubble.classList.remove('show'), BUBBLE_MS - age);
      }
    }
    if (!a.message || quiet) el.bubble.classList.remove('show');
  }

  #renderProps(sc: SceneState): void {
    const d = this.#dyn as Record<string, HTMLElement>;
    const ringing = sc.gate !== null;
    d.bell?.classList.toggle('ringing', ringing);
    d.gm?.classList.toggle('alert', ringing);
    if (d.officeSign) {
      d.officeSign.textContent = sc.gate ? `${GATE_TEXT[sc.gate]}을 기다립니다` : '';
      d.officeSign.classList.toggle('show', ringing);
    }
    if (d.innSign) {
      d.innSign.textContent = sc.limit ? (sc.limit.resetAt ? `⏰ ${clock(sc.limit.resetAt)}에 일어남` : '⏰ 길드장이 깨워야 함') : '';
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
        sc.checks.map((c) => h('div', { class: `flag ${c.passed ? 'pass' : 'fail'}${c.baseline ? ' baseline' : ''}`, title: `${c.baseline ? '사전 점검' : '검사'} ${c.name}: ${c.passed ? '통과' : '실패'}` }, h('span', { class: 'flag-cloth' }), h('span', { class: 'flag-name' }, c.name))),
      );
    }
    if (d.lamp) d.lamp.className = `lamp ${sc.devServer ?? 'off'}`;
    if (d.e2e) replace(d.e2e, sc.e2e.map((t) => h('span', { class: `pin ${t.pass ? 'pass' : 'fail'}`, title: `E2E ${t.id}: ${t.pass ? '통과' : '실패'}` }, t.id)));
    if (d.chests) replace(d.chests, Array.from({ length: sc.status === 'done' ? 5 : 1 }, (_, i) => chest(i)));
    this.#rooms.get('vault')?.classList.toggle('celebrate', sc.status === 'done');
    d.pr?.classList.toggle('show', sc.prUrl !== null);
    if (d.warn) {
      d.warn.textContent = sc.warnings.length ? `⚠ ${sc.warnings.at(-1)}` : '';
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
    const item = h('div', { class: 'item' }, h('span', { class: 'item-icon' }, ITEM_ICON[hf.artifact]), h('span', { class: 'item-label' }, ARTIFACT_TEXT[hf.artifact]));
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
