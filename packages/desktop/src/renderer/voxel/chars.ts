// 길드원 복셀 모델: 2등신, 키 약 32칸. 몸짓마다 프레임별 모델을 만든다.
// 본부 맵(stage.ts)과 길드원 판·카드의 초상(portrait.ts)이 이 모델 하나를 쓴다. 모두 이 앱의 오리지널 캐릭터다.
// 모델의 앞은 +y, 발 중심은 (CX, CY, 0)이다.
import type { Pose } from '../../shared/scene.js';
import { mix, ramp } from '../pixel/engine.js';
import { mat, Vox } from './model.js';

export const CW = 24;
export const CD = 24;
export const CH = 36;
const CX = 12;
const CY = 12;

type P3 = readonly [number, number, number];

interface Look {
  robe: string;
  trim: string;
  boots: string;
  hair: string;
  hairStyle: 'long' | 'spiky' | 'bob' | 'short';
  belt?: string;
  apron?: string;
  band?: string;
  /** 홍채 색 */
  iris: string;
  brows?: boolean;
  monocle?: boolean;
  crown?: boolean;
  quill?: boolean;
  /** 허리띠 앞 금 버클 */
  buckle?: boolean;
  /** 목둘레 깃 색 (없으면 trim) */
  collar?: string;
  /** 등 망토 색. 있으면 깃은 점박이 흰 털 */
  cape?: string;
  /** 챙 넓은 여행 모자 색 (의뢰인) */
  hat?: string;
}

