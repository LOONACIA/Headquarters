// 화면 ↔ 주 프로세스 ↔ 백엔드가 주고받는 형식 (JSON으로 직렬화할 수 있는 값만).
import type {
  AfterBroken,
  AttachmentEntry,
  Attempt,
  BranchNaming,
  DesignGateBranch,
  DesignGateLock,
  DetectedUserName,
  CancelResult,
  Criterion,
  DesignDecision,
  DesignOutput,
  DelegatedCompletion,
  EscalationDecision,
  EscalationGateInfo,
  FinalGateInfo,
  FinalDecision,
  GateKind,
  HqSkillTarget,
  HqSkillTargetStatus,
  LimitHandoverSettings,
  PrState,
  Project,
  ProjectSuggestionResult,
  ResumeChoices,
  RoleOverride,
  Run,
  RunCrew,
  RunStatus,
  Stage,
  StoredEvent,
  SubscriptionUsage,
  TryOutState,
  ProjectDraft,
} from '@hq/core';
import type { Notice, NoticeTemplates, WaitingGate } from './attention.js';
import type { LedgerRow } from './ledger.js';
import type { ListedFile } from './diff.js';
import type { TypicalTimes } from './typical.js';

export interface RunSummary {
  run: Run;
  /** 지금 기다리는 결재 */
  gate: GateKind | null;
  /** 백엔드가 진행 중 (또는 동시 진행 수가 차서 순서를 기다림) */
  driving: Driving;
  /** 결재는 했지만 아직 반영되지 않음 (차례를 기다리는 동안). 이때 gate는 null */
  decided?: { gate: GateKind; action: string };
  /** 앞 실행 (차례 잇기, 설계 결정 62). 접수 상태에서 기다리는 동안과 그 뒤에도 남는다. 앞 실행이 없으면 없음 */
  after?: AfterView;
}

/**
 * 앞 실행과 그 차례. state: 기다림(waiting, on: 앞 실행이 진행 중이면 run, PR 머지를 기다리면 pr), 머지되어 시작할 차례(ready),
 * 머지되지 않고 끝남(broken, why: 까닭). title: 앞 실행 목표의 첫 줄 (기록이 없으면 null)
 */
export interface AfterView {
  runId: string;
  title: string | null;
  state: 'waiting' | 'ready' | 'broken';
  on?: 'run' | 'pr';
  why?: AfterBroken;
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
  /**
   * 결재를 위임한 의뢰가 결재를 기다릴 때: 세션이 맡아 정하는 결재인지 (아니면 앱이 알렸고 사람이 정함), 머지·PR·취소까지 맡겼는지,
   * 최종 결재에서 세션이 고를 수 있는 완료와 그것을 막는 까닭 (전부 맡김의 최종 결재만). 그 밖에는 null
   */
  delegate: { handles: boolean; all: boolean; completion: DelegatedCompletion | null } | null;
  /** 사용 한도로 쉬는 동안: 다른 에이전트로 재개할 때 고를 수 있는 것 (설계 결정 64, runs.resume의 agent). 그 밖에는 null */
  resumeChoices: ResumeChoices | null;
  /** 붙일 때 복사해 둔 참고 자료 (결정 65): 첨부 폴더와 그 바로 아래 항목. 없으면 null */
  attachments: { dir: string; entries: AttachmentEntry[] } | null;
}

/** 직접 써 보기 상태 (엔진의 것 그대로) */
export type { TryOutState };

export type Decision = { gate: 'design'; decision: DesignDecision } | { gate: 'final'; decision: FinalDecision } | { gate: 'escalation'; decision: EscalationDecision };

