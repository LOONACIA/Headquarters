// SQLite 저장소 (설계 5.2절). DB 접근은 이 파일 안에만 둔다.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { AgentUsage } from './agent.js';
import type { CheckOutcome, CheckVerdict } from './checks.js';
import type { ApprovedSpec } from './engine/types.js';
import type { GateKind, HqEvent, RunStatus, StageKind, StoredEvent } from './events.js';
import { parseProjectConfig, type ProjectConfig, type VerifyResult } from './schemas.js';
import type { StageOutputs } from './stage-output.js';

const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    repo_path TEXT NOT NULL UNIQUE,
    default_branch TEXT NOT NULL,
    config_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    goal TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'pipeline',
    status TEXT NOT NULL,
    status_reason TEXT,
    paused_from TEXT,
    paused_until INTEGER,
    slug TEXT,
    branch TEXT,
    run_dir TEXT,
    worktree_path TEXT,
    base_commit TEXT,
    last_app_commit TEXT,
    design_round INTEGER NOT NULL DEFAULT 0,
    design_returns INTEGER NOT NULL DEFAULT 0,
    impl_attempt INTEGER NOT NULL DEFAULT 0,
    impl_retries INTEGER NOT NULL DEFAULT 0,
    verify_round INTEGER NOT NULL DEFAULT 0,
    impl_session_id TEXT,
    setup_done INTEGER NOT NULL DEFAULT 0,
    setup_excludes_json TEXT NOT NULL DEFAULT '[]',
    config_json TEXT NOT NULL,
    owner_pid INTEGER,
    heartbeat_at INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX runs_project ON runs(project_id, created_at);
  CREATE TABLE stages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id),
    kind TEXT NOT NULL,
    round INTEGER NOT NULL,
    status TEXT NOT NULL,
    outcome TEXT,
    detail TEXT,
    output_json TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX stages_run ON stages(run_id, id);
  CREATE TABLE attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stage_id INTEGER NOT NULL REFERENCES stages(id),
    run_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    role TEXT NOT NULL,
    pid INTEGER,
    session_id TEXT,
    resumed_session INTEGER NOT NULL DEFAULT 0,
    model TEXT,
    sandbox TEXT,
    cli_version TEXT,
    isolation_json TEXT NOT NULL,
    outcome TEXT,
    error TEXT,
    input_tokens INTEGER,
    cached_input_tokens INTEGER,
    output_tokens INTEGER,
    cost_usd REAL,
    duration_ms INTEGER,
    log_dir TEXT NOT NULL,
    prompt_file TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE INDEX attempts_run ON attempts(run_id, id);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    data_json TEXT NOT NULL
  );
  CREATE INDEX events_run ON events(run_id, id);
  CREATE TABLE decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    gate TEXT NOT NULL,
    round INTEGER NOT NULL,
    decision_json TEXT NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX decisions_run ON decisions(run_id, gate, round);
  `,
  // M3: 라우팅 입력, 사람에게 넘긴 이유, blocked 재검증 표시, 기준선 캐시
  `
  ALTER TABLE runs ADD COLUMN escalation_json TEXT;
  ALTER TABLE runs ADD COLUMN stage_input_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE runs ADD COLUMN reverified_attempt INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN stage_floor INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE check_baselines (
    project_id TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    config_hash TEXT NOT NULL,
    run_id TEXT NOT NULL,
    results_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, base_commit, config_hash)
  );
  `,
  // M5: 다른 프로세스의 취소 요청, PR 완료 주소
  `
  ALTER TABLE runs ADD COLUMN cancel_requested_at TEXT;
  ALTER TABLE runs ADD COLUMN pr_url TEXT;
  `,
  // M6: 비교 실험의 단독 실행 (채점 기준을 가져온 파이프라인 실행, 단독 실행 에이전트). 기능은 걷어냈고(설계 결정 49) 열만 남는다
  `
  ALTER TABLE runs ADD COLUMN spec_from TEXT;
  ALTER TABLE runs ADD COLUMN solo_agent TEXT;
  `,
  // ③: 앱 설정 (예: 동시 진행 제한)
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // 단계로 나눈 의뢰 (설계 3.3절): 지금 단계, 단계 수, 단계마다 시작 커밋과 합격 회차
  `
  ALTER TABLE runs ADD COLUMN step INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE runs ADD COLUMN step_count INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE runs ADD COLUMN steps_json TEXT NOT NULL DEFAULT '[]';
  `,
  // 사용 한도로 다른 에이전트에게 넘기기 (설계 11절): 이 의뢰에서 한도에 걸린 에이전트와 풀리는 시각
  `
  ALTER TABLE runs ADD COLUMN limited_agents_json TEXT NOT NULL DEFAULT '{}';
  `,
  // PR 따라가기 (설계 9절): 만든 PR이 열려 있는지, 머지됐는지, 닫혔는지와 마지막으로 확인한 시각, 그때 확인하지 못한 까닭
  `
  ALTER TABLE runs ADD COLUMN pr_state TEXT;
  ALTER TABLE runs ADD COLUMN pr_state_at TEXT;
  ALTER TABLE runs ADD COLUMN pr_checked_at TEXT;
  ALTER TABLE runs ADD COLUMN pr_check_error TEXT;
  `,
  // 의뢰를 맡은 길드원 (화면이 쓰는 꾸밈 값, 엔진은 읽지 않는다): 직무마다 길드원 키
  `
  ALTER TABLE runs ADD COLUMN crew_json TEXT NOT NULL DEFAULT '{}';
  `,
  // 승인한 의뢰서 (2026-12-08 길드장 결정): 대상 저장소의 기록 폴더(.headquarters/runs/…)에 커밋하지 않고 여기에 둔다
  `
  ALTER TABLE runs ADD COLUMN approved_spec_json TEXT;
  `,
  // 결재 위임 (설계 결정 56): 의뢰를 붙인 세션이 결재를 대신할 수 있는지, 결재마다 누가 했고 왜 했는지,
  // 어느 결재 대기에 답한 결정인지 (gate_key: 같은 회차로 결재가 다시 열려도 지난 결정과 가린다)
  `
  ALTER TABLE runs ADD COLUMN delegated INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE decisions ADD COLUMN decided_by TEXT;
  ALTER TABLE decisions ADD COLUMN note TEXT;
  ALTER TABLE decisions ADD COLUMN gate_key TEXT;
  `,
  // 결재 전부 맡김 (설계 결정 58): 위임한 실행에서 세션이 머지·PR·취소까지 할 수 있는지 (머지·PR은 엔진이 조건을 확인한다)
  `
  ALTER TABLE runs ADD COLUMN delegated_all INTEGER NOT NULL DEFAULT 0;
  `,
  // 차례 잇기 (설계 결정 62): 이 실행이 기다리는 앞 실행 (머지된 뒤에 그 위에서 시작한다)
  `
  ALTER TABLE runs ADD COLUMN after_run_id TEXT;
  `,
];

/** 만든 PR의 상태 (GitHub의 OPEN·MERGED·CLOSED) */
export type PrState = 'open' | 'merged' | 'closed';

export interface Project {
  id: string;
  name: string;
  repoPath: string;
  defaultBranch: string;
  config: ProjectConfig;
  createdAt: string;
  updatedAt: string;
}

/** 사람에게 넘긴 이유. 고를 수 있는 행동을 정할 때 쓴다 */
export interface EscalationInfo {
  /** 넘기기 직전 상태 */
  from: RunStatus;
  /**
   * stage_error: 같은 단계 오류 반복, checks/verify: 라우팅, merge: 머지·PR 실패나 기본 브랜치 합치기 실패(합치기 한도, 남은 충돌 표시 등),
   * after: 기다리던 앞 실행이 머지되지 않고 끝남 (취소·실패·PR 닫힘, 차례 잇기 설계 결정 62)
   */
  kind: 'stage_error' | 'checks' | 'verify' | 'merge' | 'after';
}

/** 구현 재시도 때 구현 담당에게 넘기는 것 (실패한 검사 출력이나 fail/implementation 항목만, 설계 6절) */
export type ImplementInput =
  | { kind: 'checks'; checks: CheckVerdict[] }
  | { kind: 'verify'; failures: VerifyResult[] }
  /** 설계 복귀 뒤 새 스레드로, 남아 있는 코드를 새 명세에 맞춤 */
  | { kind: 'respec' }
  /** 머지하려고 기본 브랜치를 합치다 충돌했거나, 합친 코드가 검사에 실패함. 구현 재시도 수에는 넣지 않는다 */
  | { kind: 'sync'; target: string; commits: string[]; conflicts: string[]; checks: CheckVerdict[] }
  /** 사람이 최종 게이트에서 결과를 보고 고쳐 달라고 함. unpassed: 검사나 검증을 통과하지 못한 채 최종 게이트로 보낸 구현이었음 */
  | { kind: 'feedback'; feedback: string; unpassed?: boolean }
  /** 길드장이 단계를 처음부터 다시 시킴: 앱이 그 단계의 구현을 되돌렸고, 새 세션에 앞선 시도가 막힌 곳과 메모를 준다 */
  | { kind: 'restart'; feedback: string; checks: CheckVerdict[]; failures: VerifyResult[] };

/** 단계로 나눈 의뢰에서 단계 하나의 진행 (설계 3.3절). 나누지 않은 의뢰도 한 칸을 쓴다 */
export interface StepProgress {
  /** 이 단계를 시작한 커밋 (앞 단계가 합격한 커밋). 감정은 여기부터의 변경만 본다 */
  base: string;
  /** 합격한 감정 회차 (아직이면 null) */
  passedRound: number | null;
  /**
   * 이 단계의 구현을 시작한 커밋 (단계 1은 설계를 승인할 때의 HEAD, 그 뒤 단계는 base와 같음. 예전 의뢰의 단계 1은 의뢰서 커밋).
   * 단계가 끝나면 여기부터를 구현 커밋 하나로 정리하고, 처음부터 다시 하면 여기로 되감는다 (2026-12-07 길드장 결정).
   * 이 칸이 생기기 전에 시작한 의뢰는 없을 수 있다
   */
  start?: string;
  /** 정리한 이 단계의 구현 커밋 (머지 본문의 "바뀐 것") */
  commit?: string;
}

/** 다음 단계에 넘길 입력. 단계가 성공하면 지운다 */
export interface StageInput {
  implement?: ImplementInput;
  design?: { specDefects: VerifyResult[]; feedback: string };
  verify?: { blocked: { id: string; reason: string }[] };
  /** 최종 결재에서 고른 완료 방식 (없으면 프로젝트 설정) */
  complete?: { via: 'merge' | 'pr' };
  /**
   * 머지하려고 기본 브랜치를 작업 사본에 합친 것 (최종 결재에 보여 줌).
   * direct: 충돌 없이 합쳐 검사만 다시 하고 통과하면 바로 머지한다. false면 구현 담당이 손댔으므로 감정을 거쳐 최종 결재로
   */
  sync?: { target: string; behind: number; commits: string[]; conflicts: string[]; direct: boolean };
  /** 사람이 검사나 검증을 통과하지 못한 채 최종 게이트로 보냄 (고쳐 달라는 요청에 알림). 검증에 합격하거나 다시 구현하면 지운다 */
  finalUnpassed?: true;
}

/** 이 의뢰에서 사용 한도에 걸린 에이전트 하나 (설계 11절) */
export interface LimitMark {
  /** 풀리는 시각 (ms). 모르면 null */
  until: number | null;
  /** 걸린 시각 (ms). 2026-12-09 전 기록에서 읽은 것은 0 */
  at: number;
}

/**
 * 저장된 막힘 기록을 읽는다. 2026-12-09 전 기록은 풀리는 시각(ms)이나 null만 적었다: 걸린 시각을 0으로 읽어
 * 시각을 모르는 것은 이미 풀린 것으로 본다 (다시 걸리면 그때 다시 넘긴다)
 */
export function parseLimitMarks(v: unknown): Record<string, LimitMark> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
  const out: Record<string, LimitMark> = {};
  for (const [agent, m] of Object.entries(v as Record<string, unknown>)) {
    if (m === null) out[agent] = { until: null, at: 0 };
    else if (typeof m === 'number') out[agent] = { until: m, at: 0 };
    else if (typeof m === 'object') {
      const { until, at } = m as Record<string, unknown>;
      if (until !== null && typeof until !== 'number') continue;
      out[agent] = { until, at: typeof at === 'number' ? at : 0 };
    }
  }
  return out;
}

export interface Run {
  id: string;
  projectId: string;
  goal: string;
  /** solo: 걷어낸 비교 실험의 단독 실행 (설계 결정 49). 예전 기록을 읽을 때만 나온다 */
  kind: 'pipeline' | 'solo';
  status: RunStatus;
  statusReason: string | null;
  pausedFrom: RunStatus | null;
  pausedUntil: number | null;
  slug: string | null;
  branch: string | null;
  /** 예전 의뢰만: 대상 저장소에 커밋한 기록 폴더 (예: .headquarters/runs/20261205-item-count). 2026-12-08부터는 만들지 않는다 */
  runDir: string | null;
  /** 설계 결재에서 승인한 의뢰서와 완료 기준. 승인 전과 예전 의뢰(runDir의 커밋에 있음)는 null */
  approvedSpec: ApprovedSpec | null;
  worktreePath: string | null;
  baseCommit: string | null;
  lastAppCommit: string | null;
  designRound: number;
  designReturns: number;
  implAttempt: number;
  implRetries: number;
  verifyRound: number;
  implSessionId: string | null;
  setupDone: boolean;
  /** 설치 명령이 만든, 커밋하지 않을 경로 (예: node_modules) */
  setupExcludes: string[];
  /**
   * 실행을 시작할 때의 프로젝트 설정 사본.
   * 역할 배정(roles)만 진행 중에 바뀐다: 담당이 사용 한도에 걸려 엔진이 넘기거나 쉬는 의뢰를 사람이 다른 에이전트로 재개하면 그 역할을 받은 에이전트가 맡고, 단계로 나눈 의뢰는 다음 단계에서 한도가 풀린 원래 담당에게 돌려줄 수 있다 (설계 11절, 결정 64)
   */
  config: ProjectConfig;
  /**
   * 이 의뢰에서 사용 한도에 걸린 에이전트. 넘겨받을 에이전트를 고를 때 빼고, 단계 경계에서 원래 담당에게 돌려줄 때 본다.
   * 풀리는 시각을 모르는 것은 걸린 뒤 한동안(UNKNOWN_LIMIT_MS) 막힌 것으로 보고, 쉬었다 재개하면 지운다
   */
  limitedAgents: Record<string, LimitMark>;
  /** 이 의뢰를 맡은 길드원 (길드장이 고르거나 화면이 쉬는 길드원으로 채움). 엔진은 읽지 않는다 */
  crew: RunCrew;
  /**
   * 결재 위임 (설계 결정 56): 의뢰를 붙인 세션이 사람 대신 결재할 수 있다 (머지·PR·취소는 빼고, engine/delegate.ts).
   * 붙일 때만 켜고, 사람이 화면에서 거두면 꺼진다
   */
  delegated: boolean;
  /** 결재 전부 맡김 (설계 결정 58): 위임한 세션이 머지·PR·취소까지 한다 (delegated일 때만). 거두면 함께 꺼진다 */
  delegatedAll: boolean;
  /**
   * 차례 잇기 (설계 결정 62): 이 실행이 기다리는 앞 실행 (같은 프로젝트). 앞 실행이 머지된 뒤에 준비를 시작한다.
   * 사람이 기다리지 않고 시작하게 하거나, 앞 실행이 머지되지 않고 끝나 앞 실행 없이 시작하게 하면 지운다
   */
  afterRunId: string | null;
  escalation: EscalationInfo | null;
  stageInput: StageInput;
  /** blocked 재검증을 한 구현 회차 (이번 구현에 대해 한 번만) */
  reverifiedAttempt: number;
  /** 단계 오류 자동 재시도를 셀 때 이 ID 이후의 단계만 센다 (사람이 다시 시키면 올라감) */
  stageFloor: number;
  /** 다른 프로세스(hq cancel)가 취소를 요청한 시각. 진행 중인 프로세스가 1초마다 확인하고 멈춘다 */
  cancelRequestedAt: string | null;
  /** 완료 방식이 PR일 때 만든 PR 주소 */
  prUrl: string | null;
  /** 만든 PR의 상태. 아직 확인하지 않았으면 null (PR 따라가기, 설계 9절) */
  prState: PrState | null;
  /** 머지되거나 닫힌 시각 (GitHub가 알려 준 것). 열려 있으면 null */
  prStateAt: string | null;
  /** PR 상태를 마지막으로 확인한 시각 (확인하지 못한 시도 포함: 다음 확인까지의 간격을 여기서 센다) */
  prCheckedAt: string | null;
  /** 마지막 확인이 실패했으면 그 까닭 (gh 오류). 확인하면 지운다 */
  prCheckError: string | null;
  /** 지금 단계 (설계 3.3절, 1부터). 나누지 않은 의뢰는 늘 1 */
  step: number;
  /** 승인된 의뢰서의 단계 수 (나누지 않았으면 1) */
  stepCount: number;
  /** 단계마다 시작 커밋과 합격 회차 (순서대로, 지금 단계까지) */
  steps: StepProgress[];
  ownerPid: number | null;
  heartbeatAt: number | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/**
 * 의뢰를 맡은 길드원: 직무마다 길드원 키 (design: 엘린, design#1: 세나 …, 그림과 이름은 화면이 안다).
 * 길드원은 꾸밈이라 일하는 에이전트와 상관없다. 고르지 않은 직무는 비어 있다
 */
export type RunCrew = Partial<Record<CrewDuty, string>>;
type CrewDuty = 'design' | 'implement' | 'verify';
const CREW_DUTIES: readonly CrewDuty[] = ['design', 'implement', 'verify'];

/** 저장할 수 있는 길드원 구성만 남긴다: 직무 키와 그 직무의 길드원 키 ("design", "design#1" … "design#99") */
export function parseCrew(v: unknown): RunCrew {
  const out: RunCrew = {};
  if (!v || typeof v !== 'object') return out;
  for (const d of CREW_DUTIES) {
    const m = (v as Record<string, unknown>)[d];
    if (typeof m === 'string' && new RegExp(`^${d}(#[1-9][0-9]?)?$`).test(m)) out[d] = m;
  }
  return out;
}

