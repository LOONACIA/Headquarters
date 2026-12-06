// 3D 도트 본부 맵: 길드원이 서는 자리와 오가는 길이 가구·벽을 뚫지 않고, 자리마다 제 일터 안에 있는지 (화면 없이 복셀만 검사)
import { describe, expect, it } from 'vitest';
import type { RoomId } from '../src/shared/scene.js';
import { fromCam, project, toCam, type Camera, type Turn } from '../src/renderer/voxel/render.js';
import { FLOOR, MAP_D, MAP_W, route, SPOTS, staticScene, zoneAt, type Spot } from '../src/renderer/voxel/world.js';

const cam0: Camera = { turn: 0, cx: MAP_W / 2, cy: MAP_D / 2, ox: 250, oy: 182 };

/** 바닥 위로 솟은 물체(벽, 가구)가 있는 칸 */
function blockedGrid(): Uint8Array {
  const grid = new Uint8Array(MAP_W * MAP_D);
  for (const { vox: v, at } of staticScene(cam0).slice(1)) {
    const rot = at.rot ?? 0;
    const c = Math.round(Math.cos(rot) * 1e6) / 1e6;
    const s = Math.round(Math.sin(rot) * 1e6) / 1e6;
    const ax = at.ax ?? v.w / 2;
    const ay = at.ay ?? v.d / 2;
    for (let ly = 0; ly < v.d; ly++)
      for (let lx = 0; lx < v.w; lx++) {
        let hit = false;
        for (let z = 0; z < v.h && !hit; z++) if (v.get(lx, ly, z) && at.z + z >= FLOOR + 1) hit = true;
        if (!hit) continue;
        const px = lx + 0.5 - ax;
        const py = ly + 0.5 - ay;
        const x = Math.floor(at.x + px * c - py * s);
        const y = Math.floor(at.y + px * s + py * c);
        if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_D) grid[y * MAP_W + x] = 1;
      }
  }
  return grid;
}

describe('3D 본부 맵', () => {
  const grid = blockedGrid();
  /** 길드원 몸 반지름 4칸 안에 물체가 있는지 */
  const blocked = (x: number, y: number) => {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) if (dx * dx + dy * dy <= 16 && grid[(Math.floor(y) + dy) * MAP_W + Math.floor(x) + dx]) return true;
    return false;
  };
  const all = (Object.entries(SPOTS) as [RoomId, Spot[]][]).flatMap(([room, ss]) => ss.map((sp, i) => ({ room, sp, i })));

  it('자리마다 제 일터 영역 안에 있다', () => {
    for (const a of all) expect(zoneAt(a.sp.x, a.sp.y), `${a.room}#${a.i}`).toBe(a.room);
  });

  it('어느 자리에서 어느 자리로 가도 길이 벽·가구를 뚫지 않는다', () => {
    const probs: string[] = [];
    for (const a of all) if (blocked(a.sp.x, a.sp.y)) probs.push(`자리 ${a.room}#${a.i} 막힘`);
    for (const a of all)
      for (const b of all) {
        if (a === b) continue;
        const pts = [[a.sp.x, a.sp.y], ...route(a.room, a.sp, b.room, b.sp)] as [number, number][];
        seg: for (let k = 1; k < pts.length; k++) {
          const [x0, y0] = pts[k - 1]!;
          const [x1, y1] = pts[k]!;
          const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
          for (let t = 1; t < n; t++) {
            const x = x0 + ((x1 - x0) * t) / n;
            const y = y0 + ((y1 - y0) * t) / n;
            // 출발·도착 자리 둘레 6칸은 봐준다 (작업대에 붙어 선다)
            if (Math.hypot(x - a.sp.x, y - a.sp.y) < 6 || Math.hypot(x - b.sp.x, y - b.sp.y) < 6) continue;
            if (blocked(x, y)) {
              probs.push(`${a.room}#${a.i} → ${b.room}#${b.i}: (${x.toFixed(0)},${y.toFixed(0)})`);
              break seg;
            }
          }
        }
      }
    expect(probs).toEqual([]);
  });

  it('카메라를 어느 쪽으로 돌려도 세계↔화면 변환이 서로 되돌린다', () => {
    for (const turn of [0, 1, 2, 3] as Turn[]) {
      const cam = { ...cam0, turn };
      const [u, v] = toCam(cam, 40, 170);
      expect(fromCam(cam, u, v).map((n) => Math.round(n * 1e6) / 1e6)).toEqual([40, 170]);
      // 정사각형 맵은 어느 방향에서도 화면 안에 든다
      for (const [x, y] of [
        [0, 0],
        [MAP_W, 0],
        [0, MAP_D],
        [MAP_W, MAP_D],
      ] as const) {
        const [sx, sy] = project(cam, x, y, 0);
        expect(sx >= 0 && sx <= 500 && sy >= 0 && sy <= 320, `${turn}: ${x},${y} → ${sx},${sy}`).toBe(true);
      }
    }
  });
});
