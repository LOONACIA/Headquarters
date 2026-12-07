// 진행 줄: 의뢰가 어디까지 왔고 길드장 차례가 언제 오는지 (설계 → 설계 결재 → 구현 → 시험 → 감정 → 최종 결재 → 완료).
// 화면 낱말이라 화면 쪽에 둔다. 시간 계산은 서비스 규약(@hq/service/protocol)의 것을 쓴다.
import type { RunStatus, Stage, StoredEvent } from '@hq/core';
import { workedSince, type TypicalTimes, type WorkPhase } from '@hq/service/protocol';

export type ProgressStepId = 'design' | 'design_gate' | 'implement' | 'checks' | 'verify' | 'final_gate' | 'complete';

export interface ProgressStep {
  id: ProgressStepId;
  label: string;
  /** 풍선 도움말 */
  title: string;
  /** 길드장이 할 칸 (결재) */
  human?: boolean;
}

export const PROGRESS_STEPS: readonly ProgressStep[] = [
  { id: 'design', label: '설계', title: '전략실: 의뢰서와 완료 기준을 씁니다' },
  { id: 'design_gate', label: '결재', title: '설계 결재: 길드장 차례', human: true },
  { id: 'implement', label: '구현', title: '공방: 의뢰서대로 만듭니다 (설치·사전 점검 포함)' },
  { id: 'checks', label: '시험', title: '시험장: 정해진 검사를 돌립니다' },
  { id: 'verify', label: '감정', title: '감정소: 완료 기준마다 확인합니다' },
  { id: 'final_gate', label: '결재', title: '최종 결재: 길드장 차례', human: true },
  { id: 'complete', label: '완료', title: '머지하거나 PR을 만듭니다' },
];

const STATUS_STEP: Partial<Record<RunStatus, ProgressStepId>> = {
  queued: 'design',
  designing: 'design',
  awaiting_design_approval: 'design_gate',
  implementing: 'implement',
  checking: 'checks',
  verifying: 'verify',
  awaiting_final_approval: 'final_gate',
  completing: 'complete',
  done: 'complete',
};

/** 지금 칸의 모양. 호출·휴식·철회·실패는 멈춘 칸에 표시한다 */
export type ProgressState = 'queued' | 'active' | 'human' | 'escalated' | 'resting' | 'stopped' | 'done';

export interface Progress {
  /** PROGRESS_STEPS에서 지금 칸 */
  index: number;
  state: ProgressState;
}

const STOP_STATE: Partial<Record<RunStatus, ProgressState>> = { escalated: 'escalated', paused_usage_limit: 'resting', cancelled: 'stopped', failed: 'stopped' };

/**
 * 최종 결재를 받은 뒤 기본 브랜치의 새 커밋을 충돌 없이 합쳐 검사만 다시 하는 중인지 (통과하면 결재 없이 머지한다).
 * 검사에 실패하거나 충돌해서 구현으로 돌아가면 감정과 최종 결재를 다시 거치므로 여기에 들지 않는다
 */
export function syncingAfterApproval(status: RunStatus, events: readonly Pick<StoredEvent, 'event'>[]): boolean {
  if (status !== 'checking') return false;
  let synced = false;
  for (const { event: e } of events) synced = syncedAfter(synced, e);
  return synced;
}

/** 이 이벤트를 지난 뒤 "승인 뒤 합친 코드를 검사하는 중"인지 (syncingAfterApproval을 기록을 따라가며) */
function syncedAfter(synced: boolean, e: StoredEvent['event']): boolean {
  if (e.type === 'gate.decided' || (e.type === 'run.status' && e.status === 'implementing')) return false;
  if (e.type === 'stage.ended' && e.stage === 'complete' && e.outcome === 'synced') return true;
  return synced;
}

/**
 * 상태와 기록으로 지금 칸을 고른다. 호출·휴식·철회·실패는 그 직전에 있던 칸 (기록의 마지막 run.status 가운데 칸이 있는 것).
 * 승인 뒤 합친 코드를 검사하다 멈췄으면 완료 칸이다 (그 검사는 진행 줄에서 완료 처리로 보인다)
 */