export type StageStatus = 'running' | 'succeeded' | 'failed' | 'interrupted';

interface StageRecord<K extends StageKind> {
  id: number;
  runId: string;
  kind: K;
  round: number;
  status: StageStatus;
  outcome: string | null;
  detail: string | null;
  /** 단계가 남긴 출력 (모양은 stage-output.ts의 표). 성공하지 못한 단계는 대개 null */
  output: StageOutputs[K] | null;
  startedAt: string;
  endedAt: string | null;
}

/** 단계 기록. kind로 좁히면 output의 모양이 정해진다 */
export type Stage<K extends StageKind = StageKind> = { [P in K]: StageRecord<P> }[K];
/** 성공한 단계: 출력이 늘 있다 */
export type SucceededStage<K extends StageKind = StageKind> = { [P in K]: StageRecord<P> & { status: 'succeeded'; output: StageOutputs[P] } }[K];

export interface Attempt {
  id: number;
  stageId: number;
  runId: string;
  agent: string;
  role: string;
  pid: number | null;
  sessionId: string | null;
  resumedSession: boolean;
  model: string | null;
  sandbox: string | null;
  outcome: string | null;
  error: string | null;
  logDir: string;
  promptFile: string;
  startedAt: string;
  endedAt: string | null;
  isolation: unknown;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  durationMs: number | null;
}

