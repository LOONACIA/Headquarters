// 길드원 도트 (32px 2등신, 색 외곽선). 몸 매개변수(Rig)를 받아 프레임 하나를 그리고, 몸짓마다 프레임 순서를 정한다.
// 오리지널 캐릭터다: 회사 로고·마스코트나 기존 작품의 캐릭터를 흉내 내지 않는다 (ui-concept 3, 9절).
import type { Pose } from '../../shared/scene.js';
import { DETAIL, innerEdges, outline, Painter, Pix } from './engine.js';

/** 프레임 크기 (화소). 32 단위 캐릭터를 (OX, OY)에 놓는다. 발바닥은 y≈40 */
export const FRAME = 42;
const OX = 5;
const OY = 8;
export const FOOT_Y = 40;

const SKIN = '#f6d0ae';
const SKIN_RAMP = { outline: '#7a3f36', dark: '#e3a58a', light: '#fde4cc', hi: '#fff1e2' };
const EYE = '#3b2547';
const EYE_D = '#24142a';
const LASH = '#2a1828';
const BLUSH = '#f19c86';
const MOUTH = '#a8473a';
const MOUTH_D = '#6e2a2a';
const TONGUE = '#e0766a';
const SHADOW = 'rgba(40,20,30,0.28)';

type Feet = 'stand' | 'stepL' | 'stepR';
type Arm = 'down' | 'front' | 'up' | 'chin' | 'raise' | 'side' | 'hammerUp' | 'hammerDown' | 'lens' | 'lensUp' | 'lensUp2' | 'write' | 'write2' | 'hold';
type Eyes = 'open' | 'closed' | 'happy' | 'down' | 'up' | 'left' | 'right' | 'sleep' | 'squint';
type Mouth = 'dot' | 'open' | 'smile' | 'flat' | 'o';
type PropShow = 'rest' | 'none' | 'scrollOpen' | 'hammerUp' | 'hammerDown' | 'spark' | 'lensUp' | 'lensUp2' | 'write' | 'write2';

export interface Rig {
  /** 몸 전체 높이 (음수: 위로) */
  y: number;
  /** 머리만 더 내림 (끄덕임, 숨쉬기) */
  head: number;
  feet: Feet;
  armL: Arm;
  armR: Arm;
  eyes: Eyes;
  mouth: Mouth;
  prop: PropShow;
  /** 덮는 이불 (여관에서 잘 때) */
  blanket?: boolean;
}

/** 직무에 따라 드는 소품 */
export type PropKind = 'scroll' | 'hammer' | 'lens' | 'none';

export function propOf(duties: readonly string[]): PropKind {
  const d = duties[0];
  if (d === 'design') return 'scroll';
  if (d === 'implement') return 'hammer';
  if (d === 'verify') return 'lens';
  return 'none';
}

interface CharDef {
  mats: Record<string, string>;
  outfit: { robe: string; trim?: string; apron?: string; boots: string };
  hairBack(g: Painter): void;
  hairFront(g: Painter, p: Pix): void;
  front: string[];
  brows?: boolean;
  monocle?: boolean;
  noEdge?: string[];
}

