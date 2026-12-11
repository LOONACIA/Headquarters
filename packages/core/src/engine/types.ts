// 엔진의 결재 결정, 결재 화면 정보, 진행 결과 타입과 엔진 모듈끼리 주고받는 타입.
import type { AgentAdapter, AgentRunResult } from '../agent.js';
import type { GateKind, RunStatus } from '../events.js';
import type { BranchNaming } from '../branch-name.js';
import type { DesktopE2eDriver } from '../e2e/desktop.js';
import type { E2eDriver } from '../e2e/driver.js';
import type { AppWindowDriver } from '../e2e/window.js';
import type { AppPaths } from '../paths.js';
import type { Criterion, StepPlan, VerifyOutput, VerifyResult } from '../schemas.js';
import type { EscalationInfo, Store } from '../store.js';
import type { VerifyReport } from '../stage-output.js';
import type { PrDriver } from './pr.js';

// ---------- 게이트 결정 ----------
export type DesignDecision =
  /** branch: 길드장이 고친 브랜치 전체 이름, slug: 이름 부분만 (터미널 결재) */
  | { action: 'approve'; slug?: string; branch?: string }
  | { action: 'revise'; answers: Record<string, string>; feedback: string }
  | { action: 'cancel' };
/** 설계 결재에 보여 줄 브랜치 이름 */
export interface DesignGateBranch {
  /** 승인하면 만들 이름 (규칙대로, 겹치지 않게) */
  name: string;
  /** 이미 만든 브랜치 (설계 복귀): 바꿀 수 없음 */
  fixed: boolean;
  /** 이 의뢰의 브랜치 이름 규칙 */
  naming: BranchNaming;
}
/** 최종 게이트 정보 */
export interface FinalGateInfo {
  branch: string;
  base: string;
  head: string;
  /** 머지할 기본 브랜치 */
  defaultBranch: string;
  /** 이 실행이 시작한 뒤 기본 브랜치에 새로 들어온 커밋 수. 0이 아니면 이 변경은 그 커밋들과 함께 검사되지 않았다 */
  behind: number;
  /** behind > 0일 때 지금 머지하면 충돌하는 파일 (없으면 빈 배열, 확인하지 못하면 null) */
  conflicts: string[] | null;
  commits: number;
  stat: string;
  /** 마지막 감정서. 아직 감정하지 않았으면 null */
  report: VerifyReport | null;
  risky: string[];
  completion: 'merge' | 'pr';
  remote: string | null;
  /** 머지하려고 기본 브랜치를 합쳤고, 충돌이나 검사 실패를 구현 담당이 고친 뒤 감정까지 다시 거침 */
  synced: { behind: number; commits: string[]; conflicts: string[] } | null;
  /** 마지막 구현 회차에서 구현 담당이 남긴 걱정거리와, 스스로 다 못 했다고 적은 기준 (없으면 null) */
  implNotes: { round: number; concerns: string[]; unfinished: { id: string; status: 'partial' | 'not_done'; note: string }[] } | null;
  /** 단계로 나눈 의뢰만: 단계마다 마지막 감정서 (설계 3.3절). report는 그 단계의 마지막 감정 회차, 아직 감정하지 않았으면 null */
  steps?: StepGateInfo[];
}

export interface StepGateInfo {
  step: number;
  name: string;
  goal: string;
  /** 합격한 단계 */
  passed: boolean;
  round: number | null;
  report: VerifyReport | null;
}

/** 설계 결재: 단계로 나눈 의뢰에서 합격한 단계가 있을 때(설계 복귀) 승인하면 어디부터 다시 하는지 */
export interface DesignGateLock {
  /** 합격해 잠긴 단계 수 (1..passed) */
  passed: number;
  /** 승인하면 다시 구현할 첫 단계. passed보다 작거나 같으면 합격한 단계의 기준이 바뀐 것이다 */
  restart: number;
}

/** merge: 기본 브랜치에 로컬 머지, pr: 브랜치를 push하고 PR (설계 9절) */
/** rework: 길드장이 결과를 보고 고칠 점을 적어 구현 담당에게 다시 맡김 (시험·감정을 다시 거쳐 최종 결재로 돌아옴) */
export type FinalDecision = { action: 'merge' } | { action: 'pr' } | { action: 'cancel' } | { action: 'rework'; feedback: string };

