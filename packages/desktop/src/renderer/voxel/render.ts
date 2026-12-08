// 스프라이트 스태킹 렌더러: 복셀 모델을 층(z)마다 잘라, 층을 1화소씩 올려 쌓아 그린다.
// 층 하나는 위에서 본 판이다. 카메라 각도만큼 돌리고 세로로 반 눌러(2:1) 화면에 놓는다.
// 같은 화소에 여러 물체가 오면 깊이(카메라에 가까운 정도)로 고른다. 그래서 맵은 한 번 그려 두고
// 그 위에 움직이는 것만 다시 그린다. 외곽선은 다 그린 뒤 깊이가 크게 끊기는 곳에 넣는다(색 외곽선).
// 방식 참고: danielwh2/sprite-stacking (MIT). 코드는 가져오지 않았다.
import { MATS, type Vox } from './model.js';

/** 맵 그림 버퍼 크기 (도트 화소). 화면에서는 1화소 = 무대 2px */
export const BW = 500;
export const BH = 320;

/** 그림 버퍼. 기본은 맵 크기이고, 길드원 초상(portrait.ts)은 작은 버퍼를 쓴다 */
export class Frame {
  readonly col: Uint32Array;
  readonly dep: Float32Array;
  readonly mat: Uint16Array;
  constructor(
    readonly w = BW,
    readonly h = BH,
  ) {
    this.col = new Uint32Array(w * h);
    this.dep = new Float32Array(w * h);
    this.mat = new Uint16Array(w * h);
    this.clear();
  }
  clear(): void {
    this.col.fill(0);
    this.dep.fill(-1e9);
    this.mat.fill(0);
  }
  copyFrom(o: Frame): void {
    this.col.set(o.col);
    this.dep.set(o.dep);
    this.mat.set(o.mat);
  }
}

/** 카메라 방향: 90도 단위 */
export type Turn = 0 | 1 | 2 | 3;

export interface Camera {
  turn: Turn;
  /** 맵 중심 (복셀) */
  cx: number;
  cy: number;
  /** 맵 중심이 놓이는 버퍼 위치 (화소) */
  ox: number;
  oy: number;
}

const ROT: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/** 세계 (x, y) → 카메라 (u, v). 카메라는 +u+v 쪽 위에서 내려다본다 */
export function toCam(cam: Camera, x: number, y: number): [number, number] {
  const [c, s] = ROT[cam.turn]!;
  const a = x - cam.cx;
  const b = y - cam.cy;
  return [a * c - b * s, a * s + b * c];
}

/** 카메라 (u, v) → 세계 (x, y) */
export function fromCam(cam: Camera, u: number, v: number): [number, number] {
  const [c, s] = ROT[cam.turn]!;
  return [cam.cx + u * c + v * s, cam.cy - u * s + v * c];
}

/** 세계 좌표 → 버퍼 화소 */
export function project(cam: Camera, x: number, y: number, z: number): [number, number] {
  const [u, v] = toCam(cam, x, y);
  return [cam.ox + u - v, cam.oy + (u + v) / 2 - z];
}

/** 세계 방향 (dx, dy)가 카메라에서 바깥(먼 쪽)을 향하는지 */
export function facesAway(cam: Camera, dx: number, dy: number): boolean {
  const [c, s] = ROT[cam.turn]!;
  return dx * c - dy * s + (dx * s + dy * c) < 0;
}

export interface Place {
  x: number;
  y: number;
  z: number;
  /** 모델의 앞(+y)이 세계에서 바라보는 쪽 (라디안). 0이면 세계 +y */
  rot?: number;
  /** 모델 안에서 기준점 (기본: 바닥면 가운데) */
  ax?: number;
  ay?: number;
}

function snap(n: number): number {
  const r = Math.round(n);
  return Math.abs(n - r) < 1e-9 ? r : n;
}

/** 빛 방향 (카메라 기준 u, v, z): 화면 왼쪽 위, 조금 앞쪽에서 */
const LIGHT: readonly [number, number, number] = [-0.21, 0.565, 0.8];

/** 법선과 빛으로 명암 단계를 고른다 */
function level(nx: number, ny: number, nz: number, lx: number, ly: number, top: number): number {
  const I = (nx * lx + ny * ly + nz * LIGHT[2]) / 127;
  const l = I >= 0.9 ? 4 : I >= 0.6 ? 3 : I >= 0.1 ? 2 : 1;
  // 넓은 윗면(바닥 등)은 재질이 정한 단계까지만
  return nz > 115 && l > top ? top : l;
}

