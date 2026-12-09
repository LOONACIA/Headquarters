// 결재 위임 (설계 결정 56): 의뢰를 붙인 세션(사용자의 Claude Code 등)이 사람 대신 할 수 있는 결재.
// 머지·PR(기본 브랜치를 바꾸거나 밖으로 나감)과 취소(되돌릴 수 없음)는 사람만 한다.
// 전부 맡김 (결정 58, delegatedAll): 사용자가 그렇게 허락한 실행은 취소와, 거래처의 완료 방식(머지나 PR 하나)까지 세션이 한다.
// 머지·PR은 엔진이 조건(completionBlockers)을 확인해 하나라도 걸리면 받지 않고 사람에게 둔다.
// 일을 되돌려 다시 하게 하는 결정(사용 한도를 다시 씀)은 의뢰마다 MAX_DELEGATED_RETURNS번까지, 넘으면 사람이 결재한다.
import type { GateKind } from '../events.js';
import type { VerifyReport } from '../stage-output.js';
import type { Decision, Run } from '../store.js';
import type { EscalationAction } from './types.js';

/** 위임받은 세션이 일을 되돌려 보낼 수 있는 횟수 (설계 수정 요청, 고쳐 오게 하기, 호출에서 다시 시키기를 합쳐) */
export const MAX_DELEGATED_RETURNS = 3;

/** 최종 결재에서 세션이 고를 수 있는 완료 (전부 맡김일 때만): 거래처의 완료 방식과, 그것을 막는 까닭 (비었으면 고를 수 있음) */
export interface DelegatedCompletion {
  action: 'merge' | 'pr';
  blockers: string[];
}

/**
 * 위임받은 세션이 이 결재에서 고를 수 있는 행동 (횟수 한도는 따로 본다).
 * - 설계: 승인(브랜치 이름은 규칙대로), 수정 요청. 전부 맡김이면 취소도
 * - 최종: 고쳐 오게 하기. 전부 맡김이면 취소와, 막는 까닭이 없을 때 거래처의 완료 방식(머지나 PR 하나)
 * - 호출: 취소를 뺀 것(전부 맡김이면 취소도). 완료 처리(머지·PR)에서 온 호출은 최종 결재로 돌려보내기만(전부 맡김이면 취소도).
 *   앞 실행이 머지되지 않고 끝난 호출(차례 잇기)은 앞 실행 없이 지금 시작 (전부 맡김이면 취소도)
 *   (같은 작업 다시는 머지·PR을 조건 확인 없이 다시 하고, 재설계·다시 구현은 머지하기로 한 결재를 뒤집는다)
 */
export function delegableActions(
  run: Pick<Run, 'escalation' | 'stageInput' | 'delegatedAll'>,
  gate: GateKind,
  escalationOptions: readonly EscalationAction[],
  completion: DelegatedCompletion | null = null,
): string[] {
  const all = run.delegatedAll;
  const cancel = all ? ['cancel'] : [];
  if (gate === 'design') return ['approve', 'revise', ...cancel];
  if (gate === 'final') return ['rework', ...(all && completion && completion.blockers.length === 0 ? [completion.action] : []), ...cancel];
  const from = run.escalation?.from;
  // 머지하려고 기본 브랜치를 합치던 중(sync: 충돌을 풀거나 합친 코드를 검사)에 막힌 호출도 머지에서 나왔다
  const fromCompletion = run.escalation?.kind === 'merge' || from === 'completing' || from === 'awaiting_final_approval' || run.stageInput.sync !== undefined;
  return escalationOptions.filter((a) => (fromCompletion ? a === 'final' : a !== 'cancel') || (all && a === 'cancel'));
}

/**
 * 위임받은 세션이 이 결재를 맡아 정하나 (그러면 앱은 알리지 않는다). actions: 지금 고를 수 있는 행동 (횟수까지 따진 것).
 * 최종 결재는 세션이 완료(머지·PR)를 고를 수 있을 때만 맡는다. 그 밖의 결재는 최종 결재로 돌려보내기와 취소밖에 없으면
 * (완료 처리가 막힘, 되돌려 보내기를 다 씀) 사람이 볼 일이라 알린다
 */
export function delegateHandles(gate: GateKind, actions: readonly string[]): boolean {
  if (gate === 'final') return actions.includes('merge') || actions.includes('pr');
  return actions.some((a) => a !== 'final' && a !== 'cancel');
}