const DEFS: Record<string, CharDef> = {
  // 엘린: 긴 갈색 머리, 호박색 로브, 귀 뒤의 깃펜. 차분한 전략가
  'claude-code': {
    mats: { hairB: '#6e3f2a', hairF: '#7d4a30', robe: '#de8f34', trim: '#f4e2bd', boots: '#5b3a2b', quill: '#f7f1e6' },
    outfit: { robe: 'robe', trim: 'trim', boots: 'boots' },
    hairBack(g) {
      g.ellipse(16, 11.2, 10.6, 9.9, 'hairB', 1);
      g.poly(
        [
          [5.6, 11],
          [26.4, 11],
          [27, 24.5],
          [24.4, 27],
          [7.6, 27],
          [5, 24.5],
        ],
        'hairB',
        1,
      );
    },
    hairFront(g, p) {
      const bang = (x: number, y: number) => y < 8.6 + (Math.floor(x / 2.6) % 2 ? 1.6 : 0) - (Math.abs(x - 16) < 1.2 ? 2.4 : 0);
      g.ellipse(16, 11.2, 10.2, 9.5, 'hairF', 20, { clip: bang });
      g.line(11.2, 4.4, 14.6, 3.2, p.ramp('hairF').light, 'hairF', 22);
      g.line(17.4, 3.2, 20.8, 4.4, p.ramp('hairF').light, 'hairF', 22);
      g.ellipse(6.9, 15.5, 1.9, 6.2, 'hairF', 21);
      g.ellipse(25.1, 15.5, 1.9, 6.2, 'hairF', 21);
      // 깃펜 (오른쪽 귀 뒤)
      g.poly(
        [
          [24.2, 12.6],
          [27.4, 3.2],
          [29.2, 4.0],
          [25.6, 13.2],
        ],
        'quill',
        8,
      );
      g.line(24.6, 13.6, 25.6, 11.0, '#8a6a4a', 'quill', 9);
    },
    front: ['hairF'],
    noEdge: ['trim|*'],
  },
  // 도른: 삐죽 머리, 청록 머리띠, 가죽 앞치마. 말수 적은 대장장이
  codex: {
    mats: { hairB: '#363c5c', hairF: '#434b6e', band: '#2a9d8f', robe: '#3f6f74', apron: '#8b5a3c', boots: '#4a3326' },
    outfit: { robe: 'robe', apron: 'apron', boots: 'boots' },
    hairBack(g) {
      g.ellipse(16, 11.2, 10.0, 7.8, 'hairB', 1);
      for (const [x, hgt, lean] of [
        [6.6, 4.2, -2.2],
        [10.4, 1.6, -1.2],
        [14.6, 0.6, -0.4],
        [18.8, 0.8, 0.6],
        [22.8, 1.8, 1.4],
        [26, 4.6, 2.4],
      ] as const)
        g.poly(
          [
            [x - 2.4, 8.6],
            [x + 2.4, 8.6],
            [x + lean, hgt],
          ],
          'hairB',
          1,
        );
    },
    hairFront(g) {
      g.ellipse(16, 10.6, 9.9, 8.4, 'hairF', 20, { clip: (x, y) => y < 7.4 + (Math.floor(x / 3) % 2 ? 1.2 : 0) });
      g.ellipse(16, 11.4, 9.6, 8.8, 'band', 22, { clip: (_x, y) => y >= 6.4 && y < 8.6, flat: true });
      g.poly(
        [
          [24.6, 7],
          [28.2, 8.6],
          [27.4, 12.2],
          [25.2, 9.2],
        ],
        'band',
        22,
      );
    },
    front: ['hairF', 'band'],
    brows: true,
  },
  // 미라: 라벤더 단발, 보라 로브, 외눈 안경. 깐깐한 감정사
  antigravity: {
    mats: { hairB: '#b9a6dc', hairF: '#c8b8e6', robe: '#7f5fc9', trim: '#e8c15a', boots: '#4b3552' },
    outfit: { robe: 'robe', trim: 'trim', boots: 'boots' },
    hairBack(g) {
      g.ellipse(16, 11.4, 10.7, 10.0, 'hairB', 1, { clip: (_x, y) => y < 18.4 });
      g.rect(5.4, 11.4, 21.2, 7.0, 'hairB', 1);
    },
    hairFront(g, p) {
      g.ellipse(16, 11.2, 10.3, 9.6, 'hairF', 20, { clip: (_x, y) => y < 9.4 });
      g.poly(
        [
          [5.4, 10.6],
          [8.4, 10.6],
          [8.6, 18.6],
          [5.0, 18.8],
        ],
        'hairF',
        21,
      );
      g.poly(
        [
          [23.6, 10.6],
          [26.6, 10.6],
          [27.0, 18.8],
          [23.4, 18.6],
        ],
        'hairF',
        21,
      );
      for (const x of [10.2, 14.4, 18.6, 22.4]) g.line(x, 3.6, x - 0.3, 6.6, p.ramp('hairF').dark, 'hairF', 22);
    },
    front: ['hairF'],
    monocle: true,
    noEdge: ['trim|*'],
  },
  // 길드장 (사용자): 붉은 망토와 금관
  'guild-master': {
    mats: { hairB: '#8a5a34', hairF: '#9a6a3e', robe: '#a8343a', trim: '#f5efe0', boots: '#3f2b2b', gold: '#f2c14e', gem: '#d6455b' },
    outfit: { robe: 'robe', trim: 'trim', boots: 'boots' },
    hairBack(g) {
      g.ellipse(16, 11.6, 10.0, 9.0, 'hairB', 1, { clip: (_x, y) => y < 16 });
    },
    hairFront(g) {
      g.ellipse(16, 11.4, 9.8, 8.8, 'hairF', 20, { clip: (x, y) => y < 8.4 + (Math.floor(x / 3.2) % 2 ? 1.0 : 0) });
      g.poly(
        [
          [9.6, 6.2],
          [22.4, 6.2],
          [23.2, 0.8],
          [19.6, 3.6],
          [16, 0.4],
          [12.4, 3.6],
          [8.8, 0.8],
        ],
        'gold',
        23,
      );
      g.ellipse(16, 3.8, 1.1, 1.1, 'gem', 24, { flat: true });
    },
    front: ['hairF', 'gold'],
    noEdge: ['trim|*', 'gem|*'],
  },
};