const LOOK: Record<string, Look> = {
  // 엘린: 긴 갈색 머리, 호박색 로브, 귀 뒤의 깃펜
  design: { robe: '#de8f34', trim: '#f4e2bd', belt: '#f4e2bd', boots: '#5b3a2b', hair: '#7d4a30', hairStyle: 'long', iris: '#9a5a22', quill: true, buckle: true },
  // 도른: 삐죽 머리, 청록 머리띠, 가죽 앞치마
  implement: { robe: '#3f6f74', trim: '#35595e', apron: '#8b5a3c', boots: '#4a3326', hair: '#434b6e', band: '#2a9d8f', hairStyle: 'spiky', iris: '#2e7d84', brows: true },
  // 미라: 라벤더 단발, 보라 로브, 외눈 안경
  verify: { robe: '#7f5fc9', trim: '#e8c15a', belt: '#e8c15a', boots: '#4b3552', hair: '#c8b8e6', hairStyle: 'bob', iris: '#7552b8', monocle: true, collar: '#ece4f8' },
  // 길드장: 붉은 망토와 금관
  'guild-master': { robe: '#a8343a', trim: '#f5efe0', belt: '#f2c14e', boots: '#3f2b2b', hair: '#9a6a3e', hairStyle: 'short', iris: '#6a3a26', crown: true, cape: '#7a2230', collar: '#f7f1e6' },
};
/** 의뢰인: 정문으로 들어와 접수 창구에 의뢰를 내고 나간다. 이 앱의 오리지널 행인들이다 */
export const VISITORS = ['visitor-traveler', 'visitor-merchant', 'visitor-villager'] as const;
Object.assign(LOOK, {
  // 나그네: 풀색 망토, 밀짚 모자
  'visitor-traveler': { robe: '#5d7a3e', trim: '#d8c79a', belt: '#7a5232', boots: '#4a3326', hair: '#4a3324', hairStyle: 'short', iris: '#5a4030', hat: '#d9b45a' },
  // 상인: 자두색 옷, 짙은 모자
  'visitor-merchant': { robe: '#8a4a6a', trim: '#f0d8a8', belt: '#e0b050', boots: '#3c2a30', hair: '#c7a06a', hairStyle: 'short', iris: '#6a4a2a', hat: '#3d3550', buckle: true },
  // 마을 사람: 푸른 옷, 땋지 않은 긴 머리
  'visitor-villager': { robe: '#5f78a8', trim: '#eee4cf', belt: '#eee4cf', boots: '#4a3a30', hair: '#2f2a3a', hairStyle: 'long', iris: '#3a3a5a' },
} satisfies Record<(typeof VISITORS)[number], Look>);
// 명단 둘째부터의 길드원 (이름은 skin.ts). 머리 모양은 위 넷을 다시 쓰고 색과 장신구를 바꾼다. 직무 표시는 직무마다 같다:
// 전략가는 깃펜, 대장장이는 머리띠와 앞치마, 감정사는 외눈 안경과 금빛 단
// 세나 검은 단발 · 오렌 붉은 삐죽 머리 · 하루 짧은 금발 / 카이 짧은 갈색 머리 · 테오 검은 긴 머리 · 단비 주황 단발 / 노엘 짧은 은발 · 리타 분홍 긴 머리 · 제드 짙은 삐죽 머리
Object.assign(LOOK, {
  'design#1':{ robe: '#e07a3a', trim: '#f6e6c4', belt: '#f6e6c4', boots: '#4a2f2a', hair: '#2c2433', hairStyle: 'bob', iris: '#5a3a2a', quill: true },
  'design#2': { robe: '#c9782c', trim: '#efd9a8', belt: '#7a4a2a', boots: '#4a3326', hair: '#b8442e', hairStyle: 'spiky', iris: '#7a3a22', quill: true, brows: true },
  'design#3': { robe: '#e3a24a', trim: '#fbeed2', belt: '#fbeed2', boots: '#5b3a2b', hair: '#e2c27a', hairStyle: 'short', iris: '#6a5a2a', quill: true, buckle: true },
  'implement#1': { robe: '#3a7a6e', trim: '#2f5f57', apron: '#7a4e34', boots: '#3a2a20', hair: '#5a3a26', band: '#3fb5a0', hairStyle: 'short', iris: '#3a6a5a' },
  'implement#2': { robe: '#356a7e', trim: '#2b5566', apron: '#94643f', boots: '#4a3326', hair: '#2a2a30', band: '#2a9d8f', hairStyle: 'long', iris: '#2e5d74' },
  'implement#3': { robe: '#4a7d6a', trim: '#3a6354', apron: '#6e4a36', boots: '#3f2f25', hair: '#c97a3a', band: '#2ab0a0', hairStyle: 'bob', iris: '#3a7a5a', brows: true },
  'verify#1': { robe: '#6a5bb8', trim: '#e8c15a', belt: '#e8c15a', boots: '#3f3352', hair: '#e6e6ee', hairStyle: 'short', iris: '#5a4aa8', monocle: true, collar: '#ece4f8' },
  'verify#2': { robe: '#8e5fbf', trim: '#f0d070', belt: '#f0d070', boots: '#4b3552', hair: '#e89ab8', hairStyle: 'long', iris: '#8a4a8a', monocle: true, collar: '#f4e8f4' },
  'verify#3': { robe: '#6e4fa8', trim: '#d8b04a', belt: '#d8b04a', boots: '#352a45', hair: '#3a3048', hairStyle: 'spiky', iris: '#5a3a8a', monocle: true, brows: true, collar: '#e4dcf0' },
} satisfies Record<string, Look>);
const FALLBACK: Look = { robe: '#8c8c99', trim: '#d8d2c4', boots: '#45404a', hair: '#574c55', hairStyle: 'short', iris: '#4a4048' };

