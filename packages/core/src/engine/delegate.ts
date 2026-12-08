// 결재 위임 (설계 결정 56): 의뢰를 붙인 세션(사용자의 Claude Code 등)이 사람 대신 할 수 있는 결재.
// 머지·PR(기본 브랜치를 바꾸거나 밖으로 나감)과 취소(되돌릴 수 없음)는 사람만 한다.
// 일을 되돌려 다시 하게 하는 결정(사용 한도를 다시 씀)은 의뢰마다 MAX_DELEGATED_RETURNS번까지, 넘으면 사람이 결재한다.
import type { GateKind } from '../events.js';
import type { Decision, Run } from '../store.js';
import type { EscalationAction } from './types.js';

/** 위임받은 세션이 일을 되돌려 보낼 수 있는 횟수 (설계 수정 요청, 고쳐 오게 하기, 호출에서 다시 시키기를 합쳐) */
export const MAX_DELEGATED_RETURNS = 3;

/**
 * 위임받은 세션이 이 결재에서 고를 수 있는 행동 (횟수 한도는 따로 본다).
 * - 설계: 승인(브랜치 이름은 규칙대로), 수정 요청
 * - 최종: 고쳐 오게 하기만
 * - 호출: 취소를 뺀 것. 완료 처리(사람이 고른 머지·PR)에서 온 호출은 최종 결재로 돌려보내기만
 *   (같은 작업 다시는 머지·PR을 다시 하고, 재설계·다시 구현은 사람의 결재를 뒤집는다)
 */
export function delegableActions(run: Pick<Run, 'escalation' | 'stageInput'>, gate: GateKind, escalationOptions: readonly EscalationAction[]): string[] {
  if (gate === 'design') return ['approve', 'revise'];
  if (gate === 'final') return ['rework'];
  const from = run.escalation?.from;
  // 머지하려고 기본 브랜치를 합치던 중(sync: 충돌을 풀거나 합친 코드를 검사)에 막힌 호출도 사람의 머지에서 나왔다
  const fromCompletion = run.escalation?.kind === 'merge' || from === 'completing' || from === 'awaiting_final_approval' || run.stageInput.sync !== undefined;
  return escalationOptions.filter((a) => (fromCompletion ? a === 'final' : a !== 'cancel'));
}

/**
 * 위임받은 세션이 이 결재를 맡아 정하나 (그러면 앱은 알리지 않는다). actions: 지금 고를 수 있는 행동 (횟수까지 따진 것).
 * 최종 결재는 머지·PR을 사람이 하므로 늘 알린다. 최종 결재로 돌려보내기밖에 없으면(완료 처리가 막힘, 되돌려 보내기를 다 씀) 사람이 볼 일이라 알린다
 */
export function delegateHandles(gate: GateKind, actions: readonly string[]): boolean {
  return gate !== 'final' && actions.some((a) => a !== 'final');
}

/** 일을 되돌려 다시 하게 하는 결정인지 (횟수를 센다). 설계 승인과 최종 결재로 보내기는 앞으로 나아가는 결정이라 세지 않는다 */
export function isReturnAction(gate: GateKind, action: string): boolean {
  if (gate === 'design') return action === 'revise';
  if (gate === 'final') return action === 'rework';
  return action !== 'final' && action !== 'cancel';
}

/**
 * 이 행동이 쓰는 결정의 칸: feedback(고칠 점·메모), answers(열린 질문의 답).
 * 쓰지 않는 칸을 주면 받지 않는다 (적은 메모가 아무에게도 가지 않은 채 결재되지 않게)
 */
export function delegatedFields(gate: GateKind, action: string): { feedback: boolean; answers: boolean } {
  if (gate === 'design') return { feedback: action === 'revise', answers: action === 'revise' };
  if (gate === 'final') return { feedback: action === 'rework', answers: false };
  return { feedback: action === 'redesign' || action === 'restart_step', answers: false };
}

/** 위임받은 세션이 아직 되돌려 보낼 수 있는 횟수 */
export function delegatedReturnsLeft(decisions: readonly Pick<Decision, 'gate' | 'decision'>[]): number {
  const used = decisions.filter((d) => isReturnAction(d.gate, (d.decision as { action?: string } | null)?.action ?? '')).length;
  return Math.max(0, MAX_DELEGATED_RETURNS - used);
}

/** gate.decided 기록에 붙일 결재자와 근거 (사람의 결재면 빈 객체) */
export function decidedBy(d: Pick<Decision, 'by' | 'note'>): { by?: 'session'; note?: string } {
  return d.by ? { by: d.by, ...(d.note ? { note: d.note } : {}) } : {};
}

/** 위임받은 세션이 hq decide로 넘기는 결정 (gate는 실행 상태로 정해진다) */
export interface DelegatedInput {
  /** 세션이 읽은 결재의 표시 (hq wait의 stop.key). 그 사이 결재가 바뀌었으면 받지 않는다 */
  key: string;
  action: string;
  /** 근거: 왜 이렇게 정했는지 (기록과 화면에 남음) */
  note: string;
  /** 설계 수정 요청·고쳐 오게 하기·다시 설계·처음부터 다시의 메모 */
  feedback?: string;
  /** 설계 수정 요청에서 열린 질문의 답 (질문 id → 답) */
  answers?: Record<string, string>;
}