/** 모르는 길드원: 회색 로브, 수수한 머리 */
const FALLBACK: CharDef = {
  mats: { hairB: '#4a4048', hairF: '#574c55', robe: '#8c8c99', trim: '#d8d2c4', boots: '#45404a' },
  outfit: { robe: 'robe', trim: 'trim', boots: 'boots' },
  hairBack(g) {
    g.ellipse(16, 11.4, 10.0, 9.0, 'hairB', 1, { clip: (_x, y) => y < 15 });
  },
  hairFront(g) {
    g.ellipse(16, 11.2, 9.8, 8.8, 'hairF', 20, { clip: (x, y) => y < 8 + (Math.floor(x / 2.8) % 2 ? 1 : 0) });
  },
  front: ['hairF'],
  noEdge: ['trim|*'],
};

// ---------- 둘째 파티부터의 길드원 ----------
// 동시에 진행하는 의뢰마다 파티를 꾸린다 (shared/crowd.ts). 머리 모양은 위 넷(긴 머리, 삐죽 머리, 단발, 짧은 머리)을
// 다시 쓰고 색과 장신구를 바꾼다. 직무 표시는 집안마다 같다: 전략가는 깃펜, 대장장이는 머리띠와 앞치마, 감정사는 외눈 안경

type HairStyle = 'long' | 'spiky' | 'bob' | 'short';

interface Variant {
  style: HairStyle;
  /** 뒷머리, 앞머리 */
  hair: [string, string];
  robe: string;
  trim?: string;
  apron?: string;
  boots: string;
  band?: string;
  quill?: boolean;
  monocle?: boolean;
  brows?: boolean;
}

const HAIR_BACK: Record<HairStyle, (g: Painter) => void> = {
  long: DEFS['claude-code']!.hairBack,
  spiky: DEFS.codex!.hairBack,
  bob: DEFS.antigravity!.hairBack,
  short: FALLBACK.hairBack,
};

const HAIR_FRONT: Record<HairStyle, (g: Painter, p: Pix) => void> = {
  long(g, p) {
    const bang = (x: number, y: number) => y < 8.6 + (Math.floor(x / 2.6) % 2 ? 1.6 : 0) - (Math.abs(x - 16) < 1.2 ? 2.4 : 0);
    g.ellipse(16, 11.2, 10.2, 9.5, 'hairF', 20, { clip: bang });
    g.line(11.2, 4.4, 14.6, 3.2, p.ramp('hairF').light, 'hairF', 22);
    g.line(17.4, 3.2, 20.8, 4.4, p.ramp('hairF').light, 'hairF', 22);
    g.ellipse(6.9, 15.5, 1.9, 6.2, 'hairF', 21);
    g.ellipse(25.1, 15.5, 1.9, 6.2, 'hairF', 21);
  },
  spiky(g) {
    g.ellipse(16, 10.6, 9.9, 8.4, 'hairF', 20, { clip: (x, y) => y < 7.4 + (Math.floor(x / 3) % 2 ? 1.2 : 0) });
  },
  bob: DEFS.antigravity!.hairFront,
  short: FALLBACK.hairFront,
};

function variant(v: Variant): CharDef {
  const mats: Record<string, string> = { hairB: v.hair[0], hairF: v.hair[1], robe: v.robe, boots: v.boots };
  if (v.trim) mats.trim = v.trim;
  if (v.apron) mats.apron = v.apron;
  if (v.band) mats.band = v.band;
  if (v.quill) mats.quill = '#f7f1e6';
  return {
    mats,
    outfit: { robe: 'robe', ...(v.trim ? { trim: 'trim' } : {}), ...(v.apron ? { apron: 'apron' } : {}), boots: 'boots' },
    hairBack: HAIR_BACK[v.style],
    hairFront(g, p) {
      HAIR_FRONT[v.style](g, p);
      if (v.band) {
        g.ellipse(16, 11.4, 9.6, 8.8, 'band', 22, { clip: (_x, y) => y >= 6.4 && y < 8.6, flat: true });
        g.poly(
          [
            [24.6, 7],
            [28.2, 8.6],
            [27.4, 12.2],
            [25.2, 9.2],
          ],
          'band',
          22,
        );
      }
      if (v.quill) {
        g.poly(
          [
            [24.2, 12.6],
            [27.4, 3.2],
            [29.2, 4.0],
            [25.6, 13.2],
          ],
          'quill',
          8,
        );
        g.line(24.6, 13.6, 25.6, 11.0, '#8a6a4a', 'quill', 9);
      }
    },
    front: v.band ? ['hairF', 'band'] : ['hairF'],
    ...(v.brows ? { brows: true } : {}),
    ...(v.monocle ? { monocle: true } : {}),
    ...(v.trim ? { noEdge: ['trim|*'] } : {}),
  };
}