const M = {
  skin: mat('#f6d0ae', { over: { outline: '#7a3f36', dark: '#e3a58a', light: '#fde4cc', hi: '#fff1e2' } }),
  eye: mat('#2e1d38', { noOutline: true }),
  eyeHi: mat('#fff8f0', { noOutline: true }),
  mouth: mat('#b5534d', { noOutline: true }),
  blush: mat('#f2a59a', { noOutline: true }),
  paper: mat('#f2e1b4'),
  paperEnd: mat('#c79a5c'),
  ink: mat('#5a4a6a', { noOutline: true }),
  feather: mat('#f7f1e6'),
  wood: mat('#9a6b3f'),
  iron: mat('#9aa6b2'),
  brass: mat('#d6a23e'),
  glass: mat('#bfe3f0', { noOutline: true }),
  gold: mat('#f2c14e'),
  gem: mat('#d6455b', { noOutline: true }),
  mug: mat('#d9a05b'),
  mugBand: mat('#7a5232'),
  foam: mat('#fbf3e0'),
};

type Prop = 'scroll' | 'write' | 'hammerUp' | 'hammerDown' | 'lensUp' | 'lensDown' | 'mug' | null;

interface Spec {
  hands: [P3, P3];
  /** 왼발 앞으로 (+1) / 오른발 앞으로 (-1) */
  step: number;
  blink: boolean;
  prop: Prop;
}

const SHOULDER_L: P3 = [CX - 4.6, CY, 15.6];
const SHOULDER_R: P3 = [CX + 4.6, CY, 15.6];
const DOWN: [P3, P3] = [
  [CX - 5.8, CY + 0.6, 9.6],
  [CX + 5.8, CY + 0.6, 9.6],
];

// ---------- 얼굴 ----------
// 얼굴은 문자 격자로 찍는다. 왼쪽 반만 적고 좌우로 뒤집어 붙인다. 격자 왼쪽 끝은 x = CX - 6, 첫 줄은 z = FACE_TOP
// l 짙은 눈, w 반짝임, i 홍채, b 볼, m 입, d 눈썹(첫 줄)
const FACE_TOP = 25;
// prettier-ignore
const FACE_OPEN = [
  '......',
  '..ll..',
  '..wl..',
  '..ll..',
  '..il..',
  '.b....',
  '.....m',
];
// prettier-ignore
const FACE_CLOSED = [
  '......',
  '......',
  '......',
  '..ll..',
  '......',
  '.b....',
  '.....m',
];
const FACE_BROW = '..dd..';
/** 얼굴판이 머리 구 표면보다 앞으로 나오는 최대 거리. 무늬 칸이 모두 평평한 앞 칸에 남는 가장 작은 값 */
const FACE_BULGE = 1.5;
/**
 * 머리 구의 앞쪽 반지름(깊이). 너비(7.2)보다 얇게 둔다: 몸통 앞은 중심에서 3.6칸, 옆머리 앞선은 4칸 남짓이라
 * 얼굴이 6칸 넘게 나오면 옆이나 비스듬히 볼 때 얼굴이 머리카락과 몸 앞으로 튀어나와 보인다
 */
const HEAD_RY = 5.6;
/** 외눈 안경을 두를 오른눈 범위 (격자 열 c0..c1, 줄 r0..r1) */
const RIGHT_EYE = [8, 9, 1, 4] as const;

function face(v: Vox, look: Look, blink: boolean): void {
  const pal: Record<string, number> = {
    l: M.eye,
    w: M.eyeHi,
    i: mat(look.iris, { noOutline: true }),
    b: M.blush,
    m: M.mouth,
    d: mat(mix(look.hair, '#1a1020', 0.35), { noOutline: true }),
  };
  const x0 = CX - 6;
  const rows = [...(blink ? FACE_CLOSED : FACE_OPEN)];
  if (look.brows) rows[0] = FACE_BROW;
  rows.forEach((half, r) => {
    const row = half + [...half].reverse().join('');
    [...row].forEach((ch, c) => {
      const m = pal[ch];
      if (m) v.paintFront(x0 + c, FACE_TOP - r, m, M.skin);
    });
  });
  if (look.monocle && !blink) {
    // 오른눈 둘레 피부에 금테를 칠하고(얼굴 앞에 띄우면 비스듬히 볼 때 금빛 덩어리가 된다), 테 아래 바깥에서 가슴으로 줄
    const [c0, c1, r0, r1] = RIGHT_EYE;
    for (let c = c0 - 1; c <= c1 + 1; c++)
      for (let r = r0 - 1; r <= r1 + 1; r++) {
        if (c > c0 - 1 && c < c1 + 1 && r > r0 - 1 && r < r1 + 1) continue;
        v.paintFront(x0 + c, FACE_TOP - r, M.gold, M.skin);
      }
    const fy = v.front(x0 + c1 + 1, FACE_TOP - r1 - 1);
    if (fy >= 0) v.capsule([x0 + c1 + 1.5, fy + 0.5, FACE_TOP - r1 - 1.5], [CX + 5.4, CY + 3, 15], 0.45, M.gold);
  }
}

