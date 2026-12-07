// 3D 도트 본부 무대: 맵(방향마다 한 번 그려 둠), 길드장, 길드원을 캔버스 하나에 그린다.
// 길드원을 어느 일터 몇째 자리로 보낼지는 바깥(앱 본부 화면, 시제품 페이지)이 정하고,
// 무대는 길을 찾아 걷게 하고(가구를 돌아 통로로), 바라보는 방향을 부드럽게 돌리고, 몸짓 프레임을 고른다.
import type { Pose, RoomId } from '../../shared/scene.js';
import { upscale } from '../pixel/engine.js';
import { charClip, type CharClip, type CharPose, type Duty } from './chars.js';
import type { Vox } from './model.js';
import { BH, BW, drawVox, Frame, fromCam, glow, project, Screen, shadow, type Camera, type Turn } from './render.js';
import { DOOR, enterRoute, exitRoute, FIRES, fireFrames, FLOOR, GM_SPOT, MAP_D, MAP_W, route, SPOTS, staticScene, VISIT, ZONES, type Spot } from './world.js';

/** 도트 화소 하나의 무대 크기 (px) */
export const ART = 2;
export const STAGE_W = BW * ART;
export const STAGE_H = BH * ART;

/** 걷는 빠르기 (복셀/초). 길이 길면 MAX_WALK_S 안에 닿도록 빨라진다 */
const WALK_SPEED = 34;
const MAX_WALK_S = 3.2;
/** 도는 빠르기 (라디안/초) */
const TURN_SPEED = 9;
/** 쉬거나 기다리거나 축하할 때는 카메라 쪽을 본다 (얼굴이 보이게) */
const FACE_CAMERA = new Set<CharPose>(['idle', 'waiting', 'celebrating', 'resting']);

interface Actor {
  id: string;
  /** 그림 키 (chars.ts의 LOOK) */
  look: string;
  duty: Duty;
  /** 반투명 (고른 의뢰 밖) */
  dim: boolean;
  /** 정문으로 나가는 중: 닿으면 사라진다 */
  leaving: boolean;
  room: RoomId;
  spot: Spot;
  x: number;
  y: number;
  rot: number;
  path: [number, number][];
  speed: number;
  pose: Pose;
  shown: CharPose;
  t0: number;
}

/** 의뢰인: 정문으로 들어와 창구 앞에서 잠깐 서 있다가 나간다 */
interface Visitor {
  look: string;
  x: number;
  y: number;
  rot: number;
  path: [number, number][];
  phase: 'in' | 'wait' | 'out';
  until: number;
  shown: CharPose;
  t0: number;
}
/** 창구 앞에 서 있는 시간 (ms) */
const VISIT_WAIT = 3200;

/** 길을 따라 dt초만큼 걷는다. 걸었으면 나아간 방향(회전), 길이 없으면 null */
function walkAlong(o: { x: number; y: number; path: [number, number][] }, speed: number, dt: number): number | null {
  if (!o.path.length) return null;
  let move = speed * dt;
  let heading: number | null = null;
  while (move > 0 && o.path.length) {
    const [tx, ty] = o.path[0]!;
    const dx = tx - o.x;
    const dy = ty - o.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.01) heading = Math.atan2(-dx, dy);
    if (dist <= move) {
      o.x = tx;
      o.y = ty;
      move -= dist;
      o.path.shift();
    } else {
      o.x += (dx / dist) * move;
      o.y += (dy / dist) * move;
      move = 0;
    }
  }
  return heading;
}

/** 지금 방향에서 goal 쪽으로 최대 TURN_SPEED·dt만큼 돈다 */
function turnToward(rot: number, goal: number, dt: number): number {
  const d = Math.atan2(Math.sin(goal - rot), Math.cos(goal - rot));
  const k = TURN_SPEED * dt;
  return rot + (Math.abs(d) <= k ? d : Math.sign(d) * k);
}

/** 자리: 일터의 index째 자리. 자리보다 사람이 많으면 옆으로 비켜 선다 */
function spotOf(room: RoomId, index: number): Spot {
  const list = SPOTS[room];
  const base = list[index % list.length]!;
  const extra = Math.floor(index / list.length);
  return extra ? { ...base, x: base.x + extra * 9, y: base.y + extra * 5 } : base;
}

function pathLength(x: number, y: number, path: readonly [number, number][]): number {
  let len = 0;
  for (const [px, py] of path) {
    len += Math.hypot(px - x, py - y);
    x = px;
    y = py;
  }
  return len;
}

