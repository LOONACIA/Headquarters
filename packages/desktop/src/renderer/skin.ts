// 기본 스킨: 길드원(오리지널 SD 캐릭터)을 SVG로 그린다. 회사 로고·마스코트나 기존 작품의 캐릭터를 흉내 내지 않는다 (ui-concept 3, 9절).
// AI로 그린 그림으로 바꿀 때는 characterSvg 대신 그림을 쓰면 된다. 이름과 색은 화면 전체에서 이 표를 쓴다.
import type { ArtifactKind } from '@hq/core';
import type { Pose } from '../shared/scene.js';
import { s } from './dom.js';

type HairStyle = 'long' | 'spiky' | 'bob' | 'plain';

export interface CharacterSkin {
  name: string;
  /** 성격 한 줄 (툴팁) */
  bio: string;
  color: string;
  dark: string;
  hair: string;
  hairStyle: HairStyle;
  accent: string;
}

export const CHARACTERS: Record<string, CharacterSkin> = {
  'claude-code': { name: '엘린', bio: '차분한 전략가. 지도를 펴 놓고 의뢰서를 꼼꼼히 쓴다.', color: '#E0953A', dark: '#9A5A16', hair: '#7A4A2A', hairStyle: 'long', accent: '#F6E3B4' },
  codex: { name: '도른', bio: '말수 적은 대장장이. 망치 소리로 대답한다.', color: '#2A9D8F', dark: '#16615A', hair: '#2E3440', hairStyle: 'spiky', accent: '#E76F51' },
  antigravity: { name: '미라', bio: '깐깐한 감정사. 외눈 안경 너머로 하나하나 확인한다.', color: '#8A6AD6', dark: '#563C9A', hair: '#E8D9F7', hairStyle: 'bob', accent: '#F2C94C' },
};

const FALLBACK: CharacterSkin = { name: '길드원', bio: '새로 들어온 길드원', color: '#8C8C99', dark: '#55555F', hair: '#3A3A44', hairStyle: 'plain', accent: '#CCCCCC' };

export function skinOf(agent: string): CharacterSkin {
  return CHARACTERS[agent] ?? { ...FALLBACK, name: agent };
}

export function agentName(agent: string): string {
  if (agent === 'guild-master') return '길드장';
  if (agent === 'checks') return '시험장';
  return skinOf(agent).name;
}

export const POSE_ICON: Record<Pose, string> = {
  idle: '☕',
  thinking: '💭',
  reading: '📜',
  editing: '🔨',
  running: '⚙️',
  testing: '🧪',
  browsing: '🔭',
  reporting: '📝',
  resting: '💤',
  celebrating: '🎉',
  waiting: '❗',
};

export const POSE_TEXT: Record<Pose, string> = {
  idle: '쉬는 중',
  thinking: '생각 중',
  reading: '읽는 중',
  editing: '작업 중',
  running: '명령 실행',
  testing: '시험 중',
  browsing: '살펴보는 중',
  reporting: '보고서 작성',
  resting: '여관에서 휴식',
  celebrating: '축하!',
  waiting: '결재 기다림',
};

export const ITEM_ICON: Record<ArtifactKind, string> = { spec: '📜', build: '📦', check_result: '📋', e2e_tests: '📘', report: '✉️' };

const SKIN_TONE = '#F7D9BF';
const LINE = '#3B2A33';

function hairBack(k: CharacterSkin) {
  if (k.hairStyle === 'long') return s('path', { d: 'M12 31 Q10 8 32 8 Q54 8 52 31 L54 55 Q47 52 45 42 L19 42 Q17 52 10 55 Z', fill: k.hair, stroke: LINE, 'stroke-width': 1.2 });
  if (k.hairStyle === 'bob') return s('path', { d: 'M11 36 Q9 8 32 8 Q55 8 53 36 Q50 42 45 40 L19 40 Q14 42 11 36 Z', fill: k.hair, stroke: LINE, 'stroke-width': 1.2 });
  return null;
}