Object.assign(DEFS, {
  // 세나: 검은 단발, 귤색 로브
  'claude-code#1': variant({ style: 'bob', hair: ['#231c2a', '#2c2433'], robe: '#e07a3a', trim: '#f6e6c4', boots: '#4a2f2a', quill: true }),
  // 오렌: 붉은 삐죽 머리, 짙은 호박색 로브
  'claude-code#2': variant({ style: 'spiky', hair: ['#9e3826', '#b8442e'], robe: '#c9782c', trim: '#efd9a8', boots: '#4a3326', quill: true, brows: true }),
  // 하루: 짧은 금발, 모래빛 로브
  'claude-code#3': variant({ style: 'short', hair: ['#c9a862', '#e2c27a'], robe: '#e3a24a', trim: '#fbeed2', boots: '#5b3a2b', quill: true }),
  // 카이: 짧은 갈색 머리
  'codex#1': variant({ style: 'short', hair: ['#4a3020', '#5a3a26'], robe: '#3a7a6e', apron: '#7a4e34', boots: '#3a2a20', band: '#3fb5a0' }),
  // 테오: 검은 긴 머리
  'codex#2': variant({ style: 'long', hair: ['#1f1f26', '#2a2a30'], robe: '#356a7e', apron: '#94643f', boots: '#4a3326', band: '#2a9d8f' }),
  // 보라: 주황 단발, 짙은 눈썹
  'codex#3': variant({ style: 'bob', hair: ['#b06a30', '#c97a3a'], robe: '#4a7d6a', apron: '#6e4a36', boots: '#3f2f25', band: '#2ab0a0', brows: true }),
  // 노엘: 짧은 은발
  'antigravity#1': variant({ style: 'short', hair: ['#cfcfda', '#e6e6ee'], robe: '#6a5bb8', trim: '#e8c15a', boots: '#3f3352', monocle: true }),
  // 리타: 분홍 긴 머리
  'antigravity#2': variant({ style: 'long', hair: ['#d4849f', '#e89ab8'], robe: '#8e5fbf', trim: '#f0d070', boots: '#4b3552', monocle: true }),
  // 제드: 짙은 삐죽 머리
  'antigravity#3': variant({ style: 'spiky', hair: ['#2c2438', '#3a3048'], robe: '#6e4fa8', trim: '#d8b04a', boots: '#352a45', monocle: true, brows: true }),
} satisfies Record<string, CharDef>);

export const KNOWN_CHARACTERS = Object.keys(DEFS);

/** 손 위치 (32 단위). 어깨는 (10.4, 20.4), (21.6, 20.4) */
const HAND: Record<Arm, { L: [number, number]; R: [number, number] }> = {
  down: { L: [9.8, 25.6], R: [22.2, 25.6] },
  front: { L: [12.6, 24.6], R: [19.4, 24.6] },
  hold: { L: [11.2, 25.2], R: [20.8, 25.2] },
  up: { L: [3.8, 12.8], R: [28.2, 12.8] },
  chin: { L: [12.0, 20.4], R: [20.2, 20.4] },
  raise: { L: [3.6, 11.0], R: [28.4, 11.0] },
  side: { L: [9.4, 25.2], R: [22.8, 25.0] },
  hammerUp: { L: [9.8, 25.6], R: [27.4, 14.2] },
  hammerDown: { L: [9.8, 25.6], R: [24.4, 24.8] },
  lens: { L: [8.6, 25.4], R: [22.2, 25.6] },
  lensUp: { L: [9.8, 25.6], R: [25.4, 21.0] },
  lensUp2: { L: [9.8, 25.6], R: [24.6, 22.4] },
  write: { L: [12.0, 24.8], R: [19.2, 23.6] },
  write2: { L: [12.0, 24.8], R: [20.6, 24.4] },
};

/** 머리 높이까지 든 팔: 소매와 손을 머리 앞에 그린다 */
const RAISED = new Set<Arm>(['up', 'raise', 'hammerUp']);

function hand(arm: Arm, side: 'L' | 'R'): [number, number] {
  return HAND[arm][side];
}

function setMats(p: Pix, d: CharDef): void {
  p.mat('skin', SKIN, SKIN_RAMP);
  p.mat('hand', SKIN, SKIN_RAMP);
  for (const [k, v] of Object.entries(d.mats)) p.mat(k, v);
  // 소품
  p.mat('paper', '#f2e1b4');
  p.mat('paperEnd', '#c79a5c');
  p.mat('wood', '#9a6b3f');
  p.mat('iron', '#9aa6b2');
  p.mat('brass', '#d6a23e');
  p.mat('glass', '#bfe3f0');
  p.mat('feather', '#f7f1e6');
  p.mat('blanket', '#5b7fb5');
  p.mat('blanketTrim', '#e8dcc0');
  for (const e of d.noEdge ?? []) p.noEdge.add(e);
  p.noEdge.add('hairF|hairB');
  p.noEdge.add('band|hairF');
  p.noEdge.add('glass|*');
  p.noEdge.add('blanketTrim|*');
}

