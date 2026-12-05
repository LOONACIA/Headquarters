// 코드로 찍는 도트 엔진. 모양(타원, 다각형, 캡슐, 선)을 화소판에 찍고, 재질마다 5단 명암 램프로 칠한 뒤
// 재질 경계선과 바깥 외곽선(닿은 재질의 어두운 색, "색 외곽선")을 넣는다. DOM 없이 돌아서 단위 테스트로 검사한다.
// 좌표는 화소 단위다. 빛은 왼쪽 위에서 온다.

export interface Ramp {
  outline: string;
  dark: string;
  base: string;
  light: string;
  hi: string;
}

type Rgb = [number, number, number];

function hexToRgb(h: string): Rgb {
  const n = Number.parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}
function rgbToHsl([r0, g0, b0]: Rgb): Rgb {
  const r = r0 / 255;
  const g = g0 / 255;
  const b = b0 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}
function hslToRgb([h0, s, l]: Rgb): Rgb {
  const h = ((h0 % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
function towardHue(h: number, target: number, t: number): number {
  const d = ((target - h + 540) % 360) - 180;
  return h + d * t;
}

/** 색상이 움직이는 5단 램프: 그림자는 보라 쪽으로 조금, 밝은 면은 노랑 쪽으로 */
export function ramp(hex: string): Ramp {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  const c = (hh: number, ss: number, ll: number) => rgbToHex(hslToRgb([hh, Math.min(1, ss), Math.max(0, Math.min(1, ll))]));
  return {
    outline: c(towardHue(h, 265, 0.22), s * 0.55 + 0.08, l * 0.34),
    dark: c(towardHue(h, 265, 0.07), s * 0.82, l * 0.74),
    base: hex,
    light: c(towardHue(h, 55, 0.08), s * 0.92, l + (1 - l) * 0.34),
    hi: c(towardHue(h, 55, 0.14), s * 0.75, l + (1 - l) * 0.66),
  };
}

/** 두 색을 t만큼 섞는다 (#rrggbb) */
export function mix(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return rgbToHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

export const DETAIL = '__detail';
export const OUTLINE = '__outline';

/** 화소판: 색, 재질, 깊이(z) */
export class Pix {
  readonly c: (string | null)[];
  readonly m: (string | null)[];
  readonly z: number[];
  readonly mats: Record<string, Ramp> = {};
  readonly noEdge = new Set<string>();
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.c = new Array<string | null>(w * h).fill(null);
    this.m = new Array<string | null>(w * h).fill(null);
    this.z = new Array<number>(w * h).fill(-1);
  }
  i(x: number, y: number): number {
    return x < 0 || y < 0 || x >= this.w || y >= this.h ? -1 : y * this.w + x;
  }
  get(x: number, y: number): string | null {
    const i = this.i(x, y);
    return i < 0 ? null : (this.c[i] ?? null);
  }
  set(x: number, y: number, col: string | null, mat: string | null = null, z = 0): void {
    const i = this.i(x, y);
    if (i < 0) return;
    this.c[i] = col;
    this.m[i] = mat;
    this.z[i] = z;
  }
  mat(name: string, hex: string, over: Partial<Ramp> = {}): string {
    this.mats[name] = { ...ramp(hex), ...over };
    return name;
  }
  ramp(name: string): Ramp {
    const r = this.mats[name];
    if (!r) throw new Error(`재질이 없습니다: ${name}`);
    return r;
  }
  /** 다른 화소판을 (dx, dy)에 겹친다. 빈 화소는 건너뛴다 */
  blit(src: Pix, dx: number, dy: number, z = 0, mat: string | null = DETAIL): void {
    for (let y = 0; y < src.h; y++)
      for (let x = 0; x < src.w; x++) {
        const col = src.c[y * src.w + x];
        if (col) this.set(dx + x, dy + y, col, mat, z);
      }
  }
  /** 비어 있는 화소에만 칠한다 (그림자 등) */
  under(x: number, y: number, col: string): void {
    const i = this.i(x, y);
    if (i >= 0 && !this.c[i]) this.c[i] = col;
  }
  /** 90도 돌린 새 화소판 (dir 1: 시계 방향, -1: 반시계). 도트는 90도 회전에서 손실이 없다 */
  rotate(dir: 1 | -1): Pix {
    const out = new Pix(this.h, this.w);
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++) {
        const i = y * this.w + x;
        const nx = dir === 1 ? this.h - 1 - y : y;
        const ny = dir === 1 ? x : this.w - 1 - x;
        out.set(nx, ny, this.c[i] ?? null, this.m[i] ?? null, this.z[i] ?? 0);
      }
    return out;
  }
  /** 좌우 뒤집은 새 화소판 */
  flip(): Pix {
    const out = new Pix(this.w, this.h);
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++) {
        const i = y * this.w + x;
        out.set(this.w - 1 - x, y, this.c[i] ?? null, this.m[i] ?? null, this.z[i] ?? 0);
      }
    return out;
  }
  /** 칠해진 화소 수 */
  count(): number {
    return this.c.reduce((n, c) => n + (c ? 1 : 0), 0);
  }
}

export interface ShapeOpts {
  /** 명암 없이 한 가지 색 */
  flat?: boolean;
  /** 고정 색 */
  color?: string;
  /** 밝은 면을 넣지 않음 */
  light?: boolean;
  /** 어두운 면이 시작되는 지점 (-1..1, 클수록 좁음) */
  shadowAt?: number;
  lightAt?: number;
  /** 설계 좌표로 거르는 함수 */
  clip?: (x: number, y: number) => boolean;
}

function tone(r: Ramp, u: number, v: number, o: ShapeOpts): string {
  if (o.flat) return r.base;
  const t = u * 0.5 + v * 0.86;
  if (t > (o.shadowAt ?? 0.42)) return r.dark;
  if (o.light !== false && t < (o.lightAt ?? -0.62)) return r.light;
  return r.base;
}

/** 설계 좌표(S배, 원점 ox/oy)를 화소로 래스터화한다 */
export class Painter {
  constructor(
    readonly p: Pix,
    readonly S = 1,
    readonly ox = 0,
    readonly oy = 0,
  ) {}
  #X(x: number): number {
    return x * this.S + this.ox;
  }
  #Y(y: number): number {
    return y * this.S + this.oy;
  }
  #clip(o: ShapeOpts, x: number, y: number): boolean {
    return !o.clip || o.clip((x + 0.5 - this.ox) / this.S, (y + 0.5 - this.oy) / this.S);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, mat: string, z: number, o: ShapeOpts = {}): void {
    const X = this.#X(cx);
    const Y = this.#Y(cy);
    const RX = rx * this.S;
    const RY = ry * this.S;
    const r = this.p.ramp(mat);
    for (let y = Math.floor(Y - RY - 1); y <= Math.ceil(Y + RY + 1); y++)
      for (let x = Math.floor(X - RX - 1); x <= Math.ceil(X + RX + 1); x++) {
        const u = (x + 0.5 - X) / RX;
        const v = (y + 0.5 - Y) / RY;
        if (u * u + v * v > 1 || !this.#clip(o, x, y)) continue;
        this.p.set(x, y, o.color ?? tone(r, u, v, o), mat, z);
      }
  }
  poly(pts: [number, number][], mat: string, z: number, o: ShapeOpts = {}): void {
    const P = pts.map(([x, y]) => [this.#X(x), this.#Y(y)] as [number, number]);
    const xs = P.map((q) => q[0]);
    const ys = P.map((q) => q[1]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const r = this.p.ramp(mat);
    for (let y = Math.floor(y0); y <= Math.ceil(y1); y++)
      for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        let inside = false;
        for (let a = 0, b = P.length - 1; a < P.length; b = a++) {
          const [xa, ya] = P[a] as [number, number];
          const [xb, yb] = P[b] as [number, number];
          if (ya > py !== yb > py && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) inside = !inside;
        }
        if (!inside || !this.#clip(o, x, y)) continue;
        const u = ((px - x0) / Math.max(1e-6, x1 - x0)) * 2 - 1;
        const v = ((py - y0) / Math.max(1e-6, y1 - y0)) * 2 - 1;
        this.p.set(x, y, o.color ?? tone(r, u, v, o), mat, z);
      }
  }
  rect(x: number, y: number, w: number, h: number, mat: string, z: number, o: ShapeOpts = {}): void {
    this.poly(
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ],
      mat,
      z,
      o,
    );
  }
  /** 두 점을 잇는 둥근 막대 (팔, 손잡이) */
  capsule(x0: number, y0: number, x1: number, y1: number, rad: number, mat: string, z: number, o: ShapeOpts = {}): void {
    const A = [this.#X(x0), this.#Y(y0)] as const;
    const B = [this.#X(x1), this.#Y(y1)] as const;
    const R = rad * this.S;
    const r = this.p.ramp(mat);
    const dx = B[0] - A[0];
    const dy = B[1] - A[1];
    const len2 = Math.max(1e-6, dx * dx + dy * dy);
    for (let y = Math.floor(Math.min(A[1], B[1]) - R - 1); y <= Math.ceil(Math.max(A[1], B[1]) + R + 1); y++)
      for (let x = Math.floor(Math.min(A[0], B[0]) - R - 1); x <= Math.ceil(Math.max(A[0], B[0]) + R + 1); x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const t = Math.max(0, Math.min(1, ((px - A[0]) * dx + (py - A[1]) * dy) / len2));
        const qx = A[0] + dx * t;
        const qy = A[1] + dy * t;
        const u = (px - qx) / R;
        const v = (py - qy) / R;
        if (u * u + v * v > 1 || !this.#clip(o, x, y)) continue;
        this.p.set(x, y, o.color ?? tone(r, u, v, o), mat, z);
      }
  }
  line(x0: number, y0: number, x1: number, y1: number, color: string, mat: string | null = null, z = 50): void {
    let X0 = Math.round(this.#X(x0));
    let Y0 = Math.round(this.#Y(y0));
    const X1 = Math.round(this.#X(x1));
    const Y1 = Math.round(this.#Y(y1));
    const dx = Math.abs(X1 - X0);
    const dy = -Math.abs(Y1 - Y0);
    const sx = X0 < X1 ? 1 : -1;
    const sy = Y0 < Y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.p.set(X0, Y0, color, mat, z);
      if (X0 === X1 && Y0 === Y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        X0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        Y0 += sy;
      }
    }
  }
  /** 설계 좌표 한 점에 화소 하나 */
  dot(x: number, y: number, color: string, z = 99): void {
    this.p.set(Math.floor(this.#X(x)), Math.floor(this.#Y(y)), color, DETAIL, z);
  }
}

/** 앞에 있는 재질이 뒤 재질과 닿는 곳에 어두운 경계선 (앞 재질의 화소를 칠한다) */
export function innerEdges(p: Pix): void {
  const out = p.c.slice();
  for (let y = 0; y < p.h; y++)
    for (let x = 0; x < p.w; x++) {
      const i = p.i(x, y);
      const m = p.m[i];
      if (!m || m === DETAIL || m === OUTLINE || p.noEdge.has(`${m}|*`)) continue;
      const r = p.mats[m];
      if (!r) continue;
      for (const [dx, dy] of [
        [0, 1],
        [1, 0],
        [-1, 0],
        [0, -1],
      ] as const) {
        const j = p.i(x + dx, y + dy);
        if (j < 0) continue;
        const n = p.m[j];
        if (!n || n === m || (p.z[j] ?? 0) >= (p.z[i] ?? 0) || p.noEdge.has(`${m}|${n}`)) continue;
        out[i] = r.dark === p.c[i] ? r.outline : r.dark;
        break;
      }
    }
  for (let i = 0; i < out.length; i++) p.c[i] = out[i] ?? null;
}

/** 모양 바깥 1화소 외곽선: 닿은 재질의 가장 어두운 색. 아래쪽(바닥에 닿는 쪽)도 같은 색 */
export function outline(p: Pix): void {
  const add: [number, number, string][] = [];
  for (let y = 0; y < p.h; y++)
    for (let x = 0; x < p.w; x++) {
      if (p.c[p.i(x, y)]) continue;
      let best = -1;
      for (const [dx, dy] of [
        [0, 1],
        [0, -1],
        [1, 0],
        [-1, 0],
      ] as const) {
        const j = p.i(x + dx, y + dy);
        if (j < 0 || !p.c[j]) continue;
        const m = p.m[j];
        if (!m || m === DETAIL || m === OUTLINE || !p.mats[m]) continue;
        if (best < 0 || (p.z[j] ?? 0) > (p.z[best] ?? 0)) best = j;
      }
      if (best < 0) continue;
      const r = p.mats[p.m[best] as string] as Ramp;
      add.push([x, y, r.outline]);
    }
  for (const [x, y, c] of add) p.set(x, y, c, OUTLINE, -1);
}

/** 문자열 격자로 그린 도트 (아이콘 등). '.'과 ' '는 투명 */
export function fromGrid(rows: readonly string[], palette: Record<string, string>): Pix {
  const w = Math.max(...rows.map((r) => r.length));
  const p = new Pix(w, rows.length);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row[x] as string;
      if (ch === '.' || ch === ' ') continue;
      const col = palette[ch];
      if (!col) throw new Error(`팔레트에 없는 글자 '${ch}' (${y}행)`);
      p.set(x, y, col, DETAIL, 1);
    }
  });
  return p;
}

// ---------- 캔버스로 ----------
const rgbaCache = new Map<string, [number, number, number, number]>();
function rgba(col: string): [number, number, number, number] {
  let v = rgbaCache.get(col);
  if (v) return v;
  if (col.startsWith('#')) {
    const [r, g, b] = hexToRgb(col.slice(0, 7));
    v = [r, g, b, col.length === 9 ? Number.parseInt(col.slice(7), 16) : 255];
  } else {
    const m = /rgba?\(([^)]+)\)/.exec(col);
    const parts = (m?.[1] ?? '0,0,0,1').split(',').map((s) => Number.parseFloat(s));
    v = [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, Math.round((parts[3] ?? 1) * 255)];
  }
  rgbaCache.set(col, v);
  return v;
}

/** 화소판을 1배 ImageData로 */
export function toImageData(p: Pix): ImageData {
  const data = new ImageData(p.w, p.h);
  for (let i = 0; i < p.c.length; i++) {
    const c = p.c[i];
    if (!c) continue;
    const [r, g, b, a] = rgba(c);
    data.data[i * 4] = r;
    data.data[i * 4 + 1] = g;
    data.data[i * 4 + 2] = b;
    data.data[i * 4 + 3] = a;
  }
  return data;
}

/**
 * 화소판을 U배 캔버스로 (이웃 화소 그대로 키움). 화면에서는 이 캔버스를 더 작게 보여 주어
 * 브라우저가 부드럽게 줄이게 한다: 어떤 배율에서도 화소 폭이 들쭉날쭉하지 않다.
 */
export function toCanvas(p: Pix, U: number, into?: HTMLCanvasElement): HTMLCanvasElement {
  const one = document.createElement('canvas');
  one.width = p.w;
  one.height = p.h;
  (one.getContext('2d') as CanvasRenderingContext2D).putImageData(toImageData(p), 0, 0);
  const cv = into ?? document.createElement('canvas');
  cv.width = p.w * U;
  cv.height = p.h * U;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.imageSmoothingEnabled = false;
  g.drawImage(one, 0, 0, p.w * U, p.h * U);
  return cv;
}

/** 화면 배율에 맞춘 확대 배수: 화면 화소보다 캔버스 화소가 많게 */
export function upscale(cssPxPerArtPx = 2): number {
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  return Math.min(8, Math.max(3, Math.ceil(cssPxPerArtPx * 1.25 * dpr)));
}
