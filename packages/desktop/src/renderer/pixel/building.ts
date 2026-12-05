// 길드 본부 단면도 배경 (도트). 화면 무대 1000×640을 2배 화소(500×320)로 그린다.
// 가구는 따로 그려 외곽선을 넣은 뒤 방에 붙인다. 움직이는 것(불꽃, 종, 깃발, 길드원)은 화면 쪽에서 위에 얹는다.
import type { RoomId } from '../../shared/scene.js';
import { innerEdges, mix, outline, Painter, Pix } from './engine.js';

export const ART_W = 500;
export const ART_H = 320;
/** 방 바닥 띠 높이 (화소) */
export const FLOOR_H = 11;

export interface ArtRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 방 위치 (화소). 화면 좌표의 절반 */
export const ROOM_ART: Record<RoomId, ArtRect> = {
  office: { x: 10, y: 17, w: 280, h: 89 },
  inn: { x: 298, y: 17, w: 192, h: 89 },
  strategy: { x: 10, y: 116, w: 156, h: 95 },
  workshop: { x: 172, y: 116, w: 156, h: 95 },
  appraisal: { x: 334, y: 116, w: 156, h: 95 },
  reception: { x: 10, y: 221, w: 156, h: 89 },
  testing: { x: 172, y: 221, w: 156, h: 89 },
  vault: { x: 334, y: 221, w: 156, h: 89 },
};

/** 화면 쪽에서 얹는 것들의 자리 (방 안 화소 좌표) */
export const ANCHORS = {
  officeCandle: { x: 50, y: 49 },
  strategyCandle: { x: 116, y: 63 },
  innLamp: { x: 171, y: 55 },
  forge: { x: 13, y: 60 },
  desk: { x: 40, y: 56, w: 76, h: 23 },
  bell: { x: 96, y: 48 },
  gm: { x: 77, feet: 70 },
  beds: [38, 84, 131],
} as const;

type Draw = (g: Painter, p: Pix) => void;

/** 외곽선이 있는 가구 하나 (테두리 1화소 여유) */
function obj(w: number, h: number, mats: Record<string, string>, draw: Draw, noEdge: string[] = []): Pix {
  const p = new Pix(w + 2, h + 2);
  for (const [k, v] of Object.entries(mats)) p.mat(k, v);
  for (const e of noEdge) p.noEdge.add(e);
  draw(new Painter(p, 1, 1, 1), p);
  innerEdges(p);
  outline(p);
  return p;
}

function put(room: Pix, o: Pix, x: number, y: number): void {
  room.blit(o, x - 1, y - 1, 5);
}

function fill(p: Pix, x: number, y: number, w: number, h: number, col: string | ((x: number, y: number) => string)): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) p.set(xx, yy, typeof col === 'string' ? col : col(xx, yy), 'bg', 0);
}