/** 앞머리 아래 이마 그림자 */
function bangShadow(p: Pix, front: readonly string[]): void {
  const out: number[] = [];
  for (let y = 1; y < p.h; y++)
    for (let x = 0; x < p.w; x++) {
      const i = p.i(x, y);
      const up = p.i(x, y - 1);
      if (p.m[i] === 'skin' && front.includes(p.m[up] ?? '') && (p.z[i] ?? 0) === 10) out.push(i);
    }
  const dark = p.ramp('skin').dark;
  for (const i of out) p.c[i] = dark;
}

function drawProp(g: Painter, rig: Rig, kind: PropKind): void {
  const show = rig.prop;
  if (show === 'none') return;
  if (show === 'scrollOpen') {
    // 펼친 두루마리 (읽기)
    g.rect(11.0, 21.2, 10.0, 6.0, 'paper', 12, { light: false });
    g.rect(10.4, 20.6, 11.2, 1.4, 'paperEnd', 13, { flat: true });
    g.rect(10.4, 26.6, 11.2, 1.4, 'paperEnd', 13, { flat: true });
    for (const y of [22.8, 24.4]) g.line(12.4, y, 19.4, y, '#b79a6a', 'paper', 13);
    return;
  }
  if (show === 'write' || show === 'write2') {
    // 종이를 받치고 깃펜으로 쓴다
    g.rect(10.8, 22.4, 8.2, 5.0, 'paper', 12, { light: false });
    for (const y of [23.8, 25.4]) g.line(12.0, y, 17.6, y, '#b79a6a', 'paper', 13);
    const [hx, hy] = hand(rig.armR, 'R');
    g.line(hx + 0.4, hy - 0.6, hx + 3.4, hy - 4.6, '#f7f1e6', 'feather', 15);
    g.line(hx + 1.4, hy - 0.8, hx + 3.8, hy - 4.0, '#d9ccb8', 'feather', 15);
    return;
  }
  if (kind === 'scroll') {
    if (show !== 'rest') return;
    g.rect(11.6, 23.6, 8.8, 3.4, 'paper', 12, { light: false });
    g.ellipse(11.6, 25.3, 1.2, 2.0, 'paperEnd', 13, { light: false });
    g.ellipse(20.4, 25.3, 1.2, 2.0, 'paperEnd', 13, { light: false });
    return;
  }
  if (kind === 'hammer') {
    const [hx, hy] = hand(rig.armR, 'R');
    if (show === 'hammerUp') {
      g.capsule(hx, hy + 1.2, hx + 1.0, hy - 6.6, 0.75, 'wood', 11);
      g.rect(hx - 2.2, hy - 9.6, 6.4, 3.4, 'iron', 12);
      return;
    }
    if (show === 'hammerDown' || show === 'spark') {
      g.capsule(hx - 1.0, hy, hx + 6.0, hy + 1.4, 0.75, 'wood', 11);
      g.rect(hx + 4.4, hy - 1.6, 3.4, 6.0, 'iron', 12);
      if (show === 'spark') {
        for (const [dx, dy, c] of [
          [8.8, -2.4, '#fff3b0'],
          [9.8, 0.4, '#ffd166'],
          [8.4, 3.6, '#ffd166'],
          [10.6, -1.0, '#f4a261'],
          [7.2, -3.4, '#fff3b0'],
        ] as const)
          g.dot(hx + dx, hy + dy, c, 30);
      }
      return;
    }
    if (show !== 'rest') return;
    g.capsule(hx + 1.6, hy + 2.8, hx + 4.6, hy - 6.2, 0.75, 'wood', 11);
    g.rect(hx + 1.4, hy - 9.4, 6.0, 3.6, 'iron', 12);
    return;
  }
  if (kind === 'lens') {
    if (show === 'lensUp' || show === 'lensUp2') {
      const [hx, hy] = hand(rig.armR, 'R');
      g.capsule(hx - 0.2, hy + 0.4, hx + 1.2, hy - 2.4, 0.7, 'wood', 15);
      g.ellipse(hx + 2.0, hy - 5.4, 3.1, 3.1, 'brass', 16, { flat: true });
      g.ellipse(hx + 2.0, hy - 5.4, 2.0, 2.0, 'glass', 17);
      g.dot(hx + 1.2, hy - 6.4, '#ffffff', 31);
      return;
    }
    if (show !== 'rest') return;
    const [hx, hy] = hand(rig.armL, 'L');
    g.capsule(hx - 0.4, hy - 0.2, hx - 2.6, hy - 2.8, 0.7, 'wood', 15);
    g.ellipse(hx - 3.6, hy - 5.8, 3.1, 3.1, 'brass', 16, { flat: true });
    g.ellipse(hx - 3.6, hy - 5.8, 2.0, 2.0, 'glass', 17);
    g.dot(hx - 4.4, hy - 6.8, '#ffffff', 31);
  }
}

