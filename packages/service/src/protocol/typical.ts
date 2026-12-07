// 진행 줄의 시간: 지금 구간에 에이전트가 쓴 시간과, 지난 의뢰에서 길드장 차례가 오기까지 보통 걸린 시간.
// 시간은 단계 시간의 합이라 결재·휴식 대기는 빠진다. 순수 함수 (브라우저 번들에도 들어감).
import type { Stage, StageKind, StoredEvent } from '@hq/core';

/** 설계 승인 뒤 최종 결재까지 에이전트와 앱이 일하는 단계 */
export const BUILD_STAGES: readonly StageKind[] = ['setup', 'baseline', 'implement', 'checks', 'verify'];

/** 에이전트가 일하는 구간: 설계, 또는 구현부터 감정까지 */
export type WorkPhase = 'design' | 'build';
const PHASE_STAGES: Record<WorkPhase, readonly StageKind[]> = { design: ['design'], build: BUILD_STAGES };

type Timed = Pick<Stage, 'kind' | 'status' | 'startedAt' | 'endedAt'>;

/** since(ms) 뒤에 시작한 그 구간 단계의 시간 합. 끝나지 않은 단계는 now까지 */
export function workedSince(stages: readonly Timed[], phase: WorkPhase, since: number, now: number): number {
  let ms = 0;
  for (const s of stages) {
    const start = Date.parse(s.startedAt);
    if (start < since || !PHASE_STAGES[phase].includes(s.kind)) continue;
    ms += Math.max(0, (s.endedAt ? Date.parse(s.endedAt) : now) - start);
  }
  return ms;
}

export interface TypicalTimes {
  /** 설계 1회차 시간의 중간값 */
  designMs: number | null;
  /** 마지막 설계 승인부터 첫 최종 결재까지 단계 시간 합의 중간값. 나눈 의뢰는 단계 하나 몫 */
  buildMsPerStep: number | null;
  /** 셈에 넣은 의뢰 수 */
  samples: number;
  /** project: 이 거래처의 의뢰로 셈, all: 모자라서 모든 거래처로 셈 */
  scope: 'project' | 'all';
}

/** 보통 걸린 시간에 쓰는 이벤트 종류 */
export const TYPICAL_EVENT_TYPES = ['gate.waiting', 'gate.decided'] as const;

export interface TypicalSample {
  steps: number;
  stages: readonly Timed[];
  events: readonly Pick<StoredEvent, 'ts' | 'event'>[];
}

/** 끝난 의뢰들에서 길드장 차례가 오기까지 걸린 시간의 중간값 */
export function typicalTimes(runs: readonly TypicalSample[]): Omit<TypicalTimes, 'scope'> {
  const design: number[] = [];
  const build: number[] = [];
  for (const r of runs) {
    const first = r.stages.find((s) => s.kind === 'design' && s.status === 'succeeded' && s.endedAt);
    if (first?.endedAt) design.push(Date.parse(first.endedAt) - Date.parse(first.startedAt));
    const finalAt = r.events.find((e) => e.event.type === 'gate.waiting' && e.event.gate === 'final')?.ts;
    if (finalAt === undefined) continue;
    const approvedAt = r.events.filter((e) => e.ts <= finalAt && e.event.type === 'gate.decided' && e.event.gate === 'design').at(-1)?.ts;
    if (approvedAt === undefined) continue;
    const before = r.stages.filter((s) => Date.parse(s.startedAt) < finalAt);
    build.push(workedSince(before, 'build', approvedAt, finalAt) / Math.max(1, r.steps));
  }
  return { designMs: median(design), buildMsPerStep: median(build), samples: Math.max(design.length, build.length) };
}

function median(xs: readonly number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}