function hairFront(k: CharacterSkin) {
  switch (k.hairStyle) {
    case 'long':
      return s('path', { d: 'M14 29 Q15 11 32 11 Q49 11 50 29 Q45 21 38 23 Q33 16 25 23 Q19 21 14 29 Z', fill: k.hair, stroke: LINE, 'stroke-width': 1.2 });
    case 'spiky':
      return s(
        'g',
        null,
        s('path', { d: 'M13 28 L14 15 L20 18 L23 8 L29 15 L34 6 L38 15 L45 10 L46 19 L51 22 L51 29 Q44 20 32 20 Q20 20 13 28 Z', fill: k.hair, stroke: LINE, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
        s('path', { d: 'M14 24 Q32 17 50 24 L50 28 Q32 21 14 28 Z', fill: k.accent, stroke: LINE, 'stroke-width': 1 }),
      );
    case 'bob':
      return s('path', { d: 'M13 31 Q13 11 32 11 Q51 11 51 31 Q46 22 40 21 Q34 27 24 21 Q17 23 13 31 Z', fill: k.hair, stroke: LINE, 'stroke-width': 1.2 });
    default:
      return s('path', { d: 'M14 28 Q14 11 32 11 Q50 11 50 28 Q41 19 32 19 Q23 19 14 28 Z', fill: k.hair, stroke: LINE, 'stroke-width': 1.2 });
  }
}

function prop(duty: string | undefined, k: CharacterSkin) {
  switch (duty) {
    case 'design':
      // 두루마리
      return s(
        'g',
        { class: 'prop prop-scroll', transform: 'translate(44 52)' },
        s('rect', { x: 0, y: 0, width: 13, height: 16, rx: 2, fill: '#FBF3DC', stroke: LINE, 'stroke-width': 1 }),
        s('line', { x1: 3, y1: 5, x2: 10, y2: 5, stroke: '#B79A6A', 'stroke-width': 1 }),
        s('line', { x1: 3, y1: 8, x2: 10, y2: 8, stroke: '#B79A6A', 'stroke-width': 1 }),
        s('line', { x1: 3, y1: 11, x2: 8, y2: 11, stroke: '#B79A6A', 'stroke-width': 1 }),
        s('rect', { x: -1, y: -2, width: 15, height: 3, rx: 1.5, fill: k.dark }),
      );
    case 'implement':
    case 'solo':
      // 망치
      return s(
        'g',
        { class: 'prop prop-hammer', transform: 'translate(47 60)' },
        s('rect', { x: -1.5, y: -14, width: 3, height: 16, rx: 1, fill: '#8B5E3C', stroke: LINE, 'stroke-width': 0.8 }),
        s('rect', { x: -6, y: -19, width: 12, height: 7, rx: 1.5, fill: '#9AA3AD', stroke: LINE, 'stroke-width': 1 }),
      );
    case 'verify':
      // 돋보기
      return s(
        'g',
        { class: 'prop prop-lens', transform: 'translate(48 56)' },
        s('line', { x1: 0, y1: 6, x2: -3, y2: 12, stroke: '#6B4B2B', 'stroke-width': 3, 'stroke-linecap': 'round' }),
        s('circle', { cx: 2, cy: 0, r: 6.5, fill: 'rgba(190,230,255,.55)', stroke: k.accent, 'stroke-width': 2 }),
      );
    default:
      return null;
  }
}

/** SD(2등신) 길드원. viewBox 64×84, 발끝이 아래 가운데 */
export function characterSvg(agent: string, duties: readonly string[]): SVGSVGElement {
  const k = skinOf(agent);
  const monocle = k.hairStyle === 'bob';
  return s(
    'svg',
    { viewBox: '0 0 64 84', width: 64, height: 84, class: 'chibi', 'aria-hidden': 'true' },
    s('ellipse', { cx: 32, cy: 80, rx: 16, ry: 3.5, fill: 'rgba(0,0,0,.22)' }),
    s('g', { class: 'legs' }, s('rect', { x: 24, y: 66, width: 7, height: 11, rx: 3, fill: '#4A3B52' }), s('rect', { x: 33, y: 66, width: 7, height: 11, rx: 3, fill: '#4A3B52' })),
    hairBack(k),
    s(
      'g',
      { class: 'torso' },
      s('path', { d: 'M19 50 Q32 43 45 50 L48 70 Q32 75 16 70 Z', fill: k.color, stroke: LINE, 'stroke-width': 1.2 }),
      s('path', { d: 'M27 47 L32 56 L37 47', fill: 'none', stroke: k.accent, 'stroke-width': 2, 'stroke-linejoin': 'round' }),
      s('path', { d: 'M18 64 Q32 68 46 64 L47 70 Q32 75 17 70 Z', fill: k.dark, opacity: 0.55 }),
    ),
    s('circle', { class: 'hand hand-l', cx: 17, cy: 61, r: 4, fill: SKIN_TONE, stroke: LINE, 'stroke-width': 1 }),
    s(
      'g',
      { class: 'head' },
      s('circle', { cx: 32, cy: 30, r: 18.5, fill: SKIN_TONE, stroke: LINE, 'stroke-width': 1.2 }),
      hairFront(k),
      s('g', { class: 'eyes' }, s('ellipse', { cx: 25, cy: 33, rx: 2.3, ry: 3.1, fill: '#2B2130' }), s('ellipse', { cx: 39, cy: 33, rx: 2.3, ry: 3.1, fill: '#2B2130' })),
      s('circle', { cx: 25.8, cy: 31.8, r: 0.9, fill: '#fff' }),
      s('circle', { cx: 39.8, cy: 31.8, r: 0.9, fill: '#fff' }),
      s('ellipse', { cx: 20.5, cy: 38, rx: 3, ry: 1.8, fill: '#F2A0A0', opacity: 0.55 }),
      s('ellipse', { cx: 43.5, cy: 38, rx: 3, ry: 1.8, fill: '#F2A0A0', opacity: 0.55 }),
      s('path', { class: 'mouth', d: 'M29.5 39.5 Q32 42 34.5 39.5', fill: 'none', stroke: LINE, 'stroke-width': 1.2, 'stroke-linecap': 'round' }),
      monocle ? s('circle', { cx: 39, cy: 33, r: 5, fill: 'none', stroke: k.accent, 'stroke-width': 1.6 }) : null,
      k.hairStyle === 'long' ? s('path', { d: 'M49 20 Q56 10 58 4 Q54 12 50 16 Z', fill: '#FFFFFF', stroke: LINE, 'stroke-width': 0.8 }) : null,
    ),
    prop(duties[0], k),
    s('circle', { class: 'hand hand-r', cx: 47, cy: 61, r: 4, fill: SKIN_TONE, stroke: LINE, 'stroke-width': 1 }),
  );
}

/** 길드장 (사용자). 집무실 의자에 그린다 */
export function guildMasterSvg(): SVGSVGElement {
  return s(
    'svg',
    { viewBox: '0 0 64 84', width: 64, height: 84, class: 'chibi gm', 'aria-hidden': 'true' },
    s('ellipse', { cx: 32, cy: 80, rx: 16, ry: 3.5, fill: 'rgba(0,0,0,.22)' }),
    s('path', { d: 'M17 50 Q32 42 47 50 L50 72 Q32 77 14 72 Z', fill: '#5B3A6E', stroke: LINE, 'stroke-width': 1.2 }),
    s('path', { d: 'M17 50 Q32 58 47 50 L46 55 Q32 62 18 55 Z', fill: '#E9C46A', stroke: LINE, 'stroke-width': 1 }),
    s('circle', { cx: 32, cy: 30, r: 18.5, fill: SKIN_TONE, stroke: LINE, 'stroke-width': 1.2 }),
    s('path', { d: 'M14 28 Q15 12 32 12 Q49 12 50 28 Q42 20 32 21 Q22 20 14 28 Z', fill: '#4A2F23', stroke: LINE, 'stroke-width': 1.2 }),
    s('path', { d: 'M20 14 L24 4 L29 11 L32 2 L35 11 L40 4 L44 14 Z', fill: '#F2C94C', stroke: LINE, 'stroke-width': 1 }),
    s('ellipse', { cx: 25, cy: 33, rx: 2.3, ry: 3.1, fill: '#2B2130' }),
    s('ellipse', { cx: 39, cy: 33, rx: 2.3, ry: 3.1, fill: '#2B2130' }),
    s('path', { d: 'M29.5 40 Q32 42 34.5 40', fill: 'none', stroke: LINE, 'stroke-width': 1.2, 'stroke-linecap': 'round' }),
  );
}