function hash(x: number, y: number): number {
  let n = x * 374761393 + y * 668265263;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// ---------- 벽과 바닥 무늬 ----------
function planksV(p: Pix, x: number, y: number, w: number, h: number, base: string, every = 7): void {
  const dark = mix(base, '#1c0f14', 0.32);
  const light = mix(base, '#fff3d6', 0.12);
  fill(p, x, y, w, h, (xx, yy) => {
    const k = (xx - x) % every;
    if (k === 0) return dark;
    if (k === 1) return light;
    // 나뭇결
    return hash(Math.floor((xx - x) / every), Math.floor((yy - y) / 3)) > 0.86 && k > 2 ? mix(base, dark, 0.35) : base;
  });
}

function planksH(p: Pix, x: number, y: number, w: number, h: number, base: string, every = 5): void {
  const dark = mix(base, '#1c0f14', 0.35);
  const light = mix(base, '#fff3d6', 0.1);
  fill(p, x, y, w, h, (xx, yy) => {
    const row = Math.floor((yy - y) / every);
    const k = (yy - y) % every;
    if (k === 0) return dark;
    const seam = (row * 23) % 31;
    if ((xx - x + seam) % 31 === 0) return dark;
    if (k === 1) return light;
    return base;
  });
}

function bricks(p: Pix, x: number, y: number, w: number, h: number, base: string, bw = 12, bh = 6, mortar?: string): void {
  const mort = mortar ?? mix(base, '#1c0f14', 0.3);
  const light = mix(base, '#fff3d6', 0.14);
  const dark = mix(base, '#1c0f14', 0.12);
  fill(p, x, y, w, h, (xx, yy) => {
    const row = Math.floor((yy - y) / bh);
    const off = row % 2 ? Math.floor(bw / 2) : 0;
    const kx = (xx - x + off) % bw;
    const ky = (yy - y) % bh;
    if (ky === 0 || kx === 0) return mort;
    const shade = hash(Math.floor((xx - x + off) / bw), row);
    if (ky === 1 && kx > 0) return light;
    return shade > 0.7 ? dark : base;
  });
}

function wallpaper(p: Pix, x: number, y: number, w: number, h: number, base: string, accent: string, kind: 'stripes' | 'diamonds'): void {
  fill(p, x, y, w, h, (xx, yy) => {
    const lx = xx - x;
    const ly = yy - y;
    if (kind === 'stripes') return lx % 10 < 2 ? accent : base;
    const cx = lx % 12;
    const cy = ly % 12;
    return Math.abs(cx - 6) + Math.abs(cy - 6) === 4 ? accent : (cx === 6 && cy === 6 ? accent : base);
  });
}

function tiles(p: Pix, x: number, y: number, w: number, h: number, base: string, size = 8): void {
  const line = mix(base, '#1c0f14', 0.28);
  const light = mix(base, '#fff3d6', 0.12);
  fill(p, x, y, w, h, (xx, yy) => {
    const kx = (xx - x) % size;
    const ky = (yy - y) % size;
    if (kx === 0 || ky === 0) return line;
    if (kx === 1 || ky === 1) return light;
    return hash(Math.floor((xx - x) / size), Math.floor((yy - y) / size)) > 0.75 ? mix(base, line, 0.2) : base;
  });
}

/** 방 기본: 벽, 징두리 판벽(선택), 바닥, 천장 그림자 */
interface Shell {
  wall: (p: Pix, w: number, h: number) => void;
  wainscot?: { h: number; color: string };
  floor: (p: Pix, y: number, w: number) => void;
}

function shell(p: Pix, w: number, h: number, s: Shell): number {
  const F = h - FLOOR_H;
  s.wall(p, w, F);
  if (s.wainscot) {
    const y0 = F - s.wainscot.h;
    planksV(p, 0, y0, w, s.wainscot.h, s.wainscot.color, 9);
    fill(p, 0, y0 - 2, w, 2, mix(s.wainscot.color, '#fff3d6', 0.18));
    fill(p, 0, y0, w, 1, mix(s.wainscot.color, '#1c0f14', 0.45));
  }
  s.floor(p, F, w);
  fill(p, 0, F, w, 1, '#2b1a16');
  // 천장 들보와 그림자
  fill(p, 0, 0, w, 3, '#4a2e1e');
  fill(p, 0, 3, w, 1, '#2b1a16');
  for (let y = 4; y < 9; y++) for (let x = 0; x < w; x++) p.set(x, y, mix(p.get(x, y) ?? '#000000', '#2b1a16', (9 - y) * 0.06), 'bg', 0);
  // 양옆 그림자
  for (let y = 4; y < F; y++)
    for (const [x, t] of [
      [0, 0.3],
      [1, 0.15],
      [w - 1, 0.3],
      [w - 2, 0.15],
    ] as const)
      p.set(x, y, mix(p.get(x, y) ?? '#000000', '#2b1a16', t), 'bg', 0);
  return F;
}

/** 따뜻한 빛 웅덩이 */
function glow(p: Pix, cx: number, cy: number, r: number, color = '#ffe2a0', strength = 0.2): void {
  for (let y = Math.max(0, cy - r); y < Math.min(p.h, cy + r); y++)
    for (let x = Math.max(0, cx - r); x < Math.min(p.w, cx + r); x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / r;
      if (d >= 1) continue;
      const c = p.get(x, y);
      if (!c || !c.startsWith('#')) continue;
      // 띠 모양으로 (도트다운 단계)
      const band = d < 0.3 ? 1 : d < 0.6 ? 0.55 : 0.22;
      p.set(x, y, mix(c, color, strength * band), p.m[p.i(x, y)] ?? 'bg', p.z[p.i(x, y)] ?? 0);
    }
}

// ---------- 가구 ----------
function windowObj(w: number, h: number, night: boolean): Pix {
  return obj(w, h, { frame: '#6a4128', sill: '#8a5a36' }, (g, p) => {
    g.rect(0, 0, w, h, 'frame', 1, { flat: true });
    const top = night ? '#1f2a55' : '#3c4b8f';
    const bot = night ? '#4a4f86' : '#f0a868';
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) p.set(x + 1, y + 1, mix(top, bot, (y - 2) / (h - 5)), 'glass', 2);
    p.mat('glass', '#3c4b8f');
    p.noEdge.add('glass|*');
    g.line(Math.floor(w / 2), 2, Math.floor(w / 2), h - 2, '#6a4128', 'frame', 3);
    g.line(2, Math.floor(h / 2), w - 2, Math.floor(h / 2), '#6a4128', 'frame', 3);
    // 달과 별
    g.dot(w - 6, 5, '#fff3c4', 4);
    g.dot(w - 7, 5, '#fff3c4', 4);
    g.dot(w - 6, 6, '#fff3c4', 4);
    g.dot(w - 7, 6, '#f2dc9a', 4);
    if (night) for (const [x, y] of [[4, 4], [9, 8], [5, 12], [w - 9, 11]] as const) g.dot(x, y, '#e8e4ff', 4);
    g.rect(-1, h - 1, w + 2, 2, 'sill', 4);
  });
}