/** 모델 하나를 버퍼에 그린다 (깊이 비교) */
export function drawVox(f: Frame, cam: Camera, m: Vox, p: Place): void {
  const alpha = (cam.turn * Math.PI) / 2 + (p.rot ?? 0);
  const ca = snap(Math.cos(alpha));
  const sa = snap(Math.sin(alpha));
  const ax = p.ax ?? m.w / 2;
  const ay = p.ay ?? m.d / 2;
  const [uo, vo] = toCam(cam, p.x, p.y);
  // 빛을 모델 좌표로 돌려 둔다
  const lx = LIGHT[0] * ca + LIGHT[1] * sa;
  const ly = -LIGHT[0] * sa + LIGHT[1] * ca;
  const { w, d, v: vox, nrm, bounds } = m;
  const { col, dep, mat, w: FW, h: FH } = f;
  for (let z = 0; z < m.h; z++) {
    const x0 = bounds[z * 4]!;
    const y0 = bounds[z * 4 + 1]!;
    const x1 = bounds[z * 4 + 2]!;
    const y1 = bounds[z * 4 + 3]!;
    if (x0 > x1) continue;
    const wz = p.z + z;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [lx, ly] of [
      [x0, y0],
      [x1 + 1, y0],
      [x0, y1 + 1],
      [x1 + 1, y1 + 1],
    ] as const) {
      const a = lx - ax;
      const b = ly - ay;
      const u = uo + a * ca - b * sa;
      const v = vo + a * sa + b * ca;
      const sx = cam.ox + u - v;
      const sy = cam.oy + (u + v) / 2 - wz;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
    const X0 = Math.max(0, Math.floor(minX));
    const X1 = Math.min(FW - 1, Math.ceil(maxX));
    const Y0 = Math.max(0, Math.floor(minY));
    const Y1 = Math.min(FH - 1, Math.ceil(maxY));
    const zBase = z * d;
    for (let Y = Y0; Y <= Y1; Y++) {
      const syc = Y + 0.5 - cam.oy + wz;
      for (let X = X0; X <= X1; X++) {
        const sxc = X + 0.5 - cam.ox;
        const u = sxc / 2 + syc;
        const v = syc - sxc / 2;
        const du = u - uo;
        const dv = v - vo;
        const ix = Math.floor(ax + du * ca + dv * sa);
        const iy = Math.floor(ay - du * sa + dv * ca);
        if (ix < x0 || ix > x1 || iy < y0 || iy > y1) continue;
        const i = (zBase + iy) * w + ix;
        const mm = vox[i]!;
        if (!mm) continue;
        const depth = u + v + wz;
        const pi = Y * FW + X;
        if (depth < dep[pi]!) continue;
        const info = MATS[mm]!;
        const j = i * 3;
        dep[pi] = depth;
        mat[pi] = mm;
        col[pi] = info.c[level(nrm[j]!, nrm[j + 1]!, nrm[j + 2]!, lx, ly, info.top)]!;
      }
    }
  }
}

/** 발밑 그림자: 높이 z의 바닥 화소를 한 단계 어둡게 */
export function shadow(f: Frame, cam: Camera, x: number, y: number, z: number, r: number): void {
  const [uo, vo] = toCam(cam, x, y);
  const [cx, cy] = [cam.ox + uo - vo, cam.oy + (uo + vo) / 2 - z];
  const X0 = Math.max(0, Math.floor(cx - r * 1.5));
  const X1 = Math.min(f.w - 1, Math.ceil(cx + r * 1.5));
  const Y0 = Math.max(0, Math.floor(cy - r));
  const Y1 = Math.min(f.h - 1, Math.ceil(cy + r));
  for (let Y = Y0; Y <= Y1; Y++) {
    const syc = Y + 0.5 - cam.oy + z;
    for (let X = X0; X <= X1; X++) {
      const sxc = X + 0.5 - cam.ox;
      const u = sxc / 2 + syc;
      const v = syc - sxc / 2;
      if ((u - uo) ** 2 + (v - vo) ** 2 > r * r) continue;
      const pi = Y * f.w + X;
      const m = f.mat[pi]!;
      // 바닥 높이의 화소만 (앞에 선 벽이나 가구는 그대로)
      if (!m || Math.abs(f.dep[pi]! - (u + v + z)) > 3) continue;
      const c = MATS[m]!.c;
      const k = c.indexOf(f.col[pi]!);
      f.col[pi] = c[Math.max(0, (k < 0 ? 2 : k) - 1)]!;
    }
  }
}