/** 머리카락 재질: 가장 밝은 단계를 눌러, 정수리에 하얗게 뜬 반짝임이 대머리처럼 보이지 않게 한다 */
function hairMat(hex: string): number {
  const r = ramp(hex);
  return mat(hex, { over: { hi: mix(r.light, r.hi, 0.3) } });
}

function build(look: Look, s: Spec): Vox {
  const v = new Vox(CW, CD, CH);
  const robe = mat(look.robe);
  const trim = mat(look.trim);
  const boots = mat(look.boots);
  const hair = hairMat(look.hair);

  // 발 (걸을 때 앞뒤로)
  for (const [side, fwd] of [
    [-1, s.step],
    [1, -s.step],
  ] as const) {
    const x0 = side < 0 ? CX - 4 : CX + 1;
    const dy = fwd * 2;
    v.box(x0, CY - 2 + dy, fwd < 0 ? 1 : 0, x0 + 3, CY + 3 + dy, fwd < 0 ? 4 : 3, boots);
  }
  // 로브: 아래가 넓은 원기둥, 단과 허리띠, 앞치마
  v.cylinder(CX, CY, 3, 17, 6.4, 4.3, 0.84, robe);
  v.recolor((x, y, z, m) => {
    if (m !== robe) return m;
    if (z < 5) return trim;
    // 허리띠와 앞 가운데 금 버클
    if (look.belt && z === 10) return look.buckle && y >= CY + 3 && (x === CX - 1 || x === CX) ? M.gold : mat(look.belt);
    // 앞치마와 주머니 윗선
    if (look.apron && y >= CY + 1 && z >= 5 && z <= 15) return z === 9 && Math.abs(x + 0.5 - CX) < 3 ? mat(mix(look.apron, '#1a1020', 0.3)) : mat(look.apron);
    return m;
  });
  if (look.cape) {
    // 등 망토: 어깨에서 밑단 위까지 로브 뒤쪽을 한 칸 두껍게 덮는다
    v.cylinder(CX, CY - 0.3, 4, 17.4, 7, 4.9, 0.9, mat(look.cape), (_x, y) => y < CY - 0.4);
  }
  // 목둘레 깃: 머리와 몸 사이를 나눈다. 망토가 있으면 점박이 흰 털 깃을 어깨와 등에만 두른다
  // (앞까지 두르면 얼굴 바로 밑의 흰 띠가 수염처럼 보인다)
  const collar = mat(look.collar ?? look.trim);
  v.cylinder(
    CX,
    CY,
    15.6,
    17.6,
    look.cape ? 5.6 : 4.9,
    look.cape ? 5 : 4.4,
    0.86,
    collar,
    (x, y) => ((x - CX) / 3.4) ** 2 + ((y - CY) / 2.9) ** 2 > 1 && (!look.cape || y < CY + 1.5),
  );
  if (look.cape) {
    const spot = mat('#2b2230', { noOutline: true });
    v.recolor((x, y, z, m) => (m === collar && (x * 7 + y * 3 + z * 5) % 9 === 0 ? spot : m));
  }
  // 머리 (큰 머리, 2등신. 앞뒤로는 조금 얇다)
  v.ellipsoid(CX, CY, 24, 7.2, HEAD_RY, 7.2, M.skin);
  // 얼굴판: 눈·볼·입이 찍히는 칸의 앞을 세로로 평평하게 채운다. 둥근 채로 두면 내려다보는 카메라에서 아래 얼굴이
  // 납작하게 눌려 눈이 짧아지고 입과 볼이 사라진다 (높이 5칸이 화면 3줄). 평평하면 높이 1칸 = 화면 1줄.
  // 다만 무늬 칸(가운데 열 ±5, z 19 이상) 밖은 판 앞면이 머리 구 표면에서 FACE_BULGE까지만 나온다: 턱 끝과 볼
  // 가장자리까지 같은 깊이면 옆에서 볼 때 구 앞에 네모난 판이 튀어나와 보인다. 무늬 칸 바로 옆 열까지 깎으면
  // 두 겹으로 칠한 눈의 옆면이 비스듬히 볼 때 드러나 눈이 머리 밖으로 삐져나와 보인다
  const flat = (x: number, z: number) => Math.abs(x - CX) <= 5 && z >= 18.8;
  const sphereFront = (x: number, z: number) => HEAD_RY * Math.sqrt(Math.max(0, 1 - ((x - CX) / 7.2) ** 2 - ((z - 24) / 7.2) ** 2));
  v.box(
    CX - 6.2,
    CY,
    17.6,
    CX + 6.2,
    CY + HEAD_RY - 0.2,
    26,
    M.skin,
    (x, y, z) => ((x - CX) / 6.2) ** 2 + ((z - 21.8) / 4.6) ** 2 <= 1 && (flat(x, z) || y - CY <= sphereFront(x, z) + FACE_BULGE),
  );
  // 머리카락: 정수리, 뒤통수, 옆머리를 덮는 껍질. 앞머리 선은 눈썹 위까지만
  const sideX = (x: number) => Math.abs(x - CX) > 5.7;
  const bang = (x: number) => 26.6 - (Math.floor(x) % 3 === 0 ? 0.8 : 0);
  const hairClip: Record<Look['hairStyle'], (x: number, y: number, z: number) => boolean> = {
    long: (x, y, z) => z > bang(x) || y < CY - 0.6 || (sideX(x) && z > 19),
    spiky: (x, y, z) => z > 26.8 || y < CY - 0.6 || (sideX(x) && z > 22.5),
    bob: (x, y, z) => (z > 26.4 || ((y < CY - 0.6 || sideX(x)) && z > 18.5)) && !(z < 26.4 && y > CY + 2 && !sideX(x)),
    short: (x, y, z) => z > 26.8 || (y < CY - 0.6 && z > 19) || (sideX(x) && z > 23),
  };
  v.ellipsoid(CX, CY - 0.4, 24.6, 7.9, HEAD_RY + 0.7, 7.8, hair, hairClip[look.hairStyle]);
  // 옆머리 타래: 얼굴 양옆을 얼굴 앞선 가까이까지 감싸, 옆이나 비스듬히 볼 때 얼굴만 앞으로 튀어나와 보이지 않게 한다
  const lockLow: Record<Look['hairStyle'], number> = { long: 15, bob: 18.5, short: 21, spiky: 21 };
  for (const side of [-1, 1]) v.capsule([CX + side * 6.3, CY + 2.4, 26.2], [CX + side * 6.3, CY + 2.4, lockLow[look.hairStyle]], 1.5, hair);
  if (look.hairStyle === 'long') {
    v.ellipsoid(CX, CY - 3.2, 18, 7.4, 4.4, 9.5, hair, (_x, y) => y < CY - 0.8);
    v.capsule([CX - 6.8, CY - 0.6, 22], [CX - 7, CY - 1, 14.5], 1.7, hair);
    v.capsule([CX + 6.8, CY - 0.6, 22], [CX + 7, CY - 1, 14.5], 1.7, hair);
  }
  if (look.hairStyle === 'spiky') {
    for (const [dx, dy] of [
      [-4, -1],
      [-1.5, -3],
      [1.5, -3],
      [4, -1],
      [0, 0.5],
      [-3, 2],
      [3, 2],
    ] as const)
      v.capsule([CX + dx * 0.8, CY + dy * 0.8, 29.5], [CX + dx * 1.35, CY + dy * 1.3, 33], 1.25, hair);
  }
  if (look.band) {
    const band = mat(look.band);
    v.recolor((_x, _y, z, m) => (m === hair && z === 27 ? band : m));
  }
  face(v, look, s.blink);
  if (look.quill) {
    // 깃펜: 귀 뒤에서 곧게 뻗고 위쪽 깃이 넓다 (두 토막을 한 직선 위에 둔다)
    const a: P3 = [CX + 6.5, CY - 1.5, 24];
    const b: P3 = [CX + 8, CY - 3.9, 32];
    const at = (t: number): P3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    v.capsule(a, b, 0.75, M.feather);
    v.capsule(at(0.45), at(0.9), 1.2, M.feather);
  }
  if (look.hat) {
    // 챙 넓은 여행 모자: 납작한 챙, 둥근 머리, 짙은 띠
    const hat = mat(look.hat);
    // 챙 위로 삐져나오는 머리카락은 지운다
    v.recolor((_x, _y, z, m) => (m === hair && z >= 29 ? 0 : m));
    v.cylinder(CX, CY - 0.2, 28.2, 29.4, 9, 9, 0.95, hat);
    v.ellipsoid(CX, CY - 0.2, 29.4, 5.6, 5.4, 4.2, hat, (_x, _y, z) => z >= 29);
    v.recolor((_x, _y, z, m) => (m === hat && z === 30 ? mat(mix(look.hat!, '#1a1020', 0.45)) : m));
  }
  if (look.crown) {
    v.cylinder(CX, CY - 0.3, 30, 32, 5.4, 5.4, 0.95, M.gold, (x, y) => ((x - CX) / 4.2) ** 2 + ((y - CY + 0.3) / 4) ** 2 > 1);
    for (const a of [0, 1.25, 2.5, 3.75, 5]) v.capsule([CX + Math.sin(a) * 4.8, CY - 0.3 + Math.cos(a) * 4.6, 31.4], [CX + Math.sin(a) * 4.8, CY - 0.3 + Math.cos(a) * 4.6, 33.8], 0.8, M.gold);
    v.box(CX - 0.5, CY + 4, 30.4, CX + 1.5, CY + 5.4, 32, M.gem);
  }
  // 팔: 어깨에서 손까지 소매, 끝에 손
  const [hl, hr] = s.hands;
  v.capsule(SHOULDER_L, hl, 1.7, robe);
  v.capsule(SHOULDER_R, hr, 1.7, robe);
  // 소맷부리: 팔이 몸통과 같은 색이라 손목 앞에 띠를 둘러 팔을 드러낸다
  for (const [sh, h] of [
    [SHOULDER_L, hl],
    [SHOULDER_R, hr],
  ] as const) {
    const at = (t: number): P3 => [sh[0] + (h[0] - sh[0]) * t, sh[1] + (h[1] - sh[1]) * t, sh[2] + (h[2] - sh[2]) * t];
    v.capsule(at(0.7), at(0.84), 1.85, trim);
  }
  v.ellipsoid(hl[0], hl[1], hl[2], 1.8, 1.8, 1.8, M.skin);
  v.ellipsoid(hr[0], hr[1], hr[2], 1.8, 1.8, 1.8, M.skin);
  prop(v, s.prop, hl, hr);
  return v.finish(2);
}