function bookshelf(w: number, h: number, shelves: number): Pix {
  const books = ['#a8343a', '#2a7d74', '#d9a441', '#6b4fa3', '#3f6f9a', '#8a5a36'];
  return obj(w, h, { shelf: '#6a4128', back: '#3b2418', b0: books[0]!, b1: books[1]!, b2: books[2]!, b3: books[3]!, b4: books[4]!, b5: books[5]! }, (g) => {
    g.rect(0, 0, w, h, 'shelf', 1, { flat: true });
    const inner = (h - 2) / shelves;
    for (let s = 0; s < shelves; s++) {
      const y = 2 + s * inner;
      g.rect(2, y, w - 4, inner - 2, 'back', 2, { flat: true });
      let x = 2.5;
      let k = s * 3;
      while (x < w - 4) {
        const bw = 2 + ((k * 7) % 3);
        const bh = inner - 3 - ((k * 5) % 4);
        if (x + bw > w - 2.5) break;
        if (k % 7 === 5) {
          // 기울어진 책
          g.poly(
            [
              [x, y + inner - 2],
              [x + bw, y + inner - 2],
              [x + bw + 2, y + inner - 2 - bh + 1],
              [x + 2, y + inner - 2 - bh + 1],
            ],
            `b${k % 6}`,
            3,
          );
          x += bw + 2.5;
        } else {
          g.rect(x, y + inner - 2 - bh, bw, bh, `b${k % 6}`, 3);
          x += bw + 0.5;
        }
        k++;
      }
    }
  });
}

function table(w: number, h: number, wood = '#94603a'): Pix {
  return obj(w, h, { top: wood, leg: mix(wood, '#2b1a16', 0.25) }, (g) => {
    g.rect(0, 0, w, 3, 'top', 2);
    g.rect(2, 3, 2.5, h - 3, 'leg', 1);
    g.rect(w - 4.5, 3, 2.5, h - 3, 'leg', 1);
    g.rect(1, 3, w - 2, 1.5, 'leg', 1, { flat: true });
  });
}

function candleObj(): Pix {
  return obj(3, 6, { wax: '#f3ead2', dish: '#c9a05a' }, (g) => {
    g.rect(0.5, 0, 2, 5, 'wax', 2, { light: false });
    g.rect(-1, 5, 5, 1, 'dish', 3, { flat: true });
  });
}

function scrollObj(w: number): Pix {
  return obj(w, 3, { paper: '#efdcae', end: '#c79a5c' }, (g) => {
    g.rect(1, 0, w - 2, 3, 'paper', 1, { light: false });
    g.rect(0, 0, 1.5, 3, 'end', 2);
    g.rect(w - 1.5, 0, 1.5, 3, 'end', 2);
  });
}

function rug(p: Pix, x: number, y: number, w: number, h: number, base: string, trim: string): void {
  fill(p, x, y, w, h, (xx, yy) => {
    const lx = xx - x;
    const ly = yy - y;
    if (ly === 0 || ly === h - 1) return mix(base, '#1c0f14', 0.35);
    if (ly === 1 || ly === h - 2) return trim;
    return (lx + ly) % 6 === 0 ? mix(base, trim, 0.4) : base;
  });
  // 술
  for (let xx = x; xx < x + w; xx += 2) (p.set(xx, y + h, trim, 'bg', 1), p.set(xx, y - 1, trim, 'bg', 1));
}

// ---------- 방마다 ----------
type RoomPainter = (p: Pix, w: number, h: number, fg: Pix) => void;

