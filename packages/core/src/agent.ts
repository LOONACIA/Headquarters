// 어댑터 인터페이스 (설계 4.1절). 구현은 @hq/adapters에 있고, 엔진은 이 타입만 안다.
// 화면 번들도 '@hq/core/agents'로 이 파일을 가져온다 (역할 배정 규칙을 화면에 따로 두지 않게): 아무것도 import하지 않는다.

/** 기본 어댑터 ID. 어느 역할에 어느 에이전트를 쓸지는 프로젝트 설정으로 정한다. */
export const AGENT_IDS = ['claude-code', 'codex', 'antigravity'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** CLI 기본 모델을 쓰지 않는 에이전트의 기본 모델. agy는 모델 다양성 때문에 Gemini를 항상 지정한다 (설계 4.2절). */
export const DEFAULT_AGENT_MODELS: Readonly<Partial<Record<AgentId, string>>> = Object.freeze({ antigravity: 'gemini-4-neon-medium' });

/**
 * 작업 사본에 쓸 수 있는 에이전트 (구현을 맡을 수 있음). 어댑터가 쓰기 모드를 지원해야 넣는다.
 * agy는 2026-12-07에 넣었다 (S11: 파일 편집은 작업 폴더 안만, 명령은 터미널 샌드박스 안에서만, 네트워크 없음)
 */
export const WRITE_AGENTS: readonly AgentId[] = Object.freeze(['claude-code', 'codex', 'antigravity'] as const);

/** 프로젝트 설정에서 역할을 정하지 않았을 때 */
export const DEFAULT_AGENT_ROLES: Readonly<{ design: AgentId; implement: AgentId; verify: AgentId }> = Object.freeze({ design: 'claude-code', implement: 'codex', verify: 'antigravity' });

/** 저장할 수 없는 역할 배정이면 그 까닭 (프로젝트 등록·설정 바꾸기가 본다. 화면은 저장 전에 미리 보여 줄 때 쓴다) */
export function rolesProblem(roles: { implement: string }): string | null {
  return (WRITE_AGENTS as readonly string[]).includes(roles.implement) ? null : `${roles.implement}는 작업 사본에 쓰지 못해 구현을 맡지 못합니다`;
}

export type RunRole = 'design' | 'implement' | 'verify';
export const RUN_ROLES: readonly RunRole[] = Object.freeze(['design', 'implement', 'verify'] as const);

/** 실행 하나만 프로젝트 설정과 다르게 맡길 역할. 빠진 역할은 프로젝트 설정대로 */
export type RoleOverride = Partial<Record<RunRole, string>>;

/**
 * 프로젝트의 역할 배정에 실행 하나만 바꿀 역할을 덮는다 (실행을 만들 때 엔진이 부른다).
 * 모르는 역할·에이전트, 구현을 맡지 못하는 에이전트는 던진다 (조용히 프로젝트 설정으로 돌지 않게)
 */
export function withRoleOverride(base: Readonly<Record<RunRole, AgentId>>, override: RoleOverride | undefined): Record<RunRole, AgentId> {
  const out = { ...base };
  for (const [role, agent] of Object.entries(override ?? {})) {
    if (agent === undefined) continue;
    if (!(RUN_ROLES as readonly string[]).includes(role)) throw new Error(`모르는 역할입니다: ${role} (${RUN_ROLES.join(', ')} 중 하나)`);
    if (!(AGENT_IDS as readonly string[]).includes(agent)) throw new Error(`모르는 에이전트입니다: ${agent} (${AGENT_IDS.join(', ')} 중 하나)`);
    out[role as RunRole] = agent as AgentId;
  }
  const bad = rolesProblem(out);
  if (bad) throw new Error(`역할 배정: ${bad}`);
  return out;
}

/** base와 다른 역할만 (실행이 프로젝트 설정과 다르게 맡긴 역할) */
export function roleDiff(roles: Readonly<Record<RunRole, string>>, base: Readonly<Record<RunRole, string>>): RoleOverride {
  return Object.fromEntries(RUN_ROLES.filter((r) => roles[r] !== base[r]).map((r) => [r, roles[r]]));
}

export type AgentRole = 'design' | 'implement' | 'verify' | 'suggest';
export type AgentAccess = 'read-only' | 'workspace-write';

/** 개인 환경 격리 (설계 4.4절). 기본은 둘 다 false = 전부 격리. */
export interface IsolationOptions {
  /** 사용자 전역 스킬 사용 */
  userSkills: boolean;
  /** 사용자 설정·플러그인·MCP 사용 */
  userConfig: boolean;
}
export const FULL_ISOLATION: Readonly<IsolationOptions> = Object.freeze({ userSkills: false, userConfig: false });

/** 길드 본부 화면의 캐릭터 동작 (docs/ui-concept.md 5절). 어댑터가 정규화하면서 분류한다. */
export const AGENT_ACTIVITIES = ['thinking', 'reading', 'editing', 'running', 'testing', 'browsing', 'reporting', 'idle'] as const;
export type AgentActivity = (typeof AGENT_ACTIVITIES)[number];

export interface AgentUsage {
  /** 캐시 읽기를 포함한 전체 입력 토큰 */
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  /** Claude만 알려 준다 (구독이라 실제 청구액은 아님) */
  costUsd?: number;
  /**
   * 이어 간 세션의 누계: 이 호출만이 아니라 같은 세션의 앞 호출 몫까지 들어 있다 (Codex의 exec resume).
   * 엔진이 같은 세션의 앞 호출 기록을 빼서 이 호출의 몫만 남긴다
   */
  sessionTotal?: boolean;
}

export interface PermissionDenial {
  tool: string;
  detail: string;
}

export interface LimitInfo {
  /** 재개 가능 시각 (epoch ms). 모르면 없음 */
  resetAt?: number;
  detail: string;
}

/** 어댑터가 정규화한 실시간 이벤트 */
export type AgentEvent =
  | { type: 'started'; sessionId: string; model?: string }
  | { type: 'activity'; activity: AgentActivity; detail?: string }
  | { type: 'message'; text: string }
  | {
      type: 'tool';
      /** 같은 도구 호출의 시작과 끝을 잇는 ID (있을 때만) */
      id?: string;
      name: string;
      status: 'started' | 'completed' | 'failed';
      activity: AgentActivity;
      detail?: string;
    }
  | { type: 'file_change'; paths: string[] }
  | { type: 'permission_denied'; tool: string; detail: string }
  | { type: 'limit_reached'; resetAt?: number; detail: string }
  | { type: 'usage'; usage: AgentUsage }
  | { type: 'warning'; message: string }
  | { type: 'error'; message: string };

export interface AgentRunRequest {
  role: AgentRole;
  /** worktree 경로 */
  cwd: string;
  prompt: string;
  /** 구조화 출력 JSON Schema */
  outputSchema?: object;
  access: AgentAccess;
  /**
   * 작업 폴더 밖에서 읽게 할 폴더 (감정에게 보이는 검사 산출물·앱 그림(설계 7.3절), 모든 담당에게 보이는 첨부 자료(결정 65)). 있는 폴더만 준다.
   * Claude는 작업 폴더 밖 읽기를 거부해 `--add-dir`로 연다. Codex 샌드박스는 원래 어디든 읽는다(MXC에서 확인). agy는 `read_file(<폴더>)` 허용 규칙으로 연다
   */
  readDirs?: readonly string[];
  /** Codex 스레드 이어 가기, agy 대화 이어 가기, Claude 세션 이어 가기 */
  resumeSessionId?: string;
  /** 지정하지 않으면 CLI 기본 모델 (agy는 필수) */
  model?: string;
  isolation: IsolationOptions;
  /** 원본 JSONL, stderr, 스키마 파일 등을 저장할 폴더 */
  logDir: string;
  /** 로그 파일 이름 앞부분. 기본은 에이전트 ID */
  logName?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * - ok: 성공 (구조화 출력을 요청했으면 출력이 있음. 스키마 검증은 엔진이 한다)
 * - agent_error: 에이전트가 오류로 끝남
 * - no_output: 끝났지만 구조화 출력이 없음
 * - limit: 사용 한도
 * - timeout / cancelled / spawn_error: 앱 쪽 사정
 * - sandbox_mismatch: 실제 적용된 샌드박스가 요청과 다름 (Codex는 rollout, agy는 init이 알린 도구 권한 방식으로 확인)
 */
export type AgentOutcome = 'ok' | 'agent_error' | 'no_output' | 'limit' | 'timeout' | 'cancelled' | 'spawn_error' | 'sandbox_mismatch';

export interface AgentRunFiles {
  stdout: string;
  stderr: string;
  /** 실행 명령과 인자 (프롬프트 제외) */
  command: string;
  schema?: string;
  last?: string;
}

export interface AgentRunMeta {
  agent: string;
  /** 실제로 쓰인 모델 */
  model?: string;
  /** 실제로 적용된 샌드박스 (Codex) */
  sandbox?: string;
  cliVersion?: string;
  isolation: IsolationOptions;
  exitCode: number | null;
  durationMs: number;
  files: AgentRunFiles;
}

export interface AgentRunResult {
  ok: boolean;
  outcome: AgentOutcome;
  sessionId?: string;
  structured?: unknown;
  /** 마지막 응답 텍스트 */
  text?: string;
  usage?: AgentUsage;
  denials: PermissionDenial[];
  limit?: LimitInfo;
  error?: string;
  warnings: string[];
  meta: AgentRunMeta;
}

export interface AgentRunHandle {
  readonly pid: number | undefined;
  /** 정규화 이벤트. 실행이 끝나면 닫힌다 */
  readonly events: AsyncIterable<AgentEvent>;
  readonly result: Promise<AgentRunResult>;
  /** 프로세스 트리를 종료한다 */
  cancel(): Promise<void>;
}

export interface ReadyStatus {
  ok: boolean;
  version?: string;
  /** 실행 파일 경로 */
  path?: string;
  detail?: string;
}

/** 구독 사용량의 창 하나 (예: 5시간, 주간) */
export interface UsageWindow {
  /** 화면에 보일 이름 (예: 5시간, 주간, 주간 (Fable)) */
  label: string;
  /** 쓴 비율 0~100 */
  usedPercent: number;
  /** 다시 채워지는 시각 (ms). 모르면 null */
  resetsAt: number | null;
}

/** 에이전트의 구독 사용량 (토큰을 쓰지 않는 조회로 읽음) */
export interface SubscriptionUsage {
  agent: string;
  ok: boolean;
  /** 중요한 창이 앞에 온다 (5시간, 주간 순) */
  windows: UsageWindow[];
  /** 읽은 시각 (ms) */
  checkedAt: number;
  error?: string;
}

export interface AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  checkReady(): Promise<ReadyStatus>;
  run(req: AgentRunRequest): AgentRunHandle;
  /** 구독 사용량 읽기. 토큰을 쓰지 않아야 한다. 읽을 방법이 없는 에이전트는 없음 */
  readUsage?(): Promise<SubscriptionUsage>;
}
