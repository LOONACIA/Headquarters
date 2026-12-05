// 도트를 화면에 올리는 쪽: 캔버스 만들기, 프레임 재생기(한 타이머로 모두 돌림), 아이콘 요소.
// 캔버스는 화면보다 크게(U배) 그리고 CSS로 줄여 보여 준다. 그래서 무대 배율이 정수가 아니어도 화소 폭이 고르다.
import type { Pose } from '../../shared/scene.js';
import { toCanvas, upscale, type Pix } from './engine.js';
import { iconPix, type IconName } from './icons.js';
import { FRAME, poseFrames, propOf, type PropKind } from './sprites.js';

/** 무대에서 도트 화소 하나의 크기 (무대 px) */
export const ART = 2;
const U = upscale(ART);

/** 정적인 그림 */
export function pixCanvas(p: Pix, cls: string, scale = ART): HTMLCanvasElement {
  const cv = toCanvas(p, U);
  cv.className = cls;
  cv.style.width = `${p.w * scale}px`;
  cv.style.height = `${p.h * scale}px`;
  return cv;
}

// ---------- 프레임 재생 ----------
interface Clip {
  frames: HTMLCanvasElement[];
  ms: number[];
}

const live = new Set<Sprite>();
/** 동작 줄이기를 켠 사용자에게는 첫 프레임만 보여 준다 */
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
let timer: number | undefined;

function tickAll(): void {
  const now = performance.now();
  for (const s of live) s.tick(now);
  if (!live.size && timer !== undefined) {
    window.clearInterval(timer);
    timer = undefined;
  }
}

/** 캔버스 하나에 프레임을 차례로 그린다 */
export class Sprite {
  readonly el: HTMLCanvasElement;
  #clip: Clip | null = null;
  #key = '';
  #i = 0;
  #due = 0;
  #seen = false;
  constructor(w: number, h: number, cls: string, scale = ART) {
    this.el = document.createElement('canvas');
    this.el.className = cls;
    this.el.width = w * U;
    this.el.height = h * U;
    this.el.style.width = `${w * scale}px`;
    this.el.style.height = `${h * scale}px`;
  }
  play(key: string, make: () => Clip): void {
    if (key === this.#key) return;
    this.#key = key;
    this.#clip = make();
    this.#i = 0;
    this.#due = performance.now() + (this.#clip.ms[0] ?? 1000);
    this.#draw();
    if (this.#clip.frames.length > 1 && !reducedMotion()) {
      live.add(this);
      timer ??= window.setInterval(tickAll, 40);
    } else live.delete(this);
  }
  get key(): string {
    return this.#key;
  }
  tick(now: number): void {
    if (!this.el.isConnected) {
      // 화면에서 빠진 재생기는 정리한다 (붙기 전에는 기다린다)
      if (this.#seen) live.delete(this);
      return;
    }
    this.#seen = true;
    const clip = this.#clip;
    if (!clip || now < this.#due) return;
    this.#i = (this.#i + 1) % clip.frames.length;
    this.#due = now + (clip.ms[this.#i] ?? 200);
    this.#draw();
  }
  #draw(): void {
    const f = this.#clip?.frames[this.#i];
    if (!f) return;
    const g = this.el.getContext('2d') as CanvasRenderingContext2D;
    g.clearRect(0, 0, this.el.width, this.el.height);
    g.drawImage(f, 0, 0);
  }
}

const clipCache = new Map<string, Clip>();

/** 같은 그림은 한 번만 캔버스로 만든다 */
export function clip(key: string, make: () => { frames: Pix[]; ms: number[] }): Clip {
  let c = clipCache.get(key);
  if (!c) {
    const raw = make();
    c = { frames: raw.frames.map((p) => toCanvas(p, U)), ms: raw.ms };
    clipCache.set(key, c);
  }
  return c;
}

/** 길드원 그림 (몸짓에 따라 프레임이 바뀜) */
export class CharacterSprite {
  readonly sprite: Sprite;
  readonly #kind: PropKind;
  constructor(
    readonly agent: string,
    duties: readonly string[],
    cls = 'px-char',
    scale = ART,
  ) {
    this.#kind = propOf(duties);
    this.sprite = new Sprite(FRAME, FRAME, cls, scale);
    this.set('idle');
  }
  get el(): HTMLCanvasElement {
    return this.sprite.el;
  }
  set(pose: Pose | 'walk'): void {
    const key = `${this.agent}|${this.#kind}|${pose}`;
    this.sprite.play(key, () => clip(key, () => poseFrames(this.agent, this.#kind, pose)));
  }
}

// ---------- 아이콘 ----------
const urlCache = new Map<string, string>();

export function iconUrl(name: IconName): string {
  let u = urlCache.get(name);
  if (!u) {
    u = toCanvas(iconPix(name), 8).toDataURL('image/png');
    urlCache.set(name, u);
  }
  return u;
}

/** 글자 옆에 두는 도트 아이콘 (기본: 화소 하나 = 2px) */
export function icon(name: IconName, scale = 2, cls = ''): HTMLElement {
  const p = iconPix(name);
  const el = document.createElement('i');
  el.className = `pxi pxi-${name}${cls ? ` ${cls}` : ''}`;
  el.setAttribute('aria-hidden', 'true');
  el.style.width = `${p.w * scale}px`;
  el.style.height = `${p.h * scale}px`;
  el.style.backgroundImage = `url(${iconUrl(name)})`;
  return el;
}