function prop(v: Vox, p: Prop, hl: P3, hr: P3): void {
  switch (p) {
    case 'scroll':
    case 'write': {
      // 두 손 사이에 펼친 두루마리
      const y = Math.max(hl[1], hr[1]) + 1.2;
      v.box(CX - 4, y, 10, CX + 4, y + 1, 15, M.paper);
      for (let z = 11; z < 14; z += 1) v.box(CX - 3 + (z % 2), y + 1, z, CX + 2 - (z % 2), y + 1.4, z + 0.6, M.ink);
      v.cylinder(CX - 4.5, y + 0.5, 9.5, 15.5, 1, 1, 1, M.paperEnd);
      v.cylinder(CX + 4.5, y + 0.5, 9.5, 15.5, 1, 1, 1, M.paperEnd);
      if (p === 'write') v.capsule([hr[0], hr[1] + 1.5, hr[2]], [hr[0] + 1.5, hr[1] + 1, hr[2] + 5], 0.8, M.feather);
      return;
    }
    case 'hammerUp':
      v.capsule(hr, [hr[0], hr[1], hr[2] + 6], 0.8, M.wood);
      v.box(hr[0] - 2.5, hr[1] - 1.5, hr[2] + 5.5, hr[0] + 2.5, hr[1] + 1.5, hr[2] + 8.5, M.iron);
      return;
    case 'hammerDown':
      v.capsule(hr, [hr[0], hr[1] + 5, hr[2] - 1], 0.8, M.wood);
      v.box(hr[0] - 1.5, hr[1] + 4, hr[2] - 4, hr[0] + 1.5, hr[1] + 7, hr[2] + 1, M.iron);
      return;
    case 'mug': {
      // 주점 축하: 오른손에 든 나무 맥주잔 (거품이 넘친다)
      const [x, y, z] = hr;
      const cy = y + 0.8;
      v.cylinder(x, cy, z - 1.5, z + 3.5, 2.4, 2.4, 1, M.mug);
      // 위아래 쇠테
      v.recolor((vx, vy, vz, m) => (m === M.mug && (vz === Math.floor(z - 1) || vz === Math.floor(z + 2)) && Math.hypot(vx + 0.5 - x, vy + 0.5 - cy) > 1.6 ? M.mugBand : m));
      v.ellipsoid(x, cy, z + 3.8, 2.6, 2.6, 1.4, M.foam);
      return;
    }
    case 'lensUp':
    case 'lensDown': {
      const c: P3 = [hr[0] - 1, hr[1] + 1.6, hr[2] + 3.2];
      v.capsule(hr, [c[0], c[1], c[2] - 2], 0.7, M.wood);
      for (let x = Math.floor(c[0] - 3); x <= c[0] + 3; x++)
        for (let z = Math.floor(c[2] - 3); z <= c[2] + 3; z++) {
          const r = Math.hypot(x + 0.5 - c[0], z + 0.5 - c[2]);
          if (r <= 2.9) v.set(x, Math.floor(c[1]), z, r > 1.8 ? M.brass : M.glass);
        }
      return;
    }
    default:
      return;
  }
}

