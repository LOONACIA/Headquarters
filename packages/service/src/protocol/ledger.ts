// 장부: 거래처의 의뢰마다 결과, 회차, 결재 수, 일한 시간, 기다린 시간, 비용을 모은다.
// 의뢰 한 건의 숫자는 엔진 기록(runMetrics)에서 오고, 여기서는 대기 시간 계산과 합계만 한다 (순수 함수).
import type { PrOutcome, PrState, RunStatus, Stage, StoredEvent } from '@hq/core';

export interface LedgerRow {
  runId: string;
  /** 거래처 이름 */
  project: string;
  goal: string;
  status: RunStatus;
  createdAt: string;
  finishedAt: string | null;
  /** 마지막 감정의 합격 수 / 기준 수 (감정 전이면 null) */
  criteria: { pass: number; total: number } | null;
  designRounds: number;
  designReturns: number;
  /** 의뢰를 위한 구현 횟수 (머지할 때 기본 브랜치를 합치느라 한 구현은 넣지 않음) */
  implAttempts: number;
  /** 머지할 때 기본 브랜치를 합친 횟수 */
  mainMerges: number;
  /** 감정 회차 (단계로 나눈 의뢰는 단계를 합한 값) */
  verifyRounds: number;
  /** 의뢰를 나눈 단계 수 (나누지 않았으면 1, 설계 3.3절) */
  steps: number;
  /** 길드장 결재 수 (설계·최종·호출 응답) */
  decisions: number;
  escalations: number;
  /** 단계 시간의 합 (기준선·완료 제외, 결재·휴식 대기 제외) */
  activeMs: number;
  /** 결재를 기다린 시간 (결재 종이 울린 뒤 결정까지) */
  gateWaitMs: number;
  /** 사용 한도로 쉰 시간 */
  restMs: number;
  /** 알려 준 비용의 합 (Claude만). 모르면 null */
  costUsd: number | null;
  /** PR로 끝낸 의뢰의 PR 주소와 상태 (상태를 아직 확인하지 않았으면 null). PR이 없으면 null */
  pr: { url: string; state: PrState | null } | null;
  /** PR로 납품한 완료 의뢰의 결과 (머지됨·검수 중·돌려보냄·확인 안 함, prOutcome). PR로 납품하지 않았으면 null */
  prOutcome: PrOutcome | null;
}

export interface LedgerTotals {
  runs: number;
  /** 완료: 머지한 의뢰와 PR이 머지된 의뢰 */
  done: number;
  /** PR로 납품했고 의뢰인이 아직 머지하지 않음 (게시판의 "의뢰인 검수 중") */
  reviewing: number;
  /** PR이 열린 채로 따라가는 기간(30일)이 지나 저절로 확인하지 않음 (게시판의 "납품함", 끝난 의뢰 묶음) */
  delivered: number;
  /** PR로 납품했는데 의뢰인이 머지하지 않고 닫음 */
  returned: number;
  cancelled: number;
  failed: number;
  open: number;
  /** 길드가 끝낸 의뢰(PR이 머지되지 않았거나 돌려보낸 것도) 가운데 다시 구현하거나 설계로 돌아가지 않고 끝난 것 */
  firstTry: number;
  criteriaPass: number;
  criteriaTotal: number;
  decisions: number;
  escalations: number;
  activeMs: number;
  gateWaitMs: number;
  restMs: number;
  costUsd: number | null;
}

/** 재작업 없이 끝남: 완료했고, 단계마다 구현 1회(나누지 않았으면 1회), 설계 복귀 없음 (감정 불가 재감정은 재작업으로 보지 않음) */
export const isFirstTry = (r: Pick<LedgerRow, 'status' | 'implAttempts' | 'designReturns'> & { steps?: number }): boolean =>
  r.status === 'done' && r.implAttempts === (r.steps ?? 1) && r.designReturns === 0;

/**
 * 머지할 때 기본 브랜치를 합친 횟수와, 그 때문에 한 구현 회차 수.
 * 엔진의 구현 회차(implAttempt)는 합치다 난 충돌을 푼 구현도 센다. 그건 의뢰의 재작업이 아니라서 장부에서는 뺀다.
 * 구현 단계는 이유를 기록하지 않으므로 단계 순서로 가린다:
 * 완료 단계가 "합치다 충돌"로 끝났거나, "합침" 뒤의 검사가 실패한 다음에 오는 새 구현 회차가 합치기 때문이다.
 */
