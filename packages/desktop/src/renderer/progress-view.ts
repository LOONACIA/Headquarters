// 진행 줄 (오른쪽 의뢰 머리 아래): 지금 칸, 길드장 차례, 지금 구간에 쓴 시간과 보통 걸리는 시간.
// 시간 글씨는 20초마다 다시 그린다 (app/detail.ts)
import type { StoredEvent } from '@hq/core';
import type { RunDetail, TypicalTimes, WaitingGate } from '@hq/service/protocol';
import { clock, runLook } from '../shared/labels.js';
import { minutes, phaseTimes, PROGRESS_STEPS, progressOf, syncingAfterApproval, type ProgressStepId } from '../shared/progress.js';
import type { SceneState } from '../shared/scene.js';
import { h } from './dom.js';
import type { IconName } from './pixel/icons.js';
import { icon } from './pixel/view.js';
import { namesFor } from './skin.js';

const STEP_ICON: Record<ProgressStepId, IconName> = { design: 'quill', design_gate: 'bell', implement: 'editing', checks: 'flag', verify: 'browsing', final_gate: 'bell', complete: 'coin' };

export interface ProgressInput {
  detail: RunDetail;
  events: readonly StoredEvent[];
  scene: SceneState;
  waiting: readonly WaitingGate[];
  typical: TypicalTimes | null;
  now: number;
}

export function progressView(o: ProgressInput): HTMLElement {
  const r = o.detail.run;
  const p = progressOf(r.status, o.events);
  const steps = PROGRESS_STEPS.map((s, i) => {
    const where = p.state === 'done' || i < p.index ? 'done' : i === p.index ? 'now' : 'todo';
    const cls = ['pstep', where, s.human ? 'human' : '', where === 'now' ? `st-${p.state}` : ''].filter(Boolean).join(' ');
    return h('li', { class: cls, title: s.title, 'aria-current': where === 'now' ? 'step' : null }, icon(STEP_ICON[s.id], 2), h('span', { class: 'plabel' }, s.label));
  });
  const note = noteOf(o);
  return h('div', { class: 'progress', role: 'group', 'aria-label': '진행' }, h('ol', { class: 'psteps' }, steps), note ? h('p', { class: `pnote${note.slow ? ' slow' : ''}`, title: note.title ?? '' }, note.text) : null);
}

/** 진행 줄 아래 한 줄: 지금 무슨 차례이고 얼마나 걸렸는지 */
function noteOf(o: ProgressInput): { text: string; title?: string; slow?: boolean } | null {
  const r = o.detail.run;
  const elapsed = (ms: number) => (ms < 60_000 ? '방금 시작' : `${minutes(ms)}째`);
  const took = (r.finishedAt ? Date.parse(r.finishedAt) : o.now) - Date.parse(r.createdAt);
  const waited = () => {
    const w = o.waiting.find((x) => x.runId === r.id);
    return w ? (o.now - w.since < 60_000 ? ' · 방금 올라옴' : ` · ${minutes(o.now - w.since)}째 기다림`) : '';
  };
  if (syncingAfterApproval(r.status, o.events)) return { text: '완료 처리 중 · 기본 브랜치의 새 커밋을 합쳐 시험을 다시 돌립니다 (통과하면 결재 없이 머지)' };
  switch (r.status) {
    case 'queued':
      if (o.detail.after?.state === 'waiting') return { text: `접수 · 앞 의뢰${o.detail.after.on === 'pr' ? '의 납품 요청서(PR)가' : '가'} 머지되면 그 위에서 시작합니다` };
      return { text: o.detail.driving === 'queued' ? '접수 · 동시에 진행할 의뢰 수가 차서 차례를 기다립니다' : '접수 · 곧 설계를 시작합니다' };
    case 'awaiting_design_approval':
      return { text: `길드장 차례: 설계 결재${waited()}` };
    case 'awaiting_final_approval':
      return { text: `길드장 차례: 최종 결재${waited()}` };
    case 'escalated':
      return { text: `길드장 차례: 호출 응답${waited()}` };
    case 'completing':
      return { text: '완료 처리 중 (머지 또는 PR)' };
    case 'paused_usage_limit': {
      const l = o.scene.limit;
      const who = l ? namesFor(o.detail.run.id, o.scene).member(l.agent) : '길드원';
      // 다른 에이전트에게 맡겨 지금 이어 갈 수도 있다 (설계 결정 64, 상세 머리의 단추)
      const other = !!o.detail.resumeChoices?.choices.length;
      if (l?.resetAt) return { text: `${who} 휴식 · ${resumeAt(l.resetAt, o.now)}에 다시 시작합니다${other ? ' (다른 에이전트에게 맡기면 지금)' : ''}` };
      return { text: `${who} 휴식 · 길드장이 이어 가${other ? '거나 다른 에이전트에게 맡겨' : '기를 눌러'}야 다시 시작합니다` };
    }
    case 'done': {
      // PR로 납품한 의뢰는 머지돼야 완료: 그 전에는 납품까지 걸린 시간
      const look = runLook(r, o.now);
      if (look.outcome && look.outcome !== 'accepted') return { text: `${look.text} · ${took < 60_000 ? '접수하고 1분 안에 납품' : `접수부터 납품까지 ${minutes(took)}`}` };
      return { text: took < 60_000 ? '완료 · 접수하고 1분 안에 끝남' : `완료 · 접수부터 끝까지 ${minutes(took)}` };
    }
    case 'cancelled':
    case 'failed':
      return { text: `${r.status === 'cancelled' ? '철회' : '실패'} · ${took < 60_000 ? '접수하고 1분 안에' : `접수하고 ${minutes(took)} 뒤`}` };
    default: {
      const t = phaseTimes(r.status, o.events, r.createdAt, r.stepCount, o.typical, o.now);
      if (!t) return null;
      const what = t.phase === 'design' ? '설계' : '구현~감정';
      const next = t.phase === 'design' ? '설계 결재' : '최종 결재';
      const typical = t.typicalMs === null ? '' : ` · ${next}까지 보통 ${t.typicalMs < 30_000 ? '1분 안' : minutes(t.typicalMs, true)}`;
      const basis = o.typical?.samples ? `보통 시간: ${o.typical.scope === 'project' ? '이 거래처' : '모든 거래처'}에서 최근에 끝낸 의뢰 ${o.typical.samples}건의 중간값${t.phase === 'build' && r.stepCount > 1 ? ` (단계 하나 몫 × ${r.stepCount}단계)` : ''}` : undefined;
      // 보통의 두 배를 넘기면 눈에 띄게 (1분 이상일 때만)
      const slow = t.typicalMs !== null && t.typicalMs >= 60_000 && t.elapsedMs > t.typicalMs * 2;
      return { text: `${what} ${elapsed(t.elapsedMs)}${typical}`, ...(basis ? { title: `결재·휴식 대기는 빼고 셉니다. ${basis}` } : { title: '결재·휴식 대기는 빼고 셉니다' }), slow };
    }
  }
}

/** 휴식이 끝나는 시각: 오늘이면 시:분, 아니면 날짜도 (주간 한도는 며칠 뒤에 풀린다) */
function resumeAt(at: number, now: number): string {
  const d = new Date(at);
  const hm = clock(at).slice(0, 5);
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.getMonth() + 1}월 ${d.getDate()}일 ${hm}`;
}