export type CharPose = Pose | 'walk';
export type Duty = 'design' | 'implement' | 'verify' | null;

export interface CharClip {
  frames: Vox[];
  ms: number[];
  /** 프레임마다 몸을 띄우는 높이 (걷기 들썩임, 축하 점프) */
  lift: number[];
}

function frames(look: Look, specs: Partial<Spec>[], ms: number[], lift?: number[]): CharClip {
  return {
    frames: specs.map((s) => build(look, { hands: DOWN, step: 0, blink: false, prop: null, ...s })),
    ms,
    lift: lift ?? specs.map(() => 0),
  };
}

/** 하는 일에 따른 작업 몸짓 */
function work(look: Look, duty: Duty, pose: Pose): CharClip {
  const kind = pose === 'thinking' ? 'think' : pose === 'reading' ? 'read' : duty === 'implement' ? 'hammer' : duty === 'verify' ? 'lens' : 'write';
  switch (kind) {
    case 'think':
      return frames(
        look,
        [
          { hands: [[CX - 1.5, CY + 4.2, 12], [CX + 2, CY + 5.2, 18.6]] },
          { hands: [[CX - 1.5, CY + 4.2, 12], [CX + 2, CY + 5.2, 18.6]], blink: true },
        ],
        [2400, 150],
      );
    case 'read':
      return frames(
        look,
        [
          { hands: [[CX - 4.4, CY + 4.6, 12], [CX + 4.4, CY + 4.6, 12]], prop: 'scroll' },
          { hands: [[CX - 4.4, CY + 4.6, 12], [CX + 4.4, CY + 4.6, 12]], prop: 'scroll', blink: true },
        ],
        [2200, 150],
      );
    case 'write':
      return frames(
        look,
        [
          { hands: [[CX - 4.4, CY + 4.6, 12], [CX + 1.4, CY + 5.6, 12.6]], prop: 'write' },
          { hands: [[CX - 4.4, CY + 4.6, 12], [CX + 3, CY + 5.6, 11.6]], prop: 'write' },
        ],
        [260, 260],
      );
    case 'hammer':
      return frames(
        look,
        [
          { hands: [[CX - 3.4, CY + 4.4, 11], [CX + 6.2, CY + 2, 19]], prop: 'hammerUp' },
          { hands: [[CX - 3.4, CY + 4.4, 11], [CX + 5, CY + 5, 11.6]], prop: 'hammerDown' },
        ],
        [320, 220],
      );
    default:
      return frames(
        look,
        [
          { hands: [DOWN[0], [CX + 3.4, CY + 5.2, 16.4]], prop: 'lensUp' },
          { hands: [DOWN[0], [CX + 4.4, CY + 5.4, 12.6]], prop: 'lensDown' },
        ],
        [1100, 900],
      );
  }
}