function drawFace(p: Pix, d: CharDef, rig: Rig, headY: number): void {
  const ox = OX;
  const oy = OY + headY;
  const ey = Math.round(13.3 + oy - 1.5);
  const set = (x: number, y: number, c: string) => p.set(x, y, c, DETAIL, 99);
  for (const cx of [12.3, 19.7]) {
    const ex = Math.round(cx + ox - 1);
    switch (rig.eyes) {
      case 'open':
        set(ex, ey, LASH), set(ex + 1, ey, LASH);
        set(ex, ey + 1, '#ffffff'), set(ex + 1, ey + 1, EYE);
        set(ex, ey + 2, EYE_D), set(ex + 1, ey + 2, EYE_D);
        break;
      case 'left':
        set(ex, ey, LASH), set(ex + 1, ey, LASH);
        set(ex, ey + 1, EYE), set(ex, ey + 2, EYE_D);
        break;
      case 'right':
        set(ex, ey, LASH), set(ex + 1, ey, LASH);
        set(ex + 1, ey + 1, EYE), set(ex + 1, ey + 2, EYE_D);
        break;
      case 'up':
        set(ex, ey, EYE), set(ex + 1, ey, EYE);
        set(ex, ey + 1, EYE_D), set(ex + 1, ey + 1, EYE_D);
        set(ex - (cx < 16 ? 0 : -1), ey - 1, LASH);
        break;
      case 'down':
        set(ex, ey + 1, LASH), set(ex + 1, ey + 1, LASH);
        set(ex, ey + 2, EYE_D), set(ex + 1, ey + 2, EYE_D);
        break;
      case 'closed':
      case 'squint':
        set(ex - (cx < 16 ? 0 : 0), ey + 2, LASH), set(ex + 1, ey + 2, LASH);
        if (rig.eyes === 'squint') set(cx < 16 ? ex + 1 : ex, ey + 1, LASH);
        break;
      case 'sleep':
        set(ex, ey + 2, LASH), set(ex + 1, ey + 2, LASH);
        set(cx < 16 ? ex - 1 : ex + 2, ey + 1, LASH);
        break;
      case 'happy':
        set(ex - 0, ey + 1, LASH), set(ex + 1, ey + 1, LASH);
        set(ex - 1, ey + 2, LASH), set(ex + 2, ey + 2, LASH);
        break;
    }
    if (d.monocle && cx > 16) {
      const ring = '#d6a23e';
      for (let c = -1; c <= 2; c++) (set(ex + c, ey - 1, ring), set(ex + c, ey + 3, ring));
      for (let r = 0; r < 3; r++) (set(ex - 1, ey + r, ring), set(ex + 2, ey + r, ring));
      for (let k = 1; k <= 4; k++) set(ex + 2 + (k > 1 ? 1 : 0), ey + 3 + k, '#b98a2e');
    }
  }
  const by = Math.round(15.9 + oy);
  for (const cx of [10.6, 21.4]) {
    const bx = Math.round(cx + ox - 1);
    set(bx, by, BLUSH), set(bx + 1, by, BLUSH);
  }
  const mx = Math.round(16 + ox - 0.5);
  const my = Math.round(16.9 + oy);
  switch (rig.mouth) {
    case 'dot':
      set(mx, my, MOUTH);
      break;
    case 'flat':
      set(mx - 1, my, MOUTH), set(mx, my, MOUTH);
      break;
    case 'smile':
      set(mx - 1, my, MOUTH), set(mx, my + 1, MOUTH), set(mx + 1, my, MOUTH);
      break;
    case 'o':
      set(mx, my, MOUTH_D), set(mx, my + 1, MOUTH);
      break;
    case 'open':
      set(mx - 1, my, MOUTH_D), set(mx, my, MOUTH_D);
      set(mx - 1, my + 1, TONGUE), set(mx, my + 1, TONGUE);
      break;
  }
  if (d.brows) {
    const y = ey - 2;
    for (const cx of [12.3, 19.7]) {
      const bx = Math.round(cx + ox - 1);
      for (let c = -1; c <= 1; c++) set(bx + c + (cx < 16 ? 0 : 1), y, '#2f2433');
    }
  }
}

