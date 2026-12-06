// 본부 화면 겹층에서 상태에 따라 바뀌는 작은 소품 (결재 종, 검사 깃발, 개발 서버 등). 불꽃·상자는 3D 맵(voxel/)이 그린다.
import { innerEdges, outline, Painter, Pix } from './engine.js';
import { iconPix } from './icons.js';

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
