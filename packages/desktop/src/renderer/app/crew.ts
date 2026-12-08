// 길드원 그림과 고른 의뢰의 길드원 카드
import { dutyOfLook } from '../../shared/crowd.js';
import { AGENT_DUTY_TEXT, agentText, tokenText } from '../../shared/labels.js';
import { DUTIES, isWorking, MESSAGE_KEEP_MS, messageShown, ROOM_LABEL, type Pose } from '../../shared/scene.js';
import { h, morph, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import { memberOf, pickedMember, POSE_ICON, POSE_TEXT, skinOf } from '../skin.js';
import { usageSlot } from '../usage-view.js';
import { Portrait } from '../voxel/portrait.js';
import { els, state } from './state.js';

/**
 * 길드원 그림: 맵과 같은 복셀 모델의 초상. 다시 그릴 때마다 새로 만들지 않고 같은 캔버스를 옮긴다.
 * 길드원 판과 길드원 카드는 함께 보이지 않지만 칸이 달라 따로 둔다
 */
export const crewSprites = new Map<string, Portrait>();
export function sprite(key: string, look: string, pose: Pose, scale?: number): Portrait {
  let sp = crewSprites.get(key);
  if (!sp) {
    sp = new Portrait(look, dutyOfLook(look), 'crew-sprite', scale);
    crewSprites.set(key, sp);
  }
  sp.set(pose);
  return sp;
}
export const crewSprite = (look: string, pose: Pose) => sprite(`crew|${look}`, look, pose);
export const boardSprite = (look: string, pose: Pose) => sprite(`board|${look}`, look, pose);
// 명단은 작게 (1배)
export const rosterSprite = (look: string) => sprite(`roster|${look}`, look, 'idle', 1);

/** 길드원 카드의 말이 사라질 때 다시 그린다 (일이 끝난 길드원의 말은 MESSAGE_KEEP_MS 뒤에 숨김) */
let crewMsgTimer: ReturnType<typeof setTimeout> | undefined;

export function renderCrew(): void {
  const d = state.detail;
  const sc = state.scene;
  clearTimeout(crewMsgTimer);
  if (!d) {
    replace(els.crew);
    return;
  }
  const now = Date.now();
  const fading = DUTIES.flatMap((duty) => {
    const m = sc.members[duty];
    return m.message && !isWorking(m.pose) && messageShown(m, now) ? [m.message.ts + MESSAGE_KEEP_MS - now] : [];
  });
  if (fading.length) crewMsgTimer = setTimeout(renderCrew, Math.min(...fading) + 50);
  // 토큰: 입력(캐시 읽기 포함)과 출력의 합. 에이전트를 부를 때마다 앞 내용을 다시 보내므로 대부분이 캐시 읽기라 따로 적는다
  const usage = (duty: string) => {
    const list = d.attempts.filter((a) => a.role === duty);
    if (!list.length) return h('div', { class: 'hint' }, '아직 호출 없음');
    const sum = (f: (a: (typeof list)[number]) => number | null) => list.reduce((n, a) => n + (f(a) ?? 0), 0);
    const input = sum((a) => a.inputTokens);
    const cached = sum((a) => a.cachedInputTokens);
    const output = sum((a) => a.outputTokens);
    const cost = sum((a) => a.costUsd);
    return h(
      'div',
      { class: 'hint', title: `입력 ${input.toLocaleString()} (그중 캐시 읽기 ${cached.toLocaleString()}) · 출력 ${output.toLocaleString()}\n캐시 읽기는 앞에서 보낸 내용을 다시 읽은 것입니다 (API 요금으로는 새 입력보다 훨씬 쌈)` },
      `호출 ${list.length}회 · 토큰 ${tokenText(input + output)}${cached ? ` (캐시 ${tokenText(cached)})` : ''}${cost ? ` · $${cost.toFixed(2)}` : ''}`,
    );
  };
  // 이벤트마다 다시 그리므로 요소는 그대로 두고 바뀐 글·속성만 고친다 (일하는 동안 하는 일·말 위의 툴팁이 꺼지지 않게)
  morph(
    els.crew,
    h('h4', { class: 'crew-title' }, '길드원'),
    DUTIES.map((duty) => {
      // 이 의뢰를 맡은 파티의 그 직무 길드원 (길드장이 고르거나 쉬는 길드원이 맡음). 호출은 그 직무의 것, 구독 사용량은 일하는 에이전트의 것
      const a = sc.members[duty];
      const look = memberOf(duty, d.run.id);
      // 정해진 길드원이 없는 직무를 엘린·도른·미라(다른 의뢰에서 일하는 중일 수 있음)로 보이지 않게.
      // 순서를 기다리는 의뢰는 홀에 나올 때 쉬는 길드원이 맡는다. 끝난 의뢰는 그 직무의 호출이 없으면 아무도 맡지 않았다
      // (호출이 있으면 파티를 남기기 전의 의뢰라 첫 파티였다)
      const picked = pickedMember(duty, d.run.id);
      const finished = d.run.status === 'done' || d.run.status === 'cancelled' || d.run.status === 'failed';
      const undecided = !picked && d.run.status === 'queued';
      const nobody = !picked && finished && !d.attempts.some((x) => x.role === duty);
      const skin = undecided
        ? { ...skinOf(look), name: '자동', bio: '순서가 오면 쉬는 길드원 가운데 명단 앞 사람이 맡습니다' }
        : nobody
          ? { ...skinOf(look), name: '없음', bio: '이 직무의 일을 하기 전에 끝난 의뢰입니다' }
          : skinOf(look);
      // 소개는 그림과 이름에만: 카드 전체에 걸면 하는 일·말 위에서도 소개가 떠서 그 글을 툴팁으로 볼 수 없다
      const bio = `${skin.name} (${AGENT_DUTY_TEXT[duty]}): ${skin.bio}`;
      return h(
        'div',
        { class: `crew-card pose-${a.pose}${undecided || nobody ? ' undecided' : ''}`, dataset: { duty, look: undecided || nobody ? '' : look, agent: a.agent }, style: `--agent-color:${skin.color}` },
        h('div', { class: 'crew-avatar', title: bio }, crewSprite(look, a.pose).el),
        h(
          'div',
          { class: 'crew-info' },
          h(
            'div',
            { class: 'crew-name' },
            h('b', { title: bio }, skin.name),
            h('span', { class: 'hint' }, ` ${AGENT_DUTY_TEXT[duty]} · ${ROOM_LABEL[a.room]} `),
            h('span', { class: 'agent-mark', title: `${agentText(a.agent)}로 일합니다 (${a.agent})` }, agentText(a.agent)),
          ),
          // 하는 일은 한 줄로 잘리므로 툴팁에 전부
          h('div', { class: 'crew-pose', title: a.detail ? `${POSE_TEXT[a.pose]}: ${a.detail}` : null }, icon(POSE_ICON[a.pose]), ` ${POSE_TEXT[a.pose]}`, a.detail ? h('span', { class: 'mono' }, ` ${a.detail}`) : null),
          // 마지막 말: 일하는 동안은 계속, 일이 끝나면 잠깐 뒤에 숨긴다 (끝난 의뢰에 지난 말이 남지 않게)
          a.message && messageShown(a, now) ? h('div', { class: 'crew-msg', title: a.message.text }, `“${a.message.text}”`) : null,
          usage(duty),
          usageSlot(a.agent),
        ),
      );
    }),
  );
}
