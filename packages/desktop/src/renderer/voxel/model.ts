// 복셀 모델: 재질 번호를 담는 3차원 격자와, 도형(상자, 타원체, 원기둥, 캡슐)을 찍는 함수.
// 그림 파일 없이 코드로 모양을 만든다 (ui-concept 9절의 원칙을 3D로 옮긴 것). DOM 없이 돈다.
// 좌표: x는 오른쪽, y는 앞(카메라 쪽), z는 위. 칸 (x, y, z)의 중심은 (x+0.5, y+0.5, z+0.5)이다.
import { ramp, type Ramp } from '../pixel/engine.js';

/** 명암 단계: 0 외곽선, 1 어둠, 2 기본, 3 밝음, 4 하이라이트 */
export type Level = 0 | 1 | 2 | 3 | 4;

export interface MatOpts {
  /** 윗면 단계 (기본 3 밝음). 바닥처럼 넓은 면은 2로 */
  top?: Level;
  /** 외곽선을 긋지 않음 (불꽃, 유리 등) */
  noOutline?: boolean;
  /** 램프 일부를 직접 정함 */
  over?: Partial<Ramp>;
}

export interface MatInfo {
  key: string;
  /** 단계별 색 (ImageData용 ABGR) */
  c: Uint32Array;
  top: Level;
  noOutline: boolean;
}

function abgr(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
}

/** 전역 재질표. 0번은 빈칸 */
export const MATS: MatInfo[] = [{ key: '', c: new Uint32Array(5), top: 3, noOutline: true }];
const byKey = new Map<string, number>();

/** 재질 번호를 얻는다. 같은 색과 설정이면 같은 번호 */
export function mat(hex: string, o: MatOpts = {}): number {
  const key = `${hex}|${o.top ?? 3}|${o.noOutline ? 1 : 0}|${o.over ? JSON.stringify(o.over) : ''}`;
  const had = byKey.get(key);
  if (had !== undefined) return had;
  const r = { ...ramp(hex), ...o.over };
  const id = MATS.length;
  MATS.push({ key, c: Uint32Array.from([r.outline, r.dark, r.base, r.light, r.hi].map(abgr)), top: o.top ?? 3, noOutline: o.noOutline ?? false });
  byKey.set(key, id);
  return id;
}

/** 드러난 면 비트 */
export const EXP_TOP = 1;
export const EXP_PX = 2;
export const EXP_NX = 4;
export const EXP_PY = 8;
export const EXP_NY = 16;

type Clip = (x: number, y: number, z: number) => boolean;
type Norm = (x: number, y: number, z: number) => readonly [number, number, number];
const NEIGHBORS = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const;