export class VoxelStage {
  readonly canvas: HTMLCanvasElement;
  readonly cam: Camera = { turn: 0, cx: MAP_W / 2, cy: MAP_D / 2, ox: BW / 2, oy: 182 };
  readonly #screen: Screen;
  readonly #work = new Frame();
  /** 반투명 길드원만 그리는 층 (있을 때만 만든다) */
  #ghost: Frame | null = null;
  readonly #static = new Map<Turn, Frame>();
  readonly #actors = new Map<string, Actor>();
  readonly #fire = fireFrames();
  readonly #reduced: boolean;
  #gmPose: Pose = 'idle';
  #visitor: Visitor | null = null;
  #lit: RoomId[] = [];
  #gmT0 = 0;
  /** 마지막 그리기에 걸린 시간 (ms) */
  drawMs = 0;
  /** 지난 프레임에 걷거나 돈 사람이 있었는지 (없으면 바깥에서 그리는 빈도를 낮춘다) */
  moving = false;
  /** 방향마다 맵을 처음 그리는 데 걸린 시간 (ms) */
  readonly buildMs: Partial<Record<Turn, number>> = {};

  constructor(opts: { reduced?: boolean } = {}) {
    this.#reduced = opts.reduced ?? false;
    this.#screen = new Screen(upscale(ART), ART);
    this.canvas = this.#screen.el;
  }

  get turn(): Turn {
    return this.cam.turn;
  }

  setTurn(t: Turn): void {
    this.cam.turn = t;
  }

  rotate(by: 1 | -1): void {
    this.cam.turn = ((((this.cam.turn + by) % 4) + 4) % 4) as Turn;
  }

