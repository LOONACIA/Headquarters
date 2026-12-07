// 화면 ↔ 주 프로세스 ↔ 백엔드가 주고받는 형식 (JSON으로 직렬화할 수 있는 값만).
import type {
  Attempt,
  BranchNaming,
  DesignGateBranch,
  DesignGateLock,
  DetectedUserName,
  CancelResult,
  Criterion,
  DesignDecision,
  DesignOutput,
  EscalationDecision,
  ProjectDetection,
  EscalationGateInfo,
  FinalGateInfo,
  FinalDecision,
  GateKind,
  HqSkillStatus,
  Project,
  ProjectSuggestionResult,
  Run,
  Stage,
  StoredEvent,
  SubscriptionUsage,
} from '@hq/core';
import type { Notice, WaitingGate } from './attention.js';
import type { LedgerRow } from './ledger.js';
import type { ListedFile } from './diff.js';

export interface RunSummary {
  run: Run;
  /** 지금 기다리는 결재 */
  gate: GateKind | null;
  /** 백엔드가 진행 중 (또는 동시 진행 수가 차서 순서를 기다림) */
  driving: Driving;
  /** 결재는 했지만 아직 반영되지 않음 (차례를 기다리는 동안). 이때 gate는 null */
  decided?: { gate: GateKind; action: string };
}

export type Driving = 'running' | 'queued' | null;

/** 최종 결재 정보 (엔진의 FinalGateInfo 그대로) */
export type FinalGateView = FinalGateInfo;

export type GateView =
  | {
      gate: 'design';
      round: number;
      design: DesignOutput;
      /** 2회차부터: 직전 회차의 완료 기준 */
      previousCriteria?: Criterion[];
      /** 승인하면 만들 브랜치 이름 (이미 만들었으면 그 이름) */
      branch: DesignGateBranch;
      /** 구현 뒤에 설계로 돌아온 회차: 감정의 명세 결함과 길드장 호출의 메모 */
      returned?: { specDefects: { id: string; reason: string }[]; feedback: string };
      /** 단계로 나눈 의뢰가 합격한 단계를 두고 설계로 돌아왔을 때: 승인하면 다시 구현할 첫 단계 (설계 3.3절) */
      lock?: DesignGateLock;
    }
  | { gate: 'final'; info: FinalGateView }
  | { gate: 'escalation'; info: EscalationGateInfo; reason: string | null };

export interface RunDetail extends RunSummary {
  stages: Stage[];
  attempts: Attempt[];
  gateView: GateView | null;
  /** 직접 써 보기 (최종 결재 동안 작업 폴더에서 띄운 개발 서버·앱) */
  tryOut: TryOutState | null;
}

/** 직접 써 보기: 최종 결재를 기다리는 의뢰의 작업 폴더에서 띄운 개발 서버(web)나 데스크톱 앱(app) */
export interface TryOutState {
  runId: string;
  kind: 'web' | 'app';
  status: 'starting' | 'running' | 'stopped' | 'failed';
  /** 개발 서버 주소 (web) */
  url: string | null;
  startedAt: string;
  /** 이때 저절로 끈다 */
  stopsAt: string;
  /** 기다리는 이유, 끈 이유, 실패 이유 */
  note: string | null;
  /** 상태 순번 (클수록 새 것). 화면은 늦게 온 옛 상태로 새 상태를 덮지 않는다 */
  rev: number;
}

export type Decision = { gate: 'design'; decision: DesignDecision } | { gate: 'final'; decision: FinalDecision } | { gate: 'escalation'; decision: EscalationDecision };

export interface ProjectDraft {
  repoPath: string;
  id: string;
  name: string;
  defaultBranch: string;
  /** 이미 등록된 프로젝트 ID */
  existing: string | null;
  /** 저장소 파일만 보고 바로 추정한 설치 명령·검사·개발 서버 (projects.inspect만 채움) */
  detected?: ProjectDetection;
}

export interface AgentStatus {
  agent: string;
  ok: boolean;
  version?: string;
  error?: string;
}

/** Codex Windows 샌드박스 (길드 설정). 어댑터의 WindowsSandboxStatus와 같은 모양 */
export type CodexSandboxSetting = 'auto' | 'mxc' | 'elevated' | 'unelevated';
export type CodexSandboxMode = 'mxc' | 'elevated' | 'unelevated';
export interface CodexSandboxView {
  setting: CodexSandboxSetting;
  windows: boolean;
  /** 쓰는 모드. Windows에서 쓸 수 있는 것이 없으면 null */
  mode: CodexSandboxMode | null;
  /** 점검한 차례와 결과 */
  checks: { mode: CodexSandboxMode; ok: boolean; detail?: string }[];
  /** 비밀 경로를 막는가 */
  denyRead: boolean;
  /** 막는 경로 (이 컴퓨터에 있는 것만) */
  secretPaths: string[];
  advice?: string;
}

/** 산출물 */
export type ArtifactKind = 'spec' | 'acceptance' | 'report' | 'diff';