const ROOM_PAINT: Record<RoomId, RoomPainter> = {
  office(p, w, h, fg) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => wallpaper(q, 0, 0, ww, hh, '#6e3540', '#80434d', 'diamonds'),
      wainscot: { h: 18, color: '#6b4128' },
      floor: (q, y, ww) => planksH(q, 0, y, ww, FLOOR_H, '#7b4b2c'),
    });
    rug(p, 126, F + 2, 146, 7, '#9b2f38', '#e0b04a');
    // 길드 깃발: 방패와 별 (오리지널 문장)
    put(
      p,
      obj(26, 40, { cloth: '#a8343a', gold: '#e9c46a', rod: '#6a4128', shield: '#2f4f7a' }, (g) => {
        g.rect(-2, 0, 30, 2.4, 'rod', 3);
        g.poly(
          [
            [1, 2],
            [25, 2],
            [25, 40],
            [13, 33],
            [1, 40],
          ],
          'cloth',
          1,
        );
        g.poly(
          [
            [3, 4],
            [23, 4],
            [23, 6],
            [3, 6],
          ],
          'gold',
          2,
          { flat: true },
        );
        g.poly(
          [
            [6, 10],
            [20, 10],
            [20, 19],
            [13, 26],
            [6, 19],
          ],
          'shield',
          2,
        );
        g.poly(
          [
            [13, 11.5],
            [14.4, 15.5],
            [18.4, 15.6],
            [15.2, 18],
            [16.4, 22],
            [13, 19.6],
            [9.6, 22],
            [10.8, 18],
            [7.6, 15.6],
            [11.6, 15.5],
          ],
          'gold',
          3,
        );
      }),
      12,
      6,
    );
    // 풍경화 액자
    put(
      p,
      obj(34, 24, { frame: '#c9a05a', sky: '#7fa7c9', hill: '#5e8a4e', far: '#8aa9b8', snow: '#f4f1ea' }, (g) => {
        g.rect(0, 0, 34, 24, 'frame', 1, { flat: true });
        g.rect(2, 2, 30, 20, 'sky', 2, { flat: true });
        g.poly(
          [
            [2, 17],
            [12, 6],
            [20, 14],
            [26, 9],
            [32, 15],
            [32, 22],
            [2, 22],
          ],
          'far',
          3,
        );
        g.poly(
          [
            [10, 8.4],
            [12, 6],
            [14, 8.4],
          ],
          'snow',
          4,
          { flat: true },
        );
        g.poly(
          [
            [2, 22],
            [2, 18],
            [14, 15],
            [24, 18],
            [32, 16],
            [32, 22],
          ],
          'hill',
          4,
        );
      }, ['snow|*']),
      136,
      12,
    );
    // 트로피 선반
    put(
      p,
      obj(40, 16, { shelf: '#6a4128', gold: '#e9c46a', silver: '#c9d1d9' }, (g) => {
        g.rect(0, 13, 40, 3, 'shelf', 1);
        g.poly(
          [
            [4, 3],
            [12, 3],
            [10, 9],
            [9, 9],
            [9, 11],
            [11, 13],
            [5, 13],
            [7, 11],
            [7, 9],
            [6, 9],
          ],
          'gold',
          2,
        );
        g.rect(18, 4, 6, 9, 'silver', 2);
        g.ellipse(21, 4, 3, 1.4, 'silver', 3);
        g.ellipse(32, 9, 4, 4, 'gold', 2);
        g.rect(30, 12, 4, 1.5, 'shelf', 3, { flat: true });
      }),
      186,
      22,
    );
    put(p, windowObj(26, 34, true), 240, 8);
    // 의자 등받이 (길드장 뒤)
    put(
      p,
      obj(26, 30, { chair: '#7a2f36', wood: '#5b3a24', gold: '#e9c46a' }, (g) => {
        g.rect(0, 2, 26, 28, 'wood', 1);
        g.rect(3, 5, 20, 22, 'chair', 2);
        g.ellipse(13, 2, 6, 3, 'gold', 3);
      }),
      ANCHORS.gm.x - 13,
      28,
    );
    // 책상 (앞에 그린다: 길드장의 아랫몸을 가린다)
    const d = ANCHORS.desk;
    fg.blit(
      obj(d.w, d.h, { top: '#8b5a36', panel: '#6e4429', gold: '#e9c46a', paper: '#f6ecd4' }, (g) => {
        g.rect(0, 0, d.w, 4, 'top', 3);
        g.rect(2, 4, d.w - 4, d.h - 4, 'panel', 2);
        g.rect(8, 8, 24, 11, 'panel', 3, { shadowAt: 0.2 });
        g.rect(d.w - 32, 8, 24, 11, 'panel', 3, { shadowAt: 0.2 });
        g.rect(18, 12, 4, 2, 'gold', 4, { flat: true });
        g.rect(d.w - 22, 12, 4, 2, 'gold', 4, { flat: true });
        g.rect(28, -3, 12, 3, 'paper', 4, { light: false });
        g.rect(31, -4.5, 10, 2, 'paper', 5, { light: false });
      }),
      d.x - 1,
      d.y - 1,
      5,
    );
    fg.blit(candleObj(), ANCHORS.officeCandle.x - 2, ANCHORS.officeCandle.y + 1, 6);
    glow(p, ANCHORS.officeCandle.x, ANCHORS.officeCandle.y, 30);
  },

  inn(p, w, h) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => planksV(q, 0, 0, ww, hh, '#7a5640', 8),
      floor: (q, y, ww) => planksH(q, 0, y, ww, FLOOR_H, '#6e4429'),
    });
    put(p, windowObj(30, 26, true), 70, 9);
    // 침대: 머리맡이 왼쪽 (누운 길드원의 머리 쪽)
    for (const cx of ANCHORS.beds) {
      const x0 = cx - 18;
      put(
        p,
        obj(40, 22, { wood: '#8a5a36', sheet: '#f1eadb', quilt: '#5b7fb5', pillow: '#fbf6ea' }, (g) => {
          g.rect(0, 0, 4, 22, 'wood', 1);
          g.rect(36, 9, 4, 13, 'wood', 1);
          g.rect(3, 12, 34, 5, 'sheet', 2, { light: false });
          g.rect(3, 16, 34, 3, 'wood', 2);
          g.rect(4, 7, 9, 5, 'pillow', 3, { light: false });
          g.rect(16, 12, 20, 4, 'quilt', 3);
        }),
        x0,
        F - 15,
      );
    }
    // 협탁과 등
    put(
      p,
      obj(16, 16, { wood: '#8a5a36', brass: '#d6a23e' }, (g) => {
        g.rect(0, 6, 16, 10, 'wood', 1);
        g.rect(2, 9, 12, 3, 'wood', 2, { shadowAt: 0.1 });
        g.rect(6, 0, 4, 6, 'brass', 2);
      }),
      163,
      F - 16,
    );
    // 벽시계
    put(
      p,
      obj(14, 14, { wood: '#6a4128', face: '#f4e9d0' }, (g) => {
        g.ellipse(7, 7, 7, 7, 'wood', 1);
        g.ellipse(7, 7, 5, 5, 'face', 2, { light: false });
        g.line(7, 7, 7, 3.5, '#3b2a33', 'face', 3);
        g.line(7, 7, 9.5, 8.5, '#3b2a33', 'face', 3);
      }),
      164,
      14,
    );
    glow(p, ANCHORS.innLamp.x, ANCHORS.innLamp.y - 4, 34, '#ffd98a', 0.22);
  },

  strategy(p, w, h) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => bricks(q, 0, 0, ww, hh, '#e1c895', 14, 7),
      wainscot: { h: 16, color: '#8a5a36' },
      floor: (q, y, ww) => planksH(q, 0, y, ww, FLOOR_H, '#7b4b2c'),
    });
    // 작전 지도
    put(
      p,
      obj(54, 34, { board: '#7a5030', parch: '#efdcae', sea: '#9cc0c8', land: '#c9b27a', red: '#b23a3a' }, (g) => {
        g.rect(0, 0, 54, 34, 'board', 1, { flat: true });
        g.rect(2, 2, 50, 30, 'parch', 2, { flat: true });
        g.poly(
          [
            [4, 4],
            [20, 4],
            [16, 12],
            [6, 16],
            [4, 12],
          ],
          'sea',
          3,
          { flat: true },
        );
        g.poly(
          [
            [26, 10],
            [40, 6],
            [48, 14],
            [44, 26],
            [30, 28],
            [24, 20],
          ],
          'land',
          3,
          { flat: true },
        );
        for (const [x, y] of [[8, 27], [12, 24], [16, 22], [20, 23], [24, 21], [28, 19], [32, 17], [36, 15]] as const) g.dot(x, y, '#b23a3a', 4);
        g.line(39, 11, 43, 15, '#b23a3a', 'red', 5);
        g.line(43, 11, 39, 15, '#b23a3a', 'red', 5);
      }, ['sea|*', 'land|*']),
      8,
      10,
    );
    put(p, bookshelf(26, 58, 3), 126, F - 58);
    // 작업 탁자와 두루마리
    put(p, table(50, 15), 72, F - 15);
    put(p, scrollObj(12), 80, F - 18);
    put(p, scrollObj(9), 94, F - 17);
    put(p, candleObj(), ANCHORS.strategyCandle.x - 2, ANCHORS.strategyCandle.y + 1);
    glow(p, ANCHORS.strategyCandle.x, ANCHORS.strategyCandle.y, 30);
  },

  workshop(p, w, h) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => bricks(q, 0, 0, ww, hh, '#7a6a5e', 12, 6),
      floor: (q, y, ww) => tiles(q, 0, y, ww, FLOOR_H, '#5e5048', 11),
    });
    // 화덕: 돌 아궁이와 굴뚝. 불은 화면에서 얹는다
    put(
      p,
      obj(40, F - 4, { stone: '#8a7466', dark: '#2a1c1c', hood: '#5a4a48' }, (g) => {
        g.rect(8, 0, 24, 24, 'hood', 1);
        g.poly(
          [
            [2, 24],
            [38, 24],
            [36, 30],
            [4, 30],
          ],
          'hood',
          2,
        );
        g.rect(2, 30, 36, F - 34, 'stone', 1);
        g.rect(9, 42, 22, F - 49, 'dark', 2, { flat: true });
      }, ['dark|*']),
      4,
      4,
    );
    glow(p, 24, 62, 30, '#ffb066', 0.26);
    // 도구 걸이
    put(
      p,
      obj(38, 22, { board: '#6a4128', iron: '#9aa6b2', wood: '#9a6b3f' }, (g) => {
        g.rect(0, 0, 38, 3, 'board', 1);
        for (const x of [5, 15, 25, 33]) g.rect(x, 3, 1.6, 12, 'wood', 2);
        g.rect(2.5, 13, 6.4, 3.4, 'iron', 3);
        g.rect(13, 13, 6, 6, 'iron', 3);
        g.poly(
          [
            [22, 15],
            [28, 15],
            [25, 22],
          ],
          'iron',
          3,
        );
        g.rect(31, 13, 5, 3, 'iron', 3);
      }),
      54,
      14,
    );
    // 모루: 도른이 오른쪽으로 내리친다
    put(
      p,
      obj(22, 14, { iron: '#5b6470', block: '#6a4128' }, (g) => {
        g.poly(
          [
            [0, 0],
            [22, 0],
            [22, 2],
            [17, 4],
            [15, 4],
            [15, 7],
            [7, 7],
            [7, 4],
            [3, 3],
          ],
          'iron',
          2,
        );
        g.rect(4, 7, 14, 7, 'block', 1);
      }),
      106,
      F - 6,
    );
    // 물통
    put(
      p,
      obj(16, 18, { wood: '#8a5a36', band: '#4b4f57', water: '#4f7fa3' }, (g) => {
        g.rect(0, 0, 16, 18, 'wood', 1);
        g.rect(0, 4, 16, 2, 'band', 2, { flat: true });
        g.rect(0, 13, 16, 2, 'band', 2, { flat: true });
        g.rect(1, 0, 14, 1.5, 'water', 3, { flat: true });
      }),
      134,
      F - 14,
    );
  },

  appraisal(p, w, h) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => wallpaper(q, 0, 0, ww, hh, '#5a4676', '#66528a', 'stripes'),
      wainscot: { h: 16, color: '#6a4128' },
      floor: (q, y, ww) => planksH(q, 0, y, ww, FLOOR_H, '#7b4b2c'),
    });
    // 보석과 물약 선반
    put(
      p,
      obj(46, 26, { shelf: '#6a4128', r: '#d6455b', g: '#4fa36b', b: '#4f7fd6', y: '#e9c46a', glass: '#bfe3f0' }, (g) => {
        g.rect(0, 11, 46, 2.4, 'shelf', 1);
        g.rect(0, 24, 46, 2.4, 'shelf', 1);
        g.ellipse(6, 8, 3, 3, 'r', 2);
        g.ellipse(16, 8.5, 2.6, 2.6, 'g', 2);
        g.rect(23, 3, 5, 8, 'glass', 2);
        g.ellipse(34, 8, 3, 3, 'b', 2);
        g.ellipse(42, 9, 2, 2, 'y', 2);
        g.rect(4, 17, 6, 7, 'b', 2);
        g.rect(14, 19, 8, 5, 'y', 2);
        g.ellipse(30, 20, 4, 4, 'r', 2);
        g.rect(38, 16, 5, 8, 'g', 2);
      }),
      86,
      12,
    );
    // 감정 탁자와 저울
    put(p, table(58, 16, '#6a4a8a'), 6, F - 16);
    put(
      p,
      obj(34, 30, { brass: '#d6a23e' }, (g) => {
        g.rect(16, 4, 2, 24, 'brass', 1, { flat: true });
        g.rect(12, 27, 10, 3, 'brass', 2);
        g.rect(3, 4, 28, 1.6, 'brass', 2, { flat: true });
        g.line(5, 5, 2, 14, '#a8782a', 'brass', 3);
        g.line(5, 5, 8, 14, '#a8782a', 'brass', 3);
        g.line(29, 5, 26, 14, '#a8782a', 'brass', 3);
        g.line(29, 5, 32, 14, '#a8782a', 'brass', 3);
        g.ellipse(5, 14.5, 4.6, 1.6, 'brass', 3);
        g.ellipse(29, 14.5, 4.6, 1.6, 'brass', 3);
        g.ellipse(17, 3, 1.6, 1.6, 'brass', 3);
      }),
      18,
      F - 46,
    );
  },

  reception(p, w, h) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => planksV(q, 0, 0, ww, hh, '#9a6a42', 8),
      floor: (q, y, ww) => planksH(q, 0, y, ww, FLOOR_H, '#7b4b2c'),
    });
    // 의뢰 게시판 (코르크). 의뢰서는 화면에서 얹는다
    put(
      p,
      obj(72, 46, { frame: '#5b3a24', cork: '#b7895a', note: '#f6ecd4', note2: '#efe0b8', pin: '#d6455b' }, (g) => {
        g.rect(0, 0, 72, 46, 'frame', 1, { flat: true });
        g.rect(3, 3, 66, 40, 'cork', 2, { flat: true });
        g.rect(52, 6, 12, 14, 'note2', 3, { light: false });
        g.rect(50, 24, 14, 12, 'note', 3, { light: false });
        g.dot(58, 7, '#d6455b', 5);
        g.dot(57, 25, '#4f7fd6', 5);
      }),
      6,
      8,
    );
    // 접수 카운터
    put(
      p,
      obj(62, 22, { top: '#8b5a36', panel: '#6e4429' }, (g) => {
        g.rect(0, 0, 62, 4, 'top', 2);
        g.rect(2, 4, 58, 18, 'panel', 1);
        for (const x of [8, 22, 36, 50]) g.rect(x, 8, 8, 10, 'panel', 2, { shadowAt: 0.2 });
      }),
      88,
      F - 20,
    );
    // 화분
    put(
      p,
      obj(14, 22, { pot: '#b5652d', leaf: '#4f8a4a' }, (g) => {
        g.ellipse(7, 7, 6, 6, 'leaf', 1);
        g.ellipse(3, 11, 3, 4, 'leaf', 1);
        g.ellipse(11, 11, 3, 4, 'leaf', 1);
        g.poly(
          [
            [2, 13],
            [12, 13],
            [11, 22],
            [3, 22],
          ],
          'pot',
          2,
        );
      }),
      138,
      F - 20,
    );
    // 등잔
    put(
      p,
      obj(8, 12, { brass: '#d6a23e', glass: '#ffe7a3' }, (g) => {
        g.rect(1, 2, 6, 8, 'glass', 2, { light: false });
        g.rect(0, 0, 8, 2, 'brass', 3);
        g.rect(0, 10, 8, 2, 'brass', 3);
      }),
      110,
      14,
    );
    glow(p, 114, 20, 26, '#ffe2a0', 0.2);
  },

  testing(p, w, h) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => tiles(q, 0, 0, ww, hh, '#6f8a78', 10),
      floor: (q, y, ww) => tiles(q, 0, y, ww, FLOOR_H, '#56625a', 11),
    });
    // 실험대와 플라스크 (거품은 화면에서)
    put(
      p,
      obj(58, 18, { top: '#6b7b8c', leg: '#3f4b58' }, (g) => {
        g.rect(0, 0, 58, 4, 'top', 2);
        g.rect(2, 4, 54, 14, 'leg', 1);
        g.rect(6, 7, 20, 8, 'leg', 2, { shadowAt: 0.2 });
        g.rect(32, 7, 20, 8, 'leg', 2, { shadowAt: 0.2 });
      }),
      6,
      F - 18,
    );
    put(
      p,
      obj(46, 16, { a: '#9ad1d4', b: '#f4a261', c: '#c5e1a5', glass: '#dbeef0' }, (g) => {
        g.rect(4, 2, 5, 3, 'glass', 1);
        g.rect(2, 5, 9, 11, 'a', 2);
        g.rect(19, 6, 3, 3, 'glass', 1);
        g.rect(17, 9, 7, 7, 'b', 2);
        g.rect(34, 2, 3, 5, 'glass', 1);
        g.ellipse(35.5, 11, 6, 5, 'c', 2);
      }),
      12,
      F - 34,
    );
    // 허수아비 과녁
    put(
      p,
      obj(22, 40, { wood: '#8a5a36', straw: '#d9b45a', cloth: '#b5523a', target: '#f4ead2', red: '#c0392b' }, (g) => {
        g.rect(10, 8, 2.4, 32, 'wood', 1);
        g.rect(1, 14, 20, 2.4, 'wood', 1);
        g.ellipse(11, 6, 5, 5, 'straw', 2);
        g.rect(5, 16, 12, 12, 'cloth', 2);
        g.ellipse(11, 22, 4, 4, 'target', 3, { flat: true });
        g.ellipse(11, 22, 2, 2, 'red', 4, { flat: true });
      }, ['target|*', 'red|*']),
      124,
      F - 34,
    );
  },

  vault(p, w, h) {
    const F = shell(p, w, h, {
      wall: (q, ww, hh) => bricks(q, 0, 0, ww, hh, '#8a7040', 16, 8),
      floor: (q, y, ww) => tiles(q, 0, y, ww, FLOOR_H, '#6a5434', 11),
    });
    // 둥근 금고 문
    put(
      p,
      obj(46, 46, { steel: '#9aa3ad', rim: '#6b7480', hub: '#d6a23e' }, (g) => {
        g.ellipse(23, 23, 23, 23, 'rim', 1);
        g.ellipse(23, 23, 19, 19, 'steel', 2);
        for (let a = 0; a < 6; a++) {
          const t = (a * Math.PI) / 3;
          g.capsule(23, 23, 23 + Math.cos(t) * 13, 23 + Math.sin(t) * 13, 1.2, 'rim', 3);
        }
        g.ellipse(23, 23, 5, 5, 'hub', 4);
        for (let a = 0; a < 8; a++) {
          const t = (a * Math.PI) / 4;
          g.dot(23 + Math.cos(t) * 21, 23 + Math.sin(t) * 21, '#d8dee6', 5);
        }
      }),
      104,
      F - 50,
    );
    // 금화 더미
    put(
      p,
      obj(30, 10, { gold: '#e9c46a' }, (g) => {
        g.ellipse(10, 9, 10, 6, 'gold', 1);
        g.ellipse(22, 9.5, 8, 4.5, 'gold', 1);
        for (const [x, y] of [[6, 5], [12, 4], [20, 7], [9, 7], [25, 7]] as const) g.dot(x, y, '#fff3b0', 3);
      }),
      64,
      F - 4,
    );
    // 보석 선반
    put(
      p,
      obj(40, 14, { shelf: '#6a4128', r: '#d6455b', b: '#4f7fd6', g: '#4fa36b', gold: '#e9c46a' }, (g) => {
        g.rect(0, 11, 40, 3, 'shelf', 1);
        g.ellipse(6, 8, 3, 3, 'r', 2);
        g.poly(
          [
            [13, 11],
            [17, 3],
            [21, 11],
          ],
          'gold',
          2,
        );
        g.ellipse(28, 8, 3, 3, 'b', 2);
        g.ellipse(36, 9, 2.4, 2.4, 'g', 2);
      }),
      40,
      14,
    );
  },
};