const cache = new Map<string, CharClip>();

/** 길드원 몸짓 프레임 (같은 것은 한 번만 만든다) */
export function charClip(id: string, duty: Duty, pose: CharPose): CharClip {
  const key = `${id}|${duty}|${pose}`;
  let c = cache.get(key);
  if (c) return c;
  const look = LOOK[id] ?? FALLBACK;
  switch (pose) {
    case 'walk': {
      const sw = (k: number): [P3, P3] => [
        [CX - 5.8, CY + 2.6 * k, 10],
        [CX + 5.8, CY - 2.6 * k, 10],
      ];
      c = frames(
        look,
        [
          { step: 1, hands: sw(-1) },
          { step: 0, hands: DOWN },
          { step: -1, hands: sw(1) },
          { step: 0, hands: DOWN },
        ],
        [150, 150, 150, 150],
        [0, 1, 0, 1],
      );
      break;
    }
    case 'idle':
      c = frames(look, [{}, { blink: true }], [2600, 150]);
      break;
    case 'resting':
      c = frames(look, [{ blink: true }], [1000]);
      break;
    case 'waiting':
      c = frames(
        look,
        [
          { hands: [DOWN[0], [CX + 6, CY + 1, 27]] },
          { hands: [DOWN[0], [CX + 7.4, CY + 1.6, 25.6]] },
        ],
        [500, 500],
      );
      break;
    case 'celebrating':
      c = frames(
        look,
        [
          { hands: [[CX - 6.6, CY + 1, 27], [CX + 6.6, CY + 1, 27]], prop: 'mug' },
          { hands: [[CX - 7, CY + 1, 25], [CX + 7, CY + 1, 25]], blink: true, prop: 'mug' },
        ],
        [260, 260],
        [3, 0],
      );
      break;
    default:
      c = work(look, duty, pose);
  }
  cache.set(key, c);
  return c;
}
