// 길드 본부 한 맵: 정사각형 큰 홀을 남북으로 가로지르는 긴 카운터가 앞뒤로 나눈다.
// 정문(동쪽) 쪽은 손님 로비: 바닥의 길드 문장, 벽걸이 의뢰 게시판, 벽난로와 짐승 두개골, 주점 탁자, 바 의자, 여관(벽으로 나눈 유일한 방).
// 카운터는 북쪽 반이 접수 창구, 남쪽 반이 주점 바이고, 가운데 틈으로 붉은 통로가 지난다.
// 카운터 안쪽은 길드원 구역: 작전 탁자, 감정대, 공방, 울타리 친 시험장, 술통 선반, 맨 안쪽 계단 위 길드장 단상.
// 의뢰를 마치면(앱의 '주점' 단계, 코드의 방 이름은 vault) 모두 로비 주점 탁자에 모여 축하한다.
// 카메라에서 먼 바깥벽은 높게(돌 밑단, 목조 뼈대, 아치 창, 길드 깃발, 횃불), 가까운 바깥벽은 낮게 그려 안이 보이게 한다.
import type { RoomId } from '../../shared/scene.js';
import { mix } from '../pixel/engine.js';
import { mat, Vox } from './model.js';
import { facesAway, type Camera, type Place } from './render.js';

/** 맵 한 변 (정사각형이라 90도 돌려도 화면에서 차지하는 자리가 같다) */
export const MAP_W = 232;
export const MAP_D = 232;
/** 바닥 윗면 높이 */
export const FLOOR = 2;
/** 길드장 단상 높이 */
const DAIS_H = 4;
/** 먼 바깥벽, 가까운 바깥벽, 안벽 높이 */
const TALL = 44;
const LOW = 5;
const INNER = 10;
/** 높은 바깥벽에서 안쪽으로 튀어나온 장식(깃발, 횃불, 게시판, 두개골)의 두께 */
const DECO = 3;

/** 정문에서 길드장 단상까지 홀을 가로지르는 통로 (붉은 깔개 가운데) */
const AISLE_Y = 116;
const DOOR_W = 16;
/** 정문 (동쪽 벽 가운데) */
const GATE = [106, 126] as const;
/** 카운터 줄 (가운데 x). 북쪽 벽의 칸 기둥(140)과 맞춘다 */
const COUNTER_X = 138;
/** 카운터 가운데 틈 [y0, y1) */
const OPENING = [104, 128] as const;
/** 여관 안쪽 [x0, y0, x1, y1]. 서쪽 벽은 x 178, 북쪽 벽은 y 142 */
const INN = [180, 144, 230, 230] as const;
/** 여관 문 (서쪽 벽) */
const INN_DOOR_Y = 186;
/** 바닥 문장 가운데와 반지름 */
const CREST = [198, AISLE_Y, 15] as const;

/** 일터 하나: 벽이 없으므로 길목을 거쳐 통로로 나간다 */
export interface Area {
  id: RoomId;
  /** 길목: 자리에서 나와 처음 가는 점 (여관은 문 안쪽) */
  hub: [number, number];
  /** 길목에서 통로까지 가는 점들 (마지막 점이 통로 위) */
  out: [number, number][];
}

const area = (id: RoomId, hub: [number, number], out: [number, number][] = [[hub[0], AISLE_Y]]): Area => ({ id, hub, out });

export const AREAS: Record<RoomId, Area> = {
  // 접수: 카운터 틈
  reception: area('reception', [COUNTER_X, AISLE_Y], []),
  // 완료 축하: 로비 주점 탁자 (방 이름 vault는 저장 기록 호환 때문에 그대로)
  vault: area('vault', [166, 104]),
  office: area('office', [58, AISLE_Y], []),
  strategy: area('strategy', [86, 62]),
  appraisal: area('appraisal', [100, 128]),
  testing: area('testing', [106, 180]),
  workshop: area('workshop', [54, 150]),
  inn: area('inn', [INN[0] + 6, INN_DOOR_Y], [
    [172, INN_DOOR_Y],
    [172, AISLE_Y],
  ]),
};

/** 방향 (세계 dx, dy)을 바라보는 회전 */
export function facing(dx: number, dy: number): number {
  return Math.atan2(-dx, dy);
}
const S = 0;
const N = Math.PI;
const E = facing(1, 0);
const W = facing(-1, 0);

export interface Spot {
  x: number;
  y: number;
  rot: number;
  /** 길목에서 자리까지 거쳐 가는 점. 가구를 돌아가게 한다 */
  via?: [number, number][];
}

/** 일터에서 서는 자리. 첫 자리가 그 일터의 작업 자리 */
export const SPOTS: Record<RoomId, Spot[]> = {
  reception: [
    // 접수 창구 안쪽 (로비를 바라본다)
    { x: 126, y: 80, rot: E, via: [[126, AISLE_Y]] },
    // 북쪽 벽 의뢰 게시판 앞
    { x: 156, y: 18, rot: N, via: [[150, 104]] },
    // 접수 창구 앞 (손님 자리)
    { x: 150, y: 80, rot: W, via: [[150, 110]] },
  ],
  // 주점 탁자 사이 빈터에 화면에서 겹치지 않게 비스듬히 늘어선다
  vault: [
    { x: 189, y: 68, rot: S, via: [[166, 76]] },
    { x: 166, y: 74, rot: S },
    { x: 214, y: 66, rot: S, via: [[166, 76], [196, 72]] },
  ],
  office: [
    { x: 46, y: AISLE_Y, rot: W },
    { x: 48, y: 100, rot: W },
    { x: 48, y: 132, rot: W },
  ],
  strategy: [
    // 작전 탁자 건너편 (탁자와 카메라를 함께 본다)
    { x: 45, y: 20, rot: S, via: [[86, 20]] },
    { x: 34, y: 62, rot: N },
    { x: 56, y: 62, rot: N },
  ],
  inn: [
    { x: 196, y: 173, rot: E },
    { x: 196, y: 152, rot: E },
    { x: 196, y: 194, rot: E },
  ],
  appraisal: [
    { x: 78, y: 138, rot: S },
    { x: 64, y: 136, rot: S },
    { x: 92, y: 136, rot: S },
  ],
  testing: [
    // 울타리 입구(가운데 북쪽)로 들어간다
    { x: 95, y: 198, rot: S, via: [[106, 192]] },
    { x: 78, y: 196, rot: S, via: [[106, 192]] },
    { x: 114, y: 196, rot: S, via: [[106, 192]] },
  ],
  workshop: [
    { x: 36, y: 170, rot: S },
    { x: 48, y: 178, rot: W },
    { x: 30, y: 204, rot: N, via: [[46, 204]] },
  ],
};

/** 길드장 자리 (단상 위 책상 뒤, 정문을 바라본다) */
export const GM_SPOT: Spot & { z: number } = { x: 10, y: AISLE_Y, rot: E, z: FLOOR + DAIS_H };

/** 일터 영역 [x0, y0, x1, y1] (마우스를 올리면 이름을 보이고, 일하는 동안 바닥을 밝힌다)와 이름·전달 아이템이 닿는 자리 [x, y, z] */
export const ZONES: Record<RoomId, { rects: [number, number, number, number][]; at: [number, number, number] }> = {
  inn: { rects: [[INN[0], INN[1], INN[2], INN[3]]], at: [205, 187, 22] },
  reception: { rects: [[108, 40, COUNTER_X + 22, OPENING[0]], [144, 2, 172, 30]], at: [COUNTER_X, 72, 26] },
  vault: { rects: [[146, 30, 230, 104], [106, OPENING[1], 178, 184], [136, 184, 178, 230]], at: [189, 66, 22] },
  office: { rects: [[2, 84, 60, 148]], at: [20, AISLE_Y, 40] },
  strategy: { rects: [[2, 2, 90, 74]], at: [45, 45, 24] },
  appraisal: { rects: [[56, 128, 106, 178]], at: [78, 150, 26] },
  testing: { rects: [[56, 184, 136, 230]], at: [96, 208, 26] },
  workshop: { rects: [[2, 150, 54, 230]], at: [28, 188, 34] },
};

/** 세계 좌표 (x, y)가 든 일터 */
export function zoneAt(x: number, y: number): RoomId | null {
  for (const [id, z] of Object.entries(ZONES) as [RoomId, (typeof ZONES)[RoomId]][])
    if (z.rects.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1)) return id;
  return null;
}

/** 화면 겹층(결재 종, 표지, 도장, 깃발 등)을 붙일 세계 좌표 [x, y, z]. 겹층은 그 점에 아래 가운데를 맞춘다 */
export const MARKS = {
  /** 길드장 책상 위 결재 종 */
  bell: [22, 106, FLOOR + DAIS_H + 12],
  /** 길드장 이름표와 그 위 결재 표지 */
  gmTag: [10, AISLE_Y, FLOOR + DAIS_H + 44],
  officeSign: [10, AISLE_Y, FLOOR + DAIS_H + 56],
  innSign: [205, 187, 40],
  /** 감정 도장: 감정대 서쪽 끝 (감정사 몸과 이름표를 가리지 않게) */
  stamp: [62, 152, FLOOR + 12],
  /** 시험장: 바닥에 꽂은 깃발, 결과 핀, 개발 서버 등 */
  flags: [84, 206, FLOOR],
  e2e: [122, 212, FLOOR + 4],
  lamp: [133, 188, FLOOR + 12],
  celebrate: [189, 66, 60],
} as const satisfies Record<string, readonly [number, number, number]>;