/** 지붕: 기와와 간판(글씨는 화면에서) */
function roof(p: Pix): void {
  const top = 0;
  const bottom = 16;
  const tile = '#8a3b2c';
  const tileD = mix(tile, '#1c0f14', 0.35);
  const tileL = mix(tile, '#ffd9a0', 0.18);
  for (let y = top; y < bottom; y++) {
    const t = (y - top) / (bottom - top);
    const x0 = Math.round(26 - t * 22);
    const x1 = ART_W - x0;
    for (let x = x0; x < x1; x++) {
      const row = Math.floor(y / 4);
      const k = (x + (row % 2) * 4) % 8;
      const ky = y % 4;
      const col = ky === 3 ? tileD : k === 0 ? tileD : ky === 0 && k < 5 ? tileL : tile;
      p.set(x, y, col, 'bg', 0);
    }
  }
  // 처마
  for (let x = 2; x < ART_W - 2; x++) {
    p.set(x, bottom, '#5b3a24', 'bg', 1);
    p.set(x, bottom + 1, '#2b1a16', 'bg', 1);
  }
  // 간판
  const sx = 186;
  const sw = 128;
  for (let y = 2; y < 15; y++)
    for (let x = sx; x < sx + sw; x++) {
      const edge = y === 2 || y === 14 || x === sx || x === sx + sw - 1;
      const col = edge ? '#2b1a16' : y === 3 ? '#a8784a' : (y - 3) % 4 === 0 ? '#6e4a2e' : '#8a5f3a';
      p.set(x, y, col, 'bg', 2);
    }
  for (const x of [sx + 4, sx + sw - 5]) (p.set(x, 5, '#e9c46a', 'bg', 3), p.set(x, 11, '#e9c46a', 'bg', 3));
}

