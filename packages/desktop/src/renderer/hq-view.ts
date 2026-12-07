// 길드 본부 화면: 진행 중인 모든 의뢰의 길드원 무리(shared/crowd.ts)와 고른 의뢰의 소품을 3D 도트 한 맵(voxel/)으로 그린다
// (ui-concept 4, 9절, 설계 결정 46). 맵·길드장·길드원은 캔버스 하나(VoxelStage)에 그리고, 이름표·말풍선·하는 일·결재 종·
// 도장·깃발 같은 표시는 그 위에 얹는 DOM 겹층이다. 겹층은 세계 좌표에 붙어 있어서 카메라를 돌리면 함께 옮겨 간다.
// 고른 의뢰(또는 마우스를 올린 의뢰, 거래처 필터) 밖의 길드원은 반투명으로 그린다. 소품(도장, 깃발, 축하, 날아가는 아이템 등)은
// 고르거나 마우스를 올린 의뢰의 것만 그리고, 결재 종은 어느 의뢰든 결재가 기다리면 울린다.
// 길드원은 직무이고, 일하는 에이전트는 이름표 옆 표식이다 ("엘린 · Codex"). 맡은 의뢰가 없으면 직무를 적는다 ("엘린 · 전략가").
// 자동 점검이 보는 표식(.agent[data-duty][data-look][data-room].pose-*, 일할 때 data-agent·data-run, .room-<방>.active/.celebrate/.running,
// .bell.ringing, .stamp, .flags .flag, .inn-sign 등)은 그대로 둔다.
import type { StoredEvent } from '@hq/core';
import { AGENT_DUTY_TEXT, ARTIFACT_TEXT, GATE_TEXT, agentText, clock, josa, runLook } from '../shared/labels.js';
import { layoutCrowd, type Crowd, type Member } from '../shared/crowd.js';
import { ROOM_LABEL, type Handoff, type MemberScene, type RoomId, type SceneState } from '../shared/scene.js';
import { h, replace } from './dom.js';
import { bellFrames, flagFrames, lampPix } from './pixel/props.js';
import { clip, icon, Sprite } from './pixel/view.js';
import { ITEM_ICON, POSE_ICON, POSE_TEXT, skinOf } from './skin.js';
import { VISITORS } from './voxel/chars.js';
import { STAGE_H, STAGE_W, VoxelStage } from './voxel/stage.js';
import type { Turn } from './voxel/render.js';
import { FLOOR, GM_SPOT, MARKS, ZONES, zoneAt } from './voxel/world.js';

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
  pose: MemberScene['pose'];
  member: Member;
  cls: string;
  bubbleTs: number;
  bubbleTimer: number | undefined;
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
  readonly #more = new Map<RoomId, HTMLElement>();
  #crowd: Crowd = { members: [], more: {}, hidden: [] };
  /** 소품을 그릴 의뢰 장면 */
  #props: SceneState | null = null;
  #onAgentClick: (m: Member) => void;
  #onGuildMaster: () => void;
  #onHover: (runId: string | null) => void;
  #last = 0;
  #lastDraw = 0;

  /** onGuildMaster: 길드장이나 결재 종을 눌렀을 때 (결재 패널로 가기). onHover: 길드원에 마우스를 올리거나 뗄 때 그 길드원의 의뢰 */
  constructor(onAgentClick: (m: Member) => void = () => {}, onGuildMaster: () => void = () => {}, onHover: (runId: string | null) => void = () => {}) {
    this.#onAgentClick = onAgentClick;
    this.#onGuildMaster = onGuildMaster;
    this.#onHover = onHover;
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
    // 좁게 줄어든 본부에서는 이름표의 표식(· Codex, · 대장장이)을 숨겨 이름표끼리 덜 겹치게.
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
      // 그리지 못한 길드원 수: 일터 가운데 바닥 (머리 높이에 두면 그 자리 길드원의 얼굴을 가린다)
      const [x, y] = ZONES[id].at;
      const more = h('div', { class: 'crowd-more', dataset: { room: id } });
      this.#more.set(id, more);
      this.#mark(more, [x, y, FLOOR]);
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
    const here = this.#crowd.members.filter((m) => m.room === zone).map((m) => `${skinOf(m.look).name} ${POSE_TEXT[m.pose]}`);
    const more = this.#crowd.more[zone];
    if (more) here.push(`그 밖에 ${more}명`);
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

  /** 의뢰 하나만 그린다 (본부 미리보기 페이지): 엘린·도른·미라가 그 의뢰를 맡는다 */
  reset(scene: SceneState): void {
    this.cancelFlights();
    this.show(single(scene), scene, 0, false);
  }

  update(scene: SceneState, ev?: StoredEvent): void {
    this.show(single(scene), scene, 0, true);
    if (ev?.event.type === 'artifact.handoff') {
      const last = scene.handoffs.find((x) => x.eventId === ev.id);
      if (last) this.fly(last);
    }
  }

  /**
   * 홀 전체를 그린다. crowd: 길드원 무리, props: 소품을 그릴 의뢰 장면 (없으면 결재 종만),
   * waiting: 결재를 기다리는 의뢰 수 (모든 거래처). animate면 길드원이 걸어가고, 아니면 바로 선다
   */
  show(crowd: Crowd, props: SceneState | null, waiting: number, animate: boolean): void {
    // 자리가 차서 그리지 않던 길드원은 그 자리에 바로 나타나고, 자리가 차서 빠지는 길드원은 바로 사라진다 (정문으로 드나드는 것은 의뢰를 맡고 끝낼 때만)
    const wasHidden = new Set(this.#crowd.hidden);
    const hidden = new Set(crowd.hidden);
    this.#crowd = crowd;
    this.#props = props;
    const now = performance.now();
    const keep = new Set<string>();
    for (const m of crowd.members) {
      keep.add(m.look);
      this.#stage.place(m.look, m.look, m.duty, m.room, m.index, m.pose, animate, now, m.rank > 0 && !wasHidden.has(m.look));
      this.#stage.setDim(m.look, m.dim);
      this.#agentEl(m);
    }
    for (const id of this.#stage.ids()) {
      if (keep.has(id)) continue;
      // 엘린·도른·미라가 아닌 길드원은 의뢰가 끝나면 정문으로 나간다 (겹층은 무대에서 사라질 때 지운다)
      if (animate && !hidden.has(id)) this.#stage.leave(id, now);
      else this.#stage.remove(id);
    }
    for (const [id, el] of this.#agents)
      if (!this.#stage.has(id)) {
        el.root.remove();
        this.#agents.delete(id);
      }
    for (const [room, el] of this.#more) {
      const n = crowd.more[room] ?? 0;
      el.textContent = n ? `+${n}` : '';
      el.title = n ? `${ROOM_LABEL[room]}에 길드원 ${n}명이 더 있습니다 (일터마다 셋까지 그림)` : '';
      el.classList.toggle('show', n > 0);
    }
    // 길드원이 일하는 일터 (흐리게 그린 길드원은 빼고), 그리고 길드원 없이 앱이 검사를 돌리는 동안의 시험장
    const active = (Object.keys(ZONES) as RoomId[]).filter(
      (id) => crowd.members.some((m) => !m.dim && m.room === id && m.pose !== 'idle' && m.pose !== 'resting' && m.pose !== 'celebrating') || (id === 'testing' && props?.status === 'checking'),
    );
    this.#rooms.forEach((el, id) => el.classList.toggle('active', active.includes(id)));
    this.#stage.setLit(active);
    this.#rooms.get('testing')?.classList.toggle('running', props?.status === 'checking');
    this.#renderProps(props, waiting, now);
    this.el.setAttribute(
      'aria-label',
      `길드 본부: ${crowd.members.map((m) => `${skinOf(m.look).name} ${ROOM_LABEL[m.room]}에서 ${POSE_TEXT[m.pose]}`).join(', ')}${waiting ? `. 길드장 결재를 기다리는 의뢰 ${waiting}건` : ''}`,
    );
    this.#draw(now, 0);
  }

  #agentEl(a: Member): void {
    let el = this.#agents.get(a.look);
    if (!el) {
      const iconBox = h('div', { class: 'agent-icon' });
      const bubble = h('div', { class: 'agent-bubble' });
      const name = h('div', { class: 'agent-name' });
      const detail = h('div', { class: 'agent-detail' });
      const look = a.look;
      const root = h(
        'div',
        {
          class: 'agent',
          dataset: { duty: a.duty, look },
          onclick: () => {
            const m = this.#agents.get(look)?.member;
            if (m) this.#onAgentClick(m);
          },
          onmouseenter: () => this.#onHover(this.#agents.get(look)?.member.runId ?? null),
          onmouseleave: () => this.#onHover(null),
        },
        bubble,
        detail,
        name,
        iconBox,
      );
      root.style.setProperty('--agent-color', skinOf(a.look).color);
      el = { root, icon: iconBox, bubble, name, detail, pose: a.pose, member: a, cls: '', bubbleTs: 0, bubbleTimer: undefined };
      replace(iconBox, icon(POSE_ICON[a.pose]));
      this.#agents.set(a.look, el);
      this.#overlay.append(root);
    }
    const cur = el;
    cur.member = a;
    cur.root.dataset.room = a.room;
    if (a.runId) cur.root.dataset.run = a.runId;
    else delete cur.root.dataset.run;
    if (a.agent) cur.root.dataset.agent = a.agent;
    else delete cur.root.dataset.agent;
    if (cur.pose !== a.pose) replace(cur.icon, icon(POSE_ICON[a.pose]));
    cur.pose = a.pose;
    this.#agentClass(a.look, cur);
    const skin = skinOf(a.look);
    const duty = AGENT_DUTY_TEXT[a.duty] ?? a.duty;
    // 표식(일하는 에이전트, 맡은 일이 없으면 직무)은 따로 감싼다: 여관·주점처럼 모여 있을 때는 이름만 보여 겹치지 않게 한다
    cur.name.replaceChildren(skin.name, h('span', { class: `duty${a.agent ? ' by-agent' : ''}` }, ` · ${a.agent ? agentText(a.agent) : duty}`));
    cur.detail.textContent = a.detail ?? '';
    cur.root.title = `${skin.name} (${duty}${a.agent ? ` · ${agentText(a.agent)}로 일함` : ''})\n${skin.bio}\n${POSE_TEXT[a.pose]}${a.detail ? `: ${a.detail}` : ''}${a.message ? `\n“${a.message.text}”` : ''}`;
    // 말풍선: 일하는 중인 길드원의 최근 메시지만 (쉬거나 축하할 때는 숨김. 주점에서 겹치지 않게).
    // 여러 의뢰를 또렷하게 그릴 때도 숨긴다 (Member.talk)
    const quiet = a.pose === 'idle' || a.pose === 'resting' || a.pose === 'celebrating' || !a.talk;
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
    const cls = `agent pose-${el.pose}${this.#stage.walking(id) ? ' walking' : ''}${el.member.dim ? ' dim' : ''}${this.#stage.leaving(id) ? ' leaving' : ''}`;
    if (cls === el.cls) return;
    el.cls = cls;
    el.root.className = cls;
  }

  #renderProps(sc: SceneState | null, waiting: number, now: number): void {
    const d = this.#dyn;
    // 결재 종은 어느 의뢰든 길드장 결재가 기다리면 울린다
    const ringing = (sc?.gate ?? null) !== null || waiting > 0;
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
      d.officeSign.textContent = sc?.gate ? `${josa(GATE_TEXT[sc.gate], '을', '를')} 기다립니다` : waiting ? `결재 ${waiting}건이 기다립니다` : '';
      d.officeSign.classList.toggle('show', ringing);
    }
    if (d.innSign) {
      replace(d.innSign, sc?.limit ? [icon('clock'), h('span', null, sc.limit.resetAt ? `${clock(sc.limit.resetAt)}에 일어남` : '길드장이 깨워야 함')] : []);
      d.innSign.classList.toggle('show', !!sc?.limit);
    }
    if (d.stamp) {
      const v = sc?.verdict ?? null;
      d.stamp.className = `stamp${v ? ` show ${v.fail ? 'fail' : v.blocked ? 'blocked' : 'pass'}` : ''}`;
      replace(d.stamp, v ? [h('b', null, v.fail ? '불합격' : v.blocked ? '감정 불가' : '합격'), h('small', null, `${v.round}회차`)] : []);
      d.stamp.title = v ? `감정 ${v.round}회차: 합격 ${v.pass} · 불합격 ${v.fail} · 감정 불가 ${v.blocked}` : '';
    }
    if (d.flags) {
      replace(
        d.flags,
        (sc?.checks ?? []).map((c) => {
          const kind = c.baseline ? 'baseline' : c.passed ? 'pass' : 'fail';
          const flag = new Sprite(16, 26, 'flag-art');
          flag.play(`flag-${kind}`, () => clip(`flag-${kind}`, () => ({ frames: flagFrames(kind), ms: [420, 420] })));
          return h('div', { class: `flag ${c.passed ? 'pass' : 'fail'}${c.baseline ? ' baseline' : ''}`, title: `${c.baseline ? '사전 점검' : '검사'} ${c.name}: ${c.passed ? '통과' : '실패'}` }, flag.el, h('span', { class: 'flag-name' }, c.name));
        }),
      );
    }
    if (d.lamp && this.#lamp) {
      // 차례를 기다리는 동안은 아직 띄우지 않았으니 꺼진 등
      const st = !sc?.devServer || sc.devServer === 'waiting' ? 'off' : sc.devServer;
      d.lamp.className = `lamp ${st}`;
      const key = `lamp-${st}`;
      this.#lamp.play(key, () => clip(key, () => (st === 'starting' ? { frames: [lampPix(st, true), lampPix(st, false)], ms: [300, 300] } : { frames: [lampPix(st)], ms: [1000] })));
    }
    if (d.e2e) replace(d.e2e, (sc?.e2e ?? []).map((t) => h('span', { class: `pin ${t.pass ? 'pass' : 'fail'}`, title: `E2E ${t.id}: ${t.pass ? '통과' : '실패'}` }, t.id)));
    d.checking?.classList.toggle('show', sc?.status === 'checking');
    const done = sc?.status === 'done';
    // PR로 납품했으면 의뢰인이 머지해야 의뢰 완료 (그 전에는 납품 요청서만, 닫으면 돌려보냄)
    const pr = (sc?.prUrl ?? null) !== null;
    const accepted = done && (!pr || sc?.prState === 'merged');
    const returned = done && pr && sc?.prState === 'closed';
    this.#rooms.get('vault')?.classList.toggle('celebrate', accepted);
    d.done?.classList.toggle('show', done || pr);
    d.done?.classList.toggle('finished', accepted);
    d.done?.classList.toggle('returned', returned);
    d.pr?.classList.toggle('show', pr);
    // 게시판 카드와 같은 판정: 따라가는 기간이 지나 저절로 확인하지 않는 PR은 검수 중이라 하지 않는다
    const outcome = sc && done ? runLook({ status: sc.status ?? 'done', prUrl: sc.prUrl, prState: sc.prState, finishedAt: sc.finishedAt }).outcome : null;
    if (d.prText) d.prText.textContent = `납품 요청서(PR)${outcome === 'accepted' ? ' · 머지됨' : outcome === 'returned' ? ' · 닫힘' : outcome === 'unwatched' ? ' · 확인하지 않음' : outcome === 'reviewing' ? ' · 의뢰인 검수 중' : ''}`;
    if (d.warn) {
      const warnings = sc?.warnings ?? [];
      replace(d.warn, warnings.length ? [icon('warn'), h('span', null, warnings.at(-1) ?? '')] : []);
      d.warn.classList.toggle('show', warnings.length > 0);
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
      if (!p) {
        // 정문으로 나간 길드원
        el.root.remove();
        this.#agents.delete(id);
        continue;
      }
      const [fx, fy] = this.#stage.toStage(p.x, p.y, p.z);
      el.root.style.transform = `translate(${Math.round(fx)}px, ${Math.round(fy)}px)`;
      // 가까운(화면 아래) 길드원의 이름표가 위에 오게. 흐리게 그린 길드원은 또렷한 길드원 아래
      el.root.style.setProperty('--z', String((el.member.dim ? 20 : 120) + Math.round(fy / 8)));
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

  /** 기다리는 아이템을 모두 취소한다 (다른 의뢰를 고를 때) */
  cancelFlights(): void {
    for (const el of this.#overlay.querySelectorAll('.item')) el.remove();
    this.#flyAt = 0;
    for (const t of this.#flyWaits) clearTimeout(t);
    this.#flyWaits.clear();
  }

  /** 산출물 아이템을 일터에서 일터로 날린다 (고른 의뢰의 것만) */
  fly(hf: Handoff): void {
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

  /** 소품을 그린 의뢰 장면 (미리보기 페이지용) */
  get scene(): SceneState | null {
    return this.#props;
  }
}

/** 의뢰 하나의 장면을 무리로 (미리보기 페이지): 엘린·도른·미라가 그 의뢰를 맡는다 */
function single(scene: SceneState): Crowd {
  const runId = scene.runId ?? 'preview';
  const members = scene.members;
  const joined = { ...scene, members: { design: { ...members.design, joined: true }, implement: { ...members.implement, joined: true }, verify: { ...members.verify, joined: true } } };
  return layoutCrowd([{ runId, projectId: '', createdAt: '', scene: joined }], new Map(), null);
}