/** 바닥의 네모 영역 [x0, y0, x1, y1]을 한 단계 밝힌다 (일하는 일터 표시). 앞에 선 가구와 사람은 그대로 */
export function glow(f: Frame, cam: Camera, rect: readonly [number, number, number, number], z: number): void {
  const [x0, y0, x1, y1] = rect;
  let X0 = Infinity;
  let X1 = -Infinity;
  let Y0 = Infinity;
  let Y1 = -Infinity;
  for (const [x, y] of [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ] as const) {
    const [sx, sy] = project(cam, x, y, z);
    X0 = Math.min(X0, sx);
    X1 = Math.max(X1, sx);
    Y0 = Math.min(Y0, sy);
    Y1 = Math.max(Y1, sy);
  }
  for (let Y = Math.max(0, Math.floor(Y0)); Y <= Math.min(f.h - 1, Math.ceil(Y1)); Y++) {
    const syc = Y + 0.5 - cam.oy + z;
    for (let X = Math.max(0, Math.floor(X0)); X <= Math.min(f.w - 1, Math.ceil(X1)); X++) {
      const sxc = X + 0.5 - cam.ox;
      const u = sxc / 2 + syc;
      const v = syc - sxc / 2;
      const [wx, wy] = fromCam(cam, u, v);
      if (wx < x0 || wx >= x1 || wy < y0 || wy >= y1) continue;
      const pi = Y * f.w + X;
      const m = f.mat[pi]!;
      if (!m || Math.abs(f.dep[pi]! - (u + v + z)) > 3) continue;
      const c = MATS[m]!.c;
      const k = c.indexOf(f.col[pi]!);
      // 가장자리 두 칸은 두 단계 (테두리처럼 보이게)
      const rim = wx < x0 + 2 || wx >= x1 - 2 || wy < y0 + 2 || wy >= y1 - 2;
      f.col[pi] = c[Math.min(c.length - 1, (k < 0 ? 2 : k) + (rim ? 2 : 1))]!;
    }
  }
}

/** 외곽선을 넣어 최종 색을 만든다. 둘레보다 깊이가 T 넘게 가까운 화소가 테두리다 */
export function compose(f: Frame, out: Uint32Array, bg: number, T = 4): void {
  const { col, dep, mat, w: FW, h: FH } = f;
  for (let Y = 0; Y < FH; Y++)
    for (let X = 0; X < FW; X++) {
      const p = Y * FW + X;
      const m = mat[p]!;
      if (!m) {
        out[p] = bg;
        continue;
      }
      const info = MATS[m]!;
      if (info.noOutline) {
        out[p] = col[p]!;
        continue;
      }
      const lim = dep[p]! - T;
      const edge =
        (X > 0 && (!mat[p - 1] || dep[p - 1]! < lim)) ||
        (X < FW - 1 && (!mat[p + 1] || dep[p + 1]! < lim)) ||
        (Y > 0 && (!mat[p - FW] || dep[p - FW]! < lim)) ||
        (Y < FH - 1 && (!mat[p + FW] || dep[p + FW]! < lim));
      out[p] = edge ? info.c[0]! : col[p]!;
    }
}

/** 반투명 길드원의 불투명도 */
export const GHOST_ALPHA = 0.38;

/** 반투명 층(g, 외곽선까지 그린 색 gc)을 out에 섞는다. 가구 뒤에 선 부분은 가려진 채로 둔다 */
function blend(f: Frame, g: Frame, out: Uint32Array, gc: Uint32Array): void {
  const a = GHOST_ALPHA;
  const { mat: gm, dep: gd } = g;
  const { dep: fd } = f;
  for (let p = 0; p < out.length; p++) {
    if (!gm[p] || gd[p]! < fd[p]!) continue;
    const o = out[p]!;
    const c = gc[p]!;
    const r = (o & 255) + ((c & 255) - (o & 255)) * a;
    const gg = ((o >>> 8) & 255) + (((c >>> 8) & 255) - ((o >>> 8) & 255)) * a;
    const b = ((o >>> 16) & 255) + (((c >>> 16) & 255) - ((o >>> 16) & 255)) * a;
    out[p] = 0xff000000 | (Math.round(b) << 16) | (Math.round(gg) << 8) | Math.round(r);
  }
}

/** 버퍼를 캔버스에 올린다. 작은 캔버스에 찍고 정수 배로 키워 화소 폭을 고르게 한다 */
export class Screen {
  readonly el: HTMLCanvasElement;
  readonly #small: HTMLCanvasElement;
  readonly #img: ImageData;
  readonly #out: Uint32Array;
  #ghostOut: Uint32Array | null = null;
  readonly #U: number;
  constructor(U: number, cssScale = 2) {
    this.#U = U;
    this.#small = document.createElement('canvas');
    this.#small.width = BW;
    this.#small.height = BH;
    this.#img = new ImageData(BW, BH);
    this.#out = new Uint32Array(this.#img.data.buffer);
    this.el = document.createElement('canvas');
    this.el.width = BW * U;
    this.el.height = BH * U;
    this.el.style.width = `${BW * cssScale}px`;
    this.el.style.height = `${BH * cssScale}px`;
  }
  /** ghost: 반투명으로 얹을 것 (고른 의뢰 밖의 길드원). f보다 앞에 있는 화소만 GHOST_ALPHA로 섞는다 */
  present(f: Frame, ghost: Frame | null = null, bg = 0): void {
    compose(f, this.#out, bg);
    if (ghost) {
      this.#ghostOut ??= new Uint32Array(BW * BH);
      compose(ghost, this.#ghostOut, 0);
      blend(f, ghost, this.#out, this.#ghostOut);
    }
    (this.#small.getContext('2d') as CanvasRenderingContext2D).putImageData(this.#img, 0, 0);
    const g = this.el.getContext('2d') as CanvasRenderingContext2D;
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, this.el.width, this.el.height);
    g.drawImage(this.#small, 0, 0, BW * this.#U, BH * this.#U);
  }
}
