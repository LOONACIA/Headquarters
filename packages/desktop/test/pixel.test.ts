// 도트 그림 엔진: 모든 길드원·몸짓·소품·아이콘이 그려지고, 발 위치가 고른지 (화면 없이 화소판만 검사)
import { describe, expect, it } from 'vitest';
import type { Pose } from '../src/shared/scene.js';
import { ART_H, ART_W, drawBuilding, ROOM_ART } from '../src/renderer/pixel/building.js';
import { fromGrid, type Pix } from '../src/renderer/pixel/engine.js';
import { ICON_NAMES, iconPix } from '../src/renderer/pixel/icons.js';
import { bellFrames, chestPix, flagFrames, flameFrames, forgeFrames, lampPix } from '../src/renderer/pixel/props.js';
import { FOOT_Y, FRAME, KNOWN_CHARACTERS, poseFrames, propOf, type PropKind } from '../src/renderer/pixel/sprites.js';

// Record로 적어 두면 몸짓이 새로 생겼을 때 여기서 컴파일 오류가 난다
const POSES = Object.keys({
  idle: 1,
  thinking: 1,
  reading: 1,
  editing: 1,
  running: 1,
  testing: 1,
  browsing: 1,
  reporting: 1,
  resting: 1,
  celebrating: 1,
  waiting: 1,
} satisfies Record<Pose, 1>) as Pose[];
const KINDS: PropKind[] = ['scroll', 'hammer', 'lens', 'none'];
const SHADOW = 'rgba(40,20,30,0.28)';

const painted = (p: Pix) => p.c.filter((c) => c !== null).length;
/** 그림자를 뺀 가장 아래 화소의 y */
function bottom(p: Pix): number {
  for (let y = p.h - 1; y >= 0; y--) for (let x = 0; x < p.w; x++) if (p.get(x, y) && p.get(x, y) !== SHADOW) return y;
  return -1;
}

describe('길드원 그림', () => {
  it('직무에 맞는 소품을 든다', () => {
    expect(propOf(['design'])).toBe('scroll');
    expect(propOf(['implement'])).toBe('hammer');
    expect(propOf(['solo'])).toBe('hammer');
    expect(propOf(['verify'])).toBe('lens');
    expect(propOf([])).toBe('none');
  });

  it('모든 길드원 × 소품 × 몸짓(걷기 포함)이 그려진다', () => {
    for (const agent of [...KNOWN_CHARACTERS, 'someone-new']) {
      for (const kind of KINDS) {
        for (const pose of [...POSES, 'walk' as const]) {
          const { frames, ms } = poseFrames(agent, kind, pose);
          const at = `${agent}/${kind}/${pose}`;
          expect(frames.length, at).toBeGreaterThan(0);
          expect(ms.length, at).toBe(frames.length);
          for (const t of ms) expect(t, at).toBeGreaterThan(0);
          for (const f of frames) {
            expect([f.w, f.h], at).toEqual([FRAME, FRAME]);
            expect(painted(f), at).toBeGreaterThan(150);
          }
        }
      }
    }
  });

  it('서 있는 몸짓은 모두 같은 바닥선에 발을 딛는다', () => {
    const feet = new Set<number>();
    for (const agent of KNOWN_CHARACTERS)
      for (const kind of KINDS)
        for (const pose of ['idle', 'thinking', 'reading', 'editing', 'waiting'] as Pose[]) feet.add(bottom(poseFrames(agent, kind, pose).frames[0] as Pix));
    expect([...feet]).toHaveLength(1);
    const [y] = [...feet];
    expect(Math.abs((y as number) - FOOT_Y)).toBeLessThanOrEqual(2);
  });

  it('같은 입력이면 같은 그림 (캐시해도 안전)', () => {
    const a = poseFrames('codex', 'hammer', 'editing').frames;
    const b = poseFrames('codex', 'hammer', 'editing').frames;
    expect(a.map((f) => f.c.join())).toEqual(b.map((f) => f.c.join()));
  });
});

describe('건물과 소품', () => {
  it('건물 뒤·앞 판이 무대 크기이고 방이 그 안에 있다', () => {
    const { back, front } = drawBuilding();
    expect([back.w, back.h, front.w, front.h]).toEqual([ART_W, ART_H, ART_W, ART_H]);
    expect(painted(back)).toBeGreaterThan(ART_W * ART_H * 0.9);
    for (const [id, r] of Object.entries(ROOM_ART)) {
      expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= ART_W && r.y + r.h <= ART_H, id).toBe(true);
    }
  });

  it('움직이는 소품이 모두 그려진다', () => {
    const all: Pix[] = [
      ...flameFrames(),
      ...forgeFrames(),
      bellFrames().still,
      ...bellFrames().ring,
      ...flagFrames('pass'),
      ...flagFrames('fail'),
      ...flagFrames('baseline'),
      chestPix(true),
      chestPix(false),
      ...(['off', 'starting', 'ready', 'failed', 'stopped'] as const).map((s) => lampPix(s)),
      lampPix('starting', false),
    ];
    for (const p of all) expect(painted(p)).toBeGreaterThan(10);
  });
});

describe('아이콘', () => {
  it('모든 아이콘 격자가 고르고 비어 있지 않다', () => {
    expect(ICON_NAMES.length).toBeGreaterThan(30);
    for (const name of ICON_NAMES) {
      const p = iconPix(name);
      expect(p.w, name).toBeGreaterThan(4);
      expect(painted(p), name).toBeGreaterThan(8);
    }
  });

  it('팔레트에 없는 글자는 오류', () => {
    expect(() => fromGrid(['.Q.'], { k: '#000' })).toThrow();
  });
});
