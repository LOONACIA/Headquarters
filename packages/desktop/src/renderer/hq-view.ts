// 길드 본부 화면: 장면 모델(SceneState)을 3D 도트 한 맵(voxel/)으로 그린다 (ui-concept 9절, 설계 결정 46).
// 맵·길드장·길드원은 캔버스 하나(VoxelStage)에 그리고, 이름표·말풍선·하는 일·결재 종·도장·깃발 같은 표시는
// 그 위에 얹는 DOM 겹층이다. 겹층은 세계 좌표에 붙어 있어서 카메라를 돌리면 함께 옮겨 간다.
// 자동 점검이 보는 표식(.agent[data-agent][data-room].pose-*, .room-<방>.active/.celebrate/.running,
// .bell.ringing, .stamp, .flags .flag, .inn-sign 등)은 그대로 둔다.
import type { StoredEvent } from '@hq/core';
import { AGENT_DUTY_TEXT, ARTIFACT_TEXT, GATE_TEXT, clock, josa } from '../shared/labels.js';
import { ROOM_LABEL, type AgentScene, type Handoff, type RoomId, type SceneState } from '../shared/scene.js';
import { h, replace } from './dom.js';
import { bellFrames, flagFrames, lampPix } from './pixel/props.js';
import { clip, icon, Sprite } from './pixel/view.js';
import { agentName, ITEM_ICON, POSE_ICON, POSE_TEXT, skinOf } from './skin.js';
import { VISITORS, type Duty } from './voxel/chars.js';
import { STAGE_H, STAGE_W, VoxelStage } from './voxel/stage.js';
import type { Turn } from './voxel/render.js';
import { GM_SPOT, MARKS, ZONES, zoneAt } from './voxel/world.js';

export { STAGE_H, STAGE_W };

const BUBBLE_MS = 25_000;
/** 누가 걷거나 돌면 30fps 정도로, 가만히 있으면 12fps 정도로 그린다 (가장 빠른 몸짓 프레임이 150ms) */
const FRAME_MS = 32;
/** 한꺼번에 날아오는 아이템 사이의 간격 (ms) */
const FLY_GAP = 900;
const IDLE_FRAME_MS = 80;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const TURN_KEY = 'hq.turn';

/** 마우스를 올린 일터의 쓰임 */
const ZONE_USE: Record<RoomId, string> = {
  reception: '의뢰 접수와 준비',
  strategy: '설계 (의뢰서와 완료 기준)',
  workshop: '구현',
  testing: '정해진 검사',
  appraisal: '검증 (리뷰, E2E 테스트)',
  office: '길드장 결재',
  vault: '의뢰 완료 축하',
  inn: '사용 한도 휴식',
};

type Anchor = readonly [number, number, number];

interface AgentEl {
  root: HTMLElement;
  icon: HTMLElement;
  bubble: HTMLElement;
  name: HTMLElement;
  detail: HTMLElement;
  pose: AgentScene['pose'];
  cls: string;
  bubbleTs: number;
  bubbleTimer: number | undefined;
}

/** 첫 직무가 캐릭터의 손에 드는 도구를 정한다 */
function dutyOf(a: AgentScene): Duty {
  const d = a.duties[0];
  return d === 'design' || d === 'implement' || d === 'verify' ? d : null;
}

/** 입력 중일 때는 회전 단축키를 받지 않는다 */
function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || !!t.closest('dialog'));
}

export class HqView {
  readonly el: HTMLElement;
  readonly #stageEl: HTMLElement;
  readonly #overlay: HTMLElement;
  readonly #stage = new VoxelStage({ reduced });
  readonly #rooms = new Map<RoomId, HTMLElement>();
  readonly #agents = new Map<string, AgentEl>();
  /** 세계 좌표에 붙인 겹층 (카메라를 돌리면 다시 놓는다) */
  readonly #marks: [HTMLElement, Anchor][] = [];
  readonly #dyn: Record<string, HTMLElement> = {};
  #bell: Sprite | null = null;
  #lamp: Sprite | null = null;
  #scene: SceneState | null = null;
  #onAgentClick: (agent: string) => void;
  #onGuildMaster: () => void;
  #last = 0;
  #lastDraw = 0;

