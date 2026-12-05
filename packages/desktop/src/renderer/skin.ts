// 기본 스킨: 길드원 이름·성격·대표 색과 몸짓·산출물 아이콘. 그림은 pixel/ 아래의 도트 엔진이 그린다.
// 길드원은 오리지널 캐릭터다. 회사 로고·마스코트나 기존 작품의 캐릭터를 흉내 내지 않는다 (ui-concept 3, 9절).
import type { ArtifactKind } from '@hq/core';
import type { Pose } from '../shared/scene.js';
import type { IconName } from './pixel/icons.js';
import { CHARACTER_COLOR } from './pixel/sprites.js';

export interface CharacterSkin {
  name: string;
  /** 성격 한 줄 (툴팁) */
  bio: string;
  color: string;
}

export const CHARACTERS: Record<string, CharacterSkin> = {
  'claude-code': { name: '엘린', bio: '차분한 전략가. 지도를 펴 놓고 의뢰서를 꼼꼼히 쓴다.', color: CHARACTER_COLOR['claude-code'] as string },
  codex: { name: '도른', bio: '말수 적은 대장장이. 망치 소리로 대답한다.', color: CHARACTER_COLOR.codex as string },
  antigravity: { name: '미라', bio: '깐깐한 감정사. 외눈 안경 너머로 하나하나 확인한다.', color: CHARACTER_COLOR.antigravity as string },
};

const FALLBACK: CharacterSkin = { name: '길드원', bio: '새로 들어온 길드원', color: '#8c8c99' };

export function skinOf(agent: string): CharacterSkin {
  return CHARACTERS[agent] ?? { ...FALLBACK, name: agent };
}

export function agentName(agent: string): string {
  if (agent === 'guild-master') return '길드장';
  if (agent === 'checks') return '시험장';
  return skinOf(agent).name;
}

export const POSE_ICON: Record<Pose, IconName> = {
  idle: 'idle',
  thinking: 'thinking',
  reading: 'reading',
  editing: 'editing',
  running: 'running',
  testing: 'testing',
  browsing: 'browsing',
  reporting: 'reporting',
  resting: 'resting',
  celebrating: 'celebrating',
  waiting: 'waiting',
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

export const ITEM_ICON: Record<ArtifactKind, IconName> = { spec: 'spec', build: 'build', check_result: 'check_result', e2e_tests: 'e2e_tests', report: 'report' };