export interface Methods {
  /** concurrency: 동시에 진행하는 의뢰 수 제한 (null이면 제한 없음) */
  'app.info': { params: Record<string, never>; result: { version: string; home: string; fakeAgents: boolean; concurrency: number | null } };
  'app.setConcurrency': { params: { concurrency: number | null }; result: { concurrency: number | null } };
  /** 길드 기본 브랜치 이름 규칙 (거래처에서 따로 정하지 않으면 이것) */
  'app.branchNaming': { params: Record<string, never>; result: BranchNaming };
  'app.setBranchNaming': { params: { naming: BranchNaming }; result: BranchNaming };
  /** 접두사로 쓸 사용자 이름 찾기 (gh 로그인, 없으면 영어로 된 git user.name). repoPath가 있으면 그 저장소의 git 설정 */
  'app.detectUserName': { params: { repoPath?: string }; result: DetectedUserName | null };
  /** 설계 결재에서 고친 브랜치 이름을 쓸 수 있는지 (problem이 null이면 쓸 수 있음) */
  'runs.checkBranch': { params: { runId: string; branch: string }; result: { problem: string | null } };
  'agents.check': { params: Record<string, never>; result: AgentStatus[] };
  /** 길드원 구독 사용량. refresh면 지금 다시 읽는다 (아니면 오래된 값만) */
  'agents.usage': { params: { refresh?: boolean }; result: SubscriptionUsage[] };
  /** Codex 샌드박스 상태 (가짜 길드원 모드면 null). refresh면 다시 점검한다 */
  'codex.sandbox': { params: { refresh?: boolean }; result: CodexSandboxView | null };
  /** Codex 샌드박스 설정을 바꾸고 다시 점검한다 */
  'codex.setSandbox': { params: { setting: CodexSandboxSetting }; result: CodexSandboxView | null };
  /** Claude Code 스킬 "hq" (다른 세션이 HQ에 의뢰를 넘기는 법): 설치 상태, 설치·업데이트, 제거 */
  'skill.status': { params: Record<string, never>; result: HqSkillStatus };
  'skill.install': { params: Record<string, never>; result: HqSkillStatus };
  'skill.uninstall': { params: Record<string, never>; result: HqSkillStatus };
  'projects.list': { params: Record<string, never>; result: Project[] };
  'projects.inspect': { params: { path: string }; result: ProjectDraft };
  'projects.suggest': { params: { repoPath: string }; result: { ok: true; suggestion: ProjectSuggestionResult } | { ok: false; error: string } };
  'projects.add': { params: { repoPath: string; id: string; config: unknown }; result: Project };
  /** 설정 일부를 고친다 (주지 않은 항목은 그대로). 이미 시작한 의뢰에는 적용되지 않는다 */
  'projects.update': { params: { id: string; config: unknown }; result: Project };
  /** 거래처와 그 의뢰 기록을 앱에서 지운다 (저장소 폴더와 브랜치는 그대로). 끝나지 않은 의뢰가 있으면 거절 */
  'projects.remove': { params: { id: string }; result: { runs: number; worktrees: number; warnings: string[] } };
  'runs.list': { params: { projectId?: string; limit?: number }; result: RunSummary[] };
  'runs.get': { params: { runId: string }; result: RunDetail };
  'runs.events': { params: { runId: string; afterId?: number }; result: StoredEvent[] };
  'runs.create': { params: { projectId: string; goal: string }; result: Run };
  /** 의뢰 여러 건을 순서대로 붙인다. 같은 거래처라서 앞 의뢰가 끝난 뒤에 차례로 시작한다 */
  'runs.createMany': { params: { projectId: string; goals: string[] }; result: Run[] };
  'runs.decide': { params: { runId: string } & Decision; result: { ok: true } };
  /** 결재를 기다리는 의뢰 (모든 거래처, 오래 기다린 것부터) */
  'runs.attention': { params: Record<string, never>; result: WaitingGate[] };
  'runs.cancel': { params: { runId: string }; result: CancelResult };
  'runs.resume': { params: { runId: string }; result: { ok: true } };
  /** diff가 너무 크면 앞부분만 싣고(truncated) 전체 파일 목록(listing)을 함께 준다 */
  'runs.artifact': { params: { runId: string; kind: ArtifactKind; round?: number }; result: { text: string; name: string; truncated?: boolean; listing?: ListedFile[] } | null };
  'runs.screenshot': { params: { runId: string; file: string }; result: { dataUrl: string } | null };
  'runs.tryOut': { params: { runId: string }; result: TryOutState };
  'runs.stopTryOut': { params: { runId: string }; result: { ok: true } };
  /** 장부: 거래처의 의뢰마다 결과·회차·결재 수·시간·비용 (projectId가 없으면 모든 거래처, 오래된 것부터) */
  'projects.ledger': { params: { projectId?: string }; result: LedgerRow[] };
}

export type MethodName = keyof Methods;
export type Params<M extends MethodName> = Methods[M]['params'];
export type Result<M extends MethodName> = Methods[M]['result'];

/** 백엔드 → 주 프로세스 → 화면 알림 */
export type Push =
  | { type: 'event'; event: StoredEvent }
  | { type: 'driver'; runId: string; driving: Driving }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string }
  | { type: 'usage'; usage: SubscriptionUsage[] }
  /** 결재를 기다리는 의뢰 목록이 바뀜 (게시판의 결재 대기, 창 제목, 트레이) */
  | { type: 'attention'; waiting: WaitingGate[] }
  /** Windows 알림으로 띄울 것 (주 프로세스가 창을 보고 있지 않을 때만 띄움) */
  | { type: 'notice'; notice: Notice }
  /** 직접 써 보기 상태가 바뀜 */
  | { type: 'tryout'; state: TryOutState };

/** stdio 한 줄 */
export type WireIn = { id: number; method: MethodName; params: unknown };
export type WireOut = { id: number; result: unknown } | { id: number; error: string } | { push: Push } | { ready: true };