/** 바깥벽 (목조 골조와 돌) */
function facade(p: Pix): void {
  bricks(p, 0, 17, ART_W, ART_H - 17, '#5a4a52', 14, 7, '#3a2e36');
  // 층 들보
  for (const y of [106, 211, 310])
    for (let x = 2; x < ART_W - 2; x++) {
      p.set(x, y, '#2b1a16', 'bg', 1);
      for (let k = 1; k < 5; k++) p.set(x, y + k, k === 1 ? '#7a5236' : (x % 24 === 0 ? '#3b2418' : '#5b3a24'), 'bg', 1);
      p.set(x, y + 5, '#2b1a16', 'bg', 1);
    }
  // 기둥
  for (const x of [2, 166, 328, 294, 490, 4])
    for (let y = 17; y < ART_H; y++) {
      if (x === 4 || x === 294) continue;
      for (let k = 0; k < 6; k++) p.set(x + k, y, k === 0 || k === 5 ? '#2b1a16' : k === 1 ? '#7a5236' : '#5b3a24', 'bg', 1);
    }
}

export interface BuildingArt {
  back: Pix;
  /** 길드장 책상처럼 사람 앞에 오는 것 (방 좌표가 아니라 전체 좌표) */
  front: Pix;
}

/** 건물 전체 */
export function drawBuilding(): BuildingArt {
  const back = new Pix(ART_W, ART_H);
  const front = new Pix(ART_W, ART_H);
  // 밤하늘
  for (let y = 0; y < 18; y++) for (let x = 0; x < ART_W; x++) back.set(x, y, mix('#2a2140', '#4a3350', y / 18), 'bg', 0);
  facade(back);
  roof(back);
  for (const [id, r] of Object.entries(ROOM_ART) as [RoomId, ArtRect][]) {
    const room = new Pix(r.w, r.h);
    const fg = new Pix(r.w, r.h);
    ROOM_PAINT[id](room, r.w, r.h, fg);
    back.blit(room, r.x, r.y, 2, 'bg');
    front.blit(fg, r.x, r.y, 2, 'bg');
    // 방 테두리: 안쪽으로 어두운 선
    for (let x = r.x - 1; x <= r.x + r.w; x++) (back.set(x, r.y - 1, '#2b1a16', 'bg', 3), back.set(x, r.y + r.h, '#2b1a16', 'bg', 3));
    for (let y = r.y - 1; y <= r.y + r.h; y++) (back.set(r.x - 1, y, '#2b1a16', 'bg', 3), back.set(r.x + r.w, y, '#2b1a16', 'bg', 3));
  }
  return { back, front };
}
