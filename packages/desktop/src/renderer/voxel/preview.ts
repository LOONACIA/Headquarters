// 3D 도트(스프라이트 스태킹) 시제품: 길드원 셋이 정해진 순서로 일터를 오가며 일한다.
// 그리기는 앱 본부 화면과 같은 무대(stage.ts)를 쓴다. vite 개발 서버에서 voxel-preview.html로 연다 (npm run preview:voxel).
import type { Pose, RoomId } from '../../shared/scene.js';
import { agentName } from '../skin.js';
import type { CharPose, Duty } from './chars.js';
import type { Turn } from './render.js';
import { STAGE_H, STAGE_W, VoxelStage } from './stage.js';
import { FLOOR, GM_SPOT } from './world.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const stageEl = document.getElementById('stage') as HTMLElement;
const stage = new VoxelStage({ reduced });
stageEl.prepend(stage.canvas);

interface Step {
  room: RoomId;
  spot: number;
  pose: Pose;
  ms: number;
}

const SCRIPTS: Record<string, { duty: Duty; steps: Step[] }> = {
  'claude-code': {
    duty: 'design',
    steps: [
      { room: 'strategy', spot: 0, pose: 'editing', ms: 7000 },
      { room: 'reception', spot: 1, pose: 'reading', ms: 4000 },
      { room: 'office', spot: 0, pose: 'waiting', ms: 4500 },
      { room: 'strategy', spot: 0, pose: 'thinking', ms: 5000 },
      { room: 'strategy', spot: 0, pose: 'reading', ms: 5000 },
      { room: 'vault', spot: 1, pose: 'celebrating', ms: 4000 },
    ],
  },
  codex: {
    duty: 'implement',
    steps: [
      { room: 'workshop', spot: 0, pose: 'editing', ms: 9000 },
      { room: 'testing', spot: 1, pose: 'idle', ms: 3500 },
      { room: 'workshop', spot: 0, pose: 'running', ms: 7000 },
      { room: 'inn', spot: 1, pose: 'resting', ms: 4000 },
      { room: 'vault', spot: 2, pose: 'celebrating', ms: 4000 },
    ],
  },
  antigravity: {
    duty: 'verify',
    steps: [
      { room: 'appraisal', spot: 0, pose: 'browsing', ms: 6000 },
      { room: 'testing', spot: 0, pose: 'testing', ms: 5000 },
      { room: 'reception', spot: 2, pose: 'waiting', ms: 3500 },
      { room: 'office', spot: 1, pose: 'waiting', ms: 4000 },
      { room: 'appraisal', spot: 0, pose: 'reporting', ms: 6000 },
      { room: 'vault', spot: 0, pose: 'celebrating', ms: 4000 },
    ],
  },
};

interface Actor {
  id: string;
  duty: Duty;
  si: number;
  /** 지금 걸음을 마친 뒤 다음 걸음으로 넘어갈 시각 (걷는 중이면 null) */
  until: number | null;
  tag: HTMLElement;
}

const overlay = document.getElementById('overlay') as HTMLElement;
const now0 = performance.now();
const actors: Actor[] = Object.entries(SCRIPTS).map(([id, s]) => {
  const first = s.steps[0]!;
  stage.place(id, id, s.duty, first.room, first.spot, first.pose, false, now0);
  const tag = document.createElement('div');
  tag.className = 'tag';
  tag.textContent = agentName(id);
  overlay.append(tag);
  return { id, duty: s.duty, si: 0, until: now0 + first.ms, tag };
});
const gmTag = document.createElement('div');
gmTag.className = 'tag gm';
gmTag.textContent = '길드장';
overlay.append(gmTag);

/** 걸음이 끝났으면 다음 걸음으로, 걸어서 닿았으면 일하는 시간을 잰다 */
function advance(a: Actor, now: number): void {
  const steps = SCRIPTS[a.id]!.steps;
  if (a.until === null) {
    if (!stage.walking(a.id)) a.until = now + steps[a.si]!.ms;
    return;
  }
  if (now < a.until) return;
  a.si = (a.si + 1) % steps.length;
  const s = steps[a.si]!;
  stage.place(a.id, a.id, a.duty, s.room, s.spot, s.pose, true, now);
  a.until = stage.walking(a.id) ? null : now + s.ms;
}

function placeTag(el: HTMLElement, x: number, y: number, z: number): void {
  const [sx, sy] = stage.toStage(x, y, z);
  el.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px) translate(-50%, -100%)`;
}

const times: number[] = [];
const statsEl = document.getElementById('stats') as HTMLElement;
let last = performance.now();

function render(now: number, dt: number): void {
  for (const a of actors) advance(a, now);
  stage.frame(now, dt);
  for (const a of actors) {
    const p = stage.actorAt(a.id)!;
    placeTag(a.tag, p.x, p.y, FLOOR + 42);
    a.tag.dataset.pose = stage.info(a.id)?.shown ?? '';
  }
  placeTag(gmTag, GM_SPOT.x, GM_SPOT.y, GM_SPOT.z + 44);
  times.push(stage.drawMs);
  if (times.length > 60) times.shift();
}

function loop(now: number): void {
  // 30fps 정도로 그린다
  if (now - last >= 32) {
    render(now, Math.min(0.1, (now - last) / 1000));
    last = now;
    const avg = times.reduce((s, x) => s + x, 0) / times.length;
    statsEl.textContent = `그리기 평균 ${avg.toFixed(2)}ms · 최대 ${Math.max(...times).toFixed(2)}ms · 맵 준비 ${Object.entries(stage.buildMs)
      .map(([k, v]) => `${Number(k) * 90}°:${v}ms`)
      .join(' ')}`;
  }
  requestAnimationFrame(loop);
}

// ---------- 카메라 ----------
function turn(by: 1 | -1): void {
  stage.rotate(by);
  render(performance.now(), 0);
}
(document.getElementById('ccw') as HTMLElement).onclick = () => turn(-1);
(document.getElementById('cw') as HTMLElement).onclick = () => turn(1);
addEventListener('keydown', (e) => {
  if (e.key === 'q' || e.key === 'Q') turn(-1);
  if (e.key === 'e' || e.key === 'E') turn(1);
});

function fit(): void {
  const k = Math.min(innerWidth / STAGE_W, (innerHeight - 40) / STAGE_H);
  stageEl.style.transform = `translate(${Math.round((innerWidth - STAGE_W * k) / 2)}px, ${40 + Math.round((innerHeight - 40 - STAGE_H * k) / 2)}px) scale(${k})`;
}
addEventListener('resize', fit);
fit();
requestAnimationFrame(loop);

// 자동 점검용
declare global {
  interface Window {
    __vox: { turn: (t: Turn) => void; stats: () => { avg: number; max: number; build: typeof stage.buildMs }; agents: () => { id: string; room: RoomId; pose: CharPose }[] };
  }
}
window.__vox = {
  turn: (t) => {
    stage.setTurn(t);
    render(performance.now(), 0);
  },
  stats: () => ({ avg: times.reduce((s, x) => s + x, 0) / Math.max(1, times.length), max: Math.max(0, ...times), build: stage.buildMs }),
  agents: () => actors.map((a) => ({ id: a.id, room: stage.info(a.id)!.room, pose: stage.info(a.id)!.shown })),
};
