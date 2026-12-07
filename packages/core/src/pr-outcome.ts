// PR로 납품한 의뢰의 결과 (설계 9절 PR 따라가기).
// 실행 상태 done은 길드가 할 일을 마쳤다는 뜻이다. PR로 납품한 의뢰가 실제로 반영됐는지는 의뢰인이 PR을 머지했는지로 안다.
// 실행 상태(상태 기계)는 그대로 두고, 화면·장부·CLI가 보이는 결과만 여기서 가른다.
// 화면 묶음에서도 읽으므로(@hq/core/pr) 아무것도 가져오지 않는다 (타입도 모양으로만 받음, 경계 테스트).

const HOUR = 3600_000;

/** PR을 저절로 따라가는 기간 (끝난 뒤). 그 뒤로는 사람이 부를 때만 확인한다 */
export const PR_FOLLOW_DAYS = 30;

/** 저절로 확인하는 간격 (ms). 끝난 지 하루 안이면 10분, 30일 안이면 2시간, 그 뒤로는 null (사람이 부를 때만) */
export function prCheckInterval(finishedAt: string | null, now: number): number | null {
  const age = finishedAt ? now - Date.parse(finishedAt) : 0;
  if (!(age < PR_FOLLOW_DAYS * 24 * HOUR)) return null;
  return age < 24 * HOUR ? 10 * 60_000 : 2 * HOUR;
}

/**
 * accepted: 머지됨 (의뢰 완료). reviewing: 열림이거나 아직 모름 (의뢰인이 검수 중).
 * returned: 머지하지 않고 닫힘 (돌려보냄). unwatched: 열림·모름인 채로 따라가는 기간이 지나 저절로 보지 않음
 */
export type PrOutcome = 'accepted' | 'reviewing' | 'returned' | 'unwatched';

/** PR로 납품한 완료 실행의 결과. PR로 납품하지 않았거나 끝나지 않았으면 null */
export function prOutcome(run: { status: string; prUrl: string | null; prState: 'open' | 'merged' | 'closed' | null; finishedAt: string | null }, now: number): PrOutcome | null {
  if (run.status !== 'done' || !run.prUrl) return null;
  if (run.prState === 'merged') return 'accepted';
  if (run.prState === 'closed') return 'returned';
  return prCheckInterval(run.finishedAt, now) === null ? 'unwatched' : 'reviewing';
}

/** CLI에서 쓰는 말 (상태 "완료" 대신). hq list의 상태 칸(20칸)에 들어가게 짧게 */
export const PR_OUTCOME_LABEL: Record<PrOutcome, string> = {
  accepted: '완료 (PR 머지됨)',
  reviewing: 'PR 검수 중',
  returned: 'PR 돌려보냄 (닫힘)',
  unwatched: 'PR 납품 (확인 안 함)',
};
