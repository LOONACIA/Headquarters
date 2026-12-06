// 실행 상태 전이 (설계 3.1절). 순수 함수만 둔다.
import { TERMINAL_STATUSES, type GateKind, type RunStatus } from '../events.js';

const FORWARD: Record<RunStatus, readonly RunStatus[]> = {
  // 단독 실행(비교 실험)은 설계 없이 바로 구현
  queued: ['designing', 'implementing'],
  designing: ['awaiting_design_approval'],
  awaiting_design_approval: ['designing', 'implementing'],
  implementing: ['checking'],
  // completing: 머지하려고 기본 브랜치를 합친 코드가 검사를 통과하면 바로 머지로
  checking: ['verifying', 'implementing', 'completing'],
  // done: 단독 실행은 채점(검증)으로 끝난다
  verifying: ['awaiting_final_approval', 'implementing', 'designing', 'verifying', 'done'],
  awaiting_final_approval: ['completing', 'implementing'],
  // checking: 기본 브랜치를 충돌 없이 합쳐 검사만 다시. implementing: 합치다 충돌해 구현 담당이 해결
  completing: ['done', 'awaiting_final_approval', 'checking', 'implementing'],
  // 사람에게 넘긴 실행에서 고를 수 있는 행동 (설계 3.2절 끝)
  escalated: ['implementing', 'checking', 'verifying', 'designing', 'awaiting_final_approval', 'completing'],
  // 재개하면 멈췄던 상태로 돌아간다
  paused_usage_limit: ['designing', 'implementing', 'checking', 'verifying', 'completing'],
  done: [],
  failed: [],
  cancelled: [],
};

/** 끝나지 않은 상태에서는 언제든 갈 수 있는 상태 */
const ANYTIME: readonly RunStatus[] = ['paused_usage_limit', 'escalated', 'failed', 'cancelled'];

export function isTerminal(s: RunStatus): boolean {
  return TERMINAL_STATUSES.includes(s);
}

export function canTransition(from: RunStatus, to: RunStatus): boolean {
  if (isTerminal(from)) return false;
  if (from === to) return to === 'verifying'; // blocked 재검증만 같은 상태로 다시 들어간다
  return FORWARD[from].includes(to) || (ANYTIME.includes(to) && !(from === 'paused_usage_limit' && to === 'paused_usage_limit'));
}

export function assertTransition(from: RunStatus, to: RunStatus): void {
  if (!canTransition(from, to)) throw new Error(`허용되지 않는 상태 전이: ${from} → ${to}`);
}

/** 사람의 입력을 기다리는 상태와 그 게이트 */
export function gateOf(s: RunStatus): GateKind | undefined {
  if (s === 'awaiting_design_approval') return 'design';
  if (s === 'awaiting_final_approval') return 'final';
  if (s === 'escalated') return 'escalation';
  return undefined;
}

/** 화면과 CLI에 쓰는 한국어 이름 */
export const STATUS_LABEL: Record<RunStatus, string> = {
  queued: '대기',
  designing: '설계 중',
  awaiting_design_approval: '설계 결재 대기',
  implementing: '구현 중',
  checking: '검사 중',
  verifying: '검증 중',
  awaiting_final_approval: '최종 결재 대기',
  completing: '완료 처리 중',
  done: '완료',
  paused_usage_limit: '사용 한도로 일시정지',
  escalated: '사람에게 넘김',
  failed: '실패',
  cancelled: '취소',
};