/** requestCancel 결과 */
export type CancelResult =
  /** 진행 중인 프로세스가 없어 바로 취소함 */
  | { state: 'cancelled' }
  /** 진행 중인 프로세스에 요청을 남김. 그 프로세스가 1초 안에 에이전트를 멈추고 취소한다 */
  | { state: 'requested'; ownerPid: number | null }
  /** 이미 끝난 실행 */
  | { state: 'finished'; status: RunStatus };

/** waitForResume 결과 */
export type ResumeWait = 'ready' | 'changed' | 'manual' | 'aborted';

/** 사용 한도로 쉬는 실행을 사람이 다른 에이전트로 재개할 때 고를 수 있는 것 (설계 결정 64) */
export interface ResumeChoices {
  /** 쉬는 단계의 역할 */
  role: 'design' | 'implement' | 'verify';
  /** 지금 담당 (한도에 걸려 쉬는 에이전트) */
  from: string;
  choices: {
    agent: string;
    /** 이 의뢰에서 한도에 걸려 아직 막혀 있다고 아는 에이전트: 풀리는 시각 (ms, 모르면 null). 사람은 그래도 고를 수 있다 */
    limitedUntil?: number | null;
    /** 사람이 직접 쓰는 에이전트 (한도 넘기기 설정). 엔진이 넘길 때는 사용률을 보지만 사람이 고르면 보지 않는다 */
    owner?: true;
  }[];
}
export interface EscalationGateInfo {
  kind: EscalationInfo['kind'];
  from: RunStatus | null;
  options: EscalationAction[];
  /** 이번 구현 회차에서 실패한 검사 */
  checks: { name: string; exitCode: number | null; newFailures: string[]; logFile: string }[];
  /** 마지막 검증 보고서 */
  report?: { results: VerifyResult[]; round: number };
  implRetries: number;
  maxImplRetries: number;
  designReturns: number;
  maxDesignReturns: number;
}

/** 구현 커밋을 커밋 훅이 막았을 때 구현 단계 출력에 남기는 것. 검사 단계가 검사 실패로 바꿔 구현 담당에게 돌린다 */
export interface CommitHookFailure {
  hooks: string[];
  exitCode: number | null;
  timedOut: boolean;
  /** 훅 출력 끝부분 (전체는 logFile) */
  output: string;
  durationMs: number;
  logFile: string;
}

/** 사람에게 넘긴 실행에서 고를 수 있는 행동 (설계 3.2절 끝) */
export const ESCALATION_ACTIONS = ['retry_implement', 'restart_step', 'reverify', 'redesign', 'final', 'retry_stage', 'start_now', 'cancel'] as const;
export type EscalationAction = (typeof ESCALATION_ACTIONS)[number];
export type EscalationDecision =
  | { action: 'retry_implement' }
  /**
   * 지금 단계(나누지 않은 의뢰는 구현 전체)를 처음부터: 앱이 브랜치를 그 단계의 구현 시작점으로 되감고 새 세션에 맡긴다.
   * 메모는 앞선 시도가 막힌 곳과 함께 구현 담당에게 간다 (2026-12-07 길드장 결정)
   */
  | { action: 'restart_step'; feedback?: string }
  | { action: 'reverify' }
  /** 메모는 설계자에게 수정 요청으로 간다 (구현 재시도에는 메모를 두지 않음) */
  | { action: 'redesign'; feedback?: string }
  | { action: 'final' }
  | { action: 'retry_stage' }
  /** 앞 실행이 머지되지 않고 끝났을 때: 앞 실행을 떼고 지금의 기본 브랜치에서 시작한다 (차례 잇기, 설계 결정 62) */
  | { action: 'start_now' }
  | { action: 'cancel' };
export type GateDecision = DesignDecision | FinalDecision | EscalationDecision;

export interface AdvanceResult {
  runId: string;
  status: RunStatus;
  /** 사람의 입력을 기다리는 게이트 */
  gate?: GateKind;
  /** 중단 신호로 멈춤 (상태는 그대로, resume으로 이어 감) */
  interrupted?: boolean;
  /** 앞 실행을 기다린다 (차례 잇기, 설계 결정 62): 접수 상태 그대로, 앞 실행이 머지되면 다시 부른다. 값은 앞 실행 ID */
  after?: string;
  reason?: string;
}