  /** 정적인 맵 (방향마다 한 번 그린다) */
  #staticFor(turn: Turn): Frame {
    let f = this.#static.get(turn);
    if (!f) {
      const t = performance.now();
      f = new Frame();
      const c = { ...this.cam, turn };
      for (const p of staticScene(c)) drawVox(f, c, p.vox, p.at);
      this.buildMs[turn] = Math.round(performance.now() - t);
      this.#static.set(turn, f);
    }
    return f;
  }

  has(id: string): boolean {
    return this.#actors.has(id);
  }

  /**
   * 길드원을 일터의 index째 자리로 보낸다. animate면 길을 따라 걸어가고, 아니면 바로 선다.
   * 처음 나오는 길드원은 enter면 정문으로 들어와 걸어간다 (엘린·도른·미라가 아닌 길드원이 의뢰를 맡을 때)
   */
  place(id: string, look: string, duty: Duty, room: RoomId, index: number, pose: Pose, animate: boolean, now: number, enter = false): void {
    const spot = spotOf(room, index);
    let a = this.#actors.get(id);
    if (!a) {
      a = { id, look, duty, dim: false, leaving: false, room, spot, x: spot.x, y: spot.y, rot: spot.rot, path: [], speed: WALK_SPEED, pose, shown: pose, t0: now };
      this.#actors.set(id, a);
      if (enter && animate && !this.#reduced) {
        Object.assign(a, { x: DOOR[0], y: DOOR[1], rot: Math.PI / 2, path: enterRoute(room, spot) });
        a.speed = Math.max(WALK_SPEED, pathLength(a.x, a.y, a.path) / MAX_WALK_S);
        this.#show(a, 'walk', now);
      }
      return;
    }
    if (a.leaving) {
      // 나가던 길드원이 곧바로 다시 일을 맡음 (철회 직후, 축하 뒤): 나가는 길을 거둔다. 그대로 두면 정문까지 가서 서 있는다.
      // leave()가 지금 자리에서 만든 나가는 길을 끝에 붙였으므로, 아직 들어서지 않았으면 그만큼 떼고, 들어섰으면 지나온 점을 되짚어 자리로
      a.leaving = false;
      const exit = exitRoute(a.room, a.spot);
      if (a.path.length > exit.length) a.path = a.path.slice(0, a.path.length - exit.length);
      else a.path = [...exit.slice(0, exit.length - a.path.length).reverse(), [a.spot.x, a.spot.y]];
    }
    a.look = look;
    a.duty = duty;
    if (a.pose !== pose) {
      a.pose = pose;
      if (!a.path.length) this.#show(a, pose, now);
    }
    if (a.room === room && a.spot.x === spot.x && a.spot.y === spot.y) return;
    if (!animate || this.#reduced) {
      Object.assign(a, { room, spot, x: spot.x, y: spot.y, rot: spot.rot, path: [] });
      this.#show(a, pose, now);
      return;
    }
    // 걷는 중이면 지금 길 끝까지 가서 이어 간다 (가로지르면 가구를 뚫는다)
    const more = route(a.room, a.spot, room, spot);
    a.path = [...a.path, ...more];
    a.speed = Math.max(WALK_SPEED, pathLength(a.x, a.y, a.path) / MAX_WALK_S);
    a.room = room;
    a.spot = spot;
    this.#show(a, 'walk', now);
  }

  remove(id: string): void {
    this.#actors.delete(id);
  }

  /** 정문으로 걸어 나가 사라진다 (동작 줄이기면 바로 사라진다) */
  leave(id: string, now: number): void {
    const a = this.#actors.get(id);
    if (!a || a.leaving) return;
    if (this.#reduced) {
      this.#actors.delete(id);
      return;
    }
    a.leaving = true;
    a.path = [...a.path, ...exitRoute(a.room, a.spot)];
    a.speed = Math.max(WALK_SPEED, pathLength(a.x, a.y, a.path) / MAX_WALK_S);
    this.#show(a, 'walk', now);
  }

  /** 반투명으로 그릴지 */
  setDim(id: string, dim: boolean): void {
    const a = this.#actors.get(id);
    if (a) a.dim = dim;
  }

  /** 나가는 중인지 (겹층을 함께 지울 때) */
  leaving(id: string): boolean {
    return this.#actors.get(id)?.leaving ?? false;
  }

  ids(): string[] {
    return [...this.#actors.keys()];
  }

  /** 길드원이 있는 일터와 지금 보이는 몸짓 (걷는 중이면 walk) */
  info(id: string): { room: RoomId; shown: CharPose } | null {
    const a = this.#actors.get(id);
    return a ? { room: a.room, shown: a.shown } : null;
  }

  walking(id: string): boolean {
    return (this.#actors.get(id)?.path.length ?? 0) > 0;
  }

  /** 바닥을 밝힐 일터 (일하는 길드원이 있는 곳) */
  setLit(rooms: RoomId[]): void {
    this.#lit = rooms;
  }

  setGm(pose: Pose, now: number): void {
    if (this.#gmPose === pose) return;
    this.#gmPose = pose;
    this.#gmT0 = now;
  }

  #show(a: Actor, p: CharPose, now: number): void {
    if (a.shown === p) return;
    a.shown = p;
    a.t0 = now;
  }

  /** 지금 카메라를 정면으로 보는 회전 */
  towardCamera(): number {
    const t = (this.cam.turn * Math.PI) / 2;
    // 카메라 공간 (1, 1)을 세계로 되돌린다
    const dx = Math.cos(t) + Math.sin(t);
    const dy = -Math.sin(t) + Math.cos(t);
    return Math.atan2(-dx, dy);
  }

  /** 쉴 때는 카메라 정면, 일할 때는 작업대 쪽에서 카메라 쪽으로 최대 45도 (카메라가 등 뒤면 그대로) */
  #restRot(a: Actor): number {
    const cam = this.towardCamera();
    if (FACE_CAMERA.has(a.pose)) return cam;
    const station = a.spot.rot;
    const d = Math.atan2(Math.sin(cam - station), Math.cos(cam - station));
    if (Math.abs(d) > Math.PI / 2) return station;
    return station + Math.max(-Math.PI / 4, Math.min(Math.PI / 4, d));
  }

  #step(a: Actor, now: number, dt: number): void {
    if (a.path.length) this.moving = true;
    let goal: number;
    if (a.path.length) {
      goal = walkAlong(a, a.speed, dt) ?? a.rot;
      if (!a.path.length) {
        a.speed = WALK_SPEED;
        this.#show(a, a.pose, now);
        goal = this.#restRot(a);
      }
    } else goal = this.#restRot(a);
    const rot = this.#reduced ? goal : turnToward(a.rot, goal, dt);
    if (Math.abs(rot - a.rot) > 1e-3) this.moving = true;
    a.rot = rot;
  }

  /** 의뢰인을 정문으로 들여보낸다 (이미 와 있으면 무시). 동작 줄이기면 오지 않는다 */
  visit(look: string, now: number): boolean {
    if (this.#visitor || this.#reduced) return false;
    const [start, ...rest] = VISIT.path;
    this.#visitor = { look, x: start![0], y: start![1], rot: Math.PI / 2, path: rest.map((p) => [...p] as [number, number]), phase: 'in', until: 0, shown: 'walk', t0: now };
    return true;
  }

  /** 의뢰인이 창구 앞에 서 있으면 그 자리 (말풍선을 붙일 곳) */
  visitorAt(): { x: number; y: number; z: number; waiting: boolean } | null {
    const v = this.#visitor;
    return v ? { x: v.x, y: v.y, z: FLOOR, waiting: v.phase === 'wait' } : null;
  }

  #stepVisitor(now: number, dt: number): void {
    const v = this.#visitor;
    if (!v) return;
    const heading = walkAlong(v, WALK_SPEED, dt);
    if (heading !== null) v.rot = turnToward(v.rot, heading, dt);
    if (v.path.length) return;
    if (v.phase === 'in') {
      v.phase = 'wait';
      v.until = now + VISIT_WAIT;
      v.shown = 'waiting';
      v.t0 = now;
    } else if (v.phase === 'wait') {
      v.rot = turnToward(v.rot, VISIT.rot, dt);
      if (now < v.until) return;
      v.phase = 'out';
      v.path = VISIT.path
        .slice(0, -1)
        .reverse()
        .map((p) => [...p] as [number, number]);
      v.shown = 'walk';
      v.t0 = now;
    } else this.#visitor = null;
  }

  #frameOf(c: CharClip, t0: number, now: number): { vox: Vox; lift: number } {
    if (this.#reduced || c.frames.length === 1) return { vox: c.frames[0]!, lift: 0 };
    const total = c.ms.reduce((s, m) => s + m, 0);
    let t = (now - t0) % total;
    for (let i = 0; i < c.frames.length; i++) {
      t -= c.ms[i]!;
      if (t < 0) return { vox: c.frames[i]!, lift: c.lift[i] ?? 0 };
    }
    return { vox: c.frames[0]!, lift: 0 };
  }

  /** 시간을 dt초 진행하고 그린다 */
  frame(now: number, dt: number): void {
    this.moving = this.#visitor !== null;
    for (const a of this.#actors.values()) {
      this.#step(a, now, dt);
      if (a.leaving && !a.path.length) this.#actors.delete(a.id);
    }
    this.#stepVisitor(now, dt);
    const t = performance.now();
    const w = this.#work;
    const cam = this.cam;
    w.copyFrom(this.#staticFor(cam.turn));
    for (const id of this.#lit) for (const r of ZONES[id].rects) glow(w, cam, r, FLOOR);
    for (const [i, p] of FIRES.entries()) drawVox(w, cam, this.#fire[this.#reduced ? 0 : (Math.floor(now / 130) + i) % this.#fire.length]!, p);
    shadow(w, cam, GM_SPOT.x, GM_SPOT.y, GM_SPOT.z, 5.5);
    for (const a of this.#actors.values()) if (!a.dim) shadow(w, cam, a.x, a.y, FLOOR, 5.5);
    const v = this.#visitor;
    if (v) {
      shadow(w, cam, v.x, v.y, FLOOR, 5.5);
      const f = this.#frameOf(charClip(v.look, null, v.shown), v.t0, now);
      drawVox(w, cam, f.vox, { x: v.x, y: v.y, z: FLOOR + f.lift, rot: v.rot });
    }
    const gm = this.#frameOf(charClip('guild-master', null, this.#gmPose), this.#gmT0, now);
    drawVox(w, cam, gm.vox, { x: GM_SPOT.x, y: GM_SPOT.y, z: GM_SPOT.z, rot: this.towardCamera() });
    let ghost: Frame | null = null;
    for (const a of this.#actors.values()) {
      const f = this.#frameOf(charClip(a.look, a.duty, a.shown), a.t0, now);
      let into = w;
      if (a.dim) {
        if (!ghost) {
          ghost = this.#ghost ??= new Frame();
          ghost.clear();
        }
        into = ghost;
      }
      drawVox(into, cam, f.vox, { x: a.x, y: a.y, z: FLOOR + f.lift, rot: a.rot });
    }
    this.#screen.present(w, ghost);
    this.drawMs = performance.now() - t;
  }

  /** 세계 좌표 → 무대 px */
  toStage(x: number, y: number, z: number): [number, number] {
    const [sx, sy] = project(this.cam, x, y, z);
    return [sx * ART, sy * ART];
  }

  /** 길드원 발 위치 (세계 좌표) */
  actorAt(id: string): { x: number; y: number; z: number } | null {
    const a = this.#actors.get(id);
    return a ? { x: a.x, y: a.y, z: FLOOR } : null;
  }

  /** 무대 px → 그 화소에 보이는 바닥의 세계 좌표 (마우스 위치로 일터 찾기) */
  floorAt(px: number, py: number): [number, number] | null {
    const sx = px / ART - this.cam.ox;
    const s = 2 * (py / ART - this.cam.oy + FLOOR);
    const [x, y] = fromCam(this.cam, (sx + s) / 2, (s - sx) / 2);
    return x >= 0 && y >= 0 && x < MAP_W && y < MAP_D ? [x, y] : null;
  }
}