export function mainMergeCounts(stages: readonly Pick<Stage, 'kind' | 'round' | 'outcome'>[]): { mainMerges: number; syncImpls: number } {
  let mainMerges = 0;
  let syncImpls = 0;
  let pending = false;
  let direct = false;
  let lastRound = -1;
  for (const s of stages) {
    if (s.kind === 'complete') {
      if (s.outcome === 'synced' || s.outcome === 'sync-conflict') mainMerges++;
      pending = s.outcome === 'sync-conflict';
      direct = s.outcome === 'synced';
    } else if (s.kind === 'checks' && direct && s.outcome !== null) {
      pending = s.outcome === 'failing';
      direct = false;
    } else if (s.kind === 'implement' && s.round !== lastRound) {
      lastRound = s.round;
      if (pending) syncImpls++;
      pending = false;
    }
  }
  return { mainMerges, syncImpls };
}

/** 결재 대기와 휴식 시간: gate.waiting → gate.decided, limit.paused → limit.resumed (끝나지 않았으면 now까지) */
export function waitTimes(events: readonly StoredEvent[], now: number): { gateWaitMs: number; restMs: number } {
  let gateWaitMs = 0;
  let restMs = 0;
  let gateFrom: number | null = null;
  let restFrom: number | null = null;
  let endedAt: number | null = null;
  for (const se of events) {
    const e = se.event;
    if (e.type === 'gate.waiting') gateFrom ??= se.ts;
    else if (e.type === 'gate.decided' && gateFrom !== null) {
      gateWaitMs += se.ts - gateFrom;
      gateFrom = null;
    } else if (e.type === 'limit.paused') restFrom ??= se.ts;
    else if (e.type === 'limit.resumed' && restFrom !== null) {
      restMs += se.ts - restFrom;
      restFrom = null;
    } else if (e.type === 'run.status' && (e.status === 'done' || e.status === 'cancelled' || e.status === 'failed')) endedAt = se.ts;
  }
  const until = endedAt ?? now;
  if (gateFrom !== null) gateWaitMs += Math.max(0, until - gateFrom);
  if (restFrom !== null) restMs += Math.max(0, until - restFrom);
  return { gateWaitMs, restMs };
}

/** 장부에 쓰는 이벤트 종류 */
export const LEDGER_EVENT_TYPES = ['gate.waiting', 'gate.decided', 'limit.paused', 'limit.resumed', 'run.status'] as const;

export function ledgerTotals(rows: readonly LedgerRow[]): LedgerTotals {
  const t: LedgerTotals = { runs: rows.length, done: 0, reviewing: 0, delivered: 0, returned: 0, cancelled: 0, failed: 0, open: 0, firstTry: 0, criteriaPass: 0, criteriaTotal: 0, decisions: 0, escalations: 0, activeMs: 0, gateWaitMs: 0, restMs: 0, costUsd: null };
  for (const r of rows) {
    if (r.prOutcome === 'returned') t.returned++;
    else if (r.prOutcome === 'reviewing') t.reviewing++;
    else if (r.prOutcome === 'unwatched') t.delivered++;
    else if (r.status === 'done') t.done++;
    else if (r.status === 'cancelled') t.cancelled++;
    else if (r.status === 'failed') t.failed++;
    else t.open++;
    if (isFirstTry(r)) t.firstTry++;
    if (r.status === 'done' && r.criteria) {
      t.criteriaPass += r.criteria.pass;
      t.criteriaTotal += r.criteria.total;
    }
    t.decisions += r.decisions;
    t.escalations += r.escalations;
    t.activeMs += r.activeMs;
    t.gateWaitMs += r.gateWaitMs;
    t.restMs += r.restMs;
    if (r.costUsd !== null) t.costUsd = (t.costUsd ?? 0) + r.costUsd;
  }
  return t;
}

/** 장부를 CSV로 (엑셀에서 한글이 깨지지 않게 BOM을 붙인다) */
export function ledgerCsv(rows: readonly LedgerRow[]): string {
  const head = ['runId', 'project', 'goal', 'status', 'createdAt', 'finishedAt', 'criteriaPass', 'criteriaTotal', 'firstTry', 'designRounds', 'designReturns', 'implAttempts', 'mainMerges', 'verifyRounds', 'steps', 'decisions', 'escalations', 'activeSec', 'gateWaitSec', 'restSec', 'costUsd', 'prUrl', 'prState'];
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = rows.map((r) =>
    [
      r.runId,
      r.project,
      r.goal,
      r.status,
      r.createdAt,
      r.finishedAt,
      r.criteria?.pass,
      r.criteria?.total,
      isFirstTry(r) ? 1 : 0,
      r.designRounds,
      r.designReturns,
      r.implAttempts,
      r.mainMerges,
      r.verifyRounds,
      r.steps,
      r.decisions,
      r.escalations,
      Math.round(r.activeMs / 1000),
      Math.round(r.gateWaitMs / 1000),
      Math.round(r.restMs / 1000),
      r.costUsd === null ? null : r.costUsd.toFixed(4),
      r.pr?.url,
      r.pr?.state,
    ]
      .map(cell)
      .join(','),
  );
  return `﻿${[head.join(','), ...lines].join('\r\n')}\r\n`;
}
