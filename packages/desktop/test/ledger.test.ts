// 장부: 결재·휴식 대기 시간, 합계, CSV
import { describe, expect, it } from 'vitest';
import type { HqEvent, StoredEvent } from '@hq/core';
import { isFirstTry, ledgerCsv, ledgerTotals, waitTimes, type LedgerRow } from '../src/shared/ledger.js';

const ev = (ts: number, event: HqEvent): StoredEvent => ({ id: ts, runId: 'r', ts, event });

const row = (o: Partial<LedgerRow>): LedgerRow => ({
  runId: 'r1',
  goal: '의뢰',
  status: 'done',
  createdAt: '2026-12-06T00:00:00.000Z',
  finishedAt: '2026-12-06T00:10:00.000Z',
  criteria: { pass: 3, total: 3 },
  designRounds: 1,
  designReturns: 0,
  implAttempts: 1,
  verifyRounds: 1,
  decisions: 2,
  escalations: 0,
  activeMs: 60_000,
  gateWaitMs: 1_000,
  restMs: 0,
  costUsd: 0.5,
  ...o,
});

describe('장부', () => {
  it('결재 대기와 휴식 시간을 이벤트에서 센다 (끝나지 않은 대기는 끝난 시각이나 지금까지)', () => {
    const events = [
      ev(1_000, { type: 'gate.waiting', gate: 'design', round: 1 }),
      ev(4_000, { type: 'gate.decided', gate: 'design', round: 1, action: 'approve' }),
      ev(5_000, { type: 'limit.paused', agent: 'codex', resetAt: 9_000 }),
      ev(9_500, { type: 'limit.resumed' }),
      ev(20_000, { type: 'gate.waiting', gate: 'final', round: 1 }),
    ];
    expect(waitTimes(events, 30_000)).toEqual({ gateWaitMs: 3_000 + 10_000, restMs: 4_500 });
    // 최종 결재에서 철회해 끝났으면 끝난 시각까지만
    expect(waitTimes([...events, ev(25_000, { type: 'run.status', status: 'cancelled' })], 99_000).gateWaitMs).toBe(3_000 + 5_000);
  });

  it('재작업 없이 끝난 것: 완료, 구현 1회, 설계 복귀 없음', () => {
    expect(isFirstTry(row({}))).toBe(true);
    expect(isFirstTry(row({ implAttempts: 2 }))).toBe(false);
    expect(isFirstTry(row({ designReturns: 1 }))).toBe(false);
    expect(isFirstTry(row({ status: 'cancelled' }))).toBe(false);
  });

  it('합계: 기준은 완료한 의뢰만, 비용은 아는 것만', () => {
    const t = ledgerTotals([row({}), row({ runId: 'r2', status: 'cancelled', criteria: { pass: 1, total: 4 }, costUsd: null }), row({ runId: 'r3', status: 'awaiting_final_approval', implAttempts: 2 })]);
    expect(t).toMatchObject({ runs: 3, done: 1, cancelled: 1, open: 1, firstTry: 1, criteriaPass: 3, criteriaTotal: 3, decisions: 6, activeMs: 180_000, costUsd: 1 });
    expect(ledgerTotals([row({ costUsd: null })]).costUsd).toBeNull();
  });

  it('CSV: BOM, 쉼표와 따옴표가 든 목표는 따옴표로 감싼다', () => {
    const csv = ledgerCsv([row({ goal: '목록, "인기" 배지\n둘째 줄' })]);
    expect(csv.startsWith('﻿runId,goal,status')).toBe(true);
    expect(csv).toContain('"목록, ""인기"" 배지\n둘째 줄"');
    expect(csv.trim().split('\r\n')[1]?.endsWith(',60,1,0,0.5000')).toBe(true);
  });
});