export function progressOf(status: RunStatus, events: readonly Pick<StoredEvent, 'event'>[]): Progress {
  const at = (id: ProgressStepId | undefined) => Math.max(0, PROGRESS_STEPS.findIndex((s) => s.id === id));
  if (syncingAfterApproval(status, events)) return { index: at('complete'), state: 'active' };
  const stop = STOP_STATE[status];
  if (!stop) {
    const index = at(STATUS_STEP[status]);
    const state: ProgressState = status === 'done' ? 'done' : status === 'queued' ? 'queued' : PROGRESS_STEPS[index]?.human ? 'human' : 'active';
    return { index, state };
  }
  let last: ProgressStepId | undefined;
  let synced = false;
  for (const { event: e } of events) {
    synced = syncedAfter(synced, e);
    if (e.type === 'run.status' && STATUS_STEP[e.status] && e.status !== 'queued') last = synced && e.status === 'checking' ? 'complete' : STATUS_STEP[e.status];
  }
  return { index: at(last), state: stop };
}

/**
 * 지금 일하는 구간과 그 구간을 연 시각 (마지막 설계·최종 결재 결정, 없으면 접수).
 * 길드장 호출에 답한 것은 구간을 새로 열지 않는다: 보통 시간(typicalTimes)도 호출 앞뒤를 한 구간으로 센다.
 * 최종 결재 뒤 기본 브랜치를 합쳐 다시 검사하는 것은 완료 처리라서 구간이 없다
 */
export function workPhase(status: RunStatus, events: readonly StoredEvent[], createdAt: string): { phase: WorkPhase; since: number } | null {
  const phase: WorkPhase | null = status === 'designing' ? 'design' : status === 'implementing' || status === 'checking' || status === 'verifying' ? 'build' : null;
  if (!phase || syncingAfterApproval(status, events)) return null;
  let since = Date.parse(createdAt);
  for (const se of events) if (se.event.type === 'gate.decided' && se.event.gate !== 'escalation') since = se.ts;
  return { phase, since };
}

type Timed = Pick<Stage, 'kind' | 'status' | 'startedAt' | 'endedAt'>;

/**
 * 기록의 stage.started·stage.ended로 만든 단계 시간표. 상세(runs.get)를 다시 읽기 전에 시작한 단계도 들어간다.
 * 한 의뢰의 단계는 차례로 돌므로, 새 단계가 시작하면 끝나지 않은 앞 단계는 그때 끝난 것으로 본다 (앱이 죽어 끝 기록이 없는 단계)
 */
export function stageTimeline(events: readonly StoredEvent[]): Timed[] {
  const out: Timed[] = [];
  for (const se of events) {
    const e = se.event;
    if (e.type !== 'stage.started' && e.type !== 'stage.ended') continue;
    const at = new Date(se.ts).toISOString();
    for (const s of out) if (!s.endedAt && (e.type === 'stage.started' || s.kind === e.stage)) s.endedAt = at;
    if (e.type === 'stage.started') out.push({ kind: e.stage, status: 'running', startedAt: at, endedAt: null });
  }
  return out;
}

/** 지금 구간에 쓴 시간과 보통 걸리는 시간 (모르면 null) */
export function phaseTimes(
  status: RunStatus,
  events: readonly StoredEvent[],
  createdAt: string,
  stepCount: number,
  typical: TypicalTimes | null,
  now: number,
): { phase: WorkPhase; elapsedMs: number; typicalMs: number | null } | null {
  const w = workPhase(status, events, createdAt);
  if (!w) return null;
  const per = w.phase === 'design' ? (typical?.designMs ?? null) : (typical?.buildMsPerStep ?? null);
  return { phase: w.phase, elapsedMs: workedSince(stageTimeline(events), w.phase, w.since, now), typicalMs: per === null ? null : w.phase === 'build' ? per * Math.max(1, stepCount) : per };
}

/** "3분", "1시간 5분". 지난 시간은 내리고("1분째"는 1분이 지난 뒤), 어림한 시간은 반올림한다 (1분이 안 되는 경우는 부르는 쪽이 따로 적는다) */
export function minutes(ms: number, round = false): string {
  const m = Math.max(1, (round ? Math.round : Math.floor)(ms / 60_000));
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}`;
}
