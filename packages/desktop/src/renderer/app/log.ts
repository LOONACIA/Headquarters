// 기록 탭의 줄과 작업 한 번의 자리 글 (단계·회차)
import type { StageKind, StoredEvent } from '@hq/core';
import type { RunDetail } from '@hq/service/protocol';
import type { RoleOverride } from '../../shared/agents.js';
import { clock, describeStored, placeText, roundsOf, type RoundOf } from '../../shared/labels.js';
import { DEFAULT_ROLES, nextDuties, startRoles, type DutyContext } from '../../shared/scene.js';
import { h } from '../dom.js';
import { namesFor } from '../skin.js';
import { els, state } from './state.js';

let placeMemo: { detail: RunDetail; roundOf: RoundOf } | null = null;
/**
 * 고른 의뢰에서 작업 한 번의 자리 글 ("단계 2 · 2회차", 나누지 않은 의뢰는 "2회차", 처음이면 빈 글).
 * 엔진 회차는 의뢰 전체로 이어 세므로 작업 기록으로 단계 안의 번호를 센다. 상세를 다시 읽으면 다시 센다
 */
export function placeOf(kind: StageKind, round: number): string {
  const d = state.detail;
  if (!d) return '';
  if (placeMemo?.detail !== d) placeMemo = { detail: d, roundOf: roundsOf(d.stages, d.run.step) };
  return placeText(placeMemo.roundOf(kind, round), d.run.stepCount > 1);
}

/** 의뢰가 접수할 때 거래처 설정과 다르게 고른 역할 (접수 이벤트의 roles. 없으면 거래처 설정대로 붙인 의뢰) */
export function pickedRoles(events: readonly StoredEvent[]): RoleOverride {
  for (const se of events) if (se.event.type === 'run.status' && se.event.status === 'queued') return se.event.roles ?? {};
  return {};
}

/** 기록 한 줄. ctx: 이 이벤트를 지난 뒤의 직무 배정 (에이전트의 일을 그때 그 직무를 맡은 길드원 이름으로) */
export function logLine(se: StoredEvent, ctx: DutyContext): HTMLElement | null {
  // 자리 글(단계·회차)은 고른 의뢰의 작업 기록으로 센다: 기록 탭과 실시간 줄은 모두 고른 의뢰의 것
  const x = describeStored(se, { ...namesFor(se.runId, ctx), place: se.runId === state.detail?.run.id ? placeOf : undefined });
  return x ? h('div', { class: `log-line ${x.level}` }, h('span', { class: 'mono ts' }, clock(x.ts)), h('span', null, x.text)) : null;
}

/** 고른 의뢰의 기록 전체: 처음부터 직무 배정을 따라가며 */
export function logLines(): (HTMLElement | null)[] {
  let ctx: DutyContext = { roles: startRoles(state.detail?.run.config.roles ?? DEFAULT_ROLES, state.logEvents), active: null };
  return state.logEvents.map((se) => {
    ctx = nextDuties(ctx, se.event);
    return logLine(se, ctx);
  });
}

/**
 * 상세를 다시 읽은 뒤 기록 탭에서 글이 바뀐 줄만 바꾼다 (스크롤과 다른 줄은 그대로).
 * 실시간 줄의 자리 글은 그때 가진 상세로 센다: 단계가 합격해 엔진이 다음 단계 구현을 곧바로 시작하면
 * 상세가 아직 앞 단계라 "단계 1 · 2회차"로 나온다 (상세를 다시 읽으면 "단계 2")
 */
export function refreshLogLines(): void {
  const box = els.tabBody.querySelector('.log');
  if (!box) return;
  const fresh = logLines().filter((x) => x !== null);
  const old = [...box.children];
  // 줄 수가 다르면 어느 줄이 어느 이벤트인지 모른다: 그대로 둔다
  if (fresh.length !== old.length) return;
  fresh.forEach((line, i) => {
    const was = old[i];
    if (was && was.textContent !== line.textContent) was.replaceWith(line);
  });
}
