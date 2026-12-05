// 장면에서 움직이거나 상태에 따라 바뀌는 작은 소품 (촛불, 화덕 불, 결재 종, 깃발, 상자, 등).
import { fromGrid, innerEdges, outline, Painter, Pix } from './engine.js';
import { iconPix } from './icons.js';

const FIRE: Record<string, string> = { y: '#ffd166', w: '#fff6d8', o: '#f4a261', r: '#e76f51', d: '#a8473a', c: '#4a2020' };

/** 촛불 (5×7, 3프레임) */
export function flameFrames(): Pix[] {
  return [
    ['..y..', '..yy.', '.yyy.', '.ywyy', 'yywwy', '.ywy.', '..o..'],
    ['.y...', '.yy..', '.yyy.', 'yywy.', 'ywwyy', '.ywy.', '..o..'],
    ['...y.', '..yy.', '.yyy.', '.yywy', 'yywwy', '.yyo.', '..o..'],
  ].map((g) => fromGrid(g, FIRE));
}

/** 화덕 불 (22×14, 3프레임) */
export function forgeFrames(): Pix[] {
  const W = 22;
  const H = 14;
  return [0, 1, 2].map((f) => {
    const p = new Pix(W, H);
    for (let x = 0; x < W; x++) {
      const edge = Math.min(x, W - 1 - x);
      const hgt = Math.max(2, Math.round(5 + Math.sin(x * 0.9 + f * 2.1) * 2.2 + Math.sin(x * 0.37 - f) * 1.6 + Math.min(edge, 4) * 0.6 - 2));
      for (let k = 0; k < hgt; k++) {
        const y = H - 3 - k;
        const t = k / hgt;
        const core = edge > 5 && t < 0.45;
        p.set(x, y, core ? (t < 0.25 ? FIRE.w! : FIRE.y!) : t > 0.75 ? FIRE.y! : t > 0.4 ? FIRE.o! : FIRE.r!);
      }
      // 숯
      for (const y of [H - 3, H - 2, H - 1]) p.set(x, y, (x * 7 + y * 3 + f) % 5 === 0 ? FIRE.o! : y === H - 1 ? FIRE.c! : FIRE.d!);
    }
    return p;
  });
}

/** 결재 종: 가만히 / 왼쪽 / 오른쪽 (흔들릴 때는 소리 선) */
export function bellFrames(): { still: Pix; ring: Pix[] } {
  const base = iconPix('bell');
  const shifted = (dir: -1 | 1) => {
    const p = new Pix(base.w + 6, base.h);
    for (let y = 0; y < base.h; y++) {
      const s = y < 3 ? 0 : y < 7 ? dir : dir * 2;
      for (let x = 0; x < base.w; x++) {
        const c = base.get(x, y);
        if (c) p.set(x + 3 + s, y, c);
      }
    }
    // 소리 선
    const sx = dir > 0 ? 0 : base.w + 5;
    for (const y of [2, 3, 6, 7]) p.set(sx, y, '#ffd166');
    return p;
  };
  const still = new Pix(base.w + 6, base.h);
  still.blit(base, 3, 0);
  return { still, ring: [shifted(-1), still, shifted(1), still] };
}

/** 깃발 (검사 결과). 2프레임 펄럭임 */
export function flagFrames(kind: 'pass' | 'fail' | 'baseline'): Pix[] {
  const cloth = kind === 'pass' ? '#43a047' : kind === 'fail' ? '#e53935' : '#8a9aa8';
  return [0, 1].map((f) => {
    const p = new Pix(16, 26);
    p.mat('pole', '#8a5a36');
    p.mat('cloth', cloth);
    const g = new Painter(p, 1, 1, 1);
    g.rect(0, 0, 2, 24, 'pole', 1);
    for (let x = 2; x < 14; x++) {
      const off = Math.round(Math.sin(x * 0.7 + f * Math.PI) * 0.9);
      for (let y = 1; y < 9; y++) {
        const shade = y === 8 || (x + f) % 6 === 0;
        p.set(x + 1, y + 1 + off, shade ? p.ramp('cloth').dark : y === 1 ? p.ramp('cloth').light : cloth, 'cloth', 2);
      }
    }
    innerEdges(p);
    outline(p);
    return p;
  });
}

/** 보물 상자 (닫힘 / 열림) */
export function chestPix(open: boolean): Pix {
  const p = new Pix(20, 16);
  p.mat('wood', '#a8722e');
  p.mat('band', '#5b3a24');
  p.mat('gold', '#e9c46a');
  const g = new Painter(p, 1, 1, 1);
  g.rect(0, 6, 18, 8, 'wood', 2);
  g.rect(0, 9, 18, 1.4, 'band', 3, { flat: true });
  if (open) {
    g.rect(0, 0, 18, 4, 'band', 1);
    g.ellipse(9, 6, 7, 2.4, 'gold', 4);
  } else {
    g.rect(0, 2, 18, 5, 'wood', 3);
    g.rect(0, 2, 18, 1.2, 'band', 4, { flat: true });
  }
  g.rect(7.6, 6, 2.8, 3.4, 'gold', 5, { flat: true });
  innerEdges(p);
  outline(p);
  if (open) for (const [x, y] of [[6, 4], [11, 3], [14, 5]] as const) p.set(x, y, '#fff6d8');
  return p;
}

/** 개발 서버 등 (꺼짐 / 켜는 중 / 켜짐 / 실패) */
export function lampPix(state: 'off' | 'starting' | 'ready' | 'failed' | 'stopped', lit = true): Pix {
  const glass = !lit ? '#6b6b70' : state === 'ready' ? '#7be07b' : state === 'starting' ? '#ffd166' : state === 'failed' ? '#e53935' : '#6b6b70';
  const p = new Pix(12, 16);
  p.mat('brass', '#d6a23e');
  p.mat('glass', glass);
  const g = new Painter(p, 1, 1, 1);
  g.rect(3, 0, 4, 2, 'brass', 3);
  g.rect(1, 2, 8, 9, 'glass', 2, { light: true });
  g.rect(0, 11, 10, 3, 'brass', 3);
  innerEdges(p);
  outline(p);
  if (lit && state !== 'off' && state !== 'stopped') p.set(3, 4, '#ffffff');
  return p;
}