/** 세션의 머지·PR을 막는지 볼 것 (최종 결재 정보와 실행에서) */
export interface CompletionFacts {
  completion: 'merge' | 'pr';
  /** 사람이나 세션이 검사·검증을 통과하지 못한 채 최종 결재로 보냄 */
  finalUnpassed: boolean;
  /** 마지막 검증 보고서 */
  report: Pick<VerifyReport, 'verdict' | 'results' | 'checks'> | null;
  /** 단계로 나눈 의뢰: 단계마다 합격했는지 */
  steps?: readonly { step: number; passed: boolean }[];
  /** 기본 브랜치에 더해질 커밋 수 (0이면 바뀐 것이 없다: 이미 된 일이면 사람이 취소를 고른다) */
  commits: number;
  /** 주의할 파일 (비밀 값, 빌드 결과물 등) */
  risky: readonly string[];
  /** 지금 머지하면 충돌하는 파일 (확인하지 못했으면 null) */
  conflicts: readonly string[] | null;
  /**
   * 이 실행에서 기본 브랜치를 합치다 충돌이 나 구현 담당에게 맡긴 적이 있음 (기록에서 본다: 그 뒤 고쳐 오게 하기·감정을 거쳐도
   * 구현 담당이 푼 합치기 커밋은 브랜치에 남는다)
   */
  synced: boolean;
  /** 브랜치 끝(머지·push할 것)이나 작업 사본의 HEAD가 HQ가 커밋하고 감정한 커밋이 아님 (감정 뒤에 누가 커밋함) */
  moved: boolean;
  /** PR 원격 저장소 주소 (없으면 null) */
  remote: string | null;
  /** 이 결재 전에 완료 처리(머지·PR)를 하다 막혔으면 그 까닭 */
  completionFailed: string | null;
}

/**
 * 세션의 머지·PR을 막는 까닭 (비었으면 세션이 할 수 있음). 사람이 볼 것이 남았거나 그대로 하면 막힐 것을 본다.
 * 하나라도 걸리면 세션은 완료를 고르지 못하고 앱이 사람에게 알린다
 */
export function completionBlockers(f: CompletionFacts): string[] {
  const out: string[] = [];
  if (f.finalUnpassed) out.push('검사나 검증을 통과하지 못한 채 최종 결재에 왔습니다');
  if (!f.report) out.push('검증 보고서가 없습니다');
  else {
    if (f.report.verdict !== 'pass') out.push(`검증 판정이 통과가 아닙니다 (${f.report.verdict})`);
    const failed = f.report.results.filter((r) => r.verdict !== 'pass').map((r) => r.id);
    if (failed.length) out.push(`통과하지 못한 기준이 있습니다: ${failed.join(', ')}`);
    const broken = f.report.checks.filter((c) => c.newFailures.length > 0).map((c) => c.name);
    if (broken.length) out.push(`새로 실패한 검사가 있습니다: ${broken.join(', ')}`);
  }
  if (f.moved) out.push('감정한 뒤에 브랜치가 바뀌었습니다 (감정받지 않은 커밋)');
  if (f.commits === 0) out.push('바뀐 것이 없습니다 (머지할 커밋이 없음)');
  const open = (f.steps ?? []).filter((s) => !s.passed).map((s) => s.step);
  if (open.length) out.push(`통과하지 못한 단계가 있습니다: ${open.join(', ')}`);
  if (f.risky.length) out.push(`주의할 파일이 바뀌었습니다: ${f.risky.slice(0, 5).join(', ')}${f.risky.length > 5 ? ` 외 ${f.risky.length - 5}개` : ''}`);
  if (f.conflicts === null) out.push('기본 브랜치와 충돌하는지 확인하지 못했습니다');
  else if (f.conflicts.length) out.push(`기본 브랜치와 충돌합니다: ${f.conflicts.slice(0, 5).join(', ')}`);
  if (f.synced) out.push('기본 브랜치를 합치다 난 충돌을 구현 담당에게 맡긴 적이 있습니다 (사람이 확인)');
  if (f.completion === 'pr' && !f.remote) out.push('PR을 만들 원격 저장소가 없습니다');
  if (f.completionFailed) out.push(`앞서 완료 처리가 막혔습니다: ${f.completionFailed}`);
  return out;
}

/**
 * 일을 되돌려 다시 하게 하는 결정인지 (횟수를 센다). 설계 승인과 최종 결재로 보내기는 앞으로 나아가는 결정이라 세지 않는다.
 * 앞 실행 없이 지금 시작(start_now, 차례 잇기 설계 결정 62)도 아직 한 일이 없어 되돌리는 것이 아니다
 */
export function isReturnAction(gate: GateKind, action: string): boolean {
  if (gate === 'design') return action === 'revise';
  if (gate === 'final') return action === 'rework';
  return action !== 'final' && action !== 'cancel' && action !== 'start_now';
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

/** 결정으로 취소할 때의 사유: 결재를 위임받은 세션이 취소했으면 그렇게 적고 근거를 붙인다 (설계 결정 58) */
export function cancelReason(d: Pick<Decision, 'by' | 'note'>, where: string): string {
  return d.by === 'session' ? `결재를 위임받은 세션이 ${where}${d.note ? ` (근거: ${d.note})` : ''}` : where;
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