/** 저장소 폴더를 보고 정한 등록 값과, 아직 등록하지 않은 저장소면 파일만 보고 추정한 설정 (엔진의 것 그대로) */
export type { ProjectDraft };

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
  /** 사용 한도에 걸리면 다른 에이전트에게 넘기기 (설계 11절). ownerAgents: 길드장이 직접 쓰는 에이전트 (사용률 상한까지만 넘겨받음) */
  'app.limitHandover': { params: Record<string, never>; result: LimitHandoverSettings };
  'app.setLimitHandover': { params: { settings: LimitHandoverSettings }; result: LimitHandoverSettings };
  /** 접두사로 쓸 사용자 이름 찾기 (gh 로그인, 없으면 영어로 된 git user.name). repoPath가 있으면 그 저장소의 git 설정 */
  'app.detectUserName': { params: { repoPath?: string }; result: DetectedUserName | null };
  /** 설계 결재에서 고친 브랜치 이름을 쓸 수 있는지 (problem이 null이면 쓸 수 있음) */
  'runs.checkBranch': { params: { runId: string; branch: string }; result: { problem: string | null } };
  'agents.check': { params: Record<string, never>; result: AgentStatus[] };
  /** 에이전트 구독 사용량. refresh면 지금 다시 읽는다 (아니면 오래된 값만) */
  'agents.usage': { params: { refresh?: boolean }; result: SubscriptionUsage[] };
  /** Codex 샌드박스 상태 (가짜 에이전트 모드면 null). refresh면 다시 점검한다 */
  'codex.sandbox': { params: { refresh?: boolean }; result: CodexSandboxView | null };
  /** Codex 샌드박스 설정을 바꾸고 다시 점검한다 */
  'codex.setSandbox': { params: { setting: CodexSandboxSetting }; result: CodexSandboxView | null };
  /** Claude Code 스킬 "hq" (다른 세션이 HQ에 의뢰를 넘기는 법): 설치 상태, 설치·업데이트, 제거 */
  /** 설치하는 곳마다 상태 (Claude Code, Codex·Antigravity). 설치·제거는 한 곳에 하고 모든 곳의 상태를 돌려준다 */
  'skill.status': { params: Record<string, never>; result: HqSkillTargetStatus[] };
  'skill.install': { params: { target: HqSkillTarget }; result: HqSkillTargetStatus[] };
  'skill.uninstall': { params: { target: HqSkillTarget }; result: HqSkillTargetStatus[] };
  'projects.list': { params: Record<string, never>; result: Project[] };
  'projects.inspect': { params: { path: string }; result: ProjectDraft };
  'projects.suggest': { params: { repoPath: string }; result: { ok: true; suggestion: ProjectSuggestionResult } | { ok: false; error: string } };
  'projects.add': { params: { repoPath: string; id: string; config: unknown }; result: Project };
  /** 설정 일부를 고친다 (주지 않은 항목은 그대로). 이미 시작한 의뢰에는 적용되지 않는다 */
  'projects.update': { params: { id: string; config: unknown }; result: Project };
  /** 거래처와 그 의뢰 기록을 앱에서 지운다 (저장소 폴더와 브랜치는 그대로). 끝나지 않은 의뢰가 있으면 거절 */
  'projects.remove': { params: { id: string }; result: { runs: number; worktrees: number; warnings: string[] } };
  /** statuses: 이 상태의 의뢰만 (본부 홀이 진행 중인 의뢰를 모든 거래처에서 읽을 때) */
  'runs.list': { params: { projectId?: string; statuses?: RunStatus[]; limit?: number }; result: RunSummary[] };
  'runs.get': { params: { runId: string }; result: RunDetail };
  'runs.events': { params: { runId: string; afterId?: number }; result: StoredEvent[] };
  /**
   * crew: 길드장이 고른 길드원 (고르지 않은 직무는 의뢰가 홀에 나올 때 화면이 채운다).
   * roles: 이 의뢰만 거래처 설정과 다르게 맡길 역할 (빠진 역할은 거래처 설정대로).
   * after: 앞 실행 (차례 잇기, 설계 결정 62: 그 실행이 머지된 뒤에 시작)
   * attachments: 붙일 참고 자료의 절대 경로 (파일·폴더, 결정 65). 붙일 때 복사해 둔다
   */
  'runs.create': { params: { projectId: string; goal: string; crew?: RunCrew; roles?: RoleOverride; after?: string; attachments?: string[] }; result: Run };
  /** 의뢰를 맡은 길드원을 남긴다 (화면의 꾸밈 값) */
  'runs.setCrew': { params: { runId: string; crew: RunCrew }; result: Run };
  /**
   * 의뢰 여러 건을 순서대로 붙인다. chain이 아니면 모두 한꺼번에 진행기에 넣어 서로 기다리지 않는다 (동시 진행 제한만 따름).
   * after: 첫 의뢰의 앞 실행. chain: 둘째부터 바로 앞 의뢰를 앞 실행으로 (차례 잇기, 설계 결정 62: 하나씩 머지된 뒤에 다음이 시작)
   * attachments: 모든 의뢰에 같은 자료를 붙인다 (의뢰마다 복사)
   */
  'runs.createMany': { params: { projectId: string; goals: string[]; roles?: RoleOverride; after?: string; chain?: boolean; attachments?: string[] }; result: Run[] };
  'runs.decide': { params: { runId: string } & Decision; result: { ok: true } };
  /** 결재를 기다리는 의뢰 (모든 거래처, 오래 기다린 것부터) */
  'runs.attention': { params: Record<string, never>; result: WaitingGate[] };
  'runs.cancel': { params: { runId: string }; result: CancelResult };
  /** 결재 위임을 거둔다 (설계 결정 56). 그 뒤 결재는 사람만 한다. 이미 거뒀으면 그대로 */
  'runs.revokeDelegation': { params: { runId: string }; result: Run };
  /**
   * 멈춘 실행을 다시 진행기에 넣는다. agent: 사용 한도로 쉬는 실행을 그 에이전트로 지금 재개한다
   * (쉬는 역할을 넘기고 재개 시각을 기다리지 않음, 설계 결정 64. 고를 수 있는 것은 runs.get의 resumeChoices)
   */
  'runs.resume': { params: { runId: string; agent?: string }; result: { ok: true } };
  /** 앞 실행을 기다리는 실행을 기다리지 않고 지금의 기본 브랜치에서 시작한다 (앞 실행을 뗌, 차례 잇기 설계 결정 62) */
  'runs.startNow': { params: { runId: string }; result: Run };
  /** diff가 너무 크면 앞부분만 싣고(truncated) 전체 파일 목록(listing)을 함께 준다 */
  'runs.artifact': { params: { runId: string; kind: ArtifactKind; round?: number }; result: { text: string; name: string; truncated?: boolean; listing?: ListedFile[] } | null };
  'runs.screenshot': { params: { runId: string; file: string }; result: { dataUrl: string } | null };
  'runs.tryOut': { params: { runId: string }; result: TryOutState };
  'runs.stopTryOut': { params: { runId: string }; result: { ok: true } };
  /** PR로 끝낸 실행의 PR 상태를 지금 확인한다 (PR 따라가기). error: 확인하지 못한 까닭 */
  'runs.followPr': { params: { runId: string }; result: { state: PrState | null; error: string | null } };
  /** 장부: 거래처의 의뢰마다 결과·회차·결재 수·시간·비용 (projectId가 없으면 모든 거래처, 오래된 것부터) */
  'projects.ledger': { params: { projectId?: string }; result: LedgerRow[] };
  /** 지난 의뢰에서 길드장 차례(설계 결재, 최종 결재)가 오기까지 보통 걸린 시간. 이 거래처의 끝난 의뢰가 3건보다 적으면 모든 거래처로 센다 */
  'projects.typicalTimes': { params: { projectId: string }; result: TypicalTimes };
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
  | { type: 'tryout'; state: TryOutState }
  /**
   * 주기 확인이 이 실행의 PR을 확인함 (확인한 시각, 실패 까닭이 바뀜). 상태가 바뀌면 pr.state 이벤트도 따로 온다.
   * 실패는 기록 이벤트를 내지 않으므로(몇 분마다 쌓임) 상세를 보고 있는 화면이 이것으로 다시 읽는다
   */
  | { type: 'pr'; runId: string }
  /** 밖(hq decide, 결재를 위임받은 세션)에서 이 실행의 결재가 들어옴. 이벤트가 없으므로 화면이 목록과 상세를 다시 읽는다 */
  | { type: 'decided'; runId: string }
  /**
   * 밖(hq app --quit)에서 앱을 끄라고 함. 주 프로세스가 받아 정상 종료한다 (화면에는 보내지 않음).
   * engine: 엔진도 함께 끝난다 (엔진을 떼어 돌릴 때 --engine. 엔진이 화면의 자식이면 늘)
   */
  | { type: 'quit'; engine?: boolean }
  /** 떼어 돈 엔진이 쉬는 틈에 끝나려고 새 단계를 시작하지 않음 (다시 켜기, docs/engine-detach.md 3.8절). 끝나면 화면이 새 엔진을 띄워 붙는다 */
  | { type: 'engine'; state: 'draining' };

