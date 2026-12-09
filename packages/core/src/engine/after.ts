// 차례 잇기 (설계 결정 62): 앞 실행 하나를 고른 실행은 앞 실행이 머지된 뒤에 그 위에서 시작한다.
// - 기다리는 동안 상태는 접수(queued) 그대로다. 준비 단계 앞에서 앞 실행을 보고, 아직이면 아무것도 쓰지 않고 돌려준다 (AdvanceResult.after).
//   진행기는 그 실행을 놓고, 앞 실행이 끝나거나 PR 상태가 바뀌면 다시 부른다.
// - 앞 실행이 로컬 머지(또는 바뀐 것 없이 완료)로 끝나면 그때의 기본 브랜치에서, PR로 끝났으면 PR이 머지된 것을 본 뒤 원격 기본 브랜치에서 시작한다.
// - 앞 실행이 머지되지 않고 끝나면(취소·실패·PR 닫힘·기록 없음) 사람에게 넘긴다 (호출 종류 after: 앞 실행 없이 지금 시작, 취소).
import type { Run, Store } from '../store.js';
import type { AdvanceResult } from './types.js';
import type { EngineCore } from './core.js';
import { prepareStage } from './stage-design.js';

/** 앞 실행의 지금 상태로 본 뒤 실행의 차례 */
export type AfterState =
  /** 머지됨: 시작한다. pr이면 PR이 머지된 것이라 원격 기본 브랜치에서 */
  | { kind: 'ready'; via: 'merge' | 'pr' }
  /** 아직: 앞 실행이 끝나지 않음(run), 또는 PR로 끝났는데 아직 머지되지 않음(pr) */
  | { kind: 'waiting'; on: 'run' | 'pr' }
  /** 머지되지 않고 끝남 */
  | { kind: 'broken'; why: AfterBroken };

export type AfterBroken = 'cancelled' | 'failed' | 'pr_closed' | 'missing';

export const AFTER_BROKEN_TEXT: Record<AfterBroken, string> = {
  cancelled: '취소됨',
  failed: '실패함',
  pr_closed: 'PR이 머지되지 않고 닫힘',
  missing: '기록이 없음',
};

export function afterState(pred: Pick<Run, 'status' | 'prUrl' | 'prState'> | undefined): AfterState {
  if (!pred) return { kind: 'broken', why: 'missing' };
  if (pred.status === 'cancelled') return { kind: 'broken', why: 'cancelled' };
  if (pred.status === 'failed') return { kind: 'broken', why: 'failed' };
  if (pred.status !== 'done') return { kind: 'waiting', on: 'run' };
  if (!pred.prUrl) return { kind: 'ready', via: 'merge' };
  if (pred.prState === 'merged') return { kind: 'ready', via: 'pr' };
  if (pred.prState === 'closed') return { kind: 'broken', why: 'pr_closed' };
  return { kind: 'waiting', on: 'pr' };
}

/**
 * 실행을 만들 때 고른 앞 실행을 받을 수 있는지 보고 그 ID (짧게 줄인 ID도 받음). 받을 수 없으면 던진다:
 * 없는 실행, 다른 프로젝트의 실행, 이미 머지되지 않고 끝난 실행. 이미 머지된 실행은 받는다 (곧바로 시작)
 */
export function checkAfter(store: Store, projectId: string, after: string): string {
  const id = store.resolveRunId(after.trim());
  const pred = id ? store.getRun(id) : undefined;
  if (!pred) throw new Error(`앞 실행을 찾을 수 없거나 여러 개입니다: ${after}`);
  if (pred.projectId !== projectId) throw new Error(`앞 실행은 같은 프로젝트의 실행이어야 합니다 (${pred.id}는 ${pred.projectId} 프로젝트)`);
  const s = afterState(pred);
  if (s.kind === 'broken') throw new Error(`앞 실행 ${pred.id}이(가) 머지되지 않고 끝났습니다 (${AFTER_BROKEN_TEXT[s.why]}). 앞 실행 없이 만드세요`);
  return pred.id;
}

/** 접수 상태의 실행을 진행한다: 앞 실행이 있으면 그 차례를 보고, 시작할 때가 되었으면 준비 단계 */
export async function queuedStage(core: EngineCore, run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
  if (!run.afterRunId) return prepareStage(core, run);
  const after = run.afterRunId;
  const s = afterState(core.store.getRun(after));
  if (s.kind === 'waiting') return { runId: run.id, status: run.status, after };
  if (s.kind === 'broken') {
    return core.escalate(run, `앞 실행 ${after}이(가) 머지되지 않고 끝나 시작하지 않았습니다 (${AFTER_BROKEN_TEXT[s.why]}). 앞 실행 없이 지금 시작하거나 취소하세요`, 'after');
  }
  // 준비를 처음 할 때만 남긴다 (준비 오류로 다시 해도 되풀이하지 않게)
  if (!core.store.lastStage(run.id, 'prepare')) {
    core.log(run.id, 'info', s.via === 'pr' ? `앞 실행 ${after}의 PR이 머지되어 원격 기본 브랜치에서 시작합니다` : `앞 실행 ${after}이(가) 머지되어 시작합니다`);
  }
  return prepareStage(core, run, s.via === 'pr' ? { remote: true, ...(signal ? { signal } : {}) } : {});
}
