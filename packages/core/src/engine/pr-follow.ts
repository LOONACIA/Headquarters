// PR 따라가기 (설계 9절): PR로 끝낸 실행의 PR이 머지됐는지, 닫혔는지 gh로 확인해 실행에 적는다.
// - 열려 있거나 아직 확인하지 않은 PR만 본다. 머지·닫힘은 끝난 것으로 보고 더 보지 않는다 (닫은 PR을 다시 여는 일은 드물다).
// - 저절로 확인하는 간격은 실행이 끝난 지 오래될수록 늘린다 (prCheckInterval). 사람이 부르면(force) 간격과 상관없이 본다.
// - 상태가 바뀌면 pr.state 이벤트를 낸다 (기록·hq log·화면 갱신). 실행의 상태와 updated_at은 바꾸지 않는다.
//   막 만든 PR이 열려 있는 것은 바뀐 것이 아니므로 알리지 않는다 (처음 확인해서 open이면 적기만 함).
// - gh를 부르지 못해도(설치·로그인·네트워크) 실행은 그대로 두고 확인한 시각과 까닭만 적어, 다음 간격까지 다시 부르지 않는다.
//   까닭은 화면에 보인다 (주기 확인은 알림을 띄우지 않으므로, 오래된 상태를 방금 확인한 것으로 읽지 않게).
// - 주기 확인과 "다시 확인"이 겹치면 상태는 지금 값을 확인하고 바꾼다. 다른 쪽이 먼저 적었으면 그 값을 다시 읽어,
//   머지·닫힘이면 그대로 두고(끝난 상태) 아직 열림이면 이쪽이 읽은 것으로 다시 해 본다. 이벤트는 바꾼 쪽만 낸다.
import { existsSync } from 'node:fs';
import os from 'node:os';
import { prCheckInterval } from '../pr-outcome.js';
import type { PrState, Run } from '../store.js';
import type { EngineCore } from './core.js';
import { errMessage, isAbort } from './util.js';

export const PR_FOLLOW_TIMEOUT_MS = 30_000;

export interface PrFollowResult {
  runId: string;
  /** 확인한 뒤 실행에 적힌 상태 (확인하지 못했으면 없음) */
  state?: PrState;
  /** 이번에 상태가 바뀌어 적었는지 */
  changed: boolean;
  /** 확인하지 못한 까닭 */
  error?: string;
}

/** 뒤 실행이 기다리는 PR(차례 잇기, 설계 결정 62)을 확인하는 간격: 끝난 지 오래여도 (머지되면 뒤 실행이 곧 시작하게) */
export const AWAITED_PR_INTERVAL_MS = 10 * 60_000;

/** 확인할 때가 된 PR을 차례로 확인한다. runIds를 주면 그 실행만, force면 간격을 보지 않는다 */
export async function followPrs(core: EngineCore, o: { runIds?: readonly string[]; force?: boolean; signal?: AbortSignal } = {}): Promise<PrFollowResult[]> {
  const want = o.runIds ? new Set(o.runIds) : null;
  const out: PrFollowResult[] = [];
  const awaited = new Set(core.store.listWaitingAfter().map((r) => r.afterRunId));
  for (const run of core.store.listOpenPrRuns()) {
    if (want && !want.has(run.id)) continue;
    const now = core.now();
    if (!o.force) {
      const base = prCheckInterval(run.finishedAt, now);
      const every = awaited.has(run.id) ? Math.min(base ?? AWAITED_PR_INTERVAL_MS, AWAITED_PR_INTERVAL_MS) : base;
      if (every === null || (run.prCheckedAt && now - Date.parse(run.prCheckedAt) < every)) continue;
    }
    if (o.signal?.aborted) break;
    const r = await followOne(core, run, now, o.signal);
    if (r) out.push(r);
  }
  return out;
}

async function followOne(core: EngineCore, run: Run, now: number, signal: AbortSignal | undefined): Promise<PrFollowResult | null> {
  const url = run.prUrl as string;
  const checkedAt = new Date(now).toISOString();
  // gh pr view <주소>는 저장소 밖에서도 되지만, 저장소 폴더에서 부르면 그 저장소의 gh 설정(호스트)을 따른다
  const project = core.store.getProject(run.projectId);
  const cwd = project && existsSync(project.repoPath) ? project.repoPath : os.tmpdir();
  let view;
  try {
    view = await core.pr.view(cwd, url, { timeoutMs: PR_FOLLOW_TIMEOUT_MS, ...(signal ? { signal } : {}) });
  } catch (e) {
    if (isAbort(e)) return null;
    const error = errMessage(e);
    core.store.setPrState(run.id, { checkedAt, error });
    return { runId: run.id, changed: false, error };
  }
  // 상태는 null → open → merged·closed로만 간다. 다른 쪽이 먼저 바꿨으면 몇 번 안에 끝난다
  let expected = run.prState;
  for (let i = 0; i < 3; i++) {
    if (view.state === expected) {
      core.store.setPrState(run.id, { checkedAt });
      // 그사이 다른 확인이 머지·닫힘을 적었을 수 있다: 돌려주는 것은 적힌 값
      const now = core.store.getRun(run.id)?.prState ?? expected;
      return { runId: run.id, ...(now ? { state: now } : {}), changed: false };
    }
    if (core.store.setPrState(run.id, { checkedAt, expected, state: view.state, stateAt: view.at })) {
      // 처음 확인해서 열려 있으면 바뀐 것이 아니다
      if (!(expected === null && view.state === 'open')) core.emit(run.id, { type: 'pr.state', url, state: view.state, ...(view.at ? { at: view.at } : {}) });
      return { runId: run.id, state: view.state, changed: true };
    }
    const now = core.store.getRun(run.id);
    if (!now) return null;
    // 다른 쪽이 머지·닫힘을 적었으면 끝난 상태다: 이쪽이 그보다 먼저 읽은 열림으로 되돌리지 않는다
    if (now.prState === 'merged' || now.prState === 'closed') return { runId: run.id, state: now.prState, changed: false };
    expected = now.prState;
  }
  return { runId: run.id, ...(expected ? { state: expected } : {}), changed: false };
}
