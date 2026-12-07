// 기본 스킨: 길드원 이름·성격·대표 색과 몸짓·산출물 아이콘. 그림은 pixel/ 아래의 도트 엔진이 그린다.
// 길드원은 오리지널 캐릭터다. 회사 로고·마스코트나 기존 작품의 캐릭터를 흉내 내지 않는다 (ui-concept 3, 9절).
// 길드원은 직무다(엘린은 늘 전략가). 어느 에이전트가 그 길드원의 손으로 일하는지는 거래처의 역할 배정과 사용 한도에 따라 바뀐다.
import type { ArtifactKind } from '@hq/core';
import { characterOf, dutyOfLook, type CrewPick } from '../shared/crowd.js';
import { agentText, AGENT_DUTY_TEXT, type Names } from '../shared/labels.js';
import { dutyOf, handoffDuty, type Duty, type DutyContext, type Pose } from '../shared/scene.js';
import type { IconName } from './pixel/icons.js';
import { CHARACTER_COLOR } from './pixel/sprites.js';

export interface CharacterSkin {
  name: string;
  /** 성격 한 줄 (툴팁) */
  bio: string;
  color: string;
}

/** 명단 첫 사람: 직무마다 한 명 (늘 홀에 있다) */
export const CHARACTERS: Record<Duty, CharacterSkin> = {
  design: { name: '엘린', bio: '차분한 전략가. 지도를 펴 놓고 의뢰서를 꼼꼼히 쓴다.', color: CHARACTER_COLOR.design as string },
  implement: { name: '도른', bio: '말수 적은 대장장이. 망치 소리로 대답한다.', color: CHARACTER_COLOR.implement as string },
  verify: { name: '미라', bio: '깐깐한 감정사. 외눈 안경 너머로 하나하나 확인한다.', color: CHARACTER_COLOR.verify as string },
};

/** 명단 둘째부터의 길드원 (shared/crowd.ts). 이름표 색은 직무 색이다 */
export const PARTY_MEMBERS: Record<string, CharacterSkin> = {
  'design#1': { name: '세나', bio: '말이 빠른 전략가. 지도 귀퉁이까지 메모로 채운다.', color: CHARACTER_COLOR.design as string },
  'design#2': { name: '오렌', bio: '젊은 전략가. 갈림길마다 두 길을 함께 그려 온다.', color: CHARACTER_COLOR.design as string },
  'design#3': { name: '하루', bio: '느긋한 전략가. 의뢰인의 말을 끝까지 듣고 쓴다.', color: CHARACTER_COLOR.design as string },
  'implement#1': { name: '카이', bio: '손이 빠른 대장장이. 불똥이 튀어도 눈을 깜빡이지 않는다.', color: CHARACTER_COLOR.implement as string },
  'implement#2': { name: '테오', bio: '꼼꼼한 대장장이. 망치를 들기 전에 치수를 두 번 잰다.', color: CHARACTER_COLOR.implement as string },
  'implement#3': { name: '단비', bio: '힘센 대장장이. 무거운 모루를 혼자 옮긴다.', color: CHARACTER_COLOR.implement as string },
  'verify#1': { name: '노엘', bio: '조용한 감정사. 이음매 하나를 오래 들여다본다.', color: CHARACTER_COLOR.verify as string },
  'verify#2': { name: '리타', bio: '잘 웃는 감정사. 그래도 흠은 놓치지 않는다.', color: CHARACTER_COLOR.verify as string },
  'verify#3': { name: '제드', bio: '무뚝뚝한 감정사. 합격 도장을 아낀다.', color: CHARACTER_COLOR.verify as string },
};

const FALLBACK: CharacterSkin = { name: '길드원', bio: '새로 들어온 길드원', color: '#8c8c99' };

/** 그림·이름 키(직무, 또는 명단 둘째부터 "직무#n")의 스킨 */
export function skinOf(character: string): CharacterSkin {
  const known = (CHARACTERS as Record<string, CharacterSkin>)[character] ?? PARTY_MEMBERS[character];
  if (known) return known;
  // 한 직무를 명단보다 많은 의뢰가 함께 쓸 때: 직무 색의 견습생
  const duty = dutyOfLook(character);
  if (duty) return { name: '견습생', bio: `${CHARACTERS[duty].name}에게 일을 배우는 견습 ${AGENT_DUTY_TEXT[duty]}`, color: CHARACTERS[duty].color };
  return { ...FALLBACK, name: character };
}

/** 의뢰마다 맡은 파티: 의뢰 기록의 crew, 홀에 나온 의뢰는 본부 화면이 빈 직무까지 채운 것 */
export const CREW = new Map<string, CrewPick>();

/** 의뢰 기록의 파티를 기억한다. 본부 화면이 채운 직무는 덮어쓰지 않는다 */
export function rememberCrew(run: { id: string; crew: CrewPick }): void {
  if (!Object.keys(run.crew).length) return;
  CREW.set(run.id, { ...run.crew, ...CREW.get(run.id) });
}

// 의뢰 기록에 파티를 남기기 전(2026-12-08)에는 화면 저장소에 파티 번호만 남겼다: 그 의뢰들의 이름을 맞추려고 읽기만 한다
const LEGACY_PARTY = new Map<string, number>();
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem('hq.parties') ?? '{}') as Record<string, number>)) if (Number.isInteger(v) && v > 0) LEGACY_PARTY.set(k, v);
} catch {
  // 망가진 기록은 버린다
}

/** 예전 파티 번호로 정한 파티 (없으면 빈 것) */
export function legacyCrew(runId: string): CrewPick {
  const p = LEGACY_PARTY.get(runId);
  return p ? { design: characterOf('design', p), implement: characterOf('implement', p), verify: characterOf('verify', p) } : {};
}

/** 그 의뢰에서 이 직무를 맡은 것으로 정해진 길드원 (의뢰 기록, 본부 화면이 채운 것, 예전 파티 번호). 아직 정하지 않았으면 undefined */
export function pickedMember(duty: Duty, runId: string): string | undefined {
  return CREW.get(runId)?.[duty] ?? legacyCrew(runId)[duty];
}

/** 그 의뢰에서 이 직무를 맡은 길드원의 그림·이름 키 (모르면 엘린·도른·미라: 파티를 남기기 전의 끝난 의뢰는 첫 파티였다) */
export function memberOf(duty: Duty, runId?: string | null): string {
  if (!runId) return duty;
  return pickedMember(duty, runId) ?? duty;
}

/** 그 의뢰에서 이 직무를 맡은 길드원 이름 */
export function memberName(duty: Duty, runId?: string | null): string {
  return skinOf(memberOf(duty, runId)).name;
}

/**
 * 기록 문장의 이름. ctx는 그 이벤트 무렵의 직무 배정(shared/scene.ts nextDuties)이다:
 * 에이전트의 일은 그때 그 일을 맡은 직무의 길드원 이름으로, 직무를 맡지 않은 에이전트는 에이전트 이름으로
 */
export function namesFor(runId: string, ctx: DutyContext): Names {
  const member = (agent: string): string => {
    if (agent === 'guild-master') return '길드장';
    if (agent === 'checks') return '시험장';
    const d = dutyOf(ctx, agent);
    return d ? memberName(d, runId) : agentText(agent);
  };
  return {
    member,
    handoff: (agent, artifact, side, duty) => {
      const d = handoffDuty(ctx.roles, agent, artifact, side, duty);
      return d ? memberName(d, runId) : member(agent);
    },
    duty: (duty) => memberName(duty, runId),
    agent: agentText,
  };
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
