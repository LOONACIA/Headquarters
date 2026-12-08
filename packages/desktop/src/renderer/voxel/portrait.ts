// 길드원 초상: 본부 맵과 같은 복셀 모델(chars.ts)을 같은 렌더러(render.ts)로, 카메라를 보고 선 모습으로 작은 캔버스에 그린다.
// 길드원 판(파티 카드, 명단), 길드원 카드, 새 의뢰 창의 파티 고르기가 맵의 길드원과 같은 생김새·몸짓을 보인다.
import { ART, Sprite, U, type Clip } from '../pixel/view.js';
import { charClip, type CharPose, type Duty } from './chars.js';
import type { Vox } from './model.js';
import { compose, drawVox, Frame, type Camera } from './render.js';

/**
 * 초상 크기 (도트 화소)와 발 중심 위치. 모든 길드원·몸짓을 재 본 범위(발 중심에서 가로 -13..12, 세로 -40..3, 축하 점프 포함)에
 * 발밑 그림자를 더한 것이다
 */
const PW = 28;
const PH = 46;
const CAM: Camera = { turn: 0, cx: 0, cy: 0, ox: 14, oy: 41 };
/** 카메라 정면 (stage.ts towardCamera의 turn 0 값): 맵에서 쉬는 길드원이 서는 방향 */
const FACING = Math.atan2(-1, 1);
/** 발밑 그림자: 맵(stage.ts)과 같은 반지름의 바닥 원. 판에는 바닥이 없어 반투명 어둠으로 */
const SHADOW_R = 5.5;
const SHADOW = ((0x47 << 24) | (30 << 16) | (20 << 8) | 40) >>> 0;

let work: { f: Frame; img: ImageData; small: HTMLCanvasElement } | null = null;

/** 프레임 하나를 U배 캔버스로 */
function paint(vox: Vox, lift: number): HTMLCanvasElement {
  work ??= { f: new Frame(PW, PH), img: new ImageData(PW, PH), small: Object.assign(document.createElement('canvas'), { width: PW, height: PH }) };
  const { f, img, small } = work;
  f.clear();
  drawVox(f, CAM, vox, { x: 0, y: 0, z: lift, rot: FACING });
  const out = new Uint32Array(img.data.buffer);
  compose(f, out, 0);
  for (let Y = 0; Y < PH; Y++)
    for (let X = 0; X < PW; X++) {
      const syc = Y + 0.5 - CAM.oy;
      const sxc = X + 0.5 - CAM.ox;
      const u = sxc / 2 + syc;
      const v = syc - sxc / 2;
      const p = Y * PW + X;
      if (!out[p] && u * u + v * v <= SHADOW_R * SHADOW_R) out[p] = SHADOW;
    }
  (small.getContext('2d') as CanvasRenderingContext2D).putImageData(img, 0, 0);
  const cv = document.createElement('canvas');
  cv.width = PW * U;
  cv.height = PH * U;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.imageSmoothingEnabled = false;
  g.drawImage(small, 0, 0, PW * U, PH * U);
  return cv;
}

const cache = new Map<string, Clip>();

function portraitClip(look: string, duty: Duty, pose: CharPose): Clip {
  const key = `${look}|${duty}|${pose}`;
  let c = cache.get(key);
  if (!c) {
    const src = charClip(look, duty, pose);
    c = { frames: src.frames.map((vox, i) => paint(vox, src.lift[i] ?? 0)), ms: src.ms };
    cache.set(key, c);
  }
  return c;
}

/** 길드원 초상 (몸짓에 따라 프레임이 바뀜). scale: 도트 화소 하나의 CSS px (맵과 같은 크기는 2) */
export class Portrait {
  readonly sprite: Sprite;
  constructor(
    readonly look: string,
    readonly duty: Duty,
    cls = 'crew-sprite',
    scale = ART,
  ) {
    this.sprite = new Sprite(PW, PH, cls, scale);
    this.set('idle');
  }
  get el(): HTMLCanvasElement {
    return this.sprite.el;
  }
  set(pose: CharPose): void {
    this.sprite.play(`${this.look}|${this.duty}|${pose}`, () => portraitClip(this.look, this.duty, pose));
  }
}