export class Vox {
  readonly v: Uint16Array;
  /** 칸마다 드러난 면 (finish 뒤에 채워짐) */
  exp: Uint8Array = new Uint8Array(0);
  /** 칸마다 법선 (x, y, z × 127). finish 뒤에 채워짐 */
  nrm: Int8Array = new Int8Array(0);
  /** 도형이 적은 법선 (없으면 0, 0, 0) */
  readonly an: Int8Array;
  /** 층마다 채워진 칸의 범위 [x0, y0, x1, y1] (빈 층은 x0 > x1) */
  bounds: Int16Array = new Int16Array(0);
  constructor(
    readonly w: number,
    readonly d: number,
    readonly h: number,
  ) {
    const n = w * d * h;
    this.v = new Uint16Array(n);
    this.an = new Int8Array(n * 3);
  }
  i(x: number, y: number, z: number): number {
    return (z * this.d + y) * this.w + x;
  }
  inside(x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < this.w && y < this.d && z < this.h;
  }
  get(x: number, y: number, z: number): number {
    return this.inside(x, y, z) ? this.v[this.i(x, y, z)]! : 0;
  }
  /** 칸 하나를 칠한다 (법선은 비워 finish에서 구하게 한다) */
  set(x: number, y: number, z: number, m: number): void {
    if (!this.inside(x, y, z)) return;
    const i = this.i(x, y, z);
    this.v[i] = m;
    this.#setNormal(i, null);
  }
  /**
   * 범위 [lo, hi)의 칸 중심이 조건을 만족하면 칠한다. 도형이 아는 법선(norm)도 함께 적는다.
   * 지우기(m = 0)는 둘레 한 칸의 법선을 비워, 파낸 면은 finish에서 다시 구하게 한다.
   */
  #each(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, m: number, test: Clip, clip?: Clip, norm?: Norm): void {
    const X0 = Math.max(0, Math.floor(x0));
    const Y0 = Math.max(0, Math.floor(y0));
    const Z0 = Math.max(0, Math.floor(z0));
    const X1 = Math.min(this.w, Math.ceil(x1));
    const Y1 = Math.min(this.d, Math.ceil(y1));
    const Z1 = Math.min(this.h, Math.ceil(z1));
    for (let z = Z0; z < Z1; z++)
      for (let y = Y0; y < Y1; y++)
        for (let x = X0; x < X1; x++) {
          const cx = x + 0.5;
          const cy = y + 0.5;
          const cz = z + 0.5;
          if (!test(cx, cy, cz) || (clip && !clip(cx, cy, cz))) continue;
          const i = this.i(x, y, z);
          this.v[i] = m;
          const n = m && norm ? norm(cx, cy, cz) : null;
          this.#setNormal(i, n);
          if (!m)
            for (const [dx, dy, dz] of NEIGHBORS) if (this.inside(x + dx, y + dy, z + dz)) this.#setNormal(this.i(x + dx, y + dy, z + dz), null);
        }
  }
  #setNormal(i: number, n: readonly [number, number, number] | null): void {
    const j = i * 3;
    const len = n ? Math.hypot(n[0], n[1], n[2]) : 0;
    if (!n || len < 1e-6) {
      this.an[j] = this.an[j + 1] = this.an[j + 2] = 0;
      return;
    }
    this.an[j] = Math.round((n[0] / len) * 127);
    this.an[j + 1] = Math.round((n[1] / len) * 127);
    this.an[j + 2] = Math.round((n[2] / len) * 127);
  }
  /** 상자: 칸 좌표 [x0, x1) × [y0, y1) × [z0, z1). 법선은 가장 가까운 면 (모서리는 두 면의 합) */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, m: number, clip?: Clip): this {
    this.#each(x0, y0, z0, x1, y1, z1, m, (x, y, z) => x >= x0 && x < x1 && y >= y0 && y < y1 && z >= z0 && z < z1, clip, (x, y, z) => {
      const ds = [x - x0, x1 - x, y - y0, y1 - y, z - z0, z1 - z];
      const min = Math.min(...ds);
      const on = (k: number) => (ds[k]! <= min + 0.01 ? 1 : 0);
      return [on(1) - on(0), on(3) - on(2), on(5) - on(4)];
    });
    return this;
  }
  ellipsoid(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, m: number, clip?: Clip): this {
    this.#each(
      cx - rx,
      cy - ry,
      cz - rz,
      cx + rx,
      cy + ry,
      cz + rz,
      m,
      (x, y, z) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2 <= 1,
      clip,
      (x, y, z) => [(x - cx) / (rx * rx), (y - cy) / (ry * ry), (z - cz) / (rz * rz)],
    );
    return this;
  }
  /** 세운 원기둥 (아래 반지름 r0, 위 반지름 r1로 좁아질 수 있음). squashY는 앞뒤 납작함 비율 */
  cylinder(cx: number, cy: number, z0: number, z1: number, r0: number, r1 = r0, squashY = 1, m = 0, clip?: Clip): this {
    const R = Math.max(r0, r1);
    const H = Math.max(1e-6, z1 - z0);
    const rAt = (z: number) => r0 + ((r1 - r0) * (z - z0)) / H;
    this.#each(
      cx - R,
      cy - R * squashY,
      z0,
      cx + R,
      cy + R * squashY,
      z1,
      m,
      (x, y, z) => ((x - cx) / rAt(z)) ** 2 + ((y - cy) / (rAt(z) * squashY)) ** 2 <= 1,
      clip,
      (x, y, z) => {
        const r = rAt(z);
        const dx = x - cx;
        const dy = (y - cy) / squashY;
        const rho = Math.hypot(dx, dy);
        // 윗면·밑면이 옆면보다 가까우면 위·아래
        const side = r - rho;
        if (z1 - z < side && z1 - z < 1) return [0, 0, 1];
        if (z - z0 < side && z - z0 < 1) return [0, 0, -1];
        return [dx / r, dy / (r * squashY), ((r0 - r1) / H) * (rho / r)];
      },
    );
    return this;
  }
  /** 두 점을 잇는 캡슐 (팔, 다리, 손잡이) */
  capsule(a: readonly [number, number, number], b: readonly [number, number, number], r: number, m: number, clip?: Clip): this {
    const [ax, ay, az] = a;
    const [bx, by, bz] = b;
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const L = dx * dx + dy * dy + dz * dz || 1e-6;
    const off = (x: number, y: number, z: number): [number, number, number] => {
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / L));
      return [x - (ax + dx * t), y - (ay + dy * t), z - (az + dz * t)];
    };
    this.#each(
      Math.min(ax, bx) - r,
      Math.min(ay, by) - r,
      Math.min(az, bz) - r,
      Math.max(ax, bx) + r,
      Math.max(ay, by) + r,
      Math.max(az, bz) + r,
      m,
      (x, y, z) => {
        const [px, py, pz] = off(x, y, z);
        return px * px + py * py + pz * pz <= r * r;
      },
      clip,
      off,
    );
    return this;
  }
  /** 칠해진 칸만 다시 칠한다 (무늬) */
  recolor(f: (x: number, y: number, z: number, m: number) => number): this {
    for (let z = 0; z < this.h; z++)
      for (let y = 0; y < this.d; y++)
        for (let x = 0; x < this.w; x++) {
          const i = this.i(x, y, z);
          const m = this.v[i]!;
          if (m) this.v[i] = f(x, y, z, m);
        }
    return this;
  }
  /** 열 (x, z)에서 앞(+y)부터 처음 만나는 칸의 y. 없으면 -1 */
  front(x: number, z: number): number {
    for (let y = this.d - 1; y >= 0; y--) if (this.get(x, y, z)) return y;
    return -1;
  }
  /**
   * 앞(+y)에서 처음 만나는 칸부터 depth칸 깊이로 칠한다 (눈, 무늬). 화소는 층마다 칸을 건너뛰며 찍어서(정면에서 약 1.4칸)
   * 한 겹만 칠하면 비스듬한 각도에서 무늬가 빠진다. 그래서 기본 두 겹이다
   */
  paintFront(x: number, z: number, m: number, only?: number, depth = 2): this {
    const y = this.front(x, z);
    if (y < 0 || (only !== undefined && this.get(x, y, z) !== only)) return this;
    for (let t = 0; t < depth && y - t >= 0; t++) {
      const cur = this.get(x, y - t, z);
      if (!cur || (only !== undefined && cur !== only)) break;
      this.v[this.i(x, y - t, z)] = m;
    }
    return this;
  }
  /** 다른 모델을 (dx, dy, dz)에 겹친다 */
  put(o: Vox, dx: number, dy: number, dz: number): this {
    for (let z = 0; z < o.h; z++)
      for (let y = 0; y < o.d; y++)
        for (let x = 0; x < o.w; x++) {
          const k = o.i(x, y, z);
          const m = o.v[k]!;
          if (!m || !this.inside(x + dx, y + dy, z + dz)) continue;
          const i = this.i(x + dx, y + dy, z + dz);
          this.v[i] = m;
          this.an.set(o.an.subarray(k * 3, k * 3 + 3), i * 3);
        }
    return this;
  }
  /**
   * 드러난 면, 면 방향(법선), 층 범위를 계산한다. 모양을 다 만든 뒤 한 번 부른다.
   * 법선은 도형이 적은 것을 쓴다(구는 중심에서 바깥, 원기둥은 축에서 바깥). 칸에서 다시 구하면 계단 모양 때문에
   * 둥근 면에 가로 줄무늬가 생긴다. 도형이 모르는 칸(직접 찍은 칸, 파낸 면)만 채움을 r칸 흐린 장의 기울기로 구한다.
   */
  finish(r = 1): this {
    const { w, d, h } = this;
    this.exp = new Uint8Array(w * d * h);
    this.nrm = new Int8Array(w * d * h * 3);
    this.bounds = new Int16Array(h * 4);
    const field = this.#blurred(r);
    const at = (x: number, y: number, z: number) => (x < 0 || y < 0 || z < 0 || x >= w || y >= d || z >= h ? 0 : field[this.i(x, y, z)]!);
    for (let z = 0; z < h; z++) {
      let x0 = w;
      let y0 = d;
      let x1 = -1;
      let y1 = -1;
      for (let y = 0; y < d; y++)
        for (let x = 0; x < w; x++) {
          const i = this.i(x, y, z);
          if (!this.v[i]) continue;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          let e = 0;
          if (!this.get(x, y, z + 1)) e |= EXP_TOP;
          if (!this.get(x + 1, y, z)) e |= EXP_PX;
          if (!this.get(x - 1, y, z)) e |= EXP_NX;
          if (!this.get(x, y + 1, z)) e |= EXP_PY;
          if (!this.get(x, y - 1, z)) e |= EXP_NY;
          this.exp[i] = e;
          // 속칸도 법선을 둔다: 화소는 층마다 (1, 1, 1)씩 건너뛰며 찍어서 겉칸 바로 안쪽이 보일 때가 있다
          const j = i * 3;
          if (this.an[j] || this.an[j + 1] || this.an[j + 2]) {
            this.nrm[j] = this.an[j]!;
            this.nrm[j + 1] = this.an[j + 1]!;
            this.nrm[j + 2] = this.an[j + 2]!;
            continue;
          }
          // 도형이 법선을 모르면: 흐린 장이 줄어드는 쪽 + 드러난 면 쪽으로 조금
          let nx = at(x - 1, y, z) - at(x + 1, y, z) + (e & EXP_PX ? 0.15 : 0) - (e & EXP_NX ? 0.15 : 0);
          let ny = at(x, y - 1, z) - at(x, y + 1, z) + (e & EXP_PY ? 0.15 : 0) - (e & EXP_NY ? 0.15 : 0);
          let nz = at(x, y, z - 1) - at(x, y, z + 1) + (e & EXP_TOP ? 0.15 : 0);
          const len = Math.hypot(nx, ny, nz) || 1;
          nx /= len;
          ny /= len;
          nz /= len;
          this.nrm[j] = Math.round(nx * 127);
          this.nrm[j + 1] = Math.round(ny * 127);
          this.nrm[j + 2] = Math.round(nz * 127);
        }
      this.bounds.set([x0, y0, x1, y1], z * 4);
    }
    return this;
  }
  /** 채움(0/1)을 축마다 r칸 상자 흐림 */
  #blurred(r: number): Float32Array {
    const { w, d, h } = this;
    let a: Float32Array = new Float32Array(w * d * h);
    for (let i = 0; i < a.length; i++) a[i] = this.v[i] ? 1 : 0;
    const k = 1 / (2 * r + 1);
    const pass = (src: Float32Array, n: number, stride: number, count: (i: number) => number): Float32Array => {
      const out = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) {
        const p = count(i);
        let s = 0;
        for (let t = -r; t <= r; t++) {
          const q = p + t;
          if (q >= 0 && q < n) s += src[i + t * stride]!;
        }
        out[i] = s * k;
      }
      return out;
    };
    a = pass(a, w, 1, (i) => i % w);
    a = pass(a, d, w, (i) => Math.floor(i / w) % d);
    a = pass(a, h, w * d, (i) => Math.floor(i / (w * d)));
    return a;
  }
}