/** 의뢰인이 정문 안쪽에서 접수 창구 앞까지 걷는 길 (마지막 점에서 창구를 보고 선다) */
export const VISIT = {
  path: [
    [228, AISLE_Y],
    [152, AISLE_Y],
    [152, 92],
  ] as [number, number][],
  rot: W,
};

/** 자리에서 길목까지 가는 점들 (자리 → 길목 순서) */
function toHub(a: Area, spot: Spot | null): [number, number][] {
  return [...(spot?.via ?? [])].reverse().concat([a.hub]);
}

/** 자리에서 통로까지 */
function toAisle(a: Area, spot: Spot | null): [number, number][] {
  return [...toHub(a, spot), ...a.out];
}

/** 가는 길: 자리 → 길목 → 통로 → 길목 → 자리. 같은 일터 안에서는 길목을 거쳐 가구를 돌아간다 */
export function route(from: RoomId, fromSpot: Spot | null, to: RoomId, end: Spot): [number, number][] {
  if (from === to) {
    if (fromSpot === end) return [[end.x, end.y]];
    return [...toHub(AREAS[from], fromSpot), ...toHub(AREAS[to], end).reverse(), [end.x, end.y]];
  }
  return [...toAisle(AREAS[from], fromSpot), ...toAisle(AREAS[to], end).reverse(), [end.x, end.y]];
}

/** 정문 안쪽: 엘린·도른·미라가 아닌 길드원이 의뢰를 맡으면 여기로 들어오고, 끝나면 여기로 나간다 */
export const DOOR: [number, number] = [228, AISLE_Y];

/** 정문에서 일터의 자리까지 (첫 점이 정문 다음 점) */
export function enterRoute(to: RoomId, end: Spot): [number, number][] {
  return [...toAisle(AREAS[to], end).reverse(), [end.x, end.y]];
}

/** 자리에서 정문까지 */
export function exitRoute(from: RoomId, spot: Spot | null): [number, number][] {
  return [...toAisle(AREAS[from], spot), [...DOOR]];
}

// ---------- 바닥 ----------
function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 바닥 재질: t는 밝기 단계(-3..1), warm은 불빛 단계(0..3) */
function tone(hex: string, t: number, warm = 0): number {
  let h = warm > 0 ? mix(hex, '#ffb347', warm * 0.08) : hex;
  if (t !== 0) h = mix(h, t > 0 ? '#fff4dc' : '#1a1020', Math.abs(t) * 0.07);
  return mat(h, { top: 2 });
}

/** 바닥 칸: [색, 밝기 단계] */
type Tile = readonly [string, number];
type FloorFn = (x: number, y: number) => Tile;

const planks =
  (hex: string): FloorFn =>
  (x, y) => {
    const row = Math.floor(y / 4);
    const seg = Math.floor((x + row * 9) / 22);
    if ((x + row * 9) % 22 === 0) return [hex, -2];
    return [hex, Math.floor(hash(row, seg) * 3) - 1];
  };

const tiles =
  (hex: string, size: number): FloorFn =>
  (x, y) => {
    if (x % size === 0 || y % size === 0) return [hex, -2];
    return [hex, Math.floor(hash(Math.floor(x / size), Math.floor(y / size)) * 3) - 1];
  };

/** 크고 엇갈린 돌판 */
const flagstones =
  (hex: string, alt: string): FloorFn =>
  (x, y) => {
    const row = Math.floor(y / 8);
    const off = (row % 3) * 5;
    const seg = Math.floor((x + off) / 12);
    if (y % 8 === 0 || (x + off) % 12 === 0) return [hex, -3];
    return [hash(row * 7 + 1, seg) > 0.7 ? alt : hex, Math.floor(hash(seg, row) * 3) - 1];
  };

const dirt =
  (hex: string): FloorFn =>
  (x, y) => {
    const r = hash(x, y);
    return r > 0.985 ? [hex, -3] : [hex, r > 0.6 ? 1 : r < 0.25 ? -1 : 0];
  };

/** 깔개: 테두리 2칸 */
const rug =
  (hex: string, trim: string, x0: number, y0: number, x1: number, y1: number): FloorFn =>
  (x, y) => {
    const edge = x < x0 + 2 || x >= x1 - 2 || y < y0 + 2 || y >= y1 - 2;
    return edge ? [trim, 0] : [hex, (x + y) % 6 === 0 ? -1 : 0];
  };

/** 긴 깔개: 짙은 가장자리, 금색 띠, 가운데 마름모 */
const runner =
  (hex: string, trim: string, x0: number, y0: number, x1: number, y1: number): FloorFn =>
  (x, y) => {
    const cy = Math.floor((y0 + y1) / 2);
    const e = Math.min(x - x0, x1 - 1 - x, y - y0, y1 - 1 - y);
    if (e === 0) return [hex, -2];
    if (e === 1) return [trim, 0];
    const d = Math.abs(y - cy) + Math.abs(((x - x0) % 12) - 6);
    return d === 3 ? [trim, -1] : [hex, 0];
  };

/** 정문 앞 바닥의 길드 문장 (돌 조각 박기): 금 테, 남색 바탕, 네 갈래 별 */
const crest =
  (under: FloorFn): FloorFn =>
  (x, y) => {
    const dx = x + 0.5 - CREST[0];
    const dy = y + 0.5 - CREST[1];
    const d = Math.hypot(dx, dy);
    const r = CREST[2];
    if (d >= r) return under(x, y);
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    const shade = Math.floor(hash(Math.floor(x / 3), Math.floor(y / 3)) * 2) - 1;
    if (d >= r - 1.5) return ['#d9a83e', shade];
    if (d >= r - 2.5) return ['#6e4a2c', -1];
    if (ax + ay < 3.2) return ['#c8454c', 0];
    if (ax + ay < 6 || (ax < 1.2 && ay < r - 4) || (ay < 1.2 && ax < r - 4)) return ['#f2c14e', shade];
    return ['#2f4f7f', shade];
  };

/** 바닥 무늬 조각 [x0, y0, x1, y1, 무늬 만들기]. 뒤에 온 것이 위에 깔린다 */
type Patch = readonly [number, number, number, number, (x0: number, y0: number, x1: number, y1: number) => FloorFn];
const lobbyStone = flagstones('#8e8679', '#9a8a70');
const red = runner('#8a2a32', '#d6a23e', 40, AISLE_Y - 6, 230, AISLE_Y + 6);
const PATCHES: Patch[] = [
  // 로비 돌바닥 (카운터 앞)
  [COUNTER_X + 4, 2, 230, 230, () => lobbyStone],
  // 공방 돌바닥, 시험장 흙바닥
  [2, 150, 56, 230, () => tiles('#6f6a66', 6)],
  [56, 186, COUNTER_X, 230, () => dirt('#c2a36b')],
  // 깔개: 작전 탁자, 감정대, 로비 주점
  [24, 30, 66, 60, (...r) => rug('#3e5f8a', '#d6a23e', ...r)],
  [56, 130, 100, 172, (...r) => rug('#5d4590', '#e8c15a', ...r)],
  // 정문에서 단상 계단까지 붉은 통로, 그 위 정문 앞 문장
  [40, AISLE_Y - 6, 230, AISLE_Y + 6, () => red],
  [CREST[0] - CREST[2], CREST[1] - CREST[2], CREST[0] + CREST[2], CREST[1] + CREST[2], () => crest((x, y) => (Math.abs(y + 0.5 - AISLE_Y) < 6 ? red(x, y) : lobbyStone(x, y)))],
  // 여관: 마루와 초록 깔개
  [INN[0], INN[1], INN[2], INN[3], () => planks('#a87648')],
  [186, 206, 226, 228, (...r) => rug('#4f7a5a', '#e8dcc0', ...r)],
];
/** 길드원 구역 마루 */
const hall = planks('#9a6a40');

/** 바닥을 데우는 불빛 [x, y, 반지름] */
const LIGHTS: readonly (readonly [number, number, number])[] = [
  [186, 16, 40], // 로비 벽난로
  [24, 182, 30], // 공방 화덕
  [COUNTER_X, OPENING[0] - 2, 14], // 카운터 틈 양옆 등불
  [COUNTER_X, OPENING[1] + 2, 14],
  [24, 96, 16], // 단상 촛대
  [24, 136, 16],
  [226, 162, 14], // 여관 협탁 등
  [226, 183, 14],
];

/** 불빛 단계: 세 띠, 띠 경계는 바둑판으로 섞는다 */
function warmth(x: number, y: number): number {
  let w = 0;
  for (const [lx, ly, r] of LIGHTS) {
    const d = Math.hypot(x - lx, y - ly) / r;
    if (d >= 1) continue;
    w = Math.max(w, Math.floor((1 - d) * 3 + ((x + y) % 2 ? 0.5 : 0)));
  }
  return Math.min(3, w);
}