export interface Decision {
  id: number;
  runId: string;
  gate: GateKind;
  round: number;
  decision: unknown;
  consumed: boolean;
  createdAt: string;
  /** 누가 결재했나: session은 결재를 위임받은 세션 (설계 결정 56), null은 사람 */
  by: DecisionBy | null;
  /** 위임받은 세션이 적은 근거 (사람의 결재는 null) */
  note: string | null;
  /** 이 결정이 답한 결재 대기 (gateStopKey). 이 기능 전의 결정은 null */
  key: string | null;
}

export type DecisionBy = 'session';

type Row = Record<string, unknown>;

const RUN_COLUMNS: Record<string, string> = {
  status: 'status',
  statusReason: 'status_reason',
  pausedFrom: 'paused_from',
  pausedUntil: 'paused_until',
  slug: 'slug',
  branch: 'branch',
  runDir: 'run_dir',
  approvedSpec: 'approved_spec_json',
  worktreePath: 'worktree_path',
  baseCommit: 'base_commit',
  lastAppCommit: 'last_app_commit',
  designRound: 'design_round',
  designReturns: 'design_returns',
  implAttempt: 'impl_attempt',
  implRetries: 'impl_retries',
  verifyRound: 'verify_round',
  implSessionId: 'impl_session_id',
  setupDone: 'setup_done',
  setupExcludes: 'setup_excludes_json',
  ownerPid: 'owner_pid',
  heartbeatAt: 'heartbeat_at',
  finishedAt: 'finished_at',
  escalation: 'escalation_json',
  stageInput: 'stage_input_json',
  reverifiedAttempt: 'reverified_attempt',
  stageFloor: 'stage_floor',
  cancelRequestedAt: 'cancel_requested_at',
  prUrl: 'pr_url',
  step: 'step',
  stepCount: 'step_count',
  steps: 'steps_json',
  config: 'config_json',
  limitedAgents: 'limited_agents_json',
  crew: 'crew_json',
  afterRunId: 'after_run_id',
};
const JSON_COLUMNS = new Set(['setupExcludes', 'escalation', 'stageInput', 'steps', 'config', 'limitedAgents', 'crew', 'approvedSpec']);
export type RunPatch = Partial<Pick<Run, keyof typeof RUN_COLUMNS & keyof Run>>;