/**
 * 엔진 서버(server.ts)가 서비스에 넘기지 않고 직접 받는 메서드. 엔진을 화면과 떼어 돌릴 때 뜻이 있다 (docs/engine-detach.md).
 * 화면의 주 프로세스만 부른다 (화면 코드는 부르지 않음)
 */
export interface EngineMethods {
  /** 화면이 끝날 때: 자식 엔진(stdio)은 함께 끝나고(진행 중인 의뢰는 중단), 떼어 돈 엔진은 이 연결만 뗀다 */
  'app.shutdown': { params: Record<string, never>; result: { ok: true } };
  /** 엔진까지 끈다 (진행 중인 의뢰는 중단, 다음 엔진이 이어 감) */
  'engine.stop': { params: Record<string, never>; result: { ok: true } };
  /** 쉬는 틈에 다시 켜기 (3.8절): 새 단계를 시작하지 않고 도는 단계가 모두 끝나면 끝난다. 화면이 새 엔진을 띄워 붙는다 */
  'engine.restartWhenIdle': { params: Record<string, never>; result: { ok: true } };
  /**
   * 화면이 없을 때 엔진이 보낼 Windows 알림 (3.5절): 화면의 앱 ID, 누르면 열 주소(화면이 등록한 프로토콜. 없으면 알림 대신 엔진 기록에만), 글 틀.
   * 화면이 붙을 때마다 맡긴다
   */
  'ui.notices': { params: { appId: string; launch: string | null; templates: NoticeTemplates }; result: { ok: true } };
  /**
   * 엔진의 트레이 (설계 결정 60): 엔진이 띄울 트레이 도우미(Electron 실행 파일과 도우미 스크립트)와 도우미가 열 앱 폴더.
   * 엔진은 이것으로 트레이를 자식으로 띄우고(이미 붙은 트레이가 있으면 그대로), 다음 엔진에도 넘긴다. 화면이 붙을 때마다 맡긴다
   */
  'ui.tray': { params: TrayHandover; result: { ok: true } };
  /** 트레이의 끄기: 붙은 화면에 끄라고 알리고(quit) 엔진도 끝난다 (진행 중인 의뢰는 중단, 다음 엔진이 이어 감) */
  'engine.quitAll': { params: Record<string, never>; result: { ok: true } };
}

/** 엔진이 트레이 도우미를 띄울 때 쓸 것 (ui.tray) */
export interface TrayHandover {
  /** 도우미를 띄울 실행 파일 (Electron) */
  exe: string;
  /** 도우미 스크립트 (데스크톱의 dist/tray/tray.js) */
  script: string;
  /** 트레이의 열기가 띄울 앱 폴더 (데스크톱 패키지) */
  app: string;
}

export type EngineMethodName = keyof EngineMethods;

/** stdio 한 줄 */
export type WireIn = { id: number; method: MethodName | EngineMethodName; params: unknown };
export type WireOut = { id: number; result: unknown } | { id: number; error: string } | { push: Push } | { ready: true };