/** 프레임 하나 */
export function drawFrame(agent: string, kind: PropKind, rig: Rig): Pix {
  const d = DEFS[agent] ?? FALLBACK;
  const p = new Pix(FRAME, FRAME);
  setMats(p, d);
  const body = new Painter(p, 1, OX, OY + rig.y);
  const headY = rig.y + rig.head;
  const head = new Painter(p, 1, OX, OY + headY);
  const feet = new Painter(p, 1, OX, OY + Math.min(0, rig.y));
  const { robe, trim, apron, boots } = d.outfit;

  d.hairBack(head);
  // 발
  const lift = (side: 'L' | 'R') => (rig.feet === 'stepL' && side === 'L') || (rig.feet === 'stepR' && side === 'R') ? -1.1 : 0;
  feet.ellipse(12.6, 30.1 + lift('L'), 2.7, 1.55, boots, 2);
  feet.ellipse(19.4, 30.1 + lift('R'), 2.7, 1.55, boots, 2);
  // 몸통
  body.poly(
    [
      [11.2, 18.6],
      [20.8, 18.6],
      [24.2, 29.6],
      [7.8, 29.6],
    ],
    robe,
    3,
  );
  if (apron) {
    body.poly(
      [
        [12.8, 20.6],
        [19.2, 20.6],
        [20.6, 29.2],
        [11.4, 29.2],
      ],
      apron,
      4,
      { shadowAt: 0.7, light: false },
    );
    body.line(13.2, 18.8, 13.6, 20.6, p.ramp(apron).dark, apron, 5);
    body.line(18.8, 18.8, 18.4, 20.6, p.ramp(apron).dark, apron, 5);
  }
  if (trim)
    body.poly(
      [
        [12.6, 18.4],
        [19.4, 18.4],
        [16, 22.6],
      ],
      trim,
      5,
      { flat: true },
    );
  // 팔 (소매): 어깨에서 손까지
  for (const side of ['L', 'R'] as const) {
    const arm = side === 'L' ? rig.armL : rig.armR;
    const [hx, hy] = hand(arm, side);
    const sx = side === 'L' ? 10.4 : 21.6;
    const sy = 20.6;
    body.capsule(sx, sy, hx + (side === 'L' ? 0.3 : -0.3), hy + (RAISED.has(arm) ? 1.4 : -1.2), 2.3, robe, RAISED.has(arm) ? 11 : 6);
  }
  // 머리
  head.ellipse(16, 11.6, 9.4, 8.6, 'skin', 10, { shadowAt: 0.62, light: false });
  head.ellipse(6.9, 13.2, 1.3, 1.7, 'skin', 9, { light: false });
  head.ellipse(25.1, 13.2, 1.3, 1.7, 'skin', 9, { light: false });
  d.hairFront(head, p);
  drawProp(body, rig, kind);
  // 손
  for (const side of ['L', 'R'] as const) {
    const arm = side === 'L' ? rig.armL : rig.armR;
    const [hx, hy] = hand(arm, side);
    body.ellipse(hx, hy, 1.95, 1.75, 'hand', RAISED.has(arm) ? 26 : 14, { light: false });
  }
  if (rig.blanket) {
    body.rect(3.0, 23.0, 26.0, 10.0, 'blanket', 40, { light: false });
    body.rect(3.0, 22.0, 26.0, 2.0, 'blanketTrim', 41, { flat: true });
  }
  bangShadow(p, d.front);
  innerEdges(p);
  outline(p);
  drawFace(p, d, rig, headY);
  // 그림자 (몸이 떠도 바닥에)
  const lift0 = Math.min(0, rig.y);
  const sw = lift0 < -2 ? 8 : 10;
  for (let x = -sw; x <= sw; x++) for (const dy of [0, 1]) if (Math.abs(x) < sw - dy * 2) p.under(OX + 16 + x - 1, FOOT_Y + dy, SHADOW);
  if (rig.prop === 'spark') {
    // 불꽃은 외곽선 없이 위에
  }
  return p;
}

/** 잠자는 프레임: 이불을 덮고 침대에 앉아 존다. 아래로 내려 다리는 침대(배경)에 묻힌다 */
function inBed(p: Pix, down: number): Pix {
  const out = new Pix(FRAME, FRAME);
  for (let y = 0; y < FRAME - down; y++)
    for (let x = 0; x < FRAME; x++) {
      const c = p.get(x, y);
      if (c && c !== SHADOW) out.set(x, y + down, c, DETAIL, 1);
    }
  return out;
}

export interface FrameSpec {
  rig: Rig;
  ms: number;
}

const BASE: Rig = { y: 0, head: 0, feet: 'stand', armL: 'down', armR: 'down', eyes: 'open', mouth: 'dot', prop: 'rest' };

function restArms(kind: PropKind): Pick<Rig, 'armL' | 'armR'> {
  if (kind === 'scroll') return { armL: 'front', armR: 'front' };
  if (kind === 'hammer') return { armL: 'down', armR: 'side' };
  if (kind === 'lens') return { armL: 'lens', armR: 'down' };
  return { armL: 'down', armR: 'down' };
}