const nowIso = () => new Date().toISOString();
const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const parse = (v: unknown) => (typeof v === 'string' ? (JSON.parse(v) as unknown) : null);

function toRun(r: Row): Run {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    goal: r.goal as string,
    kind: r.kind as Run['kind'],
    status: r.status as RunStatus,
    statusReason: (r.status_reason as string | null) ?? null,
    pausedFrom: (r.paused_from as RunStatus | null) ?? null,
    pausedUntil: (r.paused_until as number | null) ?? null,
    slug: (r.slug as string | null) ?? null,
    branch: (r.branch as string | null) ?? null,
    runDir: (r.run_dir as string | null) ?? null,
    approvedSpec: (parse(r.approved_spec_json) as ApprovedSpec | null) ?? null,
    worktreePath: (r.worktree_path as string | null) ?? null,
    baseCommit: (r.base_commit as string | null) ?? null,
    lastAppCommit: (r.last_app_commit as string | null) ?? null,
    designRound: r.design_round as number,
    designReturns: r.design_returns as number,
    implAttempt: r.impl_attempt as number,
    implRetries: r.impl_retries as number,
    verifyRound: r.verify_round as number,
    implSessionId: (r.impl_session_id as string | null) ?? null,
    setupDone: r.setup_done === 1,
    setupExcludes: (parse(r.setup_excludes_json) as string[] | null) ?? [],
    config: parseProjectConfig(parse(r.config_json)),
    limitedAgents: parseLimitMarks(parse(r.limited_agents_json)),
    crew: parseCrew(parse(r.crew_json)),
    delegated: r.delegated === 1,
    delegatedAll: r.delegated === 1 && r.delegated_all === 1,
    afterRunId: (r.after_run_id as string | null | undefined) ?? null,
    escalation: (parse(r.escalation_json) as EscalationInfo | null) ?? null,
    stageInput: (parse(r.stage_input_json) as StageInput | null) ?? {},
    reverifiedAttempt: r.reverified_attempt as number,
    stageFloor: r.stage_floor as number,
    cancelRequestedAt: (r.cancel_requested_at as string | null) ?? null,
    prUrl: (r.pr_url as string | null) ?? null,
    prState: (r.pr_state as PrState | null | undefined) ?? null,
    prStateAt: (r.pr_state_at as string | null | undefined) ?? null,
    prCheckedAt: (r.pr_checked_at as string | null | undefined) ?? null,
    prCheckError: (r.pr_check_error as string | null | undefined) ?? null,
    step: (r.step as number | undefined) ?? 1,
    stepCount: (r.step_count as number | undefined) ?? 1,
    steps: (parse(r.steps_json) as StepProgress[] | null) ?? [],
    ownerPid: (r.owner_pid as number | null) ?? null,
    heartbeatAt: (r.heartbeat_at as number | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    finishedAt: (r.finished_at as string | null) ?? null,
  };
}