  /** onGuildMaster: 길드장이나 결재 종을 눌렀을 때 (결재 패널로 가기) */
  constructor(onAgentClick: (agent: string) => void = () => {}, onGuildMaster: () => void = () => {}) {
    this.#onAgentClick = onAgentClick;
    this.#onGuildMaster = onGuildMaster;
    const saved = Number(localStorage.getItem(TURN_KEY));
    if (saved >= 1 && saved <= 3) this.#stage.setTurn(saved as Turn);
    this.#overlay = h('div', { class: 'hq-overlay' });
    this.#stage.canvas.classList.add('hq-canvas');
    this.#stageEl = h('div', { class: 'hq-stage', style: `width:${STAGE_W}px;height:${STAGE_H}px` }, this.#stage.canvas, this.#overlay);
    // 화면 읽기 프로그램에는 그림 대신 누가 어디서 무엇을 하는지 글로 알린다 (#render에서 갱신)
    this.el = h('div', { class: 'hq-view', role: 'group', 'aria-label': '길드 본부' }, this.#stageEl);
    this.#build();
    new ResizeObserver(() => this.#fit()).observe(this.el);
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e) || !this.el.isConnected) return;
      if (e.key === 'q' || e.key === 'Q') this.rotate(-1);
      if (e.key === 'e' || e.key === 'E') this.rotate(1);
    });
    requestAnimationFrame((t) => this.#loop(t));
  }

  #fit(): void {
    const { clientWidth: w, clientHeight: hh } = this.el;
    if (!w || !hh) return;
    const k = Math.min(w / STAGE_W, hh / STAGE_H);
    // 좁게 줄어든 본부에서는 이름표의 역할(· 대장장이)을 숨겨 이름표끼리 덜 겹치게.
    // 무대는 도트 한 칸이 2px이라 k가 작다: 기본 창(1480px)·1366px 창은 0.6을 넘고, 최소 창(1100px)은 약 0.45
    this.el.classList.toggle('compact', k < 0.6);
    this.#stageEl.style.transform = `translate(${Math.round((w - STAGE_W * k) / 2)}px, ${Math.round((hh - STAGE_H * k) / 2)}px) scale(${k})`;
  }

  /** 세계 좌표에 겹층 하나를 붙인다 (아래 가운데가 그 점) */
  #mark(el: HTMLElement, at: Anchor): HTMLElement {
    this.#marks.push([el, at]);
    this.#overlay.append(el);
    return el;
  }

  #placeMarks(): void {
    for (const [el, [x, y, z]] of this.#marks) {
      const [sx, sy] = this.#stage.toStage(x, y, z);
      el.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px) translate(-50%, -100%)`;
    }
  }

  #build(): void {
    // 방(일터) 표식: 보이지 않는 점. 자동 점검과 상태 클래스(active, celebrate, running)를 단다
    for (const id of Object.keys(ZONES) as RoomId[]) {
      const room = h('div', { class: `room room-${id}`, dataset: { room: id } });
      this.#rooms.set(id, room);
      this.#mark(room, ZONES[id].at);
    }

    // 길드장: 단상 위 이름표, 결재 표지, 책상의 결재 종
    this.#dyn.gmName = this.#mark(h('div', { class: 'gm-name' }, '길드장'), MARKS.gmTag);
    this.#dyn.officeSign = this.#mark(h('div', { class: 'office-sign' }), MARKS.officeSign);
    const still = bellFrames().still;
    this.#bell = new Sprite(still.w, still.h, 'bell-art');
    this.#dyn.bell = this.#mark(h('div', { class: 'bell', title: '결재 종', onclick: () => this.#onGuildMaster() }, this.#bell.el), MARKS.bell);
    // 길드장 몸을 덮는 투명 상자: 누르면 결재 패널로
    this.#dyn.gm = this.#mark(h('div', { class: 'gm-hit', title: '길드장 (나)', onclick: () => this.#onGuildMaster() }), [GM_SPOT.x, GM_SPOT.y, GM_SPOT.z]);

    this.#dyn.innSign = this.#mark(h('div', { class: 'inn-sign' }), MARKS.innSign);
    this.#dyn.stamp = this.#mark(h('div', { class: 'stamp' }), MARKS.stamp);

    // 시험장: 검사 깃발, E2E 핀, 개발 서버 등, 검사 중 표지
    this.#dyn.flags = this.#mark(h('div', { class: 'flags' }), MARKS.flags);
    this.#dyn.e2e = this.#mark(h('div', { class: 'e2e-pins' }), MARKS.e2e);
    this.#lamp = new Sprite(12, 16, 'lamp-art');
    this.#dyn.lamp = this.#mark(h('div', { class: 'lamp', title: '개발 서버' }, this.#lamp.el), MARKS.lamp);

    // 주점: 의뢰 완료 축하, 납품 요청서
    this.#dyn.done = this.#mark(
      h(
        'div',
        { class: 'done-banner' },
        h('div', { class: 'done-title' }, icon('celebrating'), h('span', null, '의뢰 완료'), icon('celebrating')),
        h('div', { class: 'returned-title' }, icon('warn'), h('span', null, '돌려보냄')),
        (this.#dyn.pr = h('div', { class: 'pr-badge' }, icon('report'), (this.#dyn.prText = h('span', null, '납품 요청서(PR)')))),
      ),
      MARKS.celebrate,
    );

    // 카메라 돌리기, 마우스를 올린 일터 이름
    const turn = (by: 1 | -1, label: string, text: string) =>
      h('button', { type: 'button', class: 'hq-turn-btn', title: `${label} (${by < 0 ? 'Q' : 'E'})`, 'aria-label': label, onclick: () => this.rotate(by) }, text);
    this.#stageEl.append(h('div', { class: 'hq-turn' }, turn(-1, '왼쪽으로 돌리기', '◀'), turn(1, '오른쪽으로 돌리기', '▶')));
    // 경고와 검사 중 표지는 의뢰 전체의 일이라 무대 왼쪽 위에 둔다 (시험장은 바닥이 밝아진다)
    this.#dyn.warn = h('div', { class: 'warn-sign' });
    this.#dyn.checking = h('div', { class: 'checking-sign' }, icon('testing'), h('span', null, '시험장에서 검사 돌리는 중'));
    this.#stageEl.append(h('div', { class: 'hq-hud' }, this.#dyn.checking, this.#dyn.warn));
    // 의뢰인 말풍선 (창구 앞에 서 있는 동안)
    this.#dyn.visitor = h('div', { class: 'agent-bubble visitor-bubble' });
    this.#overlay.append(this.#dyn.visitor);
    this.#dyn.tip = h('div', { class: 'zone-tip' });
    this.#overlay.append(this.#dyn.tip);
    this.#stage.canvas.addEventListener('mousemove', (e) => this.#hover(e));
    this.#stage.canvas.addEventListener('mouseleave', () => this.#dyn.tip?.classList.remove('show'));
    this.#placeMarks();
    this.#fit();
  }

  /** 카메라를 90도 돌린다 */
  rotate(by: 1 | -1): void {
    this.#stage.rotate(by);
    localStorage.setItem(TURN_KEY, String(this.#stage.turn));
    this.#placeMarks();
    this.#draw(performance.now(), 0);
  }

  #hover(e: MouseEvent): void {
    const tip = this.#dyn.tip!;
    const r = this.#stage.canvas.getBoundingClientRect();
    const px = ((e.clientX - r.left) * STAGE_W) / r.width;
    const py = ((e.clientY - r.top) * STAGE_H) / r.height;
    const at = this.#stage.floorAt(px, py);
    const zone = at && zoneAt(at[0], at[1]);
    tip.classList.toggle('show', !!zone);
    if (!zone) return;
    const here = Object.values(this.#scene?.agents ?? {})
      .filter((a) => a.room === zone)
      .map((a) => `${agentName(a.id)} ${POSE_TEXT[a.pose]}`);
    replace(tip, h('b', null, ROOM_LABEL[zone]), h('span', null, ZONE_USE[zone]), ...here.map((t) => h('small', null, t)));
    tip.style.transform = `translate(${Math.round(px + 14)}px, ${Math.round(py + 10)}px)`;
  }

  /** 새 의뢰를 붙였을 때: 의뢰인이 정문으로 들어와 창구에 의뢰를 내고 나간다 */
  visit(goal: string): void {
    const look = VISITORS[Math.floor(Math.random() * VISITORS.length)]!;
    if (!this.#stage.visit(look, performance.now())) return;
    const text = goal.replace(/\s+/g, ' ').trim();
    this.#dyn.visitor!.textContent = text.length > 60 ? `${text.slice(0, 58)}…` : text;
  }

  /** 다른 실행을 고르거나 처음 열 때: 움직임 없이 그대로 놓는다 */
  reset(scene: SceneState): void {
    for (const a of this.#agents.values()) a.root.remove();
    this.#agents.clear();
    for (const id of this.#stage.ids()) this.#stage.remove(id);
    for (const el of this.#overlay.querySelectorAll('.item')) el.remove();
    this.#flyAt = 0;
    for (const t of this.#flyWaits) clearTimeout(t);
    this.#flyWaits.clear();
    this.#scene = scene;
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

  #render(scene: SceneState, animate: boolean): void {
    const now = performance.now();
    const byRoom = new Map<RoomId, AgentScene[]>();
    for (const a of Object.values(scene.agents)) {
      const list = byRoom.get(a.room) ?? [];
      list.push(a);
      byRoom.set(a.room, list);
    }
    for (const [room, list] of byRoom) {
      list.sort((x, y) => x.id.localeCompare(y.id));
      list.forEach((a, i) => {
        this.#stage.place(a.id, dutyOf(a), room, i, a.pose, animate, now);
        this.#agentEl(a);
      });
    }
    for (const [id, el] of this.#agents)
      if (!scene.agents[id]) {
        el.root.remove();
        this.#agents.delete(id);
        this.#stage.remove(id);
      }
    // 길드원이 일하는 일터, 그리고 길드원 없이 앱이 검사를 돌리는 동안의 시험장
    const active = (Object.keys(ZONES) as RoomId[]).filter(
      (id) => Object.values(scene.agents).some((a) => a.room === id && a.pose !== 'idle' && a.pose !== 'resting' && a.pose !== 'celebrating') || (id === 'testing' && scene.status === 'checking'),
    );
    this.#rooms.forEach((el, id) => el.classList.toggle('active', active.includes(id)));
    this.#stage.setLit(active);
    this.#rooms.get('testing')?.classList.toggle('running', scene.status === 'checking');
    this.#renderProps(scene, now);
    this.el.setAttribute(
      'aria-label',
      `길드 본부: ${Object.values(scene.agents)
        .map((a) => `${agentName(a.id)} ${ROOM_LABEL[a.room]}에서 ${POSE_TEXT[a.pose]}`)
        .join(', ')}${scene.gate ? '. 길드장 결재를 기다립니다' : ''}`,
    );
    this.#draw(now, 0);
  }

  #agentEl(a: AgentScene): void {
    let el = this.#agents.get(a.id);
    if (!el) {
      const iconBox = h('div', { class: 'agent-icon' });
      const bubble = h('div', { class: 'agent-bubble' });
      const name = h('div', { class: 'agent-name' });
      const detail = h('div', { class: 'agent-detail' });
      const root = h('div', { class: 'agent', dataset: { agent: a.id }, onclick: () => this.#onAgentClick(a.id) }, bubble, detail, name, iconBox);
      root.style.setProperty('--agent-color', skinOf(a.id).color);
      el = { root, icon: iconBox, bubble, name, detail, pose: a.pose, cls: '', bubbleTs: 0, bubbleTimer: undefined };
      replace(iconBox, icon(POSE_ICON[a.pose]));
      this.#agents.set(a.id, el);
      this.#overlay.append(root);
    }
    const cur = el;
    cur.root.dataset.room = a.room;
    if (cur.pose !== a.pose) replace(cur.icon, icon(POSE_ICON[a.pose]));
    cur.pose = a.pose;
    this.#agentClass(a.id, cur);
    const duty = a.duties.map((d) => AGENT_DUTY_TEXT[d] ?? d).join('·');
    // 직무는 따로 감싼다: 여관·주점처럼 모여 있을 때는 이름만 보여 겹치지 않게 한다
    cur.name.replaceChildren(agentName(a.id), ...(duty ? [h('span', { class: 'duty' }, ` · ${duty}`)] : []));
    cur.detail.textContent = a.detail ?? '';
    cur.root.title = `${agentName(a.id)} (${a.id})\n${skinOf(a.id).bio}\n${POSE_TEXT[a.pose]}${a.detail ? `: ${a.detail}` : ''}${a.message ? `\n“${a.message.text}”` : ''}`;
    // 말풍선: 일하는 중인 길드원의 최근 메시지만 (쉬거나 축하할 때는 숨김. 주점에서 겹치지 않게)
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

  /** 자세와 걷는 중 클래스 (바뀔 때만 다시 쓴다) */
  #agentClass(id: string, el: AgentEl): void {
    const cls = `agent pose-${el.pose}${this.#stage.walking(id) ? ' walking' : ''}`;
    if (cls === el.cls) return;
    el.cls = cls;
    el.root.className = cls;
  }

  #renderProps(sc: SceneState, now: number): void {
    const d = this.#dyn;
    const ringing = sc.gate !== null;
    d.bell?.classList.toggle('ringing', ringing);
    this.#bell?.play(ringing ? 'bell-ring' : 'bell-still', () =>
      clip(ringing ? 'bell-ring' : 'bell-still', () => {
        const f = bellFrames();
        return ringing ? { frames: f.ring, ms: [130, 90, 130, 90] } : { frames: [f.still], ms: [1000] };
      }),
    );
    d.gmName?.classList.toggle('alert', ringing);
    if (d.gm) {
      d.gm.title = ringing ? '길드장 (나): 결재가 기다립니다. 누르면 결재 패널로' : '길드장 (나)';
      d.gm.classList.toggle('ringing', ringing);
    }
    this.#stage.setGm(ringing ? 'waiting' : 'idle', now);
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
      replace(d.stamp, v ? [h('b', null, v.fail ? '불합격' : v.blocked ? '감정 불가' : '합격'), h('small', null, `${v.round}회차`)] : []);
      d.stamp.title = v ? `감정 ${v.round}회차: 합격 ${v.pass} · 불합격 ${v.fail} · 감정 불가 ${v.blocked}` : '';
    }
    if (d.flags) {
      replace(
        d.flags,
        sc.checks.map((c) => {
          const kind = c.baseline ? 'baseline' : c.passed ? 'pass' : 'fail';
          const flag = new Sprite(16, 26, 'flag-art');
          flag.play(`flag-${kind}`, () => clip(`flag-${kind}`, () => ({ frames: flagFrames(kind), ms: [420, 420] })));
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
    d.checking?.classList.toggle('show', sc.status === 'checking');
    const done = sc.status === 'done';
    // PR로 납품했으면 의뢰인이 머지해야 의뢰 완료 (그 전에는 납품 요청서만, 닫으면 돌려보냄)
    const pr = sc.prUrl !== null;
    const accepted = done && (!pr || sc.prState === 'merged');
    const returned = done && pr && sc.prState === 'closed';
    this.#rooms.get('vault')?.classList.toggle('celebrate', accepted);
    d.done?.classList.toggle('show', done || pr);
    d.done?.classList.toggle('finished', accepted);
    d.done?.classList.toggle('returned', returned);
    d.pr?.classList.toggle('show', pr);
    if (d.prText) d.prText.textContent = `납품 요청서(PR)${!done ? '' : sc.prState === 'merged' ? ' · 머지됨' : sc.prState === 'closed' ? ' · 닫힘' : ' · 의뢰인 검수 중'}`;
    if (d.warn) {
      replace(d.warn, sc.warnings.length ? [icon('warn'), h('span', null, sc.warnings.at(-1) ?? '')] : []);
      d.warn.classList.toggle('show', sc.warnings.length > 0);
    }
  }

  #loop(now: number): void {
    requestAnimationFrame((t) => this.#loop(t));
    if (now - this.#lastDraw < (this.#stage.moving ? FRAME_MS : IDLE_FRAME_MS) || !this.el.isConnected || document.hidden) return;
    const dt = Math.min(0.1, (now - this.#last) / 1000);
    this.#last = now;
    this.#lastDraw = now;
    this.#draw(now, dt);
  }

  /** 무대를 dt초 진행해 그리고, 길드원 겹층을 따라 옮긴다 */
  #draw(now: number, dt: number): void {
    this.#stage.frame(now, dt);
    for (const [id, el] of this.#agents) {
      const p = this.#stage.actorAt(id);
      if (!p) continue;
      const [fx, fy] = this.#stage.toStage(p.x, p.y, p.z);
      el.root.style.transform = `translate(${Math.round(fx)}px, ${Math.round(fy)}px)`;
      // 가까운(화면 아래) 길드원의 이름표가 위에 오게
      el.root.style.setProperty('--z', String(20 + Math.round(fy / 8)));
      this.#agentClass(id, el);
    }
    const v = this.#stage.visitorAt();
    const vb = this.#dyn.visitor!;
    vb.classList.toggle('show', !!v?.waiting);
    if (v) {
      const [vx, vy] = this.#stage.toStage(v.x, v.y, v.z);
      vb.style.left = `${Math.round(vx)}px`;
      vb.style.top = `${Math.round(vy)}px`;
    }
  }

  /** 마지막으로 날린 아이템이 출발하는 시각. 감정서와 시험 결과표처럼 한꺼번에 오는 아이템은 조금씩 늦춰 이름표가 겹치지 않게 한다 */
  #flyAt = 0;

  /** 차례를 기다리는 아이템 (의뢰를 바꾸면 취소) */
  readonly #flyWaits = new Set<ReturnType<typeof setTimeout>>();

  #fly(hf: Handoff): void {
    const now = performance.now();
    const delay = Math.max(0, this.#flyAt + FLY_GAP - now);
    this.#flyAt = now + delay;
    if (delay === 0) return this.#launch(hf);
    // 출발할 때 좌표를 잰다: 기다리는 동안 화면을 돌리면 방 자리가 바뀐다
    const t = setTimeout(() => {
      this.#flyWaits.delete(t);
      this.#launch(hf);
    }, delay);
    this.#flyWaits.add(t);
  }

  #launch(hf: Handoff): void {
    const [fx, fy] = this.#stage.toStage(...ZONES[hf.fromRoom].at);
    const [tx, ty] = this.#stage.toStage(...ZONES[hf.toRoom].at);
    const item = h('div', { class: 'item' }, icon(ITEM_ICON[hf.artifact], 3, 'item-icon'), h('span', { class: 'item-label' }, ARTIFACT_TEXT[hf.artifact]));
    this.#overlay.append(item);
    const lift = Math.min(fy, ty) - 70;
    const anim = item.animate(
      [
        { left: `${fx}px`, top: `${fy}px`, opacity: 0, transform: 'translate(-50%,-50%) scale(.6)' },
        { left: `${fx}px`, top: `${fy - 20}px`, opacity: 1, transform: 'translate(-50%,-50%) scale(1.1)', offset: 0.15 },
        { left: `${(fx + tx) / 2}px`, top: `${lift}px`, opacity: 1, transform: 'translate(-50%,-50%) scale(1.15)', offset: 0.55 },
        { left: `${tx}px`, top: `${ty}px`, opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.9 },
        { left: `${tx}px`, top: `${ty}px`, opacity: 0, transform: 'translate(-50%,-50%) scale(.8)' },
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