/** 몸짓(또는 'walk')마다 프레임 순서 */
export function sequence(pose: Pose | 'walk', kind: PropKind): FrameSpec[] {
  const rest: Rig = { ...BASE, ...restArms(kind) };
  const f = (o: Partial<Rig>, ms: number): FrameSpec => ({ rig: { ...rest, ...o }, ms });
  const work = (): FrameSpec[] => {
    if (kind === 'hammer')
      return [
        f({ armR: 'hammerUp', prop: 'hammerUp', eyes: 'open', mouth: 'flat' }, 230),
        f({ armR: 'hammerDown', prop: 'spark', eyes: 'squint', mouth: 'open', y: 0 }, 120),
        f({ armR: 'hammerDown', prop: 'hammerDown', eyes: 'open', mouth: 'flat' }, 230),
      ];
    if (kind === 'lens')
      return [
        f({ armR: 'lensUp', armL: 'down', prop: 'lensUp', eyes: 'right', mouth: 'flat' }, 520),
        f({ armR: 'lensUp2', armL: 'down', prop: 'lensUp2', eyes: 'right', mouth: 'flat', head: 1 }, 520),
      ];
    if (kind === 'scroll')
      return [
        f({ armL: 'write', armR: 'write', prop: 'write', eyes: 'down' }, 260),
        f({ armL: 'write', armR: 'write2', prop: 'write2', eyes: 'down' }, 260),
      ];
    return [f({ armL: 'front', armR: 'front', prop: 'none' }, 260), f({ armL: 'front', armR: 'front', prop: 'none', y: -1 }, 260)];
  };
  switch (pose) {
    case 'walk':
      return [f({ feet: 'stepL', y: -1 }, 150), f({}, 150), f({ feet: 'stepR', y: -1 }, 150), f({}, 150)];
    case 'idle':
      return [f({}, 1500), f({ eyes: 'closed' }, 130), f({}, 700), f({ head: 1 }, 900)];
    case 'thinking':
      return [f({ armL: 'down', armR: 'chin', prop: 'none', eyes: 'up', mouth: 'flat' }, 900), f({ armL: 'down', armR: 'chin', prop: 'none', eyes: 'left', mouth: 'flat' }, 900)];
    case 'reading':
      return [f({ armL: 'front', armR: 'front', prop: 'scrollOpen', eyes: 'down' }, 800), f({ armL: 'front', armR: 'front', prop: 'scrollOpen', eyes: 'down', head: 1 }, 800)];
    case 'editing':
    case 'running':
    case 'testing':
      return work();
    case 'browsing':
      if (kind === 'lens') return work();
      return [f({ eyes: 'left' }, 700), f({ eyes: 'right' }, 700)];
    case 'reporting':
      return [
        f({ armL: 'write', armR: 'write', prop: 'write', eyes: 'down' }, 300),
        f({ armL: 'write', armR: 'write2', prop: 'write2', eyes: 'down' }, 300),
      ];
    case 'resting':
      return [
        f({ armL: 'down', armR: 'down', prop: 'none', eyes: 'sleep', mouth: 'o', blanket: true }, 1300),
        f({ armL: 'down', armR: 'down', prop: 'none', eyes: 'sleep', mouth: 'dot', blanket: true, head: 1 }, 1300),
      ];
    case 'celebrating':
      return [
        f({ y: 1, prop: 'none', armL: 'down', armR: 'down', eyes: 'happy', mouth: 'smile' }, 140),
        f({ y: -4, prop: 'none', armL: 'up', armR: 'up', eyes: 'happy', mouth: 'open' }, 220),
        f({ y: -2, prop: 'none', armL: 'up', armR: 'up', eyes: 'happy', mouth: 'open' }, 140),
        f({ y: 0, prop: 'none', armL: 'up', armR: 'up', eyes: 'happy', mouth: 'smile' }, 200),
      ];
    case 'waiting':
      return [f({ armR: 'raise', armL: 'down', prop: kind === 'hammer' ? 'none' : 'rest', mouth: 'o' }, 480), f({ armR: 'raise', armL: 'down', prop: kind === 'hammer' ? 'none' : 'rest', mouth: 'o', y: -1 }, 480)];
  }
}

/** 몸짓 하나의 프레임들 (화소판) */
export function poseFrames(agent: string, kind: PropKind, pose: Pose | 'walk'): { frames: Pix[]; ms: number[] } {
  const seq = sequence(pose, kind);
  const frames = seq.map((s) => {
    const p = drawFrame(agent, kind, s.rig);
    return pose === 'resting' ? inBed(p, 2) : p;
  });
  return { frames, ms: seq.map((s) => s.ms) };
}

/** 대표 색 (이름표 등) */
export const CHARACTER_COLOR: Record<string, string> = {
  'claude-code': '#de8f34',
  codex: '#2a9d8f',
  antigravity: '#7f5fc9',
  'guild-master': '#a8343a',
};
// 둘째 파티부터의 길드원도 이름표는 집안(에이전트) 색이다: 어느 에이전트가 일하는지 색으로 안다
for (const id of KNOWN_CHARACTERS) {
  const family = id.split('#')[0]!;
  if (!CHARACTER_COLOR[id] && CHARACTER_COLOR[family]) CHARACTER_COLOR[id] = CHARACTER_COLOR[family];
}
