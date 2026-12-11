// 엔진이 발행하는 화면용 이벤트 (docs/ui-concept.md 8절).
// ②에서는 hq run과 hq log --follow가 출력하고, ③에서는 길드 본부 화면이 그린다.
import type { AgentActivity, AgentRole, RoleOverride } from './agent.js';

export const RUN_STATUSES = [
  'queued',
  'designing',
  'awaiting_design_approval',
  'implementing',
  'checking',
  'verifying',
  'awaiting_final_approval',
  'completing',
  'done',
  'paused_usage_limit',
  'escalated',
  'failed',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export type StageKind = 'prepare' | 'design' | 'setup' | 'baseline' | 'implement' | 'checks' | 'verify' | 'complete';
/** 사람에게 보이는 단계 이름 (CLI와 엔진 메시지용. 화면은 길드 용어를 따로 씀) */
export const STAGE_LABEL: Record<StageKind, string> = {
  prepare: '준비',
  design: '설계',
  setup: '설치',
  baseline: '기준선 검사',
  implement: '구현',
  checks: '검사',
  verify: '검증',
  complete: '완료 처리',
};
export type GateKind = 'design' | 'final' | 'escalation';
export type ArtifactKind = 'spec' | 'build' | 'check_result' | 'e2e_tests' | 'report';

export type HqEvent =
  /**
   * roles: 접수(queued)할 때 프로젝트 설정과 다르게 맡긴 역할만 (없으면 프로젝트 설정대로. 다시 붙일 때 이것만 되살린다).
   * after: 접수할 때 고른 앞 실행 (차례 잇기, 설계 결정 62. 그 실행이 머지된 뒤에 시작)
   */
  | { type: 'run.status'; status: RunStatus; from?: RunStatus; reason?: string; roles?: RoleOverride; after?: string; attachments?: string[] }
  | { type: 'stage.started'; stage: StageKind; round: number; role?: AgentRole; agent?: string }
  | { type: 'stage.ended'; stage: StageKind; round: number; outcome: string; role?: AgentRole; agent?: string; detail?: string }
  | { type: 'agent.activity'; agent: string; activity: AgentActivity; detail?: string }
  | { type: 'agent.message'; agent: string; text: string }
  | {
      type: 'artifact.handoff';
      from: string;
      to: string;
      artifact: ArtifactKind;
      ref?: string;
      /**
       * 보내는·받는 쪽이 에이전트일 때 그 직무. 한 에이전트가 두 직무를 맡아도(설정, 사용 한도로 넘겨받음) 화면이 누구인지 안다.
       * 받는 직무는 산출물로 정해지지 않는다: 감정서는 다시 구현이면 구현, 명세 결함이면 설계가 받는다. 2026-12-08 전 기록에는 없다
       */
      fromRole?: 'design' | 'implement' | 'verify';
      toRole?: 'design' | 'implement' | 'verify';
    }
  | { type: 'gate.waiting'; gate: GateKind; round: number; reason?: string }
  /** by·note: 결재를 위임받은 세션이 한 결정과 그 근거 (설계 결정 56). 사람의 결정과 그 전 기록에는 없다 */
  | { type: 'gate.decided'; gate: GateKind; round: number; action: string; by?: 'session'; note?: string }
  /** 결재 위임을 켬(붙일 때) 또는 거둠(사람이 화면에서) (설계 결정 56). all: 머지·PR·취소까지 맡김 (결정 58) */
  | { type: 'run.delegate'; delegated: boolean; all?: true }
  | {
      type: 'check.result';
      name: string;
      /** 새 실패가 없으면 true (기준선 검사에서는 종료 코드 0) */
      passed: boolean;
      exitCode: number | null;
      durationMs: number;
      /** 기준선 검사 (구현 전 base 상태) */
      baseline?: boolean;
      /** 기준선에 없던 실패 개수 */
      newFailures?: number;
      /** 작업 전부터 실패하던 검사 */
      baselineFailed?: boolean;
    }
  | { type: 'verify.result'; round: number; pass: number; fail: number; blocked: number }
  /** E2E 개발 서버 (시험장 불 켜기·끄기) */
  | { type: 'devserver'; state: 'waiting' | 'starting' | 'ready' | 'failed' | 'stopped'; url: string; detail?: string }
  /** 데스크톱 앱 첫 화면 찍기 (감정 전) */
  | { type: 'app.window'; state: 'starting' | 'captured' | 'failed'; command: string; detail?: string }
  /** E2E 테스트 하나의 실행 결과 (판정은 검증자가 따로 함) */
  | { type: 'e2e.result'; id: string; pass: boolean; durationMs: number; error?: string }
  /** PR 완료 (보상 수령 대신 의뢰인에게 검수 요청) */
  | { type: 'pr.created'; url: string; branch: string }
  /** 만든 PR의 상태가 바뀜 (PR 따라가기: 끝난 실행에서도 온다). at: 머지되거나 닫힌 시각 */
  | { type: 'pr.state'; url: string; state: 'open' | 'merged' | 'closed'; at?: string }
  | { type: 'limit.paused'; agent: string; resetAt?: number }
  | { type: 'limit.resumed'; agent?: string }
  /**
   * 역할 배정이 진행 중에 바뀜 (설계 11절). 그 뒤로 그 역할은 to가 맡는다.
   * cause가 없으면 담당(from)이 사용 한도에 걸려 같은 단계를 다른 에이전트(to)가 이어받은 것이다.
   * chosen: 사용 한도로 쉬는 실행을 사람이 to로 재개함. returned: 단계로 나눈 의뢰의 다음 단계에서 원래 담당(to)에게 돌려줌 (둘 다 설계 결정 64, 그 전 기록에는 없다)
   */
  | { type: 'limit.handover'; role: 'design' | 'implement' | 'verify'; from: string; to: string; resetAt?: number; cause?: 'chosen' | 'returned' }
  | { type: 'integrity.violation'; kind: string; detail: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };

export interface StoredEvent {
  id: number;
  runId: string;
  ts: number;
  event: HqEvent;
}

export const TERMINAL_STATUSES: readonly RunStatus[] = ['done', 'failed', 'cancelled'];
