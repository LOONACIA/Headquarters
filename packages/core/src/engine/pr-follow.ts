// PR 따라가기 (설계 9절): PR로 끝낸 실행의 PR이 머지됐는지, 닫혔는지 gh로 확인해 실행에 적는다.
// - 열려 있거나 아직 확인하지 않은 PR만 본다. 머지·닫힘은 끝난 것으로 보고 더 보지 않는다 (닫은 PR을 다시 여는 일은 드물다).
// - 저절로 확인하는 간격은 실행이 끝난 지 오래될수록 늘린다 (prCheckInterval). 사람이 부르면(force) 간격과 상관없이 본다.
// - 상태가 바뀌면 pr.state 이벤트를 낸다 (기록·hq log·화면 갱신). 실행의 상태와 updated_at은 바꾸지 않는다.
//   막 만든 PR이 열려 있는 것은 바뀐 것이 아니므로 알리지 않는다 (처음 확인해서 open이면 적기만 함).
// - gh를 부르지 못해도(설치·로그인·네트워크) 실행은 그대로 두고 확인한 시각만 적어, 다음 간격까지 다시 부르지 않는다.
import { existsSync } from 'node:fs';
import os from 'node:os';
import type { PrState, Run } from '../store.js';
import type { EngineCore } from './core.js';
import { errMessage, isAbort } from './util.js';

export const PR_FOLLOW_TIMEOUT_MS = 30_000;
const HOUR = 3600_000;

/** 저절로 확인하는 간격 (ms). 끝난 지 하루 안이면 10분, 30일 안이면 2시간, 그 뒤로는 null (사람이 부를 때만) */
export function prCheckInterval(finishedAt: string | null, now: number): number | null {
  const age = finishedAt ? now - Date.parse(finishedAt) : 0;
  if (!(age < 30 * 24 * HOUR)) return null;
  return age < 24 * HOUR ? 10 * 60_000 : 2 * HOUR;
}

export interface PrFollowResult {
  runId: string;
  /** 확인한 상태 (확인하지 못했으면 없음) */
  state?: PrState;
  /** 이번에 상태가 바뀌어 적었는지 */
  changed: boolean;
  /** 확인하지 못한 까닭 */
  error?: string;
}

/** 확인할 때가 된 PR을 차례로 확인한다. runIds를 주면 그 실행만, force면 간격을 보지 않는다 */
export async function followPrs(core: EngineCore, o: { runIds?: readonly string[]; force?: boolean; signal?: AbortSignal } = {}): Promise<PrFollowResult[]> {
  const want = o.runIds ? new Set(o.runIds) : null;
  const out: PrFollowResult[] = [];
  for (const run of core.store.listOpenPrRuns()) {
    if (want && !want.has(run.id)) continue;
    const now = core.now();
    if (!o.force) {
      const every = prCheckInterval(run.finishedAt, now);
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
    core.store.setPrState(run.id, { checkedAt });
    return { runId: run.id, changed: false, error: errMessage(e) };
  }
  if (view.state === run.prState) {
    core.store.setPrState(run.id, { checkedAt });
    return { runId: run.id, state: view.state, changed: false };
  }
  const changed = core.store.setPrState(run.id, { checkedAt, expected: run.prState, state: view.state, stateAt: view.at });
  // 처음 확인해서 열려 있으면 바뀐 것이 아니다 (다른 프로세스가 먼저 적었으면 그쪽이 알렸다)
  if (changed && !(run.prState === null && view.state === 'open')) core.emit(run.id, { type: 'pr.state', url, state: view.state, ...(view.at ? { at: view.at } : {}) });
  return { runId: run.id, state: view.state, changed };
}