function floorVox(): Vox {
  const v = new Vox(MAP_W, MAP_D, FLOOR);
  const fns = PATCHES.map(([x0, y0, x1, y1, make]) => [x0, y0, x1, y1, make(x0, y0, x1, y1)] as const).reverse();
  const under = tone('#4d4640', 0);
  for (let y = 0; y < MAP_D; y++)
    for (let x = 0; x < MAP_W; x++) {
      const p = fns.find(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
      const [hex, t] = (p?.[4] ?? hall)(x, y);
      v.set(x, y, 0, under);
      v.set(x, y, 1, tone(hex, t, warmth(x, y)));
    }
  return v.finish();
}

// ---------- 공통 재질 ----------
const F = {
  wood: mat('#9a6b3f'),
  woodD: mat('#6e4a2c'),
  woodL: mat('#c08d58'),
  darkTop: mat('#7a3b2a'),
  roof: mat('#8a3f2e'),
  paper: mat('#f2e1b4'),
  paperL: mat('#d9c08e'),
  ink: mat('#6b5a7a'),
  pin: mat('#d6455b'),
  pinB: mat('#4a6fa5'),
  cork: mat('#b8865a'),
  iron: mat('#8f9aa6'),
  ironD: mat('#55545e'),
  gold: mat('#f2c14e'),
  brick: mat('#a65b45'),
  coal: mat('#3a3236'),
  green: mat('#5aa05a'),
  red: mat('#c8454c'),
  straw: mat('#d9b862'),
  cloth: mat('#efe6d0'),
  blanket: mat('#5b7fb5'),
  leaf: mat('#4f8a4a'),
  pot: mat('#b5653e'),
  brass: mat('#d6a23e'),
  crystal: mat('#c9b6f0'),
  stone: mat('#8a8276'),
  stoneD: mat('#6e665b'),
  sea: mat('#4a6fa5'),
  land: mat('#6fa35a'),
  candle: mat('#f4ead2'),
  carpet: mat('#8a2a32'),
};
const FLAME = {
  hot: mat('#ffd36b', { noOutline: true, top: 4 }),
  mid: mat('#f59a35', { noOutline: true, top: 4 }),
  deep: mat('#d0532e', { noOutline: true }),
};
const BOOKS = ['#b8434a', '#4a6fa5', '#5aa05a', '#d6a23e', '#7f5fc9', '#c0703a'].map((c) => mat(c));

// ---------- 길드 문장 깃발 (방패와 별, 오리지널) ----------
const BANNER_PAL: Record<string, number> = {
  g: mat('#d9a83e'),
  r: mat('#9a2c34'),
  s: mat('#3f6aa8'),
  y: mat('#ffd75e'),
};
// prettier-ignore
const BANNER = [
  'gggggggggggg',
  'grrrrrrrrrrg',
  'grssssssssrg',
  'grsssyysssrg',
  'grsyyyyyysrg',
  'grssyyyyssrg',
  'grssyssyssrg',
  'grssssssssrg',
  'grrssssssrrg',
  'grrrssssrrrg',
  'grrrrssrrrrg',
  'grrrrrrrrrrg',
  'grrrrrrrrrrg',
  'grrrrrrrrrrg',
  'ggrrrrrrrrgg',
  '.ggrrrrrrgg.',
  '..ggrrrrgg..',
  '....gggg....',
];
const BANNER_W = 12;

/** 깃발을 찍는다. set(열, 위에서 몇째 줄, 재질) */
function paintBanner(set: (c: number, r: number, m: number) => void): void {
  BANNER.forEach((row, r) => [...row].forEach((ch, c) => BANNER_PAL[ch] && set(c, r, BANNER_PAL[ch]!)));
}

// ---------- 벽 ----------
const WM = {
  stone: mat('#80786c'),
  stoneD: mat('#706859'),
  mortar: mat('#5c554c'),
  sill: mat('#a0968a'),
  plaster: mat('#d9c39a'),
  plasterW: mat('#ecd09a'),
  timber: mat('#4f3626'),
  glass: mat('#3e5b88', { noOutline: true }),
  glassL: mat('#5a7aa8', { noOutline: true }),
  lead: mat('#2c2a3a', { noOutline: true }),
  panel: mat('#8a5c36'),
  panelD: mat('#74492a'),
  door: mat('#6e4527'),
  doorD: mat('#57351d'),
  iron: mat('#55545e'),
  bone: mat('#e8dcc0'),
  boneD: mat('#bba98a'),
  horn: mat('#5e4632'),
  hornL: mat('#9c8058'),
};

interface Seg {
  x: number;
  y: number;
  w: number;
  d: number;
  /** 바깥벽의 바깥 방향 */
  out?: [number, number];
  /** 빈 구간 (문). 벽 길이 방향의 세계 좌표 [시작, 끝) */
  gaps?: (readonly [number, number])[];
}

const gapAt = (a: number) => [a - DOOR_W / 2, a + DOOR_W / 2] as const;

const SEGS: Seg[] = [
  { x: 0, y: 0, w: MAP_W, d: 2, out: [0, -1] },
  { x: 0, y: MAP_D - 2, w: MAP_W, d: 2, out: [0, 1] },
  { x: 0, y: 2, w: 2, d: MAP_D - 4, out: [-1, 0] },
  { x: MAP_W - 2, y: 2, w: 2, d: MAP_D - 4, out: [1, 0], gaps: [GATE] },
  // 여관: 북쪽 벽과 서쪽 벽(문). 동쪽과 남쪽은 바깥벽이다
  { x: INN[0] - 2, y: INN[1] - 2, w: INN[2] - INN[0] + 2, d: 2 },
  { x: INN[0] - 2, y: INN[1], w: 2, d: INN[3] - INN[1], gaps: [gapAt(INN_DOOR_Y)] },
];

/** 높은 바깥벽의 칸 장식 */
type Bay = 'window' | 'banner' | 'map' | 'gate' | 'plain' | 'board' | 'trophy';
interface Span {
  a0: number;
  a1: number;
  bays: Bay[];
  /** 칸 사이 기둥에 횃불 */
  torches?: boolean;
}
type Side = 'n' | 's' | 'w' | 'e';
/** 칸 묶음 사이 기둥은 구조에 맞춘다: 북쪽은 카운터 줄(x 140), 동쪽은 정문 묶음과 여관 벽(y 142), 남쪽은 여관 벽(x 178) */
const SPANS: Record<Side, Span[]> = {
  n: [
    { a0: 2, a1: 88, bays: ['plain', 'map', 'plain'] },
    { a0: 90, a1: 140, bays: ['window'] },
    // 로비: 의뢰 게시판 둘 사이 벽난로, 그 위 짐승 두개골
    { a0: 142, a1: 230, bays: ['board', 'trophy', 'board'], torches: true },
  ],
  s: [
    { a0: 2, a1: 178, bays: ['window', 'window', 'banner', 'window', 'window'] },
    { a0: 180, a1: 230, bays: ['window', 'window'] },
  ],
  w: [{ a0: 2, a1: 230, bays: ['window', 'window', 'banner', 'window', 'window'], torches: true }],
  e: [
    { a0: 2, a1: 88, bays: ['window', 'window'] },
    { a0: 90, a1: 142, bays: ['gate'] },
    { a0: 144, a1: 230, bays: ['window', 'window', 'window'] },
  ],
};
const sideOf = (out: [number, number]): Side => (out[1] < 0 ? 'n' : out[1] > 0 ? 's' : out[0] < 0 ? 'w' : 'e');

/** 기둥 자리(2칸 너비의 시작)와 칸 [a0, a1) */
function layout(span: Span): { posts: number[]; bays: [number, number, Bay][] } {
  const n = span.bays.length;
  const len = span.a1 - span.a0;
  const posts = [span.a0 - 2];
  for (let i = 1; i < n; i++) posts.push(span.a0 + Math.round((i * len) / n) - 1);
  posts.push(span.a1);
  const bays = span.bays.map((b, i) => [posts[i]! + 2, posts[i + 1]!, b] as [number, number, Bay]);
  return { posts, bays };
}

/** 돌 밑단: 높이 4칸짜리 돌을 엇갈려 쌓는다 */
function stoneAt(a: number, z: number): number {
  const row = Math.floor(z / 4);
  if (z % 4 === 3 || (a + (row % 2) * 4) % 8 === 0) return WM.mortar;
  return hash(Math.floor((a + (row % 2) * 4) / 8), row) > 0.6 ? WM.stoneD : WM.stone;
}

/** 바깥벽 하나. 높으면 장식을 안쪽으로 DECO칸까지 붙인다 */
function outerWall(s: Seg, tall: boolean): { vox: Vox; at: Place } {
  const out = s.out!;
  const alongX = out[0] === 0;
  const depth = tall ? 2 + DECO : 2;
  const X0 = alongX ? s.x : out[0] < 0 ? s.x : s.x + s.w - depth;
  const Y0 = alongX ? (out[1] < 0 ? s.y : s.y + s.d - depth) : s.y;
  const VW = alongX ? s.w : depth;
  const VD = alongX ? depth : s.d;
  const H = tall ? TALL : s.gaps ? LOW + 10 : LOW;
  const v = new Vox(VW, VD, H);
  /** a: 벽 길이 방향 세계 좌표, t: 바깥 면에서 안쪽으로 몇 칸 */
  const put = (a: number, t: number, z: number, m: number): void => {
    const lx = alongX ? a - X0 : out[0] < 0 ? t : VW - 1 - t;
    const ly = alongX ? (out[1] < 0 ? t : VD - 1 - t) : a - Y0;
    v.set(lx, ly, z, m);
  };
  const A0 = alongX ? s.x : s.y;
  const A1 = A0 + (alongX ? s.w : s.d);
  const inGap = (a: number) => s.gaps?.some(([g0, g1]) => a >= g0 && a < g1) ?? false;

  if (!tall) {
    // 낮은 벽: 정문 양옆은 등불을 얹은 돌기둥
    const post = (a: number) => s.gaps?.some(([g0, g1]) => a === g0 - 1 || a === g0 - 2 || a === g1 || a === g1 + 1) ?? false;
    for (let a = A0; a < A1; a++) {
      if (inGap(a)) continue;
      const h = post(a) ? LOW + 8 : LOW;
      for (let t = 0; t < 2; t++) for (let z = 0; z < h; z++) put(a, t, z, z === h - 1 ? (post(a) ? F.brass : WM.sill) : stoneAt(a, z));
    }
    for (const [g0, g1] of s.gaps ?? [])
      for (const a of [g0 - 2, g1]) {
        for (const da of [0, 1]) for (const t of [0, 1]) put(a + da, t, LOW + 8, FLAME.mid);
        put(a + 1, 1, LOW + 9, FLAME.hot);
      }
    return { vox: v.finish(), at: { x: X0 + VW / 2, y: Y0 + VD / 2, z: FLOOR } };
  }

  const spans = SPANS[sideOf(out)];
  const posts = new Set<number>();
  const torches: number[] = [];
  const bays: [number, number, Bay][] = [];
  for (const sp of spans) {
    const l = layout(sp);
    for (const p of l.posts) posts.add(p).add(p + 1);
    if (sp.torches) torches.push(...l.posts.slice(1, -1).map((p) => p + 1));
    bays.push(...l.bays);
  }
  const nearTorch = (a: number, z: number) => torches.some((ta) => Math.hypot(a - ta, (z - 31) * 1.3) < 7);

  // 벽 몸통: 돌 밑단, 회벽, 기둥, 윗보
  for (let a = A0; a < A1; a++)
    for (let t = 0; t < 2; t++)
      for (let z = 0; z < H; z++) {
        let m: number;
        if (z < 10) m = stoneAt(a, z);
        else if (z === 10 || z >= H - 2 || posts.has(a)) m = WM.timber;
        else m = nearTorch(a, z) ? WM.plasterW : WM.plaster;
        put(a, t, z, m);
      }
  // 기둥 앞 돌 받침
  for (const p of posts) for (let z = 0; z < 11; z++) put(p, 2, z, z === 10 ? WM.sill : stoneAt(p, z));

  for (const [b0, b1, kind] of bays) {
    const c = (b0 + b1) / 2;
    if (kind === 'window') {
      // 아치 창: 마름모 납살 유리, 돌 창턱
      for (let a = b0; a < b1; a++)
        for (let z = 14; z < 37; z++) {
          const dx = Math.abs(a + 0.5 - c);
          const hw = z < 31 ? 5 : Math.sqrt(Math.max(0, 25 - (z - 31) ** 2));
          if (z >= 15 && dx < hw) {
            const lead = (a + z) % 4 === 0 || (a - z + 400) % 4 === 0;
            for (let t = 0; t < 2; t++) put(a, t, z, lead ? WM.lead : z > 26 ? WM.glassL : WM.glass);
          } else if (dx < hw + 1.2 && z >= 15) for (let t = 0; t < 2; t++) put(a, t, z, WM.timber);
        }
      for (let a = Math.floor(c - 6); a < Math.ceil(c + 6); a++) for (let t = 0; t < 3; t++) put(a, t, 14, WM.sill);
    } else if (kind === 'banner') {
      const a0 = Math.round(c - BANNER_W / 2);
      const top = 39;
      for (let a = a0 - 1; a < a0 + BANNER_W + 1; a++) put(a, 2, top, F.woodD);
      put(a0 - 1, 2, top, F.brass);
      put(a0 + BANNER_W, 2, top, F.brass);
      paintBanner((col, row, m) => put(a0 + col, 2, top - 1 - row, m));
    } else if (kind === 'map') {
      // 액자에 든 지도
      const a0 = Math.round(c - 10);
      for (let a = a0; a < a0 + 20; a++)
        for (let z = 18; z < 34; z++) {
          const edge = a === a0 || a === a0 + 19 || z === 18 || z === 33;
          const coast = Math.abs(Math.sin(a * 0.45) * 3 + 26 - z) < 0.7 || Math.abs(Math.cos(a * 0.3) * 2 + 22 - z) < 0.6;
          put(a, 2, z, edge ? F.woodD : coast ? F.ink : F.paper);
        }
      put(a0 + 6, 2, 27, F.pin);
      put(a0 + 13, 2, 23, F.pin);
      put(a0 + 15, 2, 29, F.pinB);
    } else if (kind === 'gate') {
      // 정문: 돌 아치 안의 닫힌 두 짝 나무문, 위에 길드 간판
      const zc = 26;
      for (let a = b0 - 2; a < b1 + 2; a++)
        for (let z = 0; z < zc + 13; z++) {
          const dx = a + 0.5 - c;
          const r = z < zc ? Math.abs(dx) : Math.hypot(dx, z - zc);
          if (r < 10) {
            const seam = Math.abs(dx) < 0.6 || (a - b0) % 4 === 0;
            const band = z === 5 || z === 18;
            for (let t = 0; t < 2; t++) put(a, t, z, band ? WM.iron : seam ? WM.doorD : WM.door);
          } else if (r < 12.5) for (let t = 0; t < 3; t++) put(a, t, z, Math.floor(Math.atan2(z - zc, dx) * 4) % 2 ? WM.stone : WM.stoneD);
        }
      put(Math.floor(c) - 2, 2, 11, WM.iron);
      put(Math.ceil(c) + 1, 2, 11, WM.iron);
      // 간판: 나무판, 금 테두리, 방패와 별
      for (let a = Math.round(c - 7); a < Math.round(c + 7); a++)
        for (let z = 34; z < 42; z++) {
          const edge = a === Math.round(c - 7) || a === Math.round(c + 6) || z === 34 || z === 41;
          put(a, 2, z, edge ? F.gold : F.woodD);
        }
      for (const [da, z, m] of [
        [-2, 36, BANNER_PAL.s!],
        [-1, 36, BANNER_PAL.s!],
        [0, 36, BANNER_PAL.s!],
        [1, 36, BANNER_PAL.s!],
        [-2, 37, BANNER_PAL.s!],
        [-1, 37, BANNER_PAL.y!],
        [0, 37, BANNER_PAL.y!],
        [1, 37, BANNER_PAL.s!],
        [-2, 38, BANNER_PAL.s!],
        [-1, 38, BANNER_PAL.y!],
        [0, 38, BANNER_PAL.y!],
        [1, 38, BANNER_PAL.s!],
        [-1, 35, BANNER_PAL.s!],
        [0, 35, BANNER_PAL.s!],
      ] as const)
        put(Math.round(c) + da, 3, z, m);
    } else if (kind === 'board') {
      // 벽걸이 의뢰 게시판: 나무 테, 코르크, 빼곡한 의뢰서와 핀, 위에 작은 차양
      const a0 = Math.round(c - 12);
      for (let a = a0; a < a0 + 24; a++)
        for (let z = 13; z < 33; z++) put(a, 2, z, a === a0 || a === a0 + 23 || z === 13 || z === 32 ? F.woodD : F.cork);
      for (let a = a0 - 1; a < a0 + 25; a++) {
        put(a, 2, 33, F.roof);
        put(a, 3, 33, F.roof);
        put(a, 4, 32, F.darkTop);
      }
      // 의뢰서 [열, 아래 z, 너비, 높이, 등급 띠]
      const papers: [number, number, number, number, number | null][] = [
        [2, 23, 5, 7, F.gold],
        [8, 24, 4, 6, null],
        [13, 22, 5, 7, F.red],
        [19, 24, 3, 6, null],
        [2, 15, 4, 6, null],
        [7, 14, 5, 7, F.iron],
        [13, 15, 4, 5, null],
        [18, 14, 4, 7, F.gold],
      ];
      for (const [dx, z, pw, ph, rank] of papers) {
        const x = a0 + dx;
        for (let i = 0; i < pw; i++)
          for (let j = 0; j < ph; j++) {
            const line = j > 0 && j < ph - 1 && (ph - 1 - j) % 2 === 1 && i > 0 && i < pw - 1 && hash(x + i, z + j) > 0.3;
            put(x + i, 3, z + j, rank !== null && j === ph - 1 ? rank : line ? F.paperL : F.paper);
          }
        put(x + Math.floor(pw / 2), 4, z + ph - 1, (x + z) % 3 === 0 ? F.pinB : F.pin);
      }
    } else if (kind === 'trophy') {
      // 짐승 두개골: 금테 두른 나무 방패판 위 뿔 달린 두개골. 벽난로 굴뚝(z 25) 위에 건다
      const ca = Math.round(c);
      for (let a = ca - 10; a < ca + 10; a++)
        for (let z = 26; z < 42; z++) {
          const dx = a + 0.5 - ca;
          const e = (dx / 9.5) ** 2 + ((z + 0.5 - 34) / 8) ** 2;
          if (e <= 1) put(a, 2, z, e > 0.75 ? F.gold : F.woodD);
        }
      /** 오른쪽 k번째 칸과 그 거울 칸 */
      const both = (k: number, t: number, z: number, m: number) => {
        put(ca + k, t, z, m);
        put(ca - 1 - k, t, z, m);
      };
      // 머리뼈와 주둥이
      for (let k = 0; k < 6; k++)
        for (let z = 31; z < 40; z++) if (((k + 0.5) / 6) ** 2 + ((z + 0.5 - 35.5) / 4.5) ** 2 <= 1) both(k, 3, z, z === 31 ? WM.boneD : WM.bone);
      for (let k = 0; k < 3; k++)
        for (let z = 27; z < 32; z++) {
          if (k === 2 && z < 29) continue;
          both(k, 3, z, WM.bone);
          both(k, 4, z, z === 27 ? WM.boneD : WM.bone);
        }
      both(0, 4, 29, F.coal); // 콧구멍
      for (const z of [34, 35, 36]) both(2, 4, z, F.coal); // 눈구멍
      for (const z of [34, 35, 36]) both(3, 4, z, F.coal);
      both(0, 4, 38, WM.boneD);
      // 뿔: 옆으로 뻗다가 위로 굽는다 (두 칸 굵기, 끝은 밝게)
      for (const [k, z] of [
        [5, 37],
        [5, 38],
        [6, 37],
        [6, 38],
        [7, 37],
        [7, 38],
        [8, 38],
        [8, 39],
        [9, 38],
        [9, 39],
        [10, 39],
        [10, 40],
        [11, 40],
        [11, 41],
      ] as const)
        both(k, 3, z, k >= 10 ? WM.hornL : WM.horn);
    } else if (kind === 'plain') {
      // 엇갈린 버팀목 (X)
      for (let a = b0; a < b1; a++)
        for (let z = 11; z < H - 2; z++) {
          const u = (a + 0.5 - b0) / (b1 - b0);
          const w = (z + 0.5 - 11) / (H - 13);
          if (Math.abs(u - w) * (b1 - b0) < 1 || Math.abs(1 - u - w) * (b1 - b0) < 1) for (let t = 0; t < 2; t++) put(a, t, z, WM.timber);
        }
    }
  }

  // 횃불: 쇠 받침, 나무 자루, 불꽃
  for (const a of torches) {
    put(a, 2, 26, WM.iron);
    put(a, 3, 27, WM.iron);
    for (let z = 27; z < 30; z++) put(a, 3, z, F.woodD);
    put(a, 3, 30, FLAME.deep);
    put(a, 3, 31, FLAME.mid);
    put(a, 3, 32, FLAME.hot);
    put(a, 4, 30, FLAME.mid);
    put(a, 4, 31, FLAME.hot);
  }
  return { vox: v.finish(), at: { x: X0 + VW / 2, y: Y0 + VD / 2, z: FLOOR } };
}

/** 안벽 (여관): 돌 받침, 나무 판벽, 윗단 난간. 문 양옆 기둥은 조금 높다 */
function innerWall(s: Seg): { vox: Vox; at: Place } {
  const alongX = s.w >= s.d;
  const A0 = alongX ? s.x : s.y;
  const len = alongX ? s.w : s.d;
  const v = new Vox(s.w, s.d, INNER + 3);
  const gaps = s.gaps ?? [];
  for (let i = 0; i < len; i++) {
    const a = A0 + i;
    if (gaps.some(([g0, g1]) => a >= g0 && a < g1)) continue;
    const post = gaps.some(([g0, g1]) => a === g0 - 1 || a === g0 - 2 || a === g1 || a === g1 + 1);
    const h = post ? INNER + 3 : INNER;
    for (let t = 0; t < (alongX ? s.d : s.w); t++)
      for (let z = 0; z < h; z++) {
        const m = z < 2 ? WM.stone : post ? (z === h - 1 ? F.brass : WM.timber) : z === h - 1 ? WM.timber : a % 5 === 0 ? WM.panelD : WM.panel;
        if (alongX) v.set(i, t, z, m);
        else v.set(t, i, z, m);
      }
  }
  return { vox: v.finish(), at: { x: s.x + s.w / 2, y: s.y + s.d / 2, z: FLOOR } };
}

// ---------- 가구 ----------
function counter(w: number, d: number, h: number, top = F.woodL): Vox {
  return new Vox(w, d, h)
    .box(0, 0, 0, w, d, h - 2, F.wood)
    .recolor((x, y, _z, m) => (y === d - 1 && x % 6 === 0 ? F.woodD : m))
    .box(-1, -1, h - 2, w + 1, d + 1, h, top)
    .finish();
}

function table(w: number, d: number, h: number): Vox {
  const v = new Vox(w, d, h + 1).box(0, 0, h - 2, w, d, h, F.wood);
  for (const [x, y] of [
    [1, 1],
    [w - 3, 1],
    [1, d - 3],
    [w - 3, d - 3],
  ] as const)
    v.box(x, y, 0, x + 2, y + 2, h - 2, F.woodD);
  // 펼친 지도와 핀
  v.box(3, 3, h, w - 3, d - 3, h + 1, F.paper);
  v.recolor((x, y, z, m) => (z === h && m === F.paper && (Math.abs(Math.sin(x * 0.5) * 3 + 8 - y) < 0.6 || (x === 9 && y % 2 === 0)) ? F.ink : m));
  v.set(7, 6, h, F.pin);
  v.set(19, 11, h, F.pin);
  return v.finish();
}

function bookshelf(w: number, d: number, h: number): Vox {
  const v = new Vox(w, d, h);
  v.box(0, 0, 0, w, 1, h, F.woodD).box(0, 0, 0, 1, d, h, F.woodD).box(w - 1, 0, 0, w, d, h, F.woodD);
  for (const z of [0, 8, 16, h - 1]) v.box(0, 0, z, w, d, z + 1, F.woodD);
  for (const z0 of [1, 9, 17]) {
    let x = 1;
    while (x < w - 1) {
      const bw = 1 + Math.floor(hash(x, z0) * 2);
      const bh = 5 + Math.floor(hash(z0, x) * 2.5);
      v.box(x, 1, z0, Math.min(w - 1, x + bw), d - 1, Math.min(z0 + bh, z0 + 7), BOOKS[Math.floor(hash(x * 3, z0) * BOOKS.length)]!);
      x += bw;
    }
  }
  return v.finish();
}

/** 카운터 뒤 장: 두루마리 칸, 위에 금빛 길드 문장 */
function backCabinet(L: number): Vox {
  const v = new Vox(L, 4, 34);
  v.box(0, 0, 0, L, 3, 22, F.woodD);
  for (let cx = 0; cx < Math.floor((L - 2) / 5); cx++)
    for (let cz = 0; cz < 4; cz++) {
      const x = 1 + cx * 5;
      const z = 1 + cz * 5;
      v.box(x, 1, z, x + 4, 3, z + 4, 0);
      const k = hash(cx, cz);
      if (k < 0.55) {
        // 두루마리 끝
        v.box(x, 1, z, x + 4, 3, z + 2, F.paper);
        v.box(x + 1, 2, z + 2, x + 3, 3, z + 4, F.paper);
        v.set(x + 1, 2, z, F.paperL);
      } else if (k < 0.8) v.box(x, 1, z, x + 4, 3, z + 4, BOOKS[Math.floor(k * 37) % BOOKS.length]!);
    }
  v.box(-1, 0, 21, L + 1, 4, 22, F.woodL);
  // 문장 방패 (가운데)
  const c = L / 2;
  for (let z = 22; z < 34; z++)
    for (let x = c - 6; x < c + 6; x++) {
      const dx = Math.abs(x + 0.5 - c);
      const hw = z >= 27 ? 6 : 6 - (27 - z) * 1.1;
      if (dx >= hw) continue;
      const rim = dx >= hw - 1.2 || z === 33;
      const sz = z - 26;
      const star = (sz === 4 && dx < 1) || (sz === 3 && dx < 3.5) || (sz === 2 && dx < 2.5) || (sz === 1 && dx > 1 && dx < 2.5);
      v.set(x, 1, z, rim ? F.gold : star ? BANNER_PAL.y! : BANNER_PAL.s!);
      v.set(x, 2, z, rim ? F.gold : star ? BANNER_PAL.y! : BANNER_PAL.s!);
    }
  return v.finish();
}

/** 모험가 탁자: 긴 나무 탁자 위 맥주잔, 접시, 빵 */
function longTable(len: number): Vox {
  const v = new Vox(len, 9, 15);
  v.box(0, 0, 7, len, 9, 9, F.wood);
  v.recolor((x, _y, z, m) => (z === 8 && x % 7 === 0 ? F.woodD : m));
  for (const x of [2, len - 4]) {
    v.box(x, 1, 0, x + 2, 8, 1, F.woodD);
    v.box(x, 4, 0, x + 2, 5, 7, F.woodD);
  }
  v.box(4, 4, 3, len - 4, 5, 4, F.woodD);
  const mug = (x: number, y: number) => {
    v.cylinder(x, y, 9, 12, 1.4, 1.4, 1, F.wood);
    v.cylinder(x, y, 11, 12, 1.5, 1.5, 1, F.iron);
    v.cylinder(x, y, 12, 13, 1.2, 1.2, 1, F.cloth);
    v.set(Math.floor(x + 1.6), Math.floor(y), 10, F.woodD);
  };
  for (let x = 5; x < len - 3; x += 9) {
    mug(x, 2.5);
    mug(x + 4.5, 6.5);
    v.cylinder(x + 2, 6, 9, 10, 2, 2, 1, F.cloth);
    v.ellipsoid(x + 2, 6, 10, 1.6, 1.1, 1, F.woodL);
  }
  return v.finish();
}

function bench(len: number): Vox {
  const v = new Vox(len, 4, 6);
  v.box(0, 0, 4, len, 4, 6, F.wood);
  v.box(1, 1, 0, 3, 3, 4, F.woodD).box(len - 3, 1, 0, len - 1, 3, 4, F.woodD);
  return v.finish();
}

/** 무기 걸이: 칼, 창, 둥근 방패 */
function weaponRack(): Vox {
  const w = 36;
  const v = new Vox(w, 6, 32);
  v.box(0, 0, 0, w, 4, 2, F.woodD);
  v.box(0, 1, 0, 2, 3, 26, F.woodD).box(w - 2, 1, 0, w, 3, 26, F.woodD);
  v.box(0, 1, 22, w, 3, 24, F.woodD).box(0, 1, 11, w, 3, 12, F.woodD);
  // 칼 셋
  for (const x of [6, 10, 14]) {
    v.box(x, 2, 2, x + 1, 3, 5, F.woodD);
    v.box(x - 1, 2, 5, x + 2, 3, 6, F.gold);
    v.box(x, 2, 6, x + 1, 3, 21, F.iron);
  }
  // 창 둘
  for (const x of [19, 23]) {
    v.box(x, 2, 2, x + 1, 3, 27, F.woodD);
    v.box(x, 2, 27, x + 1, 3, 31, F.iron);
    v.set(x, 2, 26, F.red);
  }
  // 둥근 방패 (앞으로 걸림)
  const cx = 30;
  v.ellipsoid(cx, 4.5, 15, 4.5, 1, 4.5, BANNER_PAL.r!);
  v.recolor((x, y, z, m) => (m === BANNER_PAL.r && y >= 4 && Math.hypot(x + 0.5 - cx, z + 0.5 - 15) > 3.4 ? F.brass : m));
  v.ellipsoid(cx, 5.5, 15, 1.3, 0.8, 1.3, F.brass);
  return v.finish();
}

/** 벽난로: 돌 아궁이, 나무 선반, 굴뚝. 불은 FIRES 자리에서 따로 그린다 */
function hearth(): Vox {
  const w = 24;
  const v = new Vox(w, 10, 30);
  v.box(0, 0, 0, w, 10, 18, F.stone);
  v.recolor((x, y, z, m) => ((z % 4 === 3 || (x + (Math.floor(z / 4) % 2) * 3) % 6 === 0) && (y === 9 || x === 0 || x === w - 1) ? F.stoneD : m));
  // 아궁이 (아치)
  for (let x = 5; x < w - 5; x++)
    for (let z = 1; z < 14; z++) {
      const dx = Math.abs(x + 0.5 - w / 2);
      if (z < 9 || Math.hypot(dx, z - 9) < 7) v.box(x, 3, z, x + 1, 10, z + 1, 0);
    }
  v.box(5, 3, 1, w - 5, 10, 2, F.coal);
  v.capsule([8, 6, 2.5], [16, 7, 2.5], 1.2, F.woodD);
  v.capsule([9, 8, 3.5], [15, 5, 3.5], 1, F.wood);
  // 선반과 굴뚝
  v.box(-1, 0, 18, w + 1, 11, 20, F.woodD);
  // 굴뚝은 낮고 얇게 (위 벽에 건 장식을 가리지 않게)
  v.box(5, 0, 20, w - 5, 5, 25, F.stone);
  v.recolor((x, _y, z, m) => (m === F.stone && z >= 20 && (z % 4 === 3 || (x + (Math.floor(z / 4) % 2) * 3) % 6 === 0) ? F.stoneD : m));
  // 선반 위 촛대 둘
  for (const x of [1, w - 2]) {
    v.box(x, 8, 20, x + 1, 9, 23, F.candle);
    v.set(x, 8, 23, FLAME.hot);
  }
  return v.finish();
}

function bed(): Vox {
  const v = new Vox(14, 26, 10);
  v.box(0, 0, 0, 14, 26, 3, F.woodD);
  v.box(0, 0, 0, 14, 2, 10, F.woodD);
  v.box(1, 2, 3, 13, 25, 5, F.cloth);
  v.box(3, 3, 5, 11, 8, 7, F.cloth);
  v.box(1, 10, 5, 13, 25, 6, F.blanket);
  v.box(1, 10, 5, 13, 11, 6, F.cloth);
  return v.finish();
}

/** 협탁과 등잔 */
function nightstand(): Vox {
  const v = new Vox(7, 6, 13);
  v.box(0, 0, 0, 7, 6, 7, F.wood);
  v.box(1, 5, 2, 6, 6, 5, F.woodD);
  v.cylinder(3.5, 3, 7, 10, 1.6, 1.2, 1, F.brass);
  v.set(3, 2, 10, FLAME.mid);
  v.set(3, 2, 11, FLAME.hot);
  return v.finish();
}

function anvil(): Vox {
  const v = new Vox(16, 8, 10);
  v.cylinder(7, 4, 0, 4, 3.6, 3.2, 1, F.woodD);
  v.box(4, 2.5, 4, 10, 5.5, 7, F.iron);
  v.box(2, 1.5, 7, 12, 6.5, 9, F.iron);
  v.capsule([12, 4, 8], [15, 4, 8.4], 1.2, F.iron);
  return v.finish();
}

const mortar = mat('#7a4636');
function forge(): Vox {
  const v = new Vox(20, 16, 26);
  v.box(0, 0, 0, 20, 16, 14, F.brick);
  v.recolor((x, y, z, m) => ((z % 3 === 0 || (x + (Math.floor(z / 3) % 2) * 3) % 6 === 0) && (y === 15 || x === 0 || x === 19) && m === F.brick ? mortar : m));
  v.box(5, 8, 3, 15, 16, 10, 0); // 아궁이
  v.box(5, 8, 3, 15, 16, 4, F.coal);
  v.box(5, 2, 14, 15, 10, 26, F.brick);
  return v.finish();
}

/** 불꽃 (움직이는 물체) */
export function fireFrames(): Vox[] {
  return [0, 1, 2].map((k) => {
    const v = new Vox(10, 6, 7);
    for (let i = 0; i < 4; i++) {
      const x = 1.5 + i * 2.2 + (k === i % 3 ? 0.6 : 0);
      const hgt = 3 + ((i + k) % 3) * 1.3;
      v.ellipsoid(x, 3, 0, 1.6, 1.6, hgt, FLAME.deep);
      v.ellipsoid(x, 3.4, 0, 1.1, 1.1, hgt * 0.7, FLAME.mid);
      v.ellipsoid(x, 3.8, 0, 0.6, 0.6, hgt * 0.4, FLAME.hot);
    }
    return v.finish();
  });
}

function barrel(): Vox {
  const v = new Vox(9, 9, 11);
  v.cylinder(4.5, 4.5, 0, 11, 3.8, 3.8, 1, F.wood);
  v.ellipsoid(4.5, 4.5, 5.5, 4.4, 4.4, 4.2, F.wood, (x, y) => Math.hypot(x - 4.5, y - 4.5) > 3.6);
  v.recolor((_x, _y, z, m) => (z === 2 || z === 8 ? F.iron : m));
  return v.finish();
}

function crate(): Vox {
  const v = new Vox(9, 9, 9);
  v.box(0, 0, 0, 9, 9, 9, F.wood);
  v.recolor((x, y, z, m) => {
    const ex = x === 0 || x === 8;
    const ey = y === 0 || y === 8;
    const ez = z === 0 || z === 8;
    return (ex && ey) || (ex && ez) || (ey && ez) || (ey && Math.abs(x - z) < 1) ? F.woodD : m;
  });
  return v.finish();
}

function dummy(): Vox {
  const v = new Vox(12, 8, 28);
  v.capsule([6, 4, 0], [6, 4, 14], 1, F.woodD);
  v.ellipsoid(6, 4, 15, 4, 3, 5.5, F.straw);
  v.ellipsoid(6, 4, 23, 3, 3, 3.2, F.straw);
  v.capsule([1, 4, 17], [11, 4, 17], 1, F.woodD);
  v.box(4, 6.6, 14, 8, 7.6, 18, F.red);
  v.set(6, 7, 16, F.cloth);
  return v.finish();
}

/** 활 과녁: 세 발 받침 위 둥근 짚 과녁 */
function target(): Vox {
  const v = new Vox(16, 8, 24);
  v.capsule([3, 6, 0], [6, 3.5, 14], 0.9, F.woodD);
  v.capsule([13, 6, 0], [10, 3.5, 14], 0.9, F.woodD);
  v.capsule([8, 0.5, 0], [8, 3, 12], 0.9, F.woodD);
  v.ellipsoid(8, 4.5, 14, 7, 1.4, 7, F.straw);
  v.recolor((x, y, z, m) => {
    if (m !== F.straw || y < 4) return m;
    const r = Math.hypot(x + 0.5 - 8, z + 0.5 - 14);
    return r < 1.6 ? F.gold : r < 3.2 ? F.red : r < 4.8 ? F.cloth : r < 5.8 ? F.red : m;
  });
  v.capsule([9, 5, 15], [11, 8, 17], 0.4, F.woodD);
  return v.finish();
}

/** 깃대에 단 길드 깃발 (앞 +y) */
function bannerStand(): Vox {
  const v = new Vox(16, 4, 36);
  v.cylinder(8, 2, 0, 2, 3, 2.5, 1, F.stoneD);
  v.box(7.5, 1.5, 0, 8.5, 2.5, 35, F.woodD);
  v.box(1, 1.5, 32, 15, 2.5, 33, F.woodD);
  v.set(8, 2, 35, F.gold);
  paintBanner((c, r, m) => v.set(2 + c, 3, 31 - r, m));
  return v.finish();
}

function flag(color: number): Vox {
  const v = new Vox(12, 3, 26);
  v.capsule([1.5, 1.5, 0], [1.5, 1.5, 25], 0.9, F.woodD);
  v.box(2, 1, 15, 11, 2, 23, color);
  v.box(10, 1, 16, 12, 2, 22, color, (x, _y, z) => Math.abs(z - 19) < 12 - x + 1);
  return v.finish();
}

/** 촛대: 쇠 기둥 위 굵은 초 */
function candleStand(): Vox {
  const v = new Vox(6, 6, 22);
  v.cylinder(3, 3, 0, 1, 2.6, 2.6, 1, F.ironD);
  v.box(2.5, 2.5, 1, 3.5, 3.5, 16, F.ironD);
  v.cylinder(3, 3, 16, 17, 2.4, 2.4, 1, F.ironD);
  v.cylinder(3, 3, 17, 20, 1.2, 1.2, 1, F.candle);
  v.set(3, 3, 20, FLAME.mid);
  v.set(3, 3, 21, FLAME.hot);
  return v.finish();
}

function globe(): Vox {
  const v = new Vox(10, 10, 18);
  v.cylinder(5, 5, 0, 2, 3, 2.4, 1, F.woodD);
  v.box(4.5, 4.5, 2, 5.5, 5.5, 8, F.woodD);
  v.ellipsoid(5, 5, 12, 4, 4, 4, F.sea);
  v.recolor((x, y, z, m) => (m === F.sea && hash(Math.floor(x / 2) + 3 * Math.floor(z / 2), Math.floor(y / 2)) > 0.62 ? F.land : m));
  for (let z = 8; z <= 16; z++) {
    v.set(0, 5, z, F.brass);
    v.set(9, 5, z, F.brass);
  }
  return v.finish();
}

function scales(): Vox {
  const v = new Vox(12, 5, 10);
  v.box(4, 1, 0, 8, 4, 1, F.brass);
  v.box(5.5, 2, 1, 6.5, 3, 8, F.brass);
  v.box(1, 2, 8, 11, 3, 9, F.brass);
  v.cylinder(2, 2.5, 3, 4, 2, 2, 1, F.brass);
  v.cylinder(10, 2.5, 4, 5, 2, 2, 1, F.brass);
  return v.finish();
}

function crystalBall(): Vox {
  const v = new Vox(9, 9, 11);
  v.cylinder(4.5, 4.5, 0, 3, 3.4, 2.4, 1, F.woodD);
  v.ellipsoid(4.5, 4.5, 6.4, 3.6, 3.6, 3.6, F.crystal);
  return v.finish();
}

function plant(): Vox {
  const v = new Vox(10, 10, 16);
  v.cylinder(5, 5, 0, 5, 3.2, 3.8, 1, F.pot);
  for (const [x, y, z, r] of [
    [5, 5, 9, 3.6],
    [3, 4, 7, 2.6],
    [7, 6, 7.5, 2.6],
    [5, 6, 12, 2.4],
  ] as const)
    v.ellipsoid(x, y, z, r, r, r, F.leaf);
  return v.finish();
}

/** 물약 진열장: 뒤판 없이 양쪽에서 병이 보인다 (홀 가운데 서 있어서) */
function potionShelf(): Vox {
  const v = new Vox(26, 5, 18);
  v.box(0, 0, 0, 1, 5, 18, F.woodD).box(25, 0, 0, 26, 5, 18, F.woodD).box(0, 0, 0, 26, 5, 1, F.woodD).box(0, 0, 9, 26, 5, 10, F.woodD).box(0, 0, 17, 26, 5, 18, F.woodD);
  const glassy = ['#d6455b', '#5aa05a', '#4a6fa5', '#e8c15a', '#9b7fd6'].map((c) => mat(c));
  for (let i = 0; i < 6; i++)
    for (const z0 of [1, 10]) {
      const m = glassy[(i + z0) % glassy.length]!;
      v.ellipsoid(2.5 + i * 4.2, 2.6, z0 + 2.2, 1.6, 1.6, 2.2, m);
      v.box(2 + i * 4.2, 2, z0 + 4, 3 + i * 4.2, 3, z0 + 6, F.cork);
    }
  return v.finish();
}

/** 길드장 책상 위: 서류, 깃펜, 도장 */
function guildDesk(): Vox {
  const v = new Vox(32, 12, 16);
  v.box(1, 1, 0, 31, 11, 9, F.wood);
  v.recolor((x, y, z, m) => (y === 10 && (x % 6 === 1 || z === 0 || z === 8) ? F.woodD : m));
  v.box(0, 0, 9, 32, 12, 11, F.darkTop);
  v.box(5, 3, 11, 12, 9, 12, F.paper);
  v.box(6, 4, 12, 13, 9, 13, F.paper);
  v.set(9, 6, 13, F.red);
  v.cylinder(19, 5, 11, 13, 1.3, 1.1, 1, F.coal);
  v.capsule([19.5, 5, 13], [22, 4, 17], 0.55, F.cloth);
  v.cylinder(26, 6, 11, 14, 1.4, 1.4, 1, F.brass);
  return v.finish();
}

/** 긴 카운터 (앞 +y): 판넬 앞판과 윗판. 접수 창구에는 장부·종·서류·깃펜, 바에는 맥주잔·쟁반·병.
 *  lamp 쪽 끝(가운데 틈 쪽)에 등불 기둥을 세운다 */
function longCounter(L: number, kind: 'desk' | 'bar', lamp: 'start' | 'end'): Vox {
  const D = 9;
  const H = 12;
  const v = new Vox(L + 2, D + 2, H + 14);
  v.box(1, 1, 0, L + 1, D + 1, H - 1, F.wood);
  v.recolor((x, y, z, m) => {
    if (y !== D || m !== F.wood) return m;
    const px = (x - 1) % 9;
    return z < 1 || z >= H - 3 || px === 0 || px === 8 ? F.woodD : m;
  });
  v.box(0, 0, H - 1, L + 2, D + 2, H, F.woodL);
  for (let x0 = 7; x0 + 16 < L; x0 += 22) {
    if (kind === 'desk') {
      // 펼친 장부, 잉크병과 깃펜, 종, 서류 더미
      v.box(x0, 3, H, x0 + 9, 9, H + 1, F.red);
      v.box(x0 + 1, 4, H + 1, x0 + 8, 8, H + 2, F.paper);
      v.box(x0 + 4, 4, H + 1, x0 + 5, 8, H + 2, F.paperL);
      v.cylinder(x0 + 11, 5, H, H + 2, 1.3, 1.1, 1, F.coal);
      v.capsule([x0 + 11.5, 5, H + 2], [x0 + 13.5, 4, H + 5.5], 0.55, F.cloth);
      v.cylinder(x0 + 16, 5.5, H, H + 3, 2.2, 1.1, 1, F.brass);
      if ((x0 / 22) % 2 === 0) {
        v.box(x0 + 1, 2, H, x0 + 7, 3, H + 1, F.paper);
        v.box(x0 + 19, 3, H, x0 + 24, 8, H + 3, F.paper);
        v.recolor((_x, _y, z, m) => (m === F.paper && z === H + 1 ? F.paperL : m));
      }
    } else {
      // 맥주잔, 쟁반, 병
      for (const [dx, dy] of [
        [0, 3],
        [4, 6.5],
        [14, 4],
      ] as const) {
        v.cylinder(x0 + dx, dy, H, H + 3, 1.4, 1.4, 1, F.wood);
        v.cylinder(x0 + dx, dy, H + 2, H + 3, 1.5, 1.5, 1, F.iron);
        v.cylinder(x0 + dx, dy, H + 3, H + 4, 1.2, 1.2, 1, F.cloth);
      }
      // 나무 쟁반
      v.box(x0 + 6, 3, H, x0 + 11, 8, H + 1, F.woodD);
      v.cylinder(x0 + 18, 4, H, H + 5, 1, 1, 1, F.leaf);
      v.cylinder(x0 + 18, 4, H + 5, H + 7, 0.5, 0.5, 1, F.leaf);
    }
  }
  // 등불 기둥
  const px = lamp === 'start' ? 1 : L - 1;
  v.box(px, 4, H, px + 2, 6, H + 9, F.woodD);
  v.box(px - 1, 3, H + 9, px + 3, 7, H + 10, F.ironD);
  for (const [cx, cy] of [
    [px - 1, 3],
    [px + 2, 3],
    [px - 1, 6],
    [px + 2, 6],
  ] as const)
    v.box(cx, cy, H + 10, cx + 1, cy + 1, H + 12, F.ironD);
  v.box(px, 4, H + 10, px + 2, 6, H + 11, FLAME.mid);
  v.box(px, 4, H + 11, px + 2, 6, H + 12, FLAME.hot);
  v.box(px - 1, 3, H + 12, px + 3, 7, H + 13, F.ironD);
  return v.finish();
}

/** 낮은 나무 난간 (길이 방향 x): 위아래 가로대와 살 */
function railing(len: number): Vox {
  const v = new Vox(len, 2, 9);
  v.box(0, 0, 7, len, 2, 9, F.wood);
  v.box(0, 0.5, 1, len, 1.5, 2, F.woodD);
  for (let x = 0; x < len; x += 3) v.box(x, 0.5, 0, x + 1, 1.5, 7, F.woodD);
  v.box(0, 0, 0, 2, 2, 10, F.woodD).box(len - 2, 0, 0, len, 2, 10, F.woodD);
  return v.finish();
}

/** 술통 선반 (앞 +y): 누운 술통 아래 셋, 위 둘. 앞에 놋쇠 꼭지 */
function kegRack(): Vox {
  const v = new Vox(30, 10, 20);
  v.box(0, 0, 0, 30, 10, 1, F.woodD);
  for (const x of [0, 29]) v.box(x, 0, 0, x + 1, 10, 19, F.woodD);
  v.box(0, 0, 9, 30, 10, 10, F.woodD);
  const keg = (x: number, z: number) => {
    // 누운 술통: 가운데가 부른 몸통, 납작한 두 끝, 앞 끝에 꼭지
    v.box(x - 4.5, 1, z - 4.5, x + 4.5, 9, z + 4.5, F.wood, (px, py, pz) => Math.hypot(px + 0.5 - x, pz + 0.5 - z) <= 3.6 + 0.6 * (1 - ((py + 0.5 - 5) / 4) ** 2));
    v.recolor((px, py, pz, m) => (m === F.wood && Math.hypot(px + 0.5 - x, pz + 0.5 - z) <= 4.6 && (py === 1 || py === 8 || py === 3 || py === 6) ? F.woodD : m));
    v.box(x - 0.5, 9, z - 1, x + 0.5, 10, z, F.brass);
  };
  for (const x of [5.5, 15, 24.5]) keg(x, 5);
  for (const x of [10, 20]) keg(x, 14);
  return v.finish();
}

/** 길드장 단상 (+x 쪽에 계단 셋): 돌 옆면, 금 테 두른 마루, 가운데 붉은 깔개가 계단을 타고 내려온다 */
function dais(w: number, d: number): Vox {
  const v = new Vox(w + 6, d, DAIS_H);
  v.box(0, 0, 0, w, d, DAIS_H, F.stone);
  for (let i = 0; i < 3; i++) v.box(w + i * 2, 4, 0, w + i * 2 + 2, d - 4, DAIS_H - 1 - i, F.stone);
  v.recolor((x, y, z, m) => {
    if (m !== F.stone) return m;
    const top = z === DAIS_H - 1 || (x >= w && z === DAIS_H - 2 - Math.floor((x - w) / 2));
    const carpet = Math.abs(y + 0.5 - d / 2) < 6;
    if (top && carpet) return Math.abs(y + 0.5 - d / 2) > 4.5 ? F.gold : F.carpet;
    if (top) return x >= w - 1 || y === 0 || y === d - 1 ? F.gold : F.woodL;
    return (x + z * 3) % 6 === 0 || z === 0 ? F.stoneD : m;
  });
  return v.finish();
}

/** 여관·주점 둥근 탁자: 외다리, 맥주잔 둘과 빵 접시 */
function roundTable(): Vox {
  const v = new Vox(14, 14, 13);
  v.cylinder(7, 7, 0, 1, 3.4, 3.4, 1, F.woodD);
  v.box(6, 6, 1, 8, 8, 7, F.woodD);
  v.cylinder(7, 7, 7, 9, 6.6, 6.6, 1, F.wood);
  v.recolor((x, y, z, m) => (z === 8 && m === F.wood && Math.hypot(x + 0.5 - 7, y + 0.5 - 7) > 5.6 ? F.woodD : m));
  for (const [x, y] of [
    [4, 5],
    [10, 9],
  ] as const) {
    v.cylinder(x, y, 9, 12, 1.4, 1.4, 1, F.wood);
    v.cylinder(x, y, 11, 12, 1.5, 1.5, 1, F.iron);
    v.cylinder(x, y, 12, 13, 1.2, 1.2, 1, F.cloth);
  }
  v.cylinder(8.5, 4.5, 9, 10, 2, 2, 1, F.cloth);
  v.ellipsoid(8.5, 4.5, 10, 1.6, 1.1, 1, F.woodL);
  return v.finish();
}

function stool(h = 6): Vox {
  const v = new Vox(6, 6, h);
  v.cylinder(3, 3, h - 2, h, 2.6, 2.6, 1, F.wood);
  for (const [x, y] of [
    [1, 1],
    [4, 1],
    [1, 4],
    [4, 4],
  ] as const)
    v.box(x, y, 0, x + 1, y + 1, h - 2, F.woodD);
  return v.finish();
}

export interface Placed {
  vox: Vox;
  at: Place;
}

let furniture: Placed[] | null = null;

function furnish(): Placed[] {
  const f = FLOOR;
  const P = (vox: Vox, x: number, y: number, rot = 0, z = f): Placed => ({ vox, at: { x, y, z, rot } });
  const shelf = bookshelf(22, 6, 24);
  const bedV = bed();
  const plantV = plant();
  const barrelV = barrel();
  const crateV = crate();
  const dummyV = dummy();
  const banner = bannerStand();
  const candle = candleStand();
  const stoolV = stool();
  const barStool = stool(8);
  const tableR = roundTable();
  const rail38 = railing(38);
  /** 둥근 탁자와 둘레 의자 셋 */
  const tavern = (x: number, y: number): Placed[] => [P(tableR, x, y), P(stoolV, x - 10, y), P(stoolV, x + 10, y), P(stoolV, x, y + 10)];
  const [o0, o1] = OPENING;
  return [
    // ----- 홀을 가로지르는 카운터: 북쪽 접수 창구, 남쪽 주점 바, 끝에서 벽까지 난간 -----
    P(longCounter(62, 'desk', 'start'), COUNTER_X, (40 + o0) / 2, E),
    P(longCounter(62, 'bar', 'end'), COUNTER_X, (o1 + 192) / 2, E),
    P(rail38, COUNTER_X, 21, E),
    P(rail38, COUNTER_X, 211, E),
    // ----- 로비: 벽난로(위에 두개골), 주점 탁자, 바 의자, 정문 옆 화분 -----
    P(hearth(), 186, 7),
    ...tavern(172, 50),
    ...tavern(206, 50),
    ...tavern(189, 86),
    ...[136, 148, 160, 172, 184].map((y) => P(barStool, 148, y)),
    ...tavern(158, 212),
    P(plantV, 224, 100),
    P(plantV, 224, 134),
    // ----- 카운터 안쪽: 접수 뒤장(길드 문장), 바 뒤 술통 선반 -----
    P(backCabinet(28), 112, 72, E),
    P(kegRack(), 120, 160, E),
    // ----- 맨 안쪽: 계단 위 길드장 단상 (책상, 책장, 촛대), 양옆 깃발 -----
    P(dais(32, 60), 21, AISLE_Y),
    P(guildDesk(), 22, AISLE_Y, E, GM_SPOT.z),
    P(shelf, 5, 97, E, GM_SPOT.z),
    P(shelf, 5, 135, E, GM_SPOT.z),
    P(candle, 24, 96, 0, GM_SPOT.z),
    P(candle, 24, 136, 0, GM_SPOT.z),
    P(banner, 8, 76, E),
    P(banner, 8, 156, E),
    // ----- 북서쪽: 작전 탁자, 북쪽 가운데: 길드원 식탁 -----
    P(table(28, 16, 9), 45, 45),
    P(shelf, 16, 5),
    P(shelf, 74, 5),
    P(globe(), 12, 34),
    P(longTable(30), 110, 32),
    P(bench(26), 110, 25.5),
    P(bench(26), 110, 38.5),
    // ----- 남쪽: 감정대 -----
    P(counter(30, 8, 10), 78, 150),
    P(scales(), 70, 150, 0, f + 10),
    P(crystalBall(), 87, 150, 0, f + 10),
    P(potionShelf(), 78, 166, N),
    // ----- 남쪽: 울타리 친 시험장 (가운데 북쪽이 입구) -----
    P(railing(44), 78, 186),
    P(railing(22), 123, 186),
    P(railing(44), 56, 208, E),
    P(dummyV, 78, 212, N),
    P(dummyV, 114, 212, N),
    P(target(), 96, 222, N),
    P(flag(F.green), 74, 228),
    P(flag(F.red), 126, 226),
    P(weaponRack(), 64, 208, E),
    // ----- 남서쪽: 공방 -----
    P(forge(), 12, 182, E),
    P(anvil(), 36, 184),
    P(barrelV, 10, 216),
    P(barrelV, 20, 222),
    P(crateV, 38, 224),
    P(crateV, 47, 224),
    // ----- 남동쪽 여관 (벽으로 나눈 유일한 방): 동쪽 벽에 머리를 둔 침대 셋 -----
    ...[152, 173, 194].map((y) => P(bedV, INN[2] - 13, y, W)),
    P(nightstand(), 226.5, 162.5, W),
    P(nightstand(), 226.5, 183.5, W),
    P(tableR, 206, 218),
    P(stoolV, 196, 218),
    P(stoolV, 216, 218),
    P(plantV, 186, 224),
  ];
}

/** 불꽃 자리: 로비 벽난로, 공방 화덕 */
export const FIRES: Place[] = [
  { x: 186, y: 9.5, z: FLOOR + 2 },
  { x: 17, y: 182, z: FLOOR + 4, rot: E },
];

let floor: Vox | null = null;
const walls = new Map<string, { vox: Vox; at: Place }>();

/** 카메라 방향에 맞는 정적인 물체 전부 (바닥, 벽, 가구) */
export function staticScene(cam: Camera): Placed[] {
  floor ??= floorVox();
  furniture ??= furnish();
  const out: Placed[] = [{ vox: floor, at: { x: MAP_W / 2, y: MAP_D / 2, z: 0 } }];
  for (const s of SEGS) {
    const tall = s.out ? facesAway(cam, s.out[0], s.out[1]) : false;
    const key = `${s.x},${s.y},${s.w},${s.d},${tall}`;
    let w = walls.get(key);
    if (!w) {
      w = s.out ? outerWall(s, tall) : innerWall(s);
      walls.set(key, w);
    }
    out.push(w);
  }
  return [...out, ...furniture];
}