export interface EngineDeps {
  store: Store;
  adapters: Readonly<Record<string, AgentAdapter>>;
  paths: AppPaths;
  now?: () => number;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  /** 남은 에이전트 프로세스의 실행 파일 이름과 시작 시각 (recover에서 PID 재사용 오판을 막는다) */
  processInfo?: (pid: number) => { name: string; created: number } | undefined;
  /** E2E 러너 (기본: 자식 프로세스 + 설치된 Chrome) */
  e2e?: E2eDriver;
  /** 데스크톱 앱 E2E (기본: 숨은 데스크톱 + UI Automation) */
  desktopE2e?: DesktopE2eDriver;
  /** PR 만들기 (기본: 설치된 gh) */
  pr?: PrDriver;
  /** 데스크톱 앱 첫 화면 찍기 (기본: Windows PrintWindow) */
  appWindow?: AppWindowDriver;
  /** 직접 써 보기 시간 (테스트용): 저절로 끄는 시간, 띄운 앱이 닫혔는지 보는 간격, 다른 프로세스의 결재를 보는 간격. hidden은 앱을 보이지 않는 데스크톱에서 (숨긴 앱 점검) */
  tryOut?: { maxMs?: number; pollMs?: number; watchMs?: number; hidden?: boolean };
}

/** 감정서의 e2e 절. 웹 앱은 url·devServerReadyMs, 데스크톱 앱은 app (설계 7.2절) */
export interface E2eReport {
  url?: string;
  devServerReadyMs?: number;
  /** 데스크톱 앱: 테스트마다 숨은 데스크톱에 띄운 명령 */
  app?: string;
  /** 데스크톱 앱이 WPF: 숨은 데스크톱에서 그림이 비어 감정사는 테스트 뒤 UIA 트리 글로 판정했다 */
  wpf?: boolean;
  /** 데스크톱 앱: 테스트를 쓰려고 다시 띄운 앱이 끝나 테스트를 돌리지 못했다 (그 오류). 감정사는 테스트 없이 판정했다 */
  appDown?: string;
  /** consoleErrors는 개수, consoleErrorTexts는 앞의 3개 글 (예전 감정서에는 없음) */
  tests: { id: string; pass: boolean; error: string | null; durationMs: number; screenshot: string | null; consoleErrors: number; consoleErrorTexts?: string[] }[];
  missing: string[];
  ignored: string[];
  /** 테스트를 쓸 때 검증자가 남긴 메모 */
  notes: string;
  /** 단계로 나눈 의뢰: 앞 단계에서 합격한 E2E를 앱이 다시 돌린 결과 (설계 3.3절) */
  prior?: { id: string; pass: boolean; error: string | null; screenshot: string | null }[];
}

/** 감정서의 window 절: 데스크톱 앱 첫 화면 (경로는 run 폴더 기준) */
export type AppWindowReport = { command: string; log: string } & ({ screenshot: string; title: string; width: number; height: number; readyMs: number; blank: boolean; contentBlank?: boolean; hiddenWpf?: boolean } | { error: string; environment?: boolean });

/** criteria: 판정한 기준 (앞 단계 E2E가 다시 실패하면 그 기준이 더해짐). 없으면 감정에 넘긴 기준 그대로 */
export type VerifyRun = { stop: AdvanceResult | undefined } | { data: VerifyOutput; model: string | null; verifierModifiedFiles: boolean; e2e?: E2eReport; criteria?: readonly Criterion[] };

export type AgentOutcome<T> =
  | { kind: 'ok'; data: T; result: AgentRunResult }
  | { kind: 'interrupted' }
  | { kind: 'limit'; resetAt?: number; detail: string; agent: string; role: EngineRole }
  | { kind: 'failed'; message: string };

/** 엔진이 에이전트를 부르는 역할 */
export type EngineRole = 'design' | 'implement' | 'verify';

/** 승인된 의뢰서 (단계는 나눈 의뢰에만 있다, 설계 3.3절). 앱 데이터(runs.approved_spec_json)에 둔다 */
export interface ApprovedSpec {
  specMarkdown: string;
  criteria: Criterion[];
  designRound: number;
  /** 나누지 않았으면 빈 배열 */
  steps: StepPlan[];
  splitReason: string;
}