function toProject(r: Row): Project {
  return {
    id: r.id as string,
    name: r.name as string,
    repoPath: r.repo_path as string,
    defaultBranch: r.default_branch as string,
    config: parseProjectConfig(parse(r.config_json)),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

/** DB의 JSON 출력을 믿는 유일한 곳: 쓸 때 kind에 맞는 모양만 받으므로(endStage) 읽을 때도 그 모양으로 본다 */
function toStage(r: Row): Stage {
  return {
    id: r.id as number,
    runId: r.run_id as string,
    kind: r.kind as StageKind,
    round: r.round as number,
    status: r.status as StageStatus,
    outcome: (r.outcome as string | null) ?? null,
    detail: (r.detail as string | null) ?? null,
    output: parse(r.output_json),
    startedAt: r.started_at as string,
    endedAt: (r.ended_at as string | null) ?? null,
  } as Stage;
}

function toAttempt(r: Row): Attempt {
  return {
    id: r.id as number,
    stageId: r.stage_id as number,
    runId: r.run_id as string,
    agent: r.agent as string,
    role: r.role as string,
    pid: (r.pid as number | null) ?? null,
    sessionId: (r.session_id as string | null) ?? null,
    resumedSession: r.resumed_session === 1,
    model: (r.model as string | null) ?? null,
    sandbox: (r.sandbox as string | null) ?? null,
    outcome: (r.outcome as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    logDir: r.log_dir as string,
    promptFile: r.prompt_file as string,
    startedAt: r.started_at as string,
    endedAt: (r.ended_at as string | null) ?? null,
    isolation: parse(r.isolation_json),
    inputTokens: (r.input_tokens as number | null) ?? null,
    cachedInputTokens: (r.cached_input_tokens as number | null) ?? null,
    outputTokens: (r.output_tokens as number | null) ?? null,
    costUsd: (r.cost_usd as number | null) ?? null,
    durationMs: (r.duration_ms as number | null) ?? null,
  };
}

/** 이 코드가 아는 DB 판 (마이그레이션 수, `user_version`) */
export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * DB가 이 코드보다 새 판이다 (설계 결정 63): 옛 판 코드는 새 열의 뜻을 모른 채 쓰므로 열지 않고, 연 뒤에 판이 오르면 새 단계를 시작하지 않는다.
 * 새로 빌드한 hq·앱으로 열어야 한다
 */
export class NewerSchemaError extends Error {
  readonly found: number;
  readonly known: number;
  constructor(found: number, known = SCHEMA_VERSION) {
    super(`앱 데이터의 DB가 이 프로그램보다 새 판입니다 (DB 판 ${found}, 이 프로그램이 아는 판 ${known}). 옛 판 프로그램이 쓰면 새 판의 기록이 어긋나므로 열지 않습니다. 새로 빌드한 hq·앱으로 여세요`);
    this.name = 'NewerSchemaError';
    this.found = found;
    this.known = known;
  }
}

export class TransitionConflict extends Error {
  constructor(runId: string, expected: RunStatus, actual: RunStatus | undefined) {
    super(`실행 ${runId} 상태가 ${expected}가 아니라 ${actual ?? '(없음)'}입니다`);
    this.name = 'TransitionConflict';
  }
}

export class Store {
  readonly db: Database.Database;

  private constructor(db: Database.Database) {
    this.db = db;
  }

  /** 연다. DB가 이 코드보다 새 판이면 아무것도 바꾸지 않고 닫은 뒤 NewerSchemaError를 던진다 (설계 결정 63) */
  static open(file: string): Store {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    try {
      db.pragma('busy_timeout = 5000');
      const found = db.pragma('user_version', { simple: true }) as number;
      if (found > SCHEMA_VERSION) throw new NewerSchemaError(found);
      db.pragma('journal_mode = WAL');
      db.pragma('foreign_keys = ON');
      const store = new Store(db);
      store.migrate();
      return store;
    } catch (e) {
      db.close();
      throw e;
    }
  }

  close(): void {
    this.db.close();
  }

  /**
   * 판을 하나씩 올린다. 판은 쓰기 잠금 안에서 다시 읽는다: 다른 프로세스(앱의 엔진과 hq)가 함께 열어 같은 마이그레이션을 두 번 하지 않게.
   * 그사이 다른 프로세스가 더 새 판으로 올렸으면 던진다
   */
  private migrate(): void {
    // 판이 맞으면 쓰기 잠금을 잡지 않는다 (읽기 명령이 다른 프로세스의 긴 쓰기를 기다리지 않게)
    while ((this.db.pragma('user_version', { simple: true }) as number) < SCHEMA_VERSION) {
      this.db
        .transaction(() => {
          const v = this.db.pragma('user_version', { simple: true }) as number;
          if (v >= SCHEMA_VERSION) return;
          this.db.exec(MIGRATIONS[v] as string);
          this.db.pragma(`user_version = ${v + 1}`);
        })
        .immediate();
    }
    this.assertSchema();
  }

  /** 연 뒤에 다른 프로세스가 DB를 이 코드보다 새 판으로 올렸으면 그 판, 아니면 null (설계 결정 63) */
  newerSchema(): number | null {
    const v = this.db.pragma('user_version', { simple: true }) as number;
    return v > SCHEMA_VERSION ? v : null;
  }

  /** 다른 프로세스가 DB를 새 판으로 올렸으면 던진다: 옛 판 코드가 새 단계를 시작하지 않게 (엔진의 advance가 단계마다 부름) */
  assertSchema(): void {
    const v = this.newerSchema();
    if (v !== null) throw new NewerSchemaError(v);
  }

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /**
   * 처음부터 쓰기 잠금을 잡고 fn을 한다 (BEGIN IMMEDIATE). 읽어서 확인한 뒤 쓰는 동안 다른 프로세스(앱, hq CLI)가
   * 같은 DB에 쓰지 못한다. fn이 던지면 되돌린다
   */
  locked<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }

  // ---------- projects ----------
  insertProject(p: { id: string; name: string; repoPath: string; defaultBranch: string; config: ProjectConfig }): Project {
    const t = nowIso();
    this.db
      .prepare('INSERT INTO projects (id, name, repo_path, default_branch, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(p.id, p.name, p.repoPath, p.defaultBranch, JSON.stringify(p.config), t, t);
    return this.getProject(p.id) as Project;
  }

  getProject(id: string): Project | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r && toProject(r);
  }

  findProjectByRepo(repoPath: string): Project | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE lower(repo_path) = lower(?)').get(repoPath) as Row | undefined;
    return r && toProject(r);
  }

  listProjects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY id').all() as Row[]).map(toProject);
  }

  updateProject(id: string, patch: { config?: ProjectConfig; defaultBranch?: string; name?: string }): Project {
    const cur = this.getProject(id);
    if (!cur) throw new Error(`프로젝트 없음: ${id}`);
    this.db
      .prepare('UPDATE projects SET config_json = ?, default_branch = ?, name = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(patch.config ?? cur.config), patch.defaultBranch ?? cur.defaultBranch, patch.name ?? cur.name, nowIso(), id);
    return this.getProject(id) as Project;
  }

  // ---------- runs ----------
  /**
   * 거래처와 그 의뢰의 기록(단계, 에이전트 호출, 이벤트, 결재, 기준선)을 모두 지운다. 지운 의뢰 ID를 돌려준다.
   * 진행 중인 의뢰가 없는지, 작업 사본과 의뢰 폴더는 부르는 쪽(removeProject)이 본다.
   */
  deleteProject(id: string): string[] {
    return this.db.transaction(() => {
      const runIds = (this.db.prepare('SELECT id FROM runs WHERE project_id = ?').all(id) as { id: string }[]).map((r) => r.id);
      const ofProject = 'run_id IN (SELECT id FROM runs WHERE project_id = ?)';
      // attempts가 stages를 참조하므로 먼저
      for (const table of ['attempts', 'events', 'decisions', 'stages']) this.db.prepare(`DELETE FROM ${table} WHERE ${ofProject}`).run(id);
      this.db.prepare('DELETE FROM check_baselines WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM runs WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
      return runIds;
    })();
  }

  insertRun(r: { id: string; projectId: string; goal: string; kind?: Run['kind']; config: ProjectConfig; crew?: RunCrew; delegated?: boolean; delegatedAll?: boolean; afterRunId?: string }): Run {
    const t = nowIso();
    const delegated = r.delegated || r.delegatedAll;
    this.db
      .prepare('INSERT INTO runs (id, project_id, goal, kind, status, config_json, crew_json, delegated, delegated_all, after_run_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.id, r.projectId, r.goal, r.kind ?? 'pipeline', 'queued', JSON.stringify(r.config), JSON.stringify(parseCrew(r.crew)), delegated ? 1 : 0, r.delegatedAll ? 1 : 0, r.afterRunId ?? null, t, t);
    return this.getRun(r.id) as Run;
  }

  /**
   * 결재 위임을 거둔다. 켜져 있었을 때만 바꾸고(다른 프로세스와 겹쳐도 한 번만 알리게), 세션이 넣었지만 아직 반영하지 않은 결정도 지운다
   * (차례를 기다리던 결정이 거둔 뒤에 반영되지 않게). 거뒀으면 지운 결정, 이미 거둬져 있었으면 null.
   * updated_at은 건드리지 않는다 (setCrew와 같은 까닭: 결재를 기다린 시각과 hq wait의 멈춤 표시에 쓰임)
   */
  revokeDelegation(id: string): Decision[] | null {
    return this.locked(() => {
      if (this.db.prepare('UPDATE runs SET delegated = 0, delegated_all = 0 WHERE id = ? AND delegated = 1').run(id).changes !== 1) return null;
      const pending = this.delegatedDecisions(id).filter((d) => !d.consumed);
      for (const d of pending) this.db.prepare('DELETE FROM decisions WHERE id = ? AND consumed = 0').run(d.id);
      return pending;
    });
  }

  getRun(id: string): Run | undefined {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Row | undefined;
    return r && toRun(r);
  }

  /** 정확한 ID 또는 끝부분/앞부분이 하나로 맞는 ID */
  resolveRunId(idOrPrefix: string): string | undefined {
    if (this.getRun(idOrPrefix)) return idOrPrefix;
    const rows = this.db.prepare("SELECT id FROM runs WHERE id LIKE ? OR id LIKE ? ORDER BY created_at DESC LIMIT 2").all(`${idOrPrefix}%`, `%${idOrPrefix}`) as Row[];
    return rows.length === 1 ? (rows[0]?.id as string) : undefined;
  }

  listRuns(options: { projectId?: string; statuses?: readonly RunStatus[]; limit?: number } = {}): Run[] {
    const conditions: string[] = [];
    const bindings: (string | number)[] = [];
    if (options.projectId) {
      conditions.push('project_id = ?');
      bindings.push(options.projectId);
    }
    if (options.statuses?.length) {
      conditions.push(`status IN (${options.statuses.map(() => '?').join(', ')})`);
      bindings.push(...options.statuses);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    bindings.push(options.limit ?? 50);
    const rows = this.db.prepare(`SELECT * FROM runs${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...bindings);
    return (rows as Row[]).map(toRun);
  }

  /** 이 실행을 앞 실행으로 기다리는 실행 (차례 잇기, 설계 결정 62). 끝나지 않은 접수 상태만 */
  listWaitingAfter(runId?: string): Run[] {
    const rows = runId === undefined
      ? this.db.prepare("SELECT * FROM runs WHERE after_run_id IS NOT NULL AND status = 'queued' ORDER BY created_at, rowid").all()
      : this.db.prepare("SELECT * FROM runs WHERE after_run_id = ? AND status = 'queued' ORDER BY created_at, rowid").all(runId);
    return (rows as Row[]).map(toRun);
  }

  /**
   * 앞 실행을 뗀다 (기다리지 않고 시작). 아직 접수 상태이고 그 앞 실행을 기다릴 때만 바꾼다: 다른 프로세스가 먼저 시작했거나
   * 취소했으면 false. updated_at도 고친다 (기다린 시간이 hq wait에 멈춤으로 보이지 않게)
   */
  clearAfter(id: string, expected: string): boolean {
    return this.db.prepare("UPDATE runs SET after_run_id = NULL, updated_at = ? WHERE id = ? AND status = 'queued' AND after_run_id = ?").run(nowIso(), id, expected).changes === 1;
  }

  listRunsWithWorktree({ projectId }: { projectId?: string } = {}): Run[] {
    const filter = projectId === undefined ? '' : ' AND project_id = ?';
    const rows = this.db.prepare(`SELECT * FROM runs WHERE worktree_path IS NOT NULL${filter} ORDER BY created_at`)
      .all(...(projectId === undefined ? [] : [projectId]));
    return (rows as Row[]).map(toRun);
  }

  updateRun(id: string, patch: RunPatch): Run {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      const col = RUN_COLUMNS[k];
      if (!col) throw new Error(`알 수 없는 runs 필드: ${k}`);
      sets.push(`${col} = ?`);
      values.push(JSON_COLUMNS.has(k) ? (v === null ? null : JSON.stringify(v)) : k === 'setupDone' ? (v ? 1 : 0) : v);
    }
    sets.push('updated_at = ?');
    values.push(nowIso(), id);
    this.db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    return this.getRun(id) as Run;
  }

  /**
   * 의뢰를 맡은 길드원(화면의 꾸밈 값, 엔진은 읽지 않음)을 적는다. updated_at은 건드리지 않는다:
   * 실행이 진행한 것이 아니고, updated_at은 결재를 기다린 시각(차례, 기다린 시간)과 hq wait의 멈춤 표시에 쓰인다
   */
  setCrew(id: string, crew: RunCrew): Run {
    this.db.prepare('UPDATE runs SET crew_json = ? WHERE id = ?').run(JSON.stringify(parseCrew(crew)), id);
    return this.getRun(id) as Run;
  }

  /** 예전 의뢰의 승인된 의뢰서를 저장소 기록 폴더에서 옮겨 적는다. 진행한 것이 아니어서 updated_at은 건드리지 않는다 (setCrew와 같은 까닭) */
  setApprovedSpec(id: string, spec: ApprovedSpec): void {
    this.db.prepare('UPDATE runs SET approved_spec_json = ? WHERE id = ?').run(JSON.stringify(spec), id);
  }

  /** 현재 상태가 from일 때만 바꾼다 (다른 프로세스와의 경합 방지) */
  transition(id: string, from: RunStatus, to: RunStatus, patch: RunPatch = {}): Run {
    return this.tx(() => {
      const cur = this.getRun(id);
      if (cur?.status !== from) throw new TransitionConflict(id, from, cur?.status);
      return this.updateRun(id, { ...patch, status: to });
    });
  }

  // ---------- PR 따라가기 ----------
  /** 끝났고 PR을 만들었는데, 그 PR이 아직 열려 있거나 확인하지 않은 실행 (최근에 끝난 것부터) */
  listOpenPrRuns(): Run[] {
    const rows = this.db
      .prepare("SELECT * FROM runs WHERE status = 'done' AND pr_url IS NOT NULL AND (pr_state IS NULL OR pr_state = 'open') ORDER BY finished_at DESC, rowid DESC")
      .all() as Row[];
    return rows.map(toRun);
  }

  /**
   * PR 상태를 적는다. 실행의 updated_at은 건드리지 않는다 (실행이 진행한 것이 아니므로).
   * 상태는 지금 값이 expected일 때만 바꾸고 바꿨으면 true (다른 프로세스가 먼저 같은 변화를 적었으면 false: 이벤트를 두 번 내지 않게).
   * state를 주지 않으면 확인한 시각과 확인하지 못한 까닭(error, 없으면 지움)만 적는다. 상태를 바꾸면 까닭은 지운다.
   * 시각·까닭은 아직 따라가는 PR(모름·열림)에만 적는다: 겹친 확인에서 다른 쪽이 머지를 적은 뒤 늦게 끝난 실패가
   * 더는 보지 않는 PR에 까닭을 남기지 않게
   */
  setPrState(id: string, p: { checkedAt: string; expected?: PrState | null; state?: PrState; stateAt?: string | null; error?: string | null }): boolean {
    if (p.state === undefined) {
      this.db.prepare("UPDATE runs SET pr_checked_at = ?, pr_check_error = ? WHERE id = ? AND (pr_state IS NULL OR pr_state = 'open')").run(p.checkedAt, p.error ?? null, id);
      return false;
    }
    const r = this.db
      .prepare('UPDATE runs SET pr_state = ?, pr_state_at = ?, pr_checked_at = ?, pr_check_error = NULL WHERE id = ? AND pr_state IS ?')
      .run(p.state, p.stateAt ?? null, p.checkedAt, id, p.expected ?? null);
    return r.changes === 1;
  }

  // ---------- stages ----------
  startStage<K extends StageKind>(runId: string, kind: K, round: number): Stage<K> {
    const r = this.db.prepare('INSERT INTO stages (run_id, kind, round, status, started_at) VALUES (?, ?, ?, ?, ?)').run(runId, kind, round, 'running', nowIso());
    return this.getStage(Number(r.lastInsertRowid)) as Stage<K>;
  }

  getStage(id: number): Stage | undefined {
    const r = this.db.prepare('SELECT * FROM stages WHERE id = ?').get(id) as Row | undefined;
    return r && toStage(r);
  }

  /** output은 단계 종류(kind)에 맞는 모양만 받는다 (stage-output.ts) */
  endStage<K extends StageKind>(stage: { id: number; kind: K }, status: Exclude<StageStatus, 'running'>, outcome: string, options: { output?: StageOutputs[K]; detail?: string } = {}): void {
    this.db
      .prepare('UPDATE stages SET status = ?, outcome = ?, detail = ?, output_json = ?, ended_at = ? WHERE id = ?')
      .run(status, outcome, options.detail ?? null, json(options.output), nowIso(), stage.id);
  }

  listStages(runId: string): Stage[] {
    return (this.db.prepare('SELECT * FROM stages WHERE run_id = ? ORDER BY id').all(runId) as Row[]).map(toStage);
  }

  /** 가장 최근에 성공한 단계 */
  lastSucceededStage<K extends StageKind>(runId: string, kind: K, round?: number): SucceededStage<K> | undefined {
    const r = (
      round === undefined
        ? this.db.prepare("SELECT * FROM stages WHERE run_id = ? AND kind = ? AND status = 'succeeded' ORDER BY id DESC LIMIT 1").get(runId, kind)
        : this.db.prepare("SELECT * FROM stages WHERE run_id = ? AND kind = ? AND round = ? AND status = 'succeeded' ORDER BY id DESC LIMIT 1").get(runId, kind, round)
    ) as Row | undefined;
    return r && (toStage(r) as SucceededStage<K>);
  }

  /** 같은 단계·회차에서 오류로 끝난 횟수 (afterId 이후만) */
  countStageErrors(runId: string, kind: StageKind, round: number, afterId = 0): number {
    const r = this.db
      .prepare("SELECT count(*) n FROM stages WHERE run_id = ? AND kind = ? AND round = ? AND status = 'failed' AND outcome = 'error' AND id > ?")
      .get(runId, kind, round, afterId) as Row;
    return r.n as number;
  }

  lastStage<K extends StageKind = StageKind>(runId: string, kind?: K): Stage<K> | undefined {
    const r = (
      kind
        ? this.db.prepare('SELECT * FROM stages WHERE run_id = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(runId, kind)
        : this.db.prepare('SELECT * FROM stages WHERE run_id = ? ORDER BY id DESC LIMIT 1').get(runId)
    ) as Row | undefined;
    return r && (toStage(r) as Stage<K>);
  }

  // ---------- 앱 설정 ----------
  getSetting<T>(key: string): T | undefined {
    const r = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as Row | undefined;
    return r ? (JSON.parse(r.value_json as string) as T) : undefined;
  }

  setSetting(key: string, value: unknown): void {
    this.db.prepare('INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(key, JSON.stringify(value), nowIso());
  }

  // ---------- 기준선 캐시 (project + base_commit + config_hash) ----------
  getBaseline(projectId: string, baseCommit: string, configHash: string): CheckOutcome[] | undefined {
    const r = this.db.prepare('SELECT results_json FROM check_baselines WHERE project_id = ? AND base_commit = ? AND config_hash = ?').get(projectId, baseCommit, configHash) as Row | undefined;
    return r ? (JSON.parse(r.results_json as string) as CheckOutcome[]) : undefined;
  }

  putBaseline(projectId: string, baseCommit: string, configHash: string, runId: string, results: CheckOutcome[]): void {
    this.db
      .prepare('INSERT OR REPLACE INTO check_baselines (project_id, base_commit, config_hash, run_id, results_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(projectId, baseCommit, configHash, runId, JSON.stringify(results), nowIso());
  }

  // ---------- attempts ----------
  startAttempt(a: { stageId: number; runId: string; agent: string; role: string; isolation: unknown; logDir: string; promptFile: string; resumedSession: boolean }): number {
    const r = this.db
      .prepare('INSERT INTO attempts (stage_id, run_id, agent, role, isolation_json, log_dir, prompt_file, resumed_session, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(a.stageId, a.runId, a.agent, a.role, JSON.stringify(a.isolation), a.logDir, a.promptFile, a.resumedSession ? 1 : 0, nowIso());
    return Number(r.lastInsertRowid);
  }

  setAttemptProcess(id: number, patch: { pid?: number; sessionId?: string }): void {
    if (patch.pid !== undefined) this.db.prepare('UPDATE attempts SET pid = ? WHERE id = ?').run(patch.pid, id);
    if (patch.sessionId !== undefined) this.db.prepare('UPDATE attempts SET session_id = ? WHERE id = ?').run(patch.sessionId, id);
  }

  endAttempt(
    id: number,
    r: { outcome: string; error?: string; sessionId?: string; model?: string; sandbox?: string; cliVersion?: string; usage?: AgentUsage; durationMs: number },
  ): void {
    const usage = r.usage?.sessionTotal ? this.ownUsage(id, r.usage, r.sessionId) : r.usage;
    this.db
      .prepare(
        `UPDATE attempts SET outcome = ?, error = ?, session_id = coalesce(?, session_id), model = ?, sandbox = ?, cli_version = ?,
         input_tokens = ?, cached_input_tokens = ?, output_tokens = ?, cost_usd = ?, duration_ms = ?, ended_at = ? WHERE id = ?`,
      )
      .run(
        r.outcome,
        r.error ?? null,
        r.sessionId ?? null,
        r.model ?? null,
        r.sandbox ?? null,
        r.cliVersion ?? null,
        usage?.inputTokens ?? null,
        usage?.cachedInputTokens ?? null,
        usage?.outputTokens ?? null,
        usage?.costUsd ?? null,
        r.durationMs,
        nowIso(),
        id,
      );
  }

  /**
   * 세션 누계(usage.sessionTotal)에서 같은 세션의 앞 호출이 기록한 몫을 뺀 이 호출의 몫.
   * 앞 호출도 자기 몫만 남겼으니 그 합이 앞 호출이 끝날 때의 누계다. 앞 호출이 한도·취소로 usage를 남기지 못했으면 그 몫은 이 호출에 붙는다
   */
  private ownUsage(id: number, u: AgentUsage, sessionId: string | undefined): AgentUsage {
    const session = sessionId ?? ((this.db.prepare('SELECT session_id FROM attempts WHERE id = ?').get(id) as Row | undefined)?.session_id as string | null | undefined);
    const { sessionTotal: _total, reasoningTokens: _reasoning, ...own } = u;
    if (!session) return own;
    const before = this.db
      .prepare('SELECT coalesce(sum(input_tokens), 0) AS i, coalesce(sum(cached_input_tokens), 0) AS c, coalesce(sum(output_tokens), 0) AS o FROM attempts WHERE session_id = ? AND id < ?')
      .get(session, id) as { i: number; c: number; o: number };
    return {
      ...own,
      inputTokens: Math.max(0, u.inputTokens - before.i),
      outputTokens: Math.max(0, u.outputTokens - before.o),
      ...(u.cachedInputTokens === undefined ? {} : { cachedInputTokens: Math.max(0, u.cachedInputTokens - before.c) }),
    };
  }

  openAttempts(runId: string): Attempt[] {
    return (this.db.prepare('SELECT * FROM attempts WHERE run_id = ? AND ended_at IS NULL').all(runId) as Row[]).map(toAttempt);
  }

  /** 게이트 결정 수 (사람 개입 횟수, 개발용 자동 결정 포함). gate를 주면 그 게이트만 */
  countDecisions(runId: string, gate?: GateKind): number {
    const row = gate
      ? this.db.prepare('SELECT count(*) n FROM decisions WHERE run_id = ? AND gate = ?').get(runId, gate)
      : this.db.prepare('SELECT count(*) n FROM decisions WHERE run_id = ?').get(runId);
    return (row as Row).n as number;
  }

  listAttempts(runId: string): Attempt[] {
    return (this.db.prepare('SELECT * FROM attempts WHERE run_id = ? ORDER BY id').all(runId) as Row[]).map(toAttempt);
  }

  // ---------- events ----------
  insertEvent(runId: string, event: HqEvent, ts = Date.now()): StoredEvent {
    const r = this.db.prepare('INSERT INTO events (run_id, ts, type, data_json) VALUES (?, ?, ?, ?)').run(runId, ts, event.type, JSON.stringify(event));
    return { id: Number(r.lastInsertRowid), runId, ts, event };
  }

  /** 고른 종류의 이벤트만 (장부에서 결재·휴식 대기 시간을 셀 때) */
  eventsOfType(runId: string, types: readonly HqEvent['type'][]): StoredEvent[] {
    if (types.length === 0) return [];
    const rows = this.db.prepare(`SELECT * FROM events WHERE run_id = ? AND type IN (${types.map(() => '?').join(', ')}) ORDER BY id`).all(runId, ...types) as Row[];
    return rows.map((r) => ({ id: r.id as number, runId, ts: r.ts as number, event: JSON.parse(r.data_json as string) as HqEvent }));
  }

  eventsAfter(runId: string, afterId = 0, limit = 1000): StoredEvent[] {
    const rows = this.db.prepare('SELECT * FROM events WHERE run_id = ? AND id > ? ORDER BY id LIMIT ?').all(runId, afterId, limit) as Row[];
    return rows.map((r) => ({ id: r.id as number, runId, ts: r.ts as number, event: JSON.parse(r.data_json as string) as HqEvent }));
  }

  // ---------- decisions (게이트 입력 = 사람 개입) ----------
  /**
   * key: 이 결정이 답한 결재 대기 (gateStopKey). by·note: 결재를 위임받은 세션이 한 결정과 그 근거 (설계 결정 56), 사람의 결정은 주지 않는다.
   * 다른 프로세스와 겹칠 수 있는 확인과 함께 쓰려면 locked() 안에서 부른다
   */
  insertDecision(runId: string, gate: GateKind, round: number, decision: unknown, meta: { key?: string | null; by?: DecisionBy; note?: string } = {}): Decision {
    const r = this.db
      .prepare('INSERT INTO decisions (run_id, gate, round, decision_json, created_at, decided_by, note, gate_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(runId, gate, round, JSON.stringify(decision), nowIso(), meta.by ?? null, meta.note ?? null, meta.key ?? null);
    return this.getDecision(Number(r.lastInsertRowid)) as Decision;
  }

  /** 이 결재 대기(key)에 들어온 결정이 있나 (반영한 것 포함) */
  hasDecisionFor(runId: string, key: string): boolean {
    return this.db.prepare('SELECT 1 FROM decisions WHERE run_id = ? AND gate_key = ? LIMIT 1').get(runId, key) !== undefined;
  }

  getDecision(id: number): Decision | undefined {
    const r = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id) as Row | undefined;
    return (
      r && {
        id: r.id as number,
        runId: r.run_id as string,
        gate: r.gate as GateKind,
        round: r.round as number,
        decision: parse(r.decision_json),
        consumed: r.consumed === 1,
        createdAt: r.created_at as string,
        by: (r.decided_by as DecisionBy | null) ?? null,
        note: (r.note as string | null) ?? null,
        key: (r.gate_key as string | null) ?? null,
      }
    );
  }

  /** 결재를 위임받은 세션이 이 실행에서 한 결정 (반영 전 포함, 오래된 것부터) */
  delegatedDecisions(runId: string): Decision[] {
    const rows = this.db.prepare("SELECT id FROM decisions WHERE run_id = ? AND decided_by = 'session' ORDER BY id").all(runId) as Row[];
    return rows.map((r) => this.getDecision(r.id as number) as Decision);
  }

  pendingDecision(runId: string, gate: GateKind, round: number): Decision | undefined {
    const r = this.db.prepare('SELECT id FROM decisions WHERE run_id = ? AND gate = ? AND round = ? AND consumed = 0 ORDER BY id DESC LIMIT 1').get(runId, gate, round) as Row | undefined;
    return r && this.getDecision(r.id as number);
  }

  /** 한 실행의 결정들 (오래된 것부터) */
  decisionsOf(runId: string, gate: GateKind): Decision[] {
    const rows = this.db.prepare('SELECT id FROM decisions WHERE run_id = ? AND gate = ? ORDER BY id').all(runId, gate) as Row[];
    return rows.map((r) => this.getDecision(r.id as number) as Decision);
  }

  consumeDecision(id: number): void {
    this.db.prepare('UPDATE decisions SET consumed = 1 WHERE id = ?').run(id);
  }

  // ---------- lease (한 실행은 한 프로세스만 진행) ----------
  /** 임대를 얻으면 true. 다른 살아 있는 프로세스가 최근 heartbeat를 남겼으면 false */
  acquireLease(runId: string, pid: number, now: number, staleMs: number, isAlive: (pid: number) => boolean): boolean {
    return this.tx(() => {
      const run = this.getRun(runId);
      if (!run) throw new Error(`실행 없음: ${runId}`);
      if (run.ownerPid && run.ownerPid !== pid && isAlive(run.ownerPid) && run.heartbeatAt && now - run.heartbeatAt < staleMs) return false;
      this.updateRun(runId, { ownerPid: pid, heartbeatAt: now });
      return true;
    });
  }

  /** 진행 중인 프로세스가 1초마다 부른다 (가벼운 조회) */
  cancelRequested(runId: string): boolean {
    const r = this.db.prepare('SELECT cancel_requested_at c FROM runs WHERE id = ?').get(runId) as Row | undefined;
    return !!r?.c;
  }

  heartbeat(runId: string, pid: number, now: number): void {
    this.db.prepare('UPDATE runs SET heartbeat_at = ? WHERE id = ? AND owner_pid = ?').run(now, runId, pid);
  }

  releaseLease(runId: string, pid: number): void {
    this.db.prepare('UPDATE runs SET owner_pid = NULL, heartbeat_at = NULL WHERE id = ? AND owner_pid = ?').run(runId, pid);
  }
}
