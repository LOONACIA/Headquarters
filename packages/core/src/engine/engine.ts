// 파이프라인 엔진 (설계 3절, ②계획 "엔진 동작").
// - advance(runId)는 게이트, 일시정지, 종료 상태에 닿을 때까지 단계를 실행하고 돌아온다.
// - 게이트 결정은 decisions 테이블에 저장되는 입력값이다. CLI와 ③ 데스크톱 앱이 같은 경로를 쓴다.
// - 단계 실행기는 멱등이다. 중단된 단계는 같은 회차로 다시 실행한다.
// - 검사 실패, 검증 fail·blocked는 route()로 구현 재시도, 재검증, 재설계, 사람에게 넘김 중 하나로 보낸다 (설계 3.2절).
// - 단독 실행(비교 실험, 설계 13절)은 같은 base에서 한 에이전트가 목표만 받아 처리하고, 같은 검사와 검증으로 채점한 뒤 끝난다.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';
import { DEFAULT_AGENT_MODELS, FULL_ISOLATION, type AgentAccess, type AgentActivity, type AgentAdapter, type AgentEvent, type AgentRole, type AgentRunResult } from '../agent.js';
import { STAGE_LABEL, type GateKind, type HqEvent, type RunStatus, type StageKind, type StoredEvent } from '../events.js';
import {
  addWorktreeDetached,
  branchExists,
  commitAll,
  commitCount,
  commitMerge,
  commitPaths,
  currentBranch,
  diffForReview,
  filesWithConflictMarkers,
  git,
  gitAsync,
  gitRaw,
  headCommit,
  isAncestor,
  mergeInProgress,
  mergeTree,
  recentHumanSubjects,
  removeUntracked,
  removeWorktree,
  showFileAt,
  statusLines,
  unmergedPaths,
} from '../git.js';
import { checksConfigHash, extractFailures, judgeCheck, type CheckOutcome, type CheckVerdict } from '../checks.js';
import { branchProblem, repoBranchPrefixes, uniqueBranch } from '../branch-git.js';
import { BRANCH_NAMING_SETTING_KEY, composeBranch, DEFAULT_BRANCH_NAMING, LEGACY_BRANCH_NAMING, slugFromBranch, type BranchNaming } from '../branch-name.js';
import { acquireDevServerPort, startDevServer, type DevServerHandle } from '../e2e/devserver.js';
import { ChromeE2e, type E2eDriver, type RunnerTestResult } from '../e2e/driver.js';
import { windowsAppCapture, type AppWindowDriver } from '../e2e/window.js';
import { cleanEnv } from '../proc.js';
import type { AppPaths } from '../paths.js';
import {
  agentJsonSchema,
  BranchNamingSchema,
  DesignOutputSchema,
  formatZodError,
  ImplementOutputSchema,
  SOLO_AGENTS,
  SoloOutputSchema,
  VerifyOutputSchema,
  type Criterion,
  type DesignOutput,
  type ImplementOutput,
  E2eWriteOutputSchema,
  type VerifyOutput,
  type VerifyResult,
} from '../schemas.js';
import { runShellCommand } from '../shell.js';
import { riskyFiles } from '../risky.js';
import type { EscalationInfo, ImplementInput, Run, RunPatch, Stage, StageInput, Store } from '../store.js';
import { assertTransition, gateOf, isTerminal } from './machine.js';
import {
  designPrompt,
  implementPrompt,
  soloPrompt,
  verifyE2eJudgePrompt,
  verifyE2eWritePrompt,
  verifyPrompt,
  type BaselineFailure,
  type Guideline,
  type AppWindowContext,
  type RetryInput,
  type VerifyPromptInput,
} from './prompts.js';
import { countVerdicts, normalizeResults, route, routeChecksFailure, type RouteDecision } from './route.js';
import { GhCli, githubRepoOf, prBody, prTitle, type PrDriver } from './pr.js';
import { repoPathMasker, type PathMasker } from '../redact.js';
import {
  coAuthorTrailers,
  commitBody,
  commitTitle,
  defaultCommitStyle,
  formatCommitMessage,
  guideFromHistory,
  mergeBody,
  recordTitle,
  RUN_TRAILER,
  type CommitStyle,
  type RecordCommit,
} from '../commit-message.js';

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
  report: unknown;
  risky: string[];
  completion: 'merge' | 'pr';
  remote: string | null;
  /** 머지하려고 기본 브랜치를 합쳤고, 충돌이나 검사 실패를 구현 담당이 고친 뒤 감정까지 다시 거침 */
  synced: { behind: number; commits: string[]; conflicts: string[] } | null;
  /** 마지막 구현 회차에서 구현 담당이 남긴 걱정거리와, 스스로 다 못 했다고 적은 기준 (없으면 null) */
  implNotes: { round: number; concerns: string[]; unfinished: { id: string; status: 'partial' | 'not_done'; note: string }[] } | null;
}

/** 기본 브랜치가 base에서 얼마나 앞서 갔는지, 지금 머지하면 충돌하는지 (작업 트리를 건드리지 않는 merge-tree로 확인) */
export function baseDrift(repo: string, defaultBranch: string, head: string): { behind: number; conflicts: string[] | null } {
  // head에 없는 기본 브랜치 커밋 (기본 브랜치를 합친 뒤에는 그 뒤로 들어온 것만)
  const count = gitRaw(repo, ['rev-list', '--count', `${head}..refs/heads/${defaultBranch}`]);
  const behind = count.code === 0 ? Number(count.stdout.trim()) || 0 : 0;
  if (behind === 0) return { behind, conflicts: [] };
  const mt = gitRaw(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `refs/heads/${defaultBranch}`, head]);
  if (mt.code !== 0 && mt.code !== 1) return { behind, conflicts: null };
  const files = mt.stdout.split('\n').slice(1).map((x) => x.trim()).filter(Boolean);
  return { behind, conflicts: mt.code === 1 ? [...new Set(files)] : [] };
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

/** 사람에게 넘긴 실행에서 고를 수 있는 행동 (설계 3.2절 끝) */
export const ESCALATION_ACTIONS = ['retry_implement', 'reverify', 'redesign', 'final', 'retry_stage', 'cancel'] as const;
export type EscalationAction = (typeof ESCALATION_ACTIONS)[number];
export type EscalationDecision =
  | { action: 'retry_implement' }
  | { action: 'reverify' }
  /** 메모는 설계자에게 수정 요청으로 간다 (구현 재시도에는 메모를 두지 않음) */
  | { action: 'redesign'; feedback?: string }
  | { action: 'final' }
  | { action: 'retry_stage' }
  | { action: 'cancel' };
export type GateDecision = DesignDecision | FinalDecision | EscalationDecision;

export interface AdvanceResult {
  runId: string;
  status: RunStatus;
  /** 사람의 입력을 기다리는 게이트 */
  gate?: GateKind;
  /** 중단 신호로 멈춤 (상태는 그대로, resume으로 이어 감) */
  interrupted?: boolean;
  reason?: string;
}

export class LeaseError extends Error {
  constructor(runId: string, pid: number | null) {
    super(`다른 hq 프로세스(pid ${pid ?? '?'})가 실행 ${runId}를 진행하고 있습니다`);
    this.name = 'LeaseError';
  }
}

export interface EngineDeps {
  store: Store;
  adapters: Readonly<Record<string, AgentAdapter>>;
  paths: AppPaths;
  now?: () => number;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  /** 남은 에이전트 프로세스의 실행 파일 이름 (recover에서 PID 재사용 오판을 막는다) */
  processImage?: (pid: number) => string | undefined;
  /** E2E 러너 (기본: 자식 프로세스 + 설치된 Chrome) */
  e2e?: E2eDriver;
  /** PR 만들기 (기본: 설치된 gh) */
  pr?: PrDriver;
  /** 데스크톱 앱 첫 화면 찍기 (기본: Windows PrintWindow) */
  appWindow?: AppWindowDriver;
}

/** 다른 프로세스의 heartbeat가 이보다 오래되면 죽은 것으로 본다 */
export const LEASE_STALE_MS = 30_000;
/** 진행 중에 취소 요청을 확인하는 간격. heartbeat는 HEARTBEAT_TICKS번에 한 번 */
const TICK_MS = 1_000;
const HEARTBEAT_TICKS = 5;
/** 취소 사유 (다른 프로세스나 화면에서 요청) */
export const CANCEL_REASON = '취소 요청을 받음';
/** 사용 한도 재개 시각에서 조금 더 기다린다 (시계 차이와 한도 해제 지연) */
const RESUME_MARGIN_MS = 5_000;
/** PR 완료에서 원격 git(fetch, push)과 gh 호출의 시간 제한 */
const GIT_NETWORK_TIMEOUT_MS = 300_000;
const GH_TIMEOUT_MS = 120_000;
/** PR을 만들 원격 */
export const PR_REMOTE = 'origin';
/** 같은 단계의 인프라·에이전트 오류는 1회 자동 재시도 (설계 3.1절) */
const MAX_STAGE_FAILURES = 2;
/** 머지하려고 기본 브랜치를 합치는 횟수 한도 (기본 브랜치가 계속 앞으로 가면 사람에게) */
const MAX_SYNCS = 3;
/** 설계 복귀 최대 횟수 (설계 3.1절) */
export const MAX_DESIGN_RETURNS = 1;
/** 검사 로그에서 실패 항목을 찾을 때 읽는 끝부분 */
const CHECK_LOG_SCAN_BYTES = 2 * 1024 * 1024;
/** 검증자에게 주는 첫 화면 DOM 최대 길이 */
const DOM_MAX_CHARS = 30_000;

/** report-N.json의 e2e 절 */
interface E2eReport {
  url: string;
  devServerReadyMs: number;
  tests: { id: string; pass: boolean; error: string | null; durationMs: number; screenshot: string | null; consoleErrors: number }[];
  missing: string[];
  ignored: string[];
  /** 테스트를 쓸 때 검증자가 남긴 메모 */
  notes: string;
}

/** report-N.json의 window 절: 데스크톱 앱 첫 화면 (경로는 run 폴더 기준) */
type AppWindowReport = { command: string; log: string } & ({ screenshot: string; title: string; width: number; height: number; readyMs: number; blank: boolean } | { error: string });

type VerifyRun = { stop: AdvanceResult | undefined } | { data: VerifyOutput; model: string | null; verifierModifiedFiles: boolean; e2e?: E2eReport };

const isAbort = (e: unknown) => (e as { name?: string })?.name === 'AbortError';
const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** signal이 오면 바로 끝나는 대기 */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
const AGENT_IMAGES: Record<string, string> = { 'claude-code': 'claude.exe', codex: 'node.exe', antigravity: 'agy.exe' };

type AgentOutcome<T> =
  | { kind: 'ok'; data: T; result: AgentRunResult }
  | { kind: 'interrupted' }
  | { kind: 'limit'; resetAt?: number; detail: string; agent: string }
  | { kind: 'failed'; message: string };

/** 엔진이 에이전트를 부르는 역할 */
type EngineRole = 'design' | 'implement' | 'verify' | 'solo';

export type SoloAgent = (typeof SOLO_AGENTS)[number];
export const DEFAULT_SOLO_AGENT: SoloAgent = 'claude-code';

/** 단독 실행이 채점 기준으로 가져온 승인된 spec (설계 13절) */
export interface ImportedSpec {
  from: string;
  designRound: number;
  specMarkdown: string;
  criteria: Criterion[];
  /** 짝 의뢰의 커밋 형식 (단독 실행 에이전트에게는 형식 안내만 준다) */
  commit?: CommitStyle | null;
}

/** 역할별 시간 제한(초). 단독 실행은 설계와 구현을 혼자 하므로 둘을 더한다 */
function roleTimeoutSec(run: Run, role: EngineRole): number {
  const t = run.config.timeouts;
  return role === 'design' ? t.designSec : role === 'implement' ? t.implementSec : role === 'verify' ? t.verifySec : t.designSec + t.implementSec;
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function defaultProcessImage(pid: number): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  const m = /^"([^"]+)"/.exec(r.stdout?.trim() ?? '');
  return m?.[1];
}

function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/** 큰 로그 파일의 끝부분만 읽는다 */
function readTail(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

const trimTail = (s: string, n: number) => (s.length > n ? s.slice(-n) : s);
/** 검사 결과에 남기는 출력 끝부분 (구현 재시도 프롬프트에 넣음) */
const RETRY_TAIL_CHARS = 4_000;

/** 커밋에 있는 승인된 spec과 acceptance.json */
export function readSpec(cwd: string, commit: string, runDir: string): { specMarkdown: string; criteria: Criterion[]; designRound: number } {
  const spec = showFileAt(cwd, commit, `${runDir}/spec.md`);
  const acceptance = showFileAt(cwd, commit, `${runDir}/acceptance.json`);
  if (spec === null || acceptance === null) throw new Error(`승인된 spec을 찾을 수 없습니다: ${runDir}`);
  const a = JSON.parse(acceptance) as { criteria: Criterion[]; designRound?: number };
  return { specMarkdown: spec, criteria: a.criteria, designRound: a.designRound ?? 0 };
}

/**
 * 말 뒤에 붙은 구조화 출력(JSON)을 떼어 낸다. agy는 "…제출합니다.{"results":…}"처럼 말과 JSON을 한 메시지로 보낸다.
 * prose는 JSON 앞의 말('' 가능), hasJson은 JSON이 있었는지
 */
export function splitTrailingJson(text: string): { prose: string; hasJson: boolean } {
  const t = text.trim().replace(/\n?```\s*$/, '');
  for (let i = 0, tries = 0; i < t.length && tries < 40; i++) {
    const ch = t[i];
    if (ch !== '{' && ch !== '[') continue;
    tries++;
    try {
      JSON.parse(t.slice(i));
    } catch {
      continue;
    }
    return { prose: t.slice(0, i).replace(/```(?:json)?\s*$/, '').trim(), hasJson: true };
  }
  return { prose: text.trim(), hasJson: false };
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export class Engine {
  readonly store: Store;
  readonly paths: AppPaths;
  readonly #adapters: Readonly<Record<string, AgentAdapter>>;
  readonly #now: () => number;
  readonly #pid: number;
  readonly #isAlive: (pid: number) => boolean;
  readonly #processImage: (pid: number) => string | undefined;
  readonly #pr: PrDriver;
  /** 이 인스턴스에서 진행 중인 실행 (같은 프로세스에서 취소를 바로 전하려고) */
  readonly #active = new Map<string, AbortController>();
  readonly #e2e: E2eDriver;
  readonly #appWindow: AppWindowDriver;
  readonly #listeners = new Set<(e: StoredEvent) => void>();
  /** 활동 이벤트 묶기: 에이전트별 마지막 발행 */
  readonly #lastActivity = new Map<string, { activity: string; at: number }>();

  constructor(deps: EngineDeps) {
    this.store = deps.store;
    this.paths = deps.paths;
    this.#adapters = deps.adapters;
    this.#now = deps.now ?? Date.now;
    this.#pid = deps.pid ?? process.pid;
    this.#isAlive = deps.isAlive ?? defaultIsAlive;
    this.#processImage = deps.processImage ?? defaultProcessImage;
    this.#e2e = deps.e2e ?? new ChromeE2e();
    this.#appWindow = deps.appWindow ?? windowsAppCapture;
    this.#pr = deps.pr ?? new GhCli();
  }

  // ---------- 이벤트 ----------
  onEvent(listener: (e: StoredEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(runId: string, event: HqEvent): void {
    const stored = this.store.insertEvent(runId, event, this.#now());
    for (const l of this.#listeners) {
      try {
        l(stored);
      } catch {
        // 화면 쪽 오류가 엔진을 멈추지 않게 한다
      }
    }
  }

  #log(runId: string, level: 'info' | 'warn' | 'error', message: string): void {
    this.emit(runId, { type: 'log', level, message });
  }

  // ---------- 실행 만들기와 결정 ----------
  createRun(projectId: string, goal: string): Run {
    const project = this.store.getProject(projectId);
    if (!project) throw new Error(`프로젝트 없음: ${projectId}`);
    if (!goal.trim()) throw new Error('목표가 비어 있습니다');
    const id = this.#newRunId();
    // 브랜치 이름 규칙은 의뢰를 붙일 때의 것을 쓴다 (거래처 설정, 없으면 길드 설정)
    const config = { ...project.config, branch: project.config.branch ?? this.guildBranchNaming() };
    const run = this.store.insertRun({ id, projectId, goal: goal.trim(), config });
    this.emit(id, { type: 'run.status', status: 'queued' });
    return run;
  }

  /** 길드 기본 브랜치 이름 규칙 (길드 설정, 고르지 않았으면 AI 추천·날짜 없음) */
  guildBranchNaming(): BranchNaming {
    const r = BranchNamingSchema.safeParse(this.store.getSetting(BRANCH_NAMING_SETTING_KEY));
    return r.success ? r.data : { ...DEFAULT_BRANCH_NAMING };
  }

  setGuildBranchNaming(n: BranchNaming): BranchNaming {
    const r = BranchNamingSchema.safeParse(n);
    if (!r.success) throw new Error(formatZodError(r.error));
    this.store.setSetting(BRANCH_NAMING_SETTING_KEY, r.data);
    return r.data;
  }

  #newRunId(): string {
    const date = localDate(this.#now());
    let id = '';
    do id = `${date}-${Math.random().toString(16).slice(2, 6)}`;
    while (this.store.getRun(id));
    return id;
  }

  /**
   * 비교 실험의 단독 실행을 만든다 (설계 13절).
   * 설계가 승인된 파이프라인 실행에서 같은 목표, 같은 base 커밋, 같은 설정(검사, 검증 에이전트, 격리)을 쓰고,
   * 승인된 spec과 완료 기준은 채점용으로만 가져온다 (단독 실행 에이전트에게는 주지 않음).
   */
  createSoloRun(fromRunId: string, options: { agent?: string } = {}): Run {
    const from = this.#mustRun(fromRunId);
    if (from.kind !== 'pipeline') throw new Error(`파이프라인 실행이 아닙니다: ${from.id}`);
    if (!from.runDir || !from.baseCommit || !from.lastAppCommit) throw new Error(`설계가 승인되지 않은 실행입니다: ${from.id} (채점할 완료 기준이 없음)`);
    const agent = options.agent ?? DEFAULT_SOLO_AGENT;
    if (!(SOLO_AGENTS as readonly string[]).includes(agent)) throw new Error(`단독 실행 에이전트는 ${SOLO_AGENTS.join(', ')} 중 하나입니다: ${agent}`);
    if (!this.#adapters[agent]) throw new Error(`어댑터가 없습니다: ${agent}`);
    const project = this.#mustProject(from.projectId);
    const spec = readSpec(project.repoPath, from.lastAppCommit, from.runDir);
    const fromDesign = this.store.lastSucceededStage(from.id, 'design', from.designRound)?.output as DesignOutput | undefined;
    const imported: ImportedSpec = { from: from.id, designRound: spec.designRound, specMarkdown: spec.specMarkdown, criteria: spec.criteria, commit: fromDesign?.commit ?? null };
    const run = this.store.tx(() => {
      const id = this.#newRunId();
      this.store.insertRun({ id, projectId: from.projectId, goal: from.goal, kind: 'solo', config: from.config });
      const stage = this.store.startStage(id, 'design', 0);
      this.store.endStage(stage.id, 'succeeded', 'imported', { output: imported, detail: `${from.id}에서 승인된 기준을 가져옴 (채점용)` });
      return this.store.updateRun(id, { specFrom: from.id, soloAgent: agent, baseCommit: from.baseCommit, slug: from.slug });
    });
    this.emit(run.id, { type: 'run.status', status: 'queued' });
    return run;
  }

  /** 게이트 결정을 저장한다. 실제 반영은 다음 advance()에서 한다 */
  submitDecision(runId: string, gate: GateKind, decision: GateDecision): void {
    const run = this.#mustRun(runId);
    const expected = gateOf(run.status);
    if (expected !== gate) throw new Error(`지금은 ${gate} 결정을 받을 수 없습니다 (상태: ${run.status})`);
    if (gate === 'escalation') {
      const allowed = this.escalationOptions(runId);
      if (!allowed.includes(decision.action as EscalationAction)) throw new Error(`지금 고를 수 없는 행동입니다: ${decision.action} (가능: ${allowed.join(', ')})`);
    }
    if (gate === 'final' && decision.action === 'rework' && !('feedback' in decision && decision.feedback.trim())) throw new Error('고칠 점을 적어 주세요');
    if (gate === 'design' && decision.action === 'approve' && 'branch' in decision && decision.branch !== undefined) {
      const problem = this.checkBranch(runId, decision.branch);
      if (problem) throw new Error(`브랜치 이름: ${problem}`);
    }
    // 결정은 진행기가 이 실행을 다시 잡을 때 반영된다. 그 전에 또 결정하면 앞의 결정을 덮어 버리므로 받지 않는다
    if (this.store.pendingDecision(runId, gate, this.#gateRound(run, gate))) throw new Error('이미 결재했습니다. 이 의뢰의 차례가 오면 그 결재대로 이어 갑니다');
    this.store.insertDecision(runId, gate, this.#gateRound(run, gate), decision);
  }

  /** 결재는 했지만 아직 반영되지 않은 결정 (다른 의뢰가 진행 중이라 차례를 기다리는 동안) */
  decidedGate(runId: string): { gate: GateKind; action: string } | undefined {
    const run = this.#mustRun(runId);
    const gate = gateOf(run.status);
    if (!gate) return undefined;
    const pending = this.store.pendingDecision(runId, gate, this.#gateRound(run, gate));
    return pending ? { gate, action: (pending.decision as { action: string }).action } : undefined;
  }

  #gateRound(run: Run, gate: GateKind): number {
    return gate === 'design' ? run.designRound : gate === 'final' ? run.verifyRound : run.implAttempt;
  }

  // ---------- 진행 ----------
  async advance(runId: string, options: { signal?: AbortSignal } = {}): Promise<AdvanceResult> {
    this.#acquire(runId);
    // 바깥 신호(Ctrl+C)와 다른 프로세스의 취소 요청(hq cancel)을 한 신호로 모은다
    const inner = new AbortController();
    const onOuter = () => inner.abort();
    if (options.signal?.aborted) inner.abort();
    else options.signal?.addEventListener('abort', onOuter, { once: true });
    this.#active.set(runId, inner);
    let ticks = 0;
    const tick = setInterval(() => {
      if (++ticks % HEARTBEAT_TICKS === 0) this.store.heartbeat(runId, this.#pid, this.#now());
      if (!inner.signal.aborted && this.store.cancelRequested(runId)) inner.abort();
    }, TICK_MS);
    tick.unref();
    try {
      this.#cleanupStale(runId);
      for (;;) {
        const run = this.#mustRun(runId);
        if (run.cancelRequestedAt && !isTerminal(run.status)) return this.#cancel(run, CANCEL_REASON);
        if (inner.signal.aborted) return { runId, status: run.status, interrupted: true };
        const stop = await this.#step(run, inner.signal);
        if (stop) {
          // 단계가 취소 요청으로 멈췄으면 중단이 아니라 취소로 끝낸다
          const after = this.#mustRun(runId);
          if (after.cancelRequestedAt && !isTerminal(after.status)) return this.#cancel(after, CANCEL_REASON);
          return stop;
        }
      }
    } finally {
      clearInterval(tick);
      options.signal?.removeEventListener('abort', onOuter);
      this.#active.delete(runId);
      this.store.releaseLease(runId, this.#pid);
    }
  }

  /**
   * 취소 (설계 11절: 언제든, 자식 프로세스 트리 전체 종료).
   * 진행 중인 프로세스가 없으면(게이트, 일시정지, 중단 상태) 바로 취소한다.
   * 있으면 요청을 남기고, 그 프로세스가 에이전트·검사·개발 서버를 멈춘 뒤 취소한다.
   */
  requestCancel(runId: string): CancelResult {
    const run = this.#mustRun(runId);
    if (isTerminal(run.status)) return { state: 'finished', status: run.status };
    if (!run.cancelRequestedAt) this.store.updateRun(runId, { cancelRequestedAt: new Date(this.#now()).toISOString() });
    const active = this.#active.get(runId);
    if (active) {
      active.abort();
      return { state: 'requested', ownerPid: this.#pid };
    }
    if (!this.store.acquireLease(runId, this.#pid, this.#now(), LEASE_STALE_MS, this.#isAlive)) {
      return { state: 'requested', ownerPid: this.#mustRun(runId).ownerPid };
    }
    try {
      this.#cleanupStale(runId);
      this.#cancel(this.#mustRun(runId), CANCEL_REASON);
      return { state: 'cancelled' };
    } finally {
      this.store.releaseLease(runId, this.#pid);
    }
  }

  /**
   * 사용 한도로 멈춘 실행을 재개 시각까지 기다린다 (개발용 CLI의 자동 재개, 설계 11절).
   * ready면 advance()로 이어 간다. 다른 곳에서 취소하거나 재개하면 changed,
   * 재개 시각을 모르면 manual(사람이 재개).
   */
  async waitForResume(runId: string, o: { signal?: AbortSignal; pollMs?: number; marginMs?: number } = {}): Promise<ResumeWait> {
    const pollMs = o.pollMs ?? 1_000;
    const margin = o.marginMs ?? RESUME_MARGIN_MS;
    for (;;) {
      if (o.signal?.aborted) return 'aborted';
      const run = this.#mustRun(runId);
      if (run.status !== 'paused_usage_limit') return 'changed';
      if (!run.pausedUntil) return 'manual';
      const left = run.pausedUntil + margin - this.#now();
      if (left <= 0) return 'ready';
      await delay(Math.min(pollMs, left), o.signal);
    }
  }

  /** 죽은 프로세스가 남긴 단계를 중단 처리하고 남은 에이전트 프로세스를 정리한다 */
  recover(runId: string): { interruptedStages: number; killed: number[] } {
    this.#acquire(runId);
    try {
      return this.#cleanupStale(runId);
    } finally {
      this.store.releaseLease(runId, this.#pid);
    }
  }

  #acquire(runId: string): void {
    if (!this.store.acquireLease(runId, this.#pid, this.#now(), LEASE_STALE_MS, this.#isAlive)) {
      throw new LeaseError(runId, this.#mustRun(runId).ownerPid);
    }
  }

  #cleanupStale(runId: string): { interruptedStages: number; killed: number[] } {
    const killed: number[] = [];
    for (const a of this.store.openAttempts(runId)) {
      if (a.pid && this.#isAlive(a.pid)) {
        const image = this.#processImage(a.pid)?.toLowerCase();
        const expected = AGENT_IMAGES[a.agent];
        if (image && expected && image === expected) {
          spawnSync('taskkill', ['/PID', String(a.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          killed.push(a.pid);
        }
      }
      this.store.endAttempt(a.id, { outcome: 'interrupted', error: '이전 프로세스가 끝나지 않은 채 남음', durationMs: Math.max(0, this.#now() - Date.parse(a.startedAt)) });
    }
    const running = this.store.listStages(runId).filter((s) => s.status === 'running');
    for (const s of running) this.store.endStage(s.id, 'interrupted', 'interrupted', { detail: '이전 hq 프로세스가 중단됨' });
    if (running.length || killed.length) {
      this.#log(runId, 'warn', `이전 프로세스가 남긴 단계 ${running.length}개를 중단 처리했습니다${killed.length ? `, 에이전트 프로세스 ${killed.join(', ')} 종료` : ''}`);
    }
    return { interruptedStages: running.length, killed };
  }

  async #step(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    switch (run.status) {
      case 'queued':
        if (run.kind === 'solo') this.#prepareSolo(run);
        else this.#prepare(run);
        return undefined;
      case 'designing':
        return this.#design(run, signal);
      case 'awaiting_design_approval':
        return this.#applyDesignDecision(run);
      case 'implementing':
        return this.#implement(run, signal);
      case 'checking':
        return this.#checks(run, signal);
      case 'verifying':
        return this.#verify(run, signal);
      case 'awaiting_final_approval':
        return this.#applyFinalDecision(run);
      case 'completing':
        return this.#complete(run, signal);
      case 'paused_usage_limit':
        return this.#resumeFromPause(run);
      case 'escalated':
        return this.#applyEscalationDecision(run);
      default:
        return { runId: run.id, status: run.status };
    }
  }

  // ---------- 상태 전이 ----------
  #move(run: Run, to: RunStatus, patch: RunPatch = {}, reason?: string): Run {
    assertTransition(run.status, to);
    const next = this.store.transition(run.id, run.status, to, {
      ...(run.status === 'escalated' ? { escalation: null } : {}),
      ...patch,
      statusReason: reason ?? null,
      ...(isTerminal(to) ? { finishedAt: new Date(this.#now()).toISOString() } : {}),
    });
    this.emit(run.id, { type: 'run.status', status: to, from: run.status, ...(reason ? { reason } : {}) });
    const gate = gateOf(to);
    if (gate) this.emit(run.id, { type: 'gate.waiting', gate, round: this.#gateRound(next, gate), ...(reason ? { reason } : {}) });
    return next;
  }

  #escalate(run: Run, reason: string, kind: EscalationInfo['kind']): AdvanceResult {
    const next = this.#move(run, 'escalated', { escalation: { from: run.status, kind } }, reason);
    return { runId: run.id, status: next.status, gate: 'escalation', reason };
  }

  #waiting(run: Run, gate: GateKind): AdvanceResult {
    return { runId: run.id, status: run.status, gate, ...(run.statusReason ? { reason: run.statusReason } : {}) };
  }

  #cancel(run: Run, reason: string): AdvanceResult {
    const next = this.#move(run, 'cancelled', {}, reason);
    this.#cleanupWorktree(next);
    return { runId: run.id, status: 'cancelled', reason };
  }

  /** 실패·취소한 실행은 worktree만 정리하고 브랜치는 남긴다 (설계 9절) */
  #cleanupWorktree(run: Run): void {
    if (!run.worktreePath) return;
    const project = this.store.getProject(run.projectId);
    if (project && existsSync(run.worktreePath)) this.#removeWorktree(run, project.repoPath);
  }

  /** worktree 정리는 뒷정리라서 실패해도 실행을 멈추지 않는다. 남은 폴더는 경고로 알린다 */
  #removeWorktree(run: Run, repo: string): void {
    if (!run.worktreePath) return;
    try {
      removeWorktree(repo, run.worktreePath);
    } catch (e) {
      gitRaw(repo, ['worktree', 'prune']);
      this.#log(run.id, 'warn', `worktree를 지우지 못했습니다 (${e instanceof Error ? e.message : String(e)}). 다른 프로세스가 쓰고 있을 수 있습니다. 나중에 직접 지우세요: ${run.worktreePath}`);
    }
  }

  /** 단계가 실패했을 때: 1회 자동 재시도, 또 실패하면 사람에게 */
  #stageFailed(run: Run, stage: Stage, message: string, kind: EscalationInfo['kind'] = 'stage_error'): AdvanceResult | undefined {
    this.store.endStage(stage.id, 'failed', 'error', { detail: message });
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome: 'error', detail: message });
    const failures = this.store.countStageErrors(run.id, stage.kind, stage.round, run.stageFloor);
    if (failures < MAX_STAGE_FAILURES) {
      this.#log(run.id, 'warn', `${stage.kind} 단계 오류, 한 번 더 시도합니다: ${message}`);
      return undefined;
    }
    return this.#escalate(run, `${STAGE_LABEL[stage.kind]} 단계가 ${failures}번 실패했습니다: ${message}`, kind);
  }

  #interrupted(run: Run, stage: Stage): AdvanceResult {
    this.store.endStage(stage.id, 'interrupted', 'interrupted');
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome: 'interrupted' });
    return { runId: run.id, status: run.status, interrupted: true };
  }

  #paused(run: Run, stage: Stage, limit: { resetAt?: number; detail: string; agent: string }): AdvanceResult {
    this.store.endStage(stage.id, 'failed', 'limit', { detail: limit.detail });
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome: 'limit', detail: limit.detail });
    // 이미 지난 재개 시각으로 자동 재개하면 곧바로 다시 막혀 되풀이된다. 그때는 사람이 재개한다
    const resetAt = limit.resetAt && limit.resetAt > this.#now() ? limit.resetAt : undefined;
    if (limit.resetAt && !resetAt) this.#log(run.id, 'warn', `${limit.agent} 한도의 재개 시각(${new Date(limit.resetAt).toLocaleString()})이 이미 지났습니다. 자동으로 재개하지 않습니다`);
    const next = this.#move(run, 'paused_usage_limit', { pausedFrom: run.status, pausedUntil: resetAt ?? null }, limit.detail);
    this.emit(run.id, { type: 'limit.paused', agent: limit.agent, ...(resetAt ? { resetAt } : {}) });
    return { runId: run.id, status: next.status, reason: limit.detail };
  }

  #resumeFromPause(run: Run): AdvanceResult | undefined {
    if (run.pausedUntil && this.#now() < run.pausedUntil) {
      return { runId: run.id, status: run.status, reason: `재개 가능 시각: ${new Date(run.pausedUntil).toLocaleString()}` };
    }
    const to = run.pausedFrom ?? 'designing';
    this.#move(run, to, { pausedFrom: null, pausedUntil: null });
    this.emit(run.id, { type: 'limit.resumed' });
    return undefined;
  }

  // ---------- 준비: detached worktree (설계 5.1절) ----------
  #prepare(run: Run): void {
    const project = this.#mustProject(run.projectId);
    const stage = this.store.startStage(run.id, 'prepare', 0);
    this.emit(run.id, { type: 'stage.started', stage: 'prepare', round: 0 });
    const worktree = run.worktreePath ?? this.paths.worktree(project.id, run.id);
    let base = run.baseCommit;
    if (!(existsSync(worktree) && gitRaw(worktree, ['rev-parse', 'HEAD']).code === 0)) {
      rmSync(worktree, { recursive: true, force: true });
      gitRaw(project.repoPath, ['worktree', 'prune']);
      base = git(project.repoPath, 'rev-parse', `refs/heads/${project.defaultBranch}`);
      mkdirSync(path.dirname(worktree), { recursive: true });
      addWorktreeDetached(project.repoPath, worktree, base);
    }
    base ??= headCommit(worktree);
    this.store.endStage(stage.id, 'succeeded', 'ok', { output: { worktree, base } });
    this.emit(run.id, { type: 'stage.ended', stage: 'prepare', round: 0, outcome: 'ok' });
    this.#move(run, 'designing', { worktreePath: worktree, baseCommit: base, lastAppCommit: base, designRound: Math.max(run.designRound, 1) });
  }

  /** 단독 실행 준비: 파이프라인과 같은 base에서 worktree와 브랜치(파이프라인 브랜치 이름 + -solo)를 만든다 */
  #prepareSolo(run: Run): void {
    const project = this.#mustProject(run.projectId);
    const base = run.baseCommit as string;
    const stage = this.store.startStage(run.id, 'prepare', 0);
    this.emit(run.id, { type: 'stage.started', stage: 'prepare', round: 0 });
    const worktree = run.worktreePath ?? this.paths.worktree(project.id, run.id);
    if (!(existsSync(worktree) && gitRaw(worktree, ['rev-parse', 'HEAD']).code === 0)) {
      rmSync(worktree, { recursive: true, force: true });
      gitRaw(project.repoPath, ['worktree', 'prune']);
      mkdirSync(path.dirname(worktree), { recursive: true });
      addWorktreeDetached(project.repoPath, worktree, base);
    }
    let { branch, runDir } = run;
    if (!branch || !runDir) {
      const date = localDate(this.#now());
      const slug = run.slug ?? 'goal';
      // 비교할 파이프라인 브랜치 이름에 -solo를 붙인다 (없으면 의뢰의 규칙대로)
      const from = run.specFrom ? this.store.getRun(run.specFrom) : undefined;
      const naming = run.config.branch ?? LEGACY_BRANCH_NAMING;
      const base = from?.branch ? `${from.branch}-solo` : composeBranch(naming, { date, slug: `${slug}-solo` });
      branch = uniqueBranch(project.repoPath, base, { defaultBranch: project.defaultBranch }) ?? uniqueBranch(project.repoPath, `${slug}-solo-${run.id}`) ?? `hq/${run.id}-solo`;
      runDir = this.#newRunDir(project.id, project.repoPath, `${date}-${slug}-solo`);
    }
    if (currentBranch(worktree) !== branch) {
      if (branchExists(project.repoPath, branch)) git(worktree, 'switch', '-q', branch);
      else git(worktree, 'switch', '-q', '-c', branch);
    }
    this.store.endStage(stage.id, 'succeeded', 'ok', { output: { worktree, base, branch } });
    this.emit(run.id, { type: 'stage.ended', stage: 'prepare', round: 0, outcome: 'ok' });
    this.#move(run, 'implementing', { worktreePath: worktree, lastAppCommit: base, branch, runDir });
  }

  // ---------- 설계 ----------
  async #design(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    const round = run.designRound;
    const stage = this.#startStage(run, 'design', round, 'design');
    const previous = round > 1 ? (this.store.lastSucceededStage(run.id, 'design', round - 1)?.output as DesignOutput | undefined) : undefined;
    const last = round > 1 ? this.#lastDecision(run.id, 'design', round - 1) : undefined;
    const revise = last?.action === 'revise' ? last : undefined;
    // 검증의 스펙 결함이나 길드장 메모로 다시 설계할 때 (승인할 때까지 유지)
    const input = run.stageInput.design;
    const feedback = [revise?.feedback ?? '', input?.feedback ?? ''].filter((f) => f.trim()).join('\n\n');
    const prompt = designPrompt({
      goal: run.goal,
      guidelines: this.#guidelines(run),
      checks: run.config.checks,
      e2eAvailable: run.config.devServer !== null,
      e2eTestSec: run.config.timeouts.e2eTestSec,
      appWindow: run.config.desktopApp != null,
      ...(previous ? { previous } : {}),
      ...(revise ? { answers: revise.answers } : {}),
      ...(feedback ? { feedback } : {}),
      ...(input?.specDefects.length ? { specDefects: input.specDefects } : {}),
      implemented: run.implAttempt > 0,
      ...this.#branchPromptInput(run),
      recentCommits: this.#recentCommits(run),
    });
    const r = await this.#runAgent(run, stage, 'design', prompt, DesignOutputSchema, 'read-only', signal);
    if (r.kind === 'interrupted') return this.#interrupted(run, stage);
    if (r.kind === 'limit') return this.#paused(run, stage, r);
    if (r.kind === 'failed') return this.#stageFailed(run, stage, r.message);
    const design = this.#checkDesign(run, r.data);
    if (typeof design === 'string') return this.#stageFailed(run, stage, design);

    const gateDir = this.paths.run(run.id).gate;
    mkdirSync(gateDir, { recursive: true });
    writeFileSync(path.join(gateDir, `design-r${round}.json`), JSON.stringify(design, null, 2));
    writeFileSync(path.join(gateDir, `spec-r${round}.md`), design.specMarkdown);
    this.store.tx(() => {
      this.#endStage(run, stage, 'ok', design);
      this.emit(run.id, { type: 'artifact.handoff', from: run.config.roles.design, to: 'guild-master', artifact: 'spec', ref: path.join(gateDir, `spec-r${round}.md`) });
      this.#move(run, 'awaiting_design_approval');
    });
    return undefined;
  }

  /** 앱이 보증해야 하는 규칙: e2e는 개발 서버가 있을 때만, ID 중복 없음 */
  #checkDesign(run: Run, d: DesignOutput): DesignOutput | string {
    const ids = d.criteria.map((c) => c.id);
    if (new Set(ids).size !== ids.length) return `완료 기준 ID가 중복됩니다: ${ids.join(', ')}`;
    if (run.config.devServer === null && d.criteria.some((c) => c.verify === 'e2e')) {
      // 개발 서버가 없으면 e2e를 review로 바꿔 진행한다 (설계자가 규칙을 어긴 경우)
      this.#log(run.id, 'warn', '개발 서버가 없는데 e2e 기준이 있어 review로 바꿨습니다');
      return { ...d, criteria: d.criteria.map((c) => (c.verify === 'e2e' ? { ...c, verify: 'review' as const } : c)) };
    }
    return d;
  }

  #lastDecision(runId: string, gate: GateKind, round: number): GateDecision | undefined {
    const row = this.store.db
      .prepare('SELECT decision_json FROM decisions WHERE run_id = ? AND gate = ? AND round = ? AND consumed = 1 ORDER BY id DESC LIMIT 1')
      .get(runId, gate, round) as { decision_json: string } | undefined;
    return row ? (JSON.parse(row.decision_json) as GateDecision) : undefined;
  }

  #applyDesignDecision(run: Run): AdvanceResult | undefined {
    const pending = this.store.pendingDecision(run.id, 'design', run.designRound);
    if (!pending) return this.#waiting(run, 'design');
    this.store.consumeDecision(pending.id);
    const d = pending.decision as DesignDecision;
    this.emit(run.id, { type: 'gate.decided', gate: 'design', round: run.designRound, action: d.action });
    if (d.action === 'cancel') return this.#cancel(run, '설계 결재에서 취소');
    if (d.action === 'revise') {
      this.#move(run, 'designing', { designRound: run.designRound + 1 });
      return undefined;
    }
    return this.#approveDesign(run, d.slug, d.branch);
  }

  /** AI 추천이면 설계 담당에게 저장소가 쓰는 접두사를 알려 준다 (앱이 만든 브랜치는 빼고) */
  #branchPromptInput(run: Run): { branchPrefixes?: { prefix: string; count: number }[] } {
    if ((run.config.branch ?? LEGACY_BRANCH_NAMING).prefix !== 'ai' || run.branch) return {};
    const project = this.#mustProject(run.projectId);
    return { branchPrefixes: repoBranchPrefixes(project.repoPath, { exclude: this.#appBranches(project.id) }) };
  }

  /** 설계 담당이 커밋 형식 관례를 읽게: 작업을 시작한 커밋까지 사람이 남긴 최근 커밋 제목 (결정 47) */
  #recentCommits(run: Run): { branch: string; subjects: string[] } {
    const project = this.#mustProject(run.projectId);
    return { branch: project.defaultBranch, subjects: recentHumanSubjects(project.repoPath, run.baseCommit ?? `refs/heads/${project.defaultBranch}`) };
  }

  #appBranches(projectId: string): string[] {
    return this.store.listRuns({ projectId, limit: 10_000 }).flatMap((r) => (r.branch ? [r.branch] : []));
  }

  /** 의뢰의 규칙대로 만든 브랜치 이름. 겹치면 -2, -3 … 붙이고, 접두사 때문에 만들 수 없으면(같은 이름의 브랜치가 있음) 접두사를 이름에 넣는다 */
  #suggestBranch(run: Run, design: DesignOutput, slug: string): string {
    const project = this.#mustProject(run.projectId);
    const naming = run.config.branch ?? LEGACY_BRANCH_NAMING;
    const date = localDate(this.#now());
    const first = composeBranch(naming, { aiPrefix: design.branchPrefix, date, slug });
    const rest = naming.date ? `${date}-${slug}` : slug;
    const candidates = [first, first.replace(/\//g, '-'), rest, `${rest}-${run.id}`];
    for (const c of candidates) {
      const u = uniqueBranch(project.repoPath, c, { defaultBranch: project.defaultBranch });
      if (u) return u;
    }
    return `hq/${run.id}`;
  }

  /** 기록 폴더(.headquarters/runs/<이름>): 브랜치와 따로, 이 거래처의 다른 의뢰나 기본 브랜치의 기록과 겹치지 않게 */
  #newRunDir(projectId: string, repoPath: string, stem: string): string {
    const used = new Set(this.store.listRuns({ projectId, limit: 10_000 }).flatMap((r) => (r.runDir ? [r.runDir] : [])));
    for (let n = 1; ; n++) {
      const name = n === 1 ? stem : `${stem}-${n}`;
      const dir = `.headquarters/runs/${name}`;
      if (!used.has(dir) && !existsSync(path.join(repoPath, '.headquarters', 'runs', name))) return dir;
    }
  }

  /** 설계 결재에서 고친 브랜치 이름을 쓸 수 있는지. 쓸 수 있으면 null */
  checkBranch(runId: string, name: string): string | null {
    const run = this.#mustRun(runId);
    if (run.branch) return run.branch === name ? null : '이미 만든 브랜치는 바꿀 수 없습니다';
    const project = this.#mustProject(run.projectId);
    return branchProblem(project.repoPath, name, { defaultBranch: project.defaultBranch })?.message ?? null;
  }

  #approveDesign(run: Run, slugOverride: string | undefined, branchOverride: string | undefined): AdvanceResult | undefined {
    const design = this.store.lastSucceededStage(run.id, 'design', run.designRound)?.output as DesignOutput | undefined;
    if (!design) return this.#escalate(run, '승인할 설계 출력이 없습니다', 'stage_error');
    const wt = this.#worktree(run);
    let { branch, runDir, slug } = run;
    if (!branch || !runDir) {
      const project = this.#mustProject(run.projectId);
      const date = localDate(this.#now());
      if (branchOverride) {
        // 결재 때 확인했지만 그사이 같은 이름이 생겼으면 -2 …, 그래도 안 되면 규칙대로
        slug = slugFromBranch(branchOverride) ?? design.slug;
        branch = uniqueBranch(project.repoPath, branchOverride, { defaultBranch: project.defaultBranch }) ?? this.#suggestBranch(run, design, slug);
      } else {
        slug = slugOverride ?? design.slug;
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(`slug는 영어 소문자 kebab-case여야 합니다: ${slug}`);
        branch = this.#suggestBranch(run, design, slug);
      }
      runDir = this.#newRunDir(project.id, project.repoPath, `${date}-${slug}`);
      git(wt, 'switch', '-q', '-c', branch);
    }
    const dir = path.join(wt, runDir);
    mkdirSync(dir, { recursive: true });
    // 저장소에 커밋하는 글에는 이 컴퓨터의 경로(사용자 이름이 든 앱 데이터·홈 폴더)를 가린다
    const mask = this.#repoMask(wt);
    writeFileSync(path.join(dir, 'spec.md'), mask.text(design.specMarkdown.endsWith('\n') ? design.specMarkdown : `${design.specMarkdown}\n`));
    const acceptance = {
      runId: run.id,
      goal: run.goal,
      designRound: run.designRound,
      criteria: design.criteria,
      openQuestions: design.openQuestions.map((q) => ({ ...q, decision: q.proposal })),
    };
    writeFileSync(path.join(dir, 'acceptance.json'), `${JSON.stringify(mask.deep(acceptance), null, 2)}\n`);
    const first = run.lastAppCommit === run.baseCommit;
    const message = this.#recordMessage(run, { kind: 'spec', revised: !first }, ['design']);
    const commit = commitPaths(wt, [runDir], message) ?? headCommit(wt);
    // 구현 뒤에 설계로 돌아왔으면: 재시도 횟수는 0부터, Codex는 새 스레드, 코드는 그대로 (설계 3.2절)
    const respec = run.implAttempt > 0;
    const stageInput: StageInput = respec ? { implement: { kind: 'respec' } } : {};
    this.#move(run, 'implementing', {
      slug,
      branch,
      runDir,
      lastAppCommit: commit,
      stageInput,
      ...(respec ? { implRetries: 0, implSessionId: null } : {}),
    });
    this.emit(run.id, { type: 'artifact.handoff', from: 'guild-master', to: run.config.roles.implement, artifact: 'spec', ref: `${runDir}/spec.md` });
    return undefined;
  }

  // ---------- 구현 ----------
  async #implement(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    if (!run.setupDone) {
      const stop = await this.#setup(run, signal);
      if (stop !== 'done') return stop;
      run = this.#mustRun(run.id);
    }
    if (run.implAttempt === 0) {
      const stop = await this.#baseline(run, signal);
      if (stop !== 'done') return stop;
      run = this.#mustRun(run.id);
    }
    const last = this.store.lastStage(run.id, 'implement');
    // 이전 구현이 성공했거나 처음이면 새 회차, 중단·실패한 회차는 같은 번호로 이어 간다
    const newAttempt = run.implAttempt === 0 || !last || last.round !== run.implAttempt || last.status === 'succeeded';
    if (newAttempt) run = this.store.updateRun(run.id, { implAttempt: run.implAttempt + 1 });
    const attempt = run.implAttempt;
    if (run.kind === 'solo') return this.#solo(run, newAttempt, signal);
    const input = run.stageInput.implement;
    const retry = input && input.kind !== 'respec' ? this.#retryInput(input, run) : undefined;
    const sync = input?.kind === 'sync' ? input : undefined;
    // 합치다 충돌한 경우: 중단 뒤나 에이전트가 합치기를 취소한 뒤라면 다시 합쳐 충돌 상태로 맡긴다
    if (sync?.conflicts.length) {
      const wt = this.#worktree(run);
      if (!mergeInProgress(wt) && !isAncestor(wt, sync.target, 'HEAD')) gitRaw(wt, ['merge', '--no-ff', '--no-edit', sync.target]);
    }
    // 이어 가기: 같은 회차가 중단·실패했으면 같은 세션. 재시도·합치기: Codex 자기 스레드(설계 6절). 설계 복귀 뒤: 새 스레드
    const mode = !newAttempt && run.implSessionId ? 'continue' : sync ? 'sync' : retry ? 'retry' : input?.kind === 'respec' ? 'respec' : 'new';
    const resumeSessionId = (mode === 'continue' || mode === 'retry' || mode === 'sync') && run.implSessionId ? run.implSessionId : undefined;
    const stage = this.#startStage(run, 'implement', attempt, 'implement');
    const spec = this.#approvedSpec(run);
    const prompt = implementPrompt({
      specMarkdown: spec.specMarkdown,
      criteria: spec.criteria,
      checks: run.config.checks,
      guidelines: this.#guidelines(run),
      runDir: run.runDir as string,
      mode,
      ...(retry ? { retry } : {}),
      baselineFailures: this.#baselineFailures(run),
      ...(run.config.devServer && spec.criteria.some((c) => c.verify === 'e2e') ? { devServer: run.config.devServer } : {}),
      commitGuide: this.#commitStyle(run).guide,
    });
    const r = await this.#runAgent(run, stage, 'implement', prompt, ImplementOutputSchema, 'workspace-write', signal, resumeSessionId ? { resumeSessionId } : {});
    if (r.kind === 'interrupted') return this.#interrupted(run, stage);
    if (r.kind === 'limit') return this.#paused(run, stage, r);
    if (r.kind === 'failed') return this.#stageFailed(run, stage, r.message);

    const err = this.#afterImplement(run.id, stage, r.data, r.result.sessionId, sync?.conflicts.length ? sync : undefined);
    if (err) return this.#stageFailed(run, stage, err, 'merge');
    return undefined;
  }

  /**
   * 구현이 끝난 뒤: 보호 파일 복구, 앱 커밋, 검사로.
   * sync: 기본 브랜치를 합치다 충돌한 것을 구현 담당이 해결함. 두 부모를 둔 커밋으로 합치기를 마무리한다. 마무리할 수 없으면 오류 문구
   */
  #afterImplement(
    runId: string,
    stage: Stage,
    data: Record<string, unknown> & { commitTitle: string; commitBody: string },
    sessionId: string | undefined,
    sync?: { target: string; conflicts: string[] },
  ): string | undefined {
    const run = this.#mustRun(runId);
    const wt = this.#worktree(run);
    // 구현 담당이 쓴 제목과 본문 (비었으면 의뢰 제목), 끝 표기는 앱이 붙인다
    const message = this.#commitMessage(run, {
      title: commitTitle(data.commitTitle) || this.#commitStyle(run).title,
      body: commitBody(data.commitBody),
      roles: [run.kind === 'solo' ? 'solo' : 'implement'],
    });
    let integrity: { protectedFilesModified: boolean; agentCommitted: boolean };
    let commit: string | null;
    if (sync) {
      const agentMerged = headCommit(wt) !== run.lastAppCommit && isAncestor(wt, sync.target, 'HEAD');
      if (!mergeInProgress(wt) && !agentMerged) return '합치기가 취소되어 기본 브랜치의 변경이 빠졌습니다 (git merge --abort 등). 다시 합쳐서 맡깁니다';
      // 보호 파일은 "두 쪽을 합친 상태"와 비교한다 (기본 브랜치에서 온 다른 의뢰의 기록은 그대로 둔다)
      integrity = this.#protectAfterImplement(run, mergeTree(wt, run.lastAppCommit as string, sync.target) ?? undefined);
      const left = filesWithConflictMarkers(wt, sync.conflicts);
      if (left.length) return `충돌 표시가 남아 있습니다: ${left.join(', ')}`;
      commit = commitMerge(wt, message, sync.target, { exclude: run.setupExcludes });
    } else {
      integrity = this.#protectAfterImplement(run);
      commit = commitAll(wt, message, { exclude: run.setupExcludes });
    }
    if (!commit) this.#log(run.id, 'warn', `구현 ${stage.round}회차에서 바뀐 파일이 없습니다`);
    this.store.tx(() => {
      const { implement: _done, ...rest } = run.stageInput;
      const next = this.store.updateRun(run.id, { lastAppCommit: commit ?? run.lastAppCommit, stageInput: rest, ...(sessionId ? { implSessionId: sessionId } : {}) });
      this.#endStage(run, stage, 'ok', { ...data, integrity, commit });
      this.emit(run.id, { type: 'artifact.handoff', from: this.#agentFor(run, run.kind === 'solo' ? 'solo' : 'implement'), to: 'checks', artifact: 'build', ...(commit ? { ref: commit } : {}) });
      this.#move(next, 'checking');
    });
    return undefined;
  }

  /** 단독 실행: 원래 목표만 주고 한 번에 끝까지 (재시도 없음). 중단·오류 뒤에는 같은 세션으로 이어 간다 */
  async #solo(run: Run, newAttempt: boolean, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    const mode = !newAttempt && run.implSessionId ? 'continue' : 'new';
    const stage = this.#startStage(run, 'implement', run.implAttempt, 'solo');
    const prompt = soloPrompt({
      goal: run.goal,
      guidelines: this.#guidelines(run),
      checks: run.config.checks,
      baselineFailures: this.#baselineFailures(run),
      ...(run.config.devServer ? { devServer: run.config.devServer } : {}),
      mode,
      // 설계 담당의 안내에는 명세에 맞춘 예시가 들어 있다. 단독 실행에는 저장소 기록만 준다
      commitGuide: guideFromHistory(this.#recentCommits(run).subjects),
    });
    const r = await this.#runAgent(run, stage, 'solo', prompt, SoloOutputSchema, 'workspace-write', signal, mode === 'continue' && run.implSessionId ? { resumeSessionId: run.implSessionId } : {});
    if (r.kind !== 'ok') return this.#agentStop(run, stage, r);
    this.#afterImplement(run.id, stage, r.data, r.result.sessionId);
    return undefined;
  }

  #retryInput(input: Exclude<ImplementInput, { kind: 'respec' }>, run: Run): RetryInput {
    if (input.kind === 'sync') return { kind: 'sync', defaultBranch: this.#mustProject(run.projectId).defaultBranch, commits: input.commits, conflicts: input.conflicts, checks: input.checks };
    if (input.kind === 'feedback') return { kind: 'feedback', feedback: input.feedback };
    return input.kind === 'checks' ? { kind: 'checks', checks: input.checks } : { kind: 'verify', failures: input.failures };
  }

  #baselineKey(run: Run): [string, string, string] {
    return [run.projectId, run.baseCommit as string, checksConfigHash(run.config.setupCommand, run.config.checks)];
  }

  /** 기준선: 첫 구현 직전에 base 상태에서 검사를 한 번 돌린다. 같은 base와 같은 검사 설정이면 재사용 (설계 7.1절) */
  async #baseline(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined | 'done'> {
    if (run.config.checks.length === 0) return 'done';
    const key = this.#baselineKey(run);
    if (this.store.getBaseline(...key)) {
      if (!this.store.lastSucceededStage(run.id, 'baseline')) {
        const stage = this.#startStage(run, 'baseline', 0);
        this.#endStage(run, stage, 'cached', { cached: true });
      }
      return 'done';
    }
    const stage = this.#startStage(run, 'baseline', 0);
    const outcomes: CheckOutcome[] = [];
    for (const c of run.config.checks) {
      const o = await this.#runCheck(run, c.name, c.command, `baseline-${c.name}.log`, signal);
      if (o === 'cancelled') return this.#interrupted(run, stage);
      outcomes.push(o);
      this.emit(run.id, { type: 'check.result', name: c.name, passed: o.exitCode === 0 && !o.timedOut, exitCode: o.exitCode, durationMs: o.durationMs, baseline: true });
    }
    this.store.putBaseline(...key, run.id, outcomes.map((o) => ({ ...o, tail: trimTail(o.tail, 2000) })));
    const failing = outcomes.filter((o) => o.exitCode !== 0 || o.timedOut);
    if (failing.length) this.#log(run.id, 'info', `기준선에서 이미 실패하는 검사: ${failing.map((o) => `${o.name}(${o.failures.length ? `${o.failures.length}개 항목` : '항목 해석 못함'})`).join(', ')}`);
    this.#endStage(run, stage, failing.length ? 'failing' : 'ok', outcomes.map(({ tail: _t, ...o }) => o));
    return 'done';
  }

  #baselineFailures(run: Run): BaselineFailure[] {
    if (!run.baseCommit) return [];
    const baseline = this.store.getBaseline(...this.#baselineKey(run)) ?? [];
    return baseline.filter((b) => b.exitCode !== 0 || b.timedOut).map((b) => ({ name: b.name, failures: b.failures, unparsed: !b.parsed }));
  }

  async #runCheck(run: Run, name: string, command: string, logName: string, signal: AbortSignal | undefined): Promise<CheckOutcome | 'cancelled'> {
    const wt = this.#worktree(run);
    const r = await runShellCommand({
      command,
      cwd: wt,
      logFile: path.join(this.paths.run(run.id).checks, logName),
      timeoutMs: run.config.timeouts.checkSec * 1000,
      ...(signal ? { signal } : {}),
    });
    if (r.cancelled) return 'cancelled';
    const full = existsSync(r.logFile) ? readTail(r.logFile, CHECK_LOG_SCAN_BYTES) : r.tail;
    const { failures, parsed } = r.exitCode === 0 ? { failures: [], parsed: false } : extractFailures(full, wt);
    return { name, command, exitCode: r.exitCode, timedOut: r.timedOut, failures, parsed, tail: r.tail, durationMs: r.durationMs, logFile: r.logFile };
  }

  /** 설치 명령 (worktree에는 의존성이 없음, 설계 7.1절) */
  async #setup(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined | 'done'> {
    const command = run.config.setupCommand;
    if (!command) {
      this.store.updateRun(run.id, { setupDone: true });
      return 'done';
    }
    const stage = this.#startStage(run, 'setup', 0);
    const wt = this.#worktree(run);
    const r = await runShellCommand({
      command,
      cwd: wt,
      logFile: path.join(this.paths.run(run.id).checks, `setup-s${stage.id}.log`),
      timeoutMs: run.config.timeouts.setupSec * 1000,
      ...(signal ? { signal } : {}),
    });
    if (r.cancelled) return this.#interrupted(run, stage);
    if (r.exitCode !== 0) {
      return this.#stageFailed(run, stage, `설치 명령 실패 (${r.timedOut ? '시간 초과' : `종료 코드 ${r.exitCode}`}): ${oneLine(r.tail, 300)}`);
    }
    // 설치가 만든 추적되지 않는 경로(예: node_modules/)는 커밋하지 않는다
    const excludes = git(wt, 'status', '--porcelain=v1', '--untracked-files=normal')
      .split('\n')
      .filter((l) => l.startsWith('?? '))
      .map((l) => l.slice(3).replace(/^"|"$/g, '').replace(/\/$/, ''));
    this.store.updateRun(run.id, { setupDone: true, setupExcludes: excludes });
    this.#endStage(run, stage, 'ok', { command, durationMs: r.durationMs, excludes });
    return 'done';
  }

  /** 보호 파일 복구와 에이전트 커밋 되돌리기 (설계 8절) */
  /** reference: 보호 파일을 비교할 트리 (기본 브랜치를 합치는 중이면 두 쪽을 합친 트리). 없으면 마지막 앱 커밋 */
  #protectAfterImplement(run: Run, reference?: string): { protectedFilesModified: boolean; agentCommitted: boolean } {
    const wt = this.#worktree(run);
    const appCommit = run.lastAppCommit as string;
    let agentCommitted = false;
    if (headCommit(wt) !== appCommit) {
      git(wt, 'reset', '-q', '--soft', appCommit);
      agentCommitted = true;
      this.emit(run.id, { type: 'integrity.violation', kind: 'agent_commit', detail: '구현 에이전트가 커밋해서 커밋만 되돌렸습니다 (변경 내용은 유지)' });
    }
    if (currentBranch(wt) !== run.branch && run.branch) {
      git(wt, 'switch', '-q', run.branch);
    }
    const changed = reference
      ? [
          ...git(wt, 'diff', '--name-only', reference, '--', '.headquarters').split('\n'),
          ...git(wt, 'ls-files', '--others', '--exclude-standard', '--', '.headquarters').split('\n'),
        ].filter(Boolean)
      : statusLines(wt, { paths: ['.headquarters'] }).map((l) => l.slice(3));
    if (changed.length > 0) {
      gitRaw(wt, ['reset', '-q', '--', '.headquarters']);
      git(wt, 'checkout', reference ?? appCommit, '--', '.headquarters');
      removeUntracked(wt, ['.headquarters']);
      this.emit(run.id, { type: 'integrity.violation', kind: 'protected_files', detail: `보호 파일을 되돌렸습니다: ${changed.join(', ')}` });
    }
    return { protectedFilesModified: changed.length > 0, agentCommitted };
  }

  // ---------- 정해진 검사 ----------
  async #checks(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    const round = run.implAttempt;
    const stage = this.#startStage(run, 'checks', round);
    const baseline = this.store.getBaseline(...this.#baselineKey(run));
    if (!baseline && run.config.checks.length) this.#log(run.id, 'warn', '기준선이 없어 종료 코드로만 판정합니다');
    const results: CheckVerdict[] = [];
    for (const c of run.config.checks) {
      const o = await this.#runCheck(run, c.name, c.command, `a${round}-${c.name}.log`, signal);
      if (o === 'cancelled') return this.#interrupted(run, stage);
      const v = judgeCheck(o, baseline?.find((b) => b.name === c.name));
      results.push({ ...v, tail: trimTail(v.tail, RETRY_TAIL_CHARS) });
      this.emit(run.id, {
        type: 'check.result',
        name: c.name,
        passed: v.passed,
        exitCode: v.exitCode,
        durationMs: v.durationMs,
        newFailures: v.newFailures.length,
        ...(v.baselineFailed ? { baselineFailed: true } : {}),
      });
      if (v.warning) this.#log(run.id, 'warn', `검사 ${c.name}: ${v.warning}`);
    }
    const failed = results.filter((r) => !r.passed);
    this.store.endStage(stage.id, failed.length ? 'failed' : 'succeeded', failed.length ? 'fail' : 'pass', { output: results });
    this.emit(run.id, { type: 'stage.ended', stage: 'checks', round, outcome: failed.length ? 'fail' : 'pass' });
    const sync = run.stageInput.sync;
    if (sync?.direct) {
      // 머지하려고 기본 브랜치를 충돌 없이 합친 코드: 통과하면 그대로 머지, 실패하면 구현 담당이 고친 뒤 감정까지 다시 (재시도 수에 넣지 않음)
      this.store.tx(() => {
        if (failed.length) {
          this.#move(
            run,
            'implementing',
            { stageInput: { ...run.stageInput, sync: { ...sync, direct: false }, implement: { kind: 'sync', target: sync.target, commits: sync.commits, conflicts: [], checks: failed } } },
            `기본 브랜치를 합친 코드가 검사에 실패했습니다 (${failed.map((f) => f.name).join(', ')})`,
          );
        } else {
          this.#log(run.id, 'info', '기본 브랜치를 합친 코드가 검사를 통과했습니다. 머지합니다');
          this.#move(run, 'completing');
        }
      });
      return undefined;
    }
    if (failed.length && run.kind === 'solo') {
      // 단독 실행은 재시도하지 않는다. 검사 결과를 그대로 두고 채점(검증)한다
      this.#log(run.id, 'info', `검사 실패(${failed.map((f) => f.name).join(', ')}). 단독 실행은 재시도 없이 채점합니다`);
    } else if (failed.length) {
      // 검사가 실패하면 검증 없이 바로 구현 재시도 (설계 7.1절)
      const decision = routeChecksFailure(run.implRetries, run.config.maxImplRetries, failed.map((f) => f.name));
      return this.store.tx(() => this.#applyRoute(run, decision, { kind: 'checks', checks: failed }));
    }
    this.store.tx(() => {
      this.emit(run.id, { type: 'artifact.handoff', from: 'checks', to: run.config.roles.verify, artifact: 'check_result' });
      this.#move(run, 'verifying', { verifyRound: run.verifyRound + 1 });
    });
    return undefined;
  }

  // ---------- 검증 (설계 7.2절) ----------
  async #verify(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    const round = run.verifyRound;
    const stage = this.#startStage(run, 'verify', round, 'verify');
    const wt = this.#worktree(run);
    const spec = this.#approvedSpec(run);
    const checks = (this.store.lastSucceededStage(run.id, 'checks', run.implAttempt)?.output as CheckVerdict[] | undefined) ?? [];
    const previouslyBlocked = run.stageInput.verify?.blocked ?? [];
    // 최종 결재에서 고쳐 오게 한 요청: 감정사가 명세 밖 변경으로 오해하지 않게, 요청대로 고쳐졌는지도 보게
    const guildRequests = this.store.decisionsOf(run.id, 'final').flatMap((d) => {
      const x = d.decision as FinalDecision;
      return d.consumed && x.action === 'rework' ? [x.feedback] : [];
    });
    const diff = diffForReview(wt, this.#diffBase(run));
    const context: VerifyPromptInput = {
      specMarkdown: spec.specMarkdown,
      criteria: spec.criteria,
      checks,
      diff: diff.diff,
      diffTruncated: diff.truncated,
      diffStat: diff.stat,
      guidelines: this.#guidelines(run),
      ...(previouslyBlocked.length ? { previouslyBlocked } : {}),
      ...(guildRequests.length ? { guildRequests } : {}),
    };
    // 데스크톱 앱: 감정 전에 첫 창을 찍어 감정사에게 준다
    const shot = await this.#captureWindow(run, stage, signal);
    if (shot === 'aborted') return this.#interrupted(run, stage);
    if (shot) context.appWindow = shot.context;
    // e2e 기준이 있고 개발 서버가 설정되어 있으면 2단계(테스트 작성 → 실행 → 판정), 아니면 한 번에 판정
    const useE2e = run.config.devServer !== null && spec.criteria.some((c) => c.verify === 'e2e');
    const v = useE2e ? await this.#verifyE2e(run, stage, context, signal) : await this.#verifyReview(run, stage, context, signal);
    if ('stop' in v) return v.stop;

    const results = normalizeResults(spec.criteria, v.data.results);
    const counts = countVerdicts(results);
    const implStage = this.store.lastSucceededStage(run.id, 'implement', run.implAttempt);
    const implIntegrity = (implStage?.output as { integrity?: { protectedFilesModified: boolean } } | undefined)?.integrity;
    const solo = run.kind === 'solo';
    // 단독 실행: 판단하지 못한 기준(blocked)만 한 번 다시 검증하고, 아니면 채점을 끝낸다
    const soloNext: 'reverify' | 'done' = counts.blocked > 0 && run.reverifiedAttempt !== run.implAttempt ? 'reverify' : 'done';
    const decision: RouteDecision = solo
      ? soloNext === 'reverify'
        ? { action: 'reverify', blocked: results.filter((x) => x.verdict === 'blocked').map((x) => x.id) }
        : { action: 'final' }
      : route({
          checksPassed: checks.every((c) => c.passed),
          results,
          reverifiedThisAttempt: run.reverifiedAttempt === run.implAttempt,
          designReturns: run.designReturns,
          maxDesignReturns: MAX_DESIGN_RETURNS,
          implRetries: run.implRetries,
          maxImplRetries: run.config.maxImplRetries,
        });
    const report = {
      ...(solo ? { kind: 'solo' as const, agent: run.soloAgent, specFrom: run.specFrom } : {}),
      runId: run.id,
      round,
      attempt: run.implAttempt,
      verdict: counts.fail ? 'fail' : counts.blocked ? 'blocked' : 'pass',
      checks: checks.map((c) => ({
        name: c.name,
        command: c.command,
        exitCode: c.exitCode,
        newFailures: c.newFailures,
        ...(c.baselineFailed ? { baselineFailed: true } : {}),
        // 작업 전부터 실패하던 항목: 길드장이 무엇을 눈감아 줬는지 볼 수 있게
        ...(c.baselineFailed && c.exitCode !== 0 && c.failures.some((f) => !c.newFailures.includes(f)) ? { knownFailures: c.failures.filter((f) => !c.newFailures.includes(f)) } : {}),
        ...(c.warning ? { warning: c.warning } : {}),
      })),
      results,
      ...(v.e2e ? { e2e: v.e2e } : {}),
      ...(shot ? { window: shot.report } : {}),
      notes: v.data.notes,
      integrity: { protectedFilesModified: implIntegrity?.protectedFilesModified ?? false, verifierModifiedFiles: v.verifierModifiedFiles },
      verifier: { agent: run.config.roles.verify, model: v.model },
      next: solo ? soloNext : decision.action,
    };
    const reportPath = `${run.runDir}/report-${round}.json`;
    // 단독 실행은 첫 기록이 report라 폴더가 아직 없다
    mkdirSync(path.join(wt, run.runDir as string), { recursive: true });
    // 저장소의 보고서는 경로를 가린 사본. 앱(DB, 감정서 화면)에는 실제 경로를 남겨 그림을 연다
    writeFileSync(path.join(wt, reportPath), `${JSON.stringify(this.#repoMask(wt).deep(report), null, 2)}\n`);
    // 담긴 것(감정 보고서)만 적고 판정은 적지 않는다. 감정 담당은 코드를 쓰지 않아 공동 작성자로 붙이지 않는다
    const verifyMessage = this.#recordMessage(run, { kind: 'verify' }, []);
    const commit = commitPaths(wt, [reportPath], verifyMessage) ?? headCommit(wt);
    const record = () => {
      const next = this.store.updateRun(run.id, { lastAppCommit: commit });
      this.#endStage(next, stage, report.verdict, report);
      this.emit(run.id, { type: 'verify.result', round, ...counts });
      return next;
    };
    if (solo && soloNext === 'done') {
      const done = this.store.tx(() => {
        const next = record();
        const { verify: _v, ...rest } = next.stageInput;
        this.emit(run.id, { type: 'artifact.handoff', from: next.config.roles.verify, to: 'guild-master', artifact: 'report', ref: reportPath });
        return this.#move(next, 'done', { stageInput: rest }, `채점 끝: 기준 ${counts.pass}/${results.length} 통과 (fail ${counts.fail}, blocked ${counts.blocked})`);
      });
      // 단독 실행은 머지하지 않는다. worktree만 정리하고 브랜치는 비교용으로 남긴다
      this.#cleanupWorktree(done);
      return { runId: run.id, status: 'done' };
    }
    return this.store.tx(() => this.#applyRoute(record(), decision, { kind: 'verify', results, reportPath }));
  }

  /**
   * 라우팅 결과를 상태로 옮긴다 (설계 3.2절). 트랜잭션 안에서 부른다.
   * 다음 단계에 넘길 입력(실패 항목, 스펙 결함, blocked 이유)은 stage_input에 둔다.
   */
  #applyRoute(
    run: Run,
    decision: RouteDecision,
    source: { kind: 'checks'; checks: CheckVerdict[] } | { kind: 'verify'; results: VerifyResult[]; reportPath: string },
  ): AdvanceResult | undefined {
    const roles = run.config.roles;
    const { verify: _v, ...rest } = run.stageInput;
    switch (decision.action) {
      case 'final':
        this.emit(run.id, { type: 'artifact.handoff', from: roles.verify, to: 'guild-master', artifact: 'report', ...(source.kind === 'verify' ? { ref: source.reportPath } : {}) });
        this.#move(run, 'awaiting_final_approval', { stageInput: rest });
        return undefined;
      case 'reverify': {
        const blocked = source.kind === 'verify' ? source.results.filter((x) => x.verdict === 'blocked').map((x) => ({ id: x.id, reason: x.reason })) : [];
        this.#log(run.id, 'info', `판단할 수 없는 기준(${decision.blocked.join(', ')})이 있어 검증을 한 번 더 합니다`);
        this.#move(run, 'verifying', { verifyRound: run.verifyRound + 1, reverifiedAttempt: run.implAttempt, stageInput: { ...rest, verify: { blocked } } });
        return undefined;
      }
      case 'redesign': {
        const specDefects = source.kind === 'verify' ? source.results.filter((x) => x.verdict === 'fail' && x.defect === 'spec') : [];
        this.emit(run.id, { type: 'artifact.handoff', from: roles.verify, to: roles.design, artifact: 'report', ...(source.kind === 'verify' ? { ref: source.reportPath } : {}) });
        this.#move(
          run,
          'designing',
          { designRound: run.designRound + 1, designReturns: run.designReturns + 1, stageInput: { ...rest, design: { specDefects, feedback: '' } } },
          `스펙 결함: ${decision.specDefects.join(', ')}`,
        );
        return undefined;
      }
      case 'retry_implement': {
        const implement: ImplementInput =
          source.kind === 'checks'
            ? { kind: 'checks', checks: source.checks }
            : { kind: 'verify', failures: source.results.filter((x) => x.verdict === 'fail' && x.defect === 'implementation') };
        this.emit(run.id, {
          type: 'artifact.handoff',
          from: source.kind === 'checks' ? 'checks' : roles.verify,
          to: roles.implement,
          artifact: source.kind === 'checks' ? 'check_result' : 'report',
          ...(source.kind === 'verify' ? { ref: source.reportPath } : {}),
        });
        this.#move(
          run,
          'implementing',
          { implRetries: run.implRetries + 1, stageInput: { ...rest, implement } },
          `구현 재시도 ${run.implRetries + 1}/${run.config.maxImplRetries}: ${decision.failures.join(', ')}`,
        );
        return undefined;
      }
      case 'escalate':
        return this.#escalate(run, decision.reason, source.kind);
    }
  }

  /** 에이전트가 정상으로 끝나지 않았을 때 단계 처리 */
  #agentStop(run: Run, stage: Stage, r: Exclude<AgentOutcome<unknown>, { kind: 'ok' }>): AdvanceResult | undefined {
    if (r.kind === 'interrupted') return this.#interrupted(run, stage);
    if (r.kind === 'limit') return this.#paused(run, stage, r);
    return this.#stageFailed(run, stage, r.message);
  }

  /**
   * 데스크톱 앱: 실행 명령으로 앱을 띄워 첫 창을 찍고 끈다. 찍지 못하면 이유(앱 출력 끝부분 포함)를 감정사에게 넘긴다.
   * 시작하자마자 죽는 것도 결함일 수 있어 단계를 실패시키지 않고 감정사가 판정하게 한다.
   */
  async #captureWindow(run: Run, stage: Stage, signal: AbortSignal | undefined): Promise<{ context: AppWindowContext; report: AppWindowReport } | 'aborted' | undefined> {
    const app = run.config.desktopApp;
    if (!app) return undefined;
    const runRoot = this.paths.run(run.id).root;
    const dir = this.paths.run(run.id).e2e(stage.round);
    const rel = (f: string) => path.relative(runRoot, f).replaceAll('\\', '/');
    const outFile = path.join(dir, `window-s${stage.id}.png`);
    const logFile = path.join(dir, `app-s${stage.id}.log`);
    // 앱 데이터 폴더 환경 변수는 회차마다 빈 폴더로. 이 환경 변수를 직접 읽는 앱(Node·Python 스크립트 등)만 따른다.
    // .NET(GetFolderPath)·Electron(app.getPath)·Win32(SHGetKnownFolderPath)는 실제 폴더를 쓴다 (2026-12-06 확인, 프롬프트와 설정 안내에 적음)
    const appData = path.join(dir, `appdata-s${stage.id}`);
    mkdirSync(path.join(appData, 'Roaming'), { recursive: true });
    mkdirSync(path.join(appData, 'Local'), { recursive: true });
    this.emit(run.id, { type: 'app.window', state: 'starting', command: app.command });
    try {
      const s = await this.#appWindow.capture({
        command: app.command,
        cwd: this.#worktree(run),
        outFile,
        logFile,
        timeoutMs: run.config.timeouts.appWindowSec * 1000,
        env: cleanEnv(process.env, { APPDATA: path.join(appData, 'Roaming'), LOCALAPPDATA: path.join(appData, 'Local') }),
        ...(signal ? { signal } : {}),
      });
      this.emit(run.id, { type: 'app.window', state: 'captured', command: app.command, detail: `"${s.title}" ${s.width}×${s.height}, ${(s.readyMs / 1000).toFixed(1)}초${s.blank ? ', 한 가지 색뿐' : ''}` });
      return {
        context: { command: app.command, file: s.file, title: s.title, width: s.width, height: s.height, blank: s.blank },
        report: { command: app.command, log: rel(logFile), screenshot: rel(s.file), title: s.title, width: s.width, height: s.height, readyMs: s.readyMs, blank: s.blank },
      };
    } catch (e) {
      if (isAbort(e)) return 'aborted';
      const error = errMessage(e);
      this.emit(run.id, { type: 'app.window', state: 'failed', command: app.command, detail: oneLine(error, 300) });
      return { context: { command: app.command, error }, report: { command: app.command, log: rel(logFile), error } };
    }
  }

  /** 리뷰만: 한 번 호출로 판정 */
  async #verifyReview(run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined): Promise<VerifyRun> {
    const wt = this.#worktree(run);
    const before = new Set(this.#untrackedAndModified(wt));
    const r = await this.#runAgent(run, stage, 'verify', verifyPrompt(context), VerifyOutputSchema, 'read-only', signal);
    const verifierModifiedFiles = this.#restoreAfterVerify(run, stage.round, before);
    if (r.kind !== 'ok') return { stop: this.#agentStop(run, stage, r) };
    return { data: r.data, model: r.result.meta.model ?? null, verifierModifiedFiles };
  }

  /**
   * E2E (설계 7.2절, S4-P): 개발 서버 → 첫 화면 DOM → ① 검증자가 테스트 작성 → 앱이 별도 프로세스에서 실행 →
   * 개발 서버 끔 → ② 같은 대화를 이어 판정. 개발 서버·러너 실패는 인프라 오류(자동 재시도 1회 후 사람에게).
   */
  async #verifyE2e(run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined): Promise<VerifyRun> {
    const round = stage.round;
    const wt = this.#worktree(run);
    const dev = run.config.devServer as NonNullable<Run['config']['devServer']>;
    const runRoot = this.paths.run(run.id).root;
    const e2eDir = this.paths.run(run.id).e2e(round);
    mkdirSync(e2eDir, { recursive: true });
    const e2eIds = context.criteria.filter((c) => c.verify === 'e2e').map((c) => c.id);
    const verifier = run.config.roles.verify;
    let modified = false;
    let server: DevServerHandle | undefined;
    let write: { data: { tests: { id: string; code: string }[]; review: { id: string; observation: string }[]; notes: string }; sessionId: string | undefined };
    let tests: { id: string; code: string }[] = [];
    let ignored: string[] = [];
    let results: RunnerTestResult[] = [];
    // 같은 주소의 개발 서버를 다른 의뢰(같은 거래처를 함께 진행)가 쓰는 중이면 끝날 때까지 기다린다
    let releasePort: () => void;
    try {
      releasePort = await acquireDevServerPort(dev.url, {
        ...(signal ? { signal } : {}),
        onWait: () => this.emit(run.id, { type: 'devserver', state: 'waiting', url: dev.url, detail: '같은 주소를 쓰는 다른 의뢰의 감정이 끝나기를 기다림' }),
      });
    } catch (e) {
      if (isAbort(e)) return { stop: this.#interrupted(run, stage) };
      throw e;
    }
    try {
      this.emit(run.id, { type: 'devserver', state: 'starting', url: dev.url });
      try {
        server = await startDevServer({
          command: dev.command,
          url: dev.url,
          cwd: wt,
          logFile: path.join(e2eDir, `devserver-s${stage.id}.log`),
          timeoutMs: run.config.timeouts.devServerSec * 1000,
          ...(signal ? { signal } : {}),
        });
      } catch (e) {
        if (isAbort(e)) return { stop: this.#interrupted(run, stage) };
        this.emit(run.id, { type: 'devserver', state: 'failed', url: dev.url, detail: oneLine(errMessage(e), 300) });
        return { stop: this.#stageFailed(run, stage, `개발 서버: ${errMessage(e)}`) };
      }
      this.emit(run.id, { type: 'devserver', state: 'ready', url: dev.url, detail: `${(server.readyMs / 1000).toFixed(1)}초, HTTP ${server.status}` });

      let snap;
      try {
        snap = await this.#e2e.snapshot(dev.url, { maxChars: DOM_MAX_CHARS, timeoutMs: 120_000, ...(signal ? { signal } : {}) });
      } catch (e) {
        if (isAbort(e)) return { stop: this.#interrupted(run, stage) };
        return { stop: this.#stageFailed(run, stage, `첫 화면 DOM을 뜨지 못했습니다: ${errMessage(e)}`) };
      }
      writeFileSync(path.join(e2eDir, 'dom.html'), snap.html);

      // ① 테스트 작성 (리뷰 메모 포함)
      const before = new Set(this.#untrackedAndModified(wt));
      const w = await this.#runAgent(
        run,
        stage,
        'verify',
        verifyE2eWritePrompt({ ...context, url: dev.url, dom: snap.html, domTruncated: snap.truncated }),
        E2eWriteOutputSchema,
        'read-only',
        signal,
        { part: 'write' },
      );
      modified = this.#restoreAfterVerify(run, round, before) || modified;
      if (w.kind !== 'ok') return { stop: this.#agentStop(run, stage, w) };
      write = { data: w.data, sessionId: w.result.sessionId ?? undefined };

      // e2e 기준 ID만, 기준마다 첫 테스트만 실행한다
      const seen = new Set<string>();
      for (const t of w.data.tests) {
        if (!e2eIds.includes(t.id)) ignored.push(t.id);
        else if (!seen.has(t.id)) {
          seen.add(t.id);
          tests.push({ id: t.id, code: t.code });
        }
      }
      ignored = [...new Set(ignored)];
      writeFileSync(path.join(e2eDir, 'tests.json'), `${JSON.stringify(w.data, null, 2)}
`);
      this.emit(run.id, { type: 'artifact.handoff', from: verifier, to: 'checks', artifact: 'e2e_tests', ref: path.relative(runRoot, path.join(e2eDir, 'tests.json')).replaceAll('\\', '/') });

      if (tests.length) {
        const perTest = run.config.timeouts.e2eTestSec * 1000;
        try {
          results = await this.#e2e.run(dev.url, tests, {
            shotsDir: e2eDir,
            testTimeoutMs: perTest,
            timeoutMs: tests.length * (perTest + 20_000) + 60_000,
            ...(signal ? { signal } : {}),
          });
        } catch (e) {
          if (isAbort(e)) return { stop: this.#interrupted(run, stage) };
          return { stop: this.#stageFailed(run, stage, `E2E 러너: ${errMessage(e)}`) };
        }
      }
      for (const r of results) this.emit(run.id, { type: 'e2e.result', id: r.id, pass: r.pass, durationMs: r.durationMs, ...(r.error ? { error: oneLine(r.error, 200) } : {}) });
      writeFileSync(path.join(e2eDir, 'results.json'), `${JSON.stringify(results, null, 2)}
`);
    } finally {
      try {
        if (server) {
          await server.stop();
          this.emit(run.id, { type: 'devserver', state: 'stopped', url: dev.url });
        }
      } finally {
        releasePort();
      }
    }

    // ② 같은 대화를 이어 판정 (세션 ID가 없으면 맥락을 다시 넣어 새로 묻는다)
    const missing = e2eIds.filter((id) => !tests.some((t) => t.id === id));
    this.emit(run.id, { type: 'artifact.handoff', from: 'checks', to: verifier, artifact: 'e2e_tests', ref: path.relative(runRoot, path.join(e2eDir, 'results.json')).replaceAll('\\', '/') });
    const before = new Set(this.#untrackedAndModified(wt));
    const judgePrompt = verifyE2eJudgePrompt({
      results,
      missing,
      ignored,
      ...(write.sessionId ? {} : { standalone: { context, tests, review: write.data.review } }),
    });
    const j = await this.#runAgent(run, stage, 'verify', judgePrompt, VerifyOutputSchema, 'read-only', signal, { part: 'judge', ...(write.sessionId ? { resumeSessionId: write.sessionId } : {}) });
    modified = this.#restoreAfterVerify(run, round, before) || modified;
    if (j.kind !== 'ok') return { stop: this.#agentStop(run, stage, j) };
    return {
      data: j.data,
      model: j.result.meta.model ?? null,
      verifierModifiedFiles: modified,
      e2e: {
        url: dev.url,
        devServerReadyMs: server?.readyMs ?? 0,
        tests: results.map((r) => ({
          id: r.id,
          pass: r.pass,
          error: r.error,
          durationMs: r.durationMs,
          // 앱 데이터의 run 폴더 기준 상대 경로 (report는 저장소에 커밋된다)
          screenshot: r.screenshot ? path.relative(runRoot, r.screenshot).replaceAll('\\', '/') : null,
          consoleErrors: r.consoleErrors.length,
        })),
        missing,
        ignored,
        notes: write.data.notes,
      },
    };
  }

  #untrackedAndModified(wt: string): string[] {
    return git(wt, 'status', '--porcelain=v1', '--untracked-files=normal')
      .split('\n')
      .filter((l) => l.trim());
  }

  /** 검증자가 바꾼 추적 파일은 되돌리고, 새 파일은 증거 폴더로 옮긴다 (설계 7.2절) */
  #restoreAfterVerify(run: Run, round: number, before: Set<string>): boolean {
    const wt = this.#worktree(run);
    const after = this.#untrackedAndModified(wt).filter((l) => !before.has(l));
    if (after.length === 0) return false;
    const evidence = this.paths.run(run.id).evidence(round);
    for (const line of after) {
      const file = line.slice(3).replace(/^"|"$/g, '');
      if (line.startsWith('??')) {
        const dest = path.join(evidence, file);
        mkdirSync(path.dirname(dest), { recursive: true });
        renameSync(path.join(wt, file), dest);
      } else {
        gitRaw(wt, ['checkout', 'HEAD', '--', file]);
      }
    }
    this.emit(run.id, { type: 'integrity.violation', kind: 'verifier_modified', detail: `검증자가 바꾼 파일을 정리했습니다: ${after.map((l) => l.slice(3)).join(', ')}` });
    return true;
  }

  // ---------- 최종 게이트와 완료 (설계 9절) ----------
  #applyFinalDecision(run: Run): AdvanceResult | undefined {
    const pending = this.store.pendingDecision(run.id, 'final', run.verifyRound);
    if (!pending) return this.#waiting(run, 'final');
    this.store.consumeDecision(pending.id);
    const d = pending.decision as FinalDecision;
    this.emit(run.id, { type: 'gate.decided', gate: 'final', round: run.verifyRound, action: d.action });
    if (d.action === 'cancel') return this.#cancel(run, '최종 결재에서 취소');
    if (d.action === 'rework') {
      // 머지하려고 기본 브랜치를 합치던 중이었으면 그 합치기는 접는다 (고친 뒤 머지할 때 다시 합친다)
      this.#abortSync(run);
      const { sync: _s, complete: _c, verify: _v, ...rest } = run.stageInput;
      this.#move(
        run,
        'implementing',
        { implRetries: run.implRetries + 1, stageFloor: this.store.lastStage(run.id)?.id ?? 0, stageInput: { ...rest, implement: { kind: 'feedback', feedback: d.feedback.trim() } } },
        '길드장이 최종 결재에서 수정을 요청함',
      );
      return undefined;
    }
    this.#move(run, 'completing', { stageInput: { ...run.stageInput, complete: { via: d.action } } });
    return undefined;
  }

  async #complete(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    const via = run.stageInput.complete?.via ?? run.config.completion;
    return via === 'pr' ? this.#completePr(run, signal) : this.#completeMerge(run);
  }

  /** PR 완료: 브랜치를 push하고 gh로 PR을 만든다. 사용자의 체크아웃은 건드리지 않는다 */
  async #completePr(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    const project = this.#mustProject(run.projectId);
    const repo = project.repoPath;
    const base = project.defaultBranch;
    const branch = run.branch as string;
    const stage = this.#startStage(run, 'complete', 0);
    const blocked = (reason: string): AdvanceResult => {
      this.store.endStage(stage.id, 'failed', 'blocked', { detail: reason });
      this.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'blocked', detail: reason });
      const next = this.#move(run, 'awaiting_final_approval', {}, reason);
      return { runId: run.id, status: next.status, gate: 'final', reason };
    };
    const remoteUrl = gitRaw(repo, ['remote', 'get-url', PR_REMOTE]);
    if (remoteUrl.code !== 0) return blocked(`원격 저장소(${PR_REMOTE})가 없어 PR을 만들 수 없습니다. 머지를 고르거나 원격을 추가하세요`);
    const net = { timeoutMs: GIT_NETWORK_TIMEOUT_MS, ...(signal ? { signal } : {}) };
    // 작업을 시작한 커밋이 원격 기본 브랜치에 있어야 PR에 push하지 않은 다른 커밋이 섞이지 않는다
    const fetch = await gitAsync(repo, ['fetch', '--quiet', '--no-tags', PR_REMOTE, `+refs/heads/${base}:refs/remotes/${PR_REMOTE}/${base}`], net);
    if (fetch.cancelled) return this.#interrupted(run, stage);
    if (fetch.code !== 0) return this.#stageFailed(run, stage, `${PR_REMOTE}에서 ${base} 브랜치를 가져오지 못했습니다: ${oneLine(fetch.stderr, 300)}`, 'merge');
    const baseCommit = run.baseCommit as string;
    if (gitRaw(repo, ['merge-base', '--is-ancestor', baseCommit, `refs/remotes/${PR_REMOTE}/${base}`]).code !== 0) {
      return blocked(`작업을 시작한 커밋 ${baseCommit.slice(0, 7)}이 ${PR_REMOTE}/${base}에 없습니다. 기본 브랜치(${base})를 먼저 push하세요 (그대로 PR을 만들면 push하지 않은 커밋이 섞입니다)`);
    }
    const push = await gitAsync(repo, ['push', '--quiet', PR_REMOTE, `refs/heads/${branch}:refs/heads/${branch}`], net);
    if (push.cancelled) return this.#interrupted(run, stage);
    if (push.code !== 0) return this.#stageFailed(run, stage, `브랜치를 push하지 못했습니다: ${oneLine(push.stderr, 300)}`, 'merge');

    const githubRepo = githubRepoOf(remoteUrl.stdout);
    const call = { timeoutMs: GH_TIMEOUT_MS, ...(signal ? { signal } : {}) };
    let url: string;
    try {
      // 이전 시도에서 PR을 만든 뒤 끊겼으면 그 PR을 쓴다
      const existing = await this.#pr.find(repo, branch, githubRepo, call);
      if (existing) url = existing;
      else {
        const { title, bodyFile } = this.#prContent(run);
        url = await this.#pr.create({ repo, base, head: branch, title, bodyFile, ...(githubRepo ? { githubRepo } : {}) }, call);
      }
    } catch (e) {
      if (isAbort(e)) return this.#interrupted(run, stage);
      return this.#stageFailed(run, stage, errMessage(e), 'merge');
    }
    this.store.updateRun(run.id, { prUrl: url });
    // PR이 머지될 때까지 브랜치는 남기고 worktree만 정리한다
    this.#removeWorktree(run, repo);
    this.#endStage(run, stage, 'pr', { url, branch });
    this.emit(run.id, { type: 'pr.created', url, branch });
    this.#move(run, 'done', {}, `PR을 만들었습니다: ${url}`);
    return { runId: run.id, status: 'done' };
  }

  /** 대상 저장소에 커밋하거나 PR로 내보내는 글의 경로 가림 */
  #repoMask(worktree: string): PathMasker {
    return repoPathMasker({ appRoot: this.paths.root, worktrees: this.paths.worktrees, worktree });
  }

  // ---------- 커밋 메시지 (결정 47) ----------
  /** 이 의뢰의 커밋 형식: 설계 담당이 정한 것. 없으면(이 기능 전의 의뢰, 규칙에 맞지 않는 답) 기본 형식과 spec 첫 제목 */
  #commitStyle(run: Run): CommitStyle {
    const out = this.store.lastSucceededStage(run.id, 'design', run.kind === 'solo' ? 0 : run.designRound)?.output as { commit?: CommitStyle | null; specMarkdown?: string } | undefined;
    return out?.commit ?? defaultCommitStyle(prTitle(out?.specMarkdown ?? null, run.goal));
  }

  /** 제목과 본문에 끝 표기(의뢰 번호, 그 일을 한 에이전트)를 붙이고 이 컴퓨터의 경로를 가린다. 회차는 넣지 않는다 */
  #commitMessage(run: Run, m: { title: string; body?: string; roles: readonly EngineRole[] }): string {
    const coAuthors = run.config.commitCoAuthors ? coAuthorTrailers(m.roles.map((r) => this.#agentFor(run, r))) : [];
    const message = formatCommitMessage({ title: m.title, ...(m.body ? { body: m.body } : {}), trailers: [`${RUN_TRAILER}: ${run.id}`, ...coAuthors] });
    return this.#repoMask(this.#worktree(run)).text(message);
  }

  /** 앱 기록 커밋: 의뢰서와 완료 기준, 감정 보고서, 기본 브랜치 합치기 */
  #recordMessage(run: Run, r: RecordCommit, roles: readonly EngineRole[]): string {
    return this.#commitMessage(run, { title: recordTitle(this.#commitStyle(run), r), roles });
  }

  /** 이 의뢰의 구현 커밋 제목 (차례대로, 충돌을 푼 합치기 포함). 머지 본문에 "바뀐 것"으로 적는다 */
  #implementSubjects(run: Run, repo: string): string[] {
    return this.store.listStages(run.id).flatMap((s) => {
      const commit = s.kind === 'implement' && s.status === 'succeeded' ? (s.output as { commit?: unknown } | null)?.commit : undefined;
      if (typeof commit !== 'string') return [];
      const r = gitRaw(repo, ['log', '-1', '--format=%s', commit]);
      return r.code === 0 && r.stdout.trim() ? [r.stdout.trim()] : [];
    });
  }

  /** PR 제목과 본문 파일 (본문은 앱 데이터에 쓴다) */
  #prContent(run: Run): { title: string; bodyFile: string } {
    const runDir = run.runDir as string;
    const design = this.store.lastSucceededStage(run.id, 'design', run.designRound)?.output as DesignOutput | undefined;
    const checks = (this.store.lastSucceededStage(run.id, 'checks')?.output as CheckVerdict[] | undefined) ?? [];
    const body = prBody({
      goal: run.goal,
      runId: run.id,
      runDir,
      criteria: (design?.criteria ?? []).map((c) => ({ id: c.id, desc: c.desc })),
      results: this.#lastReport(run)?.results ?? [],
      verifyRound: run.verifyRound,
      implRetries: run.implRetries,
      checks: checks.map((c) => ({ name: c.name, passed: c.passed, ...(c.baselineFailed && (c.exitCode !== 0 || c.timedOut) ? { knownFailure: true } : {}) })),
    });
    const bodyFile = path.join(this.paths.run(run.id).root, 'pr-body.md');
    mkdirSync(path.dirname(bodyFile), { recursive: true });
    writeFileSync(bodyFile, this.#repoMask(this.#worktree(run)).text(body));
    // PR 제목은 머지 제목과 같다 (설계 담당이 저장소 관례대로 씀, 결정 47). 형식이 없는 예전 의뢰는 spec 첫 제목
    return { title: this.#repoMask(this.#worktree(run)).text(this.#commitStyle(run).title), bodyFile };
  }

  #completeMerge(run: Run): AdvanceResult | undefined {
    const project = this.#mustProject(run.projectId);
    const repo = project.repoPath;
    const stage = this.#startStage(run, 'complete', 0);
    const branch = run.branch as string;
    // 사용자의 실제 체크아웃이 기본 브랜치이고 깨끗할 때만 머지한다
    const current = currentBranch(repo);
    const dirty = statusLines(repo, { untracked: false });
    if (current !== project.defaultBranch || dirty.length > 0) {
      const reason =
        current !== project.defaultBranch
          ? `저장소가 기본 브랜치(${project.defaultBranch})가 아니라 ${current ?? '(detached)'}에 있어 머지하지 않았습니다`
          : `저장소에 커밋하지 않은 변경이 있어 머지하지 않았습니다 (${dirty.length}개)`;
      this.store.endStage(stage.id, 'failed', 'blocked', { detail: reason });
      this.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'blocked', detail: reason });
      const next = this.#move(run, 'awaiting_final_approval', {}, reason);
      return { runId: run.id, status: next.status, gate: 'final', reason };
    }
    // 의뢰를 시작한 뒤 기본 브랜치가 앞으로 갔으면 먼저 작업 사본에 합친다 (합친 코드를 검사한 뒤에 머지)
    const synced = this.#syncDefault(run, stage, project.defaultBranch);
    if (synced !== 'current') return synced;
    const style = this.#commitStyle(run);
    const mergeMessage = this.#commitMessage(run, {
      title: style.title,
      body: mergeBody({ goal: run.goal, changes: this.#implementSubjects(run, repo), runDir: run.runDir as string, language: style.language }),
      roles: run.kind === 'solo' ? ['solo'] : ['design', 'implement'],
    });
    const merge = gitRaw(repo, ['merge', '--no-ff', '--no-edit', '-m', mergeMessage, branch]);
    if (merge.code !== 0) {
      gitRaw(repo, ['merge', '--abort']);
      const reason = `머지 실패: ${oneLine(merge.stdout + merge.stderr, 300)}`;
      this.store.endStage(stage.id, 'failed', 'conflict', { detail: reason });
      this.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'conflict', detail: reason });
      return this.#escalate(run, reason, 'merge');
    }
    const mergeCommit = headCommit(repo);
    this.#removeWorktree(run, repo);
    gitRaw(repo, ['branch', '-d', branch]);
    this.#endStage(run, stage, 'merged', { mergeCommit, branch });
    this.#move(run, 'done', {}, `${project.defaultBranch}에 머지함 (${mergeCommit.slice(0, 7)})`);
    return { runId: run.id, status: 'done' };
  }

  /**
   * 기본 브랜치를 작업 사본에 합친다.
   * - 이미 들어 있으면 'current'
   * - 충돌 없이 합쳐지면 검사만 다시 (통과하면 머지로 돌아옴)
   * - 충돌하면 구현 담당에게 맡기고, 검사와 감정을 다시 거쳐 최종 결재로
   */
  #syncDefault(run: Run, stage: Stage, defaultBranch: string): AdvanceResult | undefined | 'current' {
    const wt = this.#worktree(run);
    const target = gitRaw(wt, ['rev-parse', '--verify', '-q', `refs/heads/${defaultBranch}^{commit}`]).stdout.trim();
    if (!target || isAncestor(wt, target, 'HEAD')) return 'current';
    const fail = (reason: string): AdvanceResult => {
      this.store.endStage(stage.id, 'failed', 'conflict', { detail: reason });
      this.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'conflict', detail: reason });
      return this.#escalate(run, reason, 'merge');
    };
    const syncs = this.store.listStages(run.id).filter((s) => s.kind === 'complete' && (s.outcome === 'synced' || s.outcome === 'sync-conflict')).length;
    if (syncs >= MAX_SYNCS) return fail(`기본 브랜치(${defaultBranch})가 계속 앞으로 가서 ${syncs}번 합쳤지만 아직 머지하지 못했습니다`);
    const behind = commitCount(wt, 'HEAD', target);
    const commits = git(wt, 'log', '--no-merges', '--format=%h %s', '-n', '20', `HEAD..${target}`).split('\n').filter(Boolean);
    const m = gitRaw(wt, ['merge', '--no-ff', '--no-edit', '-m', this.#recordMessage(run, { kind: 'sync', branch: defaultBranch }, []), target]);
    if (m.code === 0) {
      const head = headCommit(wt);
      this.store.tx(() => {
        this.#endStage(run, stage, 'synced', { target, behind, commits });
        this.#log(run.id, 'info', `기본 브랜치(${defaultBranch})의 새 커밋 ${behind}개를 충돌 없이 합쳤습니다. 합친 코드로 검사를 다시 돌리고, 통과하면 머지합니다`);
        this.#move(run, 'checking', { lastAppCommit: head, stageInput: { ...run.stageInput, sync: { target, behind, commits, conflicts: [], direct: true } } });
      });
      return undefined;
    }
    const conflicts = unmergedPaths(wt);
    if (!conflicts.length) {
      gitRaw(wt, ['merge', '--abort']);
      return fail(`기본 브랜치(${defaultBranch})를 합치지 못했습니다: ${oneLine(m.stdout + m.stderr, 300)}`);
    }
    this.store.tx(() => {
      this.store.endStage(stage.id, 'succeeded', 'sync-conflict', { output: { target, behind, commits, conflicts } });
      this.emit(run.id, { type: 'stage.ended', stage: 'complete', round: 0, outcome: 'sync-conflict', detail: conflicts.join(', ') });
      this.#move(
        run,
        'implementing',
        { stageInput: { ...run.stageInput, sync: { target, behind, commits, conflicts, direct: false }, implement: { kind: 'sync', target, commits, conflicts, checks: [] } } },
        `기본 브랜치(${defaultBranch})를 합치다 충돌했습니다 (${conflicts.join(', ')}). ${this.#agentFor(run, 'implement')}에게 맡깁니다`,
      );
    });
    return undefined;
  }

  /** 기본 브랜치를 합치다 멈춘 상태를 되돌린다 (사람이 최종 결재로 보내거나 다른 길을 고를 때) */
  #abortSync(run: Run): void {
    const wt = run.worktreePath;
    if (wt && existsSync(wt) && mergeInProgress(wt)) {
      gitRaw(wt, ['merge', '--abort']);
      this.#log(run.id, 'info', '기본 브랜치를 합치던 것을 되돌렸습니다 (충돌 해결 전)');
    }
  }

  #applyEscalationDecision(run: Run): AdvanceResult | undefined {
    const pending = this.store.pendingDecision(run.id, 'escalation', run.implAttempt);
    if (!pending) return this.#waiting(run, 'escalation');
    this.store.consumeDecision(pending.id);
    const d = pending.decision as EscalationDecision;
    this.emit(run.id, { type: 'gate.decided', gate: 'escalation', round: run.implAttempt, action: d.action });
    if (d.action === 'cancel') return this.#cancel(run, '사람에게 넘긴 실행을 취소');
    // 사람이 다시 시킨 단계는 오류 자동 재시도를 처음부터 센다
    const floor = this.store.lastStage(run.id)?.id ?? 0;
    const { verify: _v, implement: _i, design: _d, ...rest } = run.stageInput;
    const lastChecks = this.store.lastStage(run.id, 'checks');
    const report = this.#lastReport(run);
    switch (d.action) {
      case 'retry_stage': {
        // 게이트에서 넘어왔으면(승인할 설계가 없음) 그 앞 단계부터
        const from = run.escalation?.from ?? 'implementing';
        const target = from === 'awaiting_design_approval' ? 'designing' : from === 'awaiting_final_approval' ? 'completing' : from;
        this.#move(run, target, { stageFloor: floor }, '사람이 같은 단계를 다시 시킴');
        return undefined;
      }
      case 'retry_implement': {
        const failedChecks = lastChecks?.round === run.implAttempt && lastChecks.status === 'failed' ? ((lastChecks.output as CheckVerdict[]).filter((c) => !c.passed)) : [];
        const implement: ImplementInput = failedChecks.length
          ? { kind: 'checks', checks: failedChecks }
          : // 사람이 시킨 재시도: fail 항목은 결함 종류와 상관없이 넘긴다. blocked는 넘기지 않는다 (설계 6절)
            { kind: 'verify', failures: (report?.results ?? []).filter((x) => x.verdict === 'fail') };
        this.#move(run, 'implementing', { implRetries: run.implRetries + 1, stageFloor: floor, stageInput: { ...rest, implement } }, '사람이 구현 재시도를 시킴');
        return undefined;
      }
      case 'reverify': {
        const blocked = (report?.results ?? []).filter((x) => x.verdict === 'blocked').map((x) => ({ id: x.id, reason: x.reason }));
        this.#move(run, 'verifying', { verifyRound: run.verifyRound + 1, reverifiedAttempt: run.implAttempt, stageFloor: floor, stageInput: { ...rest, ...(blocked.length ? { verify: { blocked } } : {}) } }, '사람이 재검증을 시킴');
        return undefined;
      }
      case 'redesign': {
        const specDefects = (report?.results ?? []).filter((x) => x.verdict === 'fail' && x.defect === 'spec');
        this.#move(
          run,
          'designing',
          { designRound: run.designRound + 1, designReturns: run.designReturns + 1, stageFloor: floor, stageInput: { ...rest, design: { specDefects, feedback: d.feedback?.trim() ?? '' } } },
          '사람이 재설계를 시킴',
        );
        return undefined;
      }
      case 'final': {
        this.#abortSync(run);
        const { sync: _s, ...kept } = rest;
        this.#move(run, 'awaiting_final_approval', { stageInput: kept }, '사람이 최종 결재로 보냄 (검사나 검증을 통과하지 못한 상태)');
        return undefined;
      }
    }
  }

  #lastReport(run: Run): { results: VerifyResult[]; round: number } | undefined {
    const st = this.store.lastSucceededStage(run.id, 'verify');
    return st && st.round > 0 ? { results: (st.output as { results: VerifyResult[] }).results, round: st.round } : undefined;
  }

  /** 길드장 호출 화면에 보여 줄 것 */
  escalationForGate(runId: string): EscalationGateInfo {
    const run = this.#mustRun(runId);
    const lastChecks = this.store.lastStage(run.id, 'checks');
    const checks =
      lastChecks?.round === run.implAttempt && lastChecks.status === 'failed'
        ? (lastChecks.output as CheckVerdict[]).filter((c) => !c.passed).map((c) => ({ name: c.name, exitCode: c.exitCode, newFailures: c.newFailures, logFile: c.logFile }))
        : [];
    const report = this.#lastReport(run);
    return {
      kind: run.escalation?.kind ?? 'stage_error',
      from: run.escalation?.from ?? null,
      options: this.escalationOptions(runId),
      checks,
      ...(report ? { report } : {}),
      implRetries: run.implRetries,
      maxImplRetries: run.config.maxImplRetries,
      designReturns: run.designReturns,
      maxDesignReturns: MAX_DESIGN_RETURNS,
    };
  }

  /** 사람에게 넘긴 실행에서 지금 고를 수 있는 행동 */
  escalationOptions(runId: string): EscalationAction[] {
    const run = this.#mustRun(runId);
    if (run.status !== 'escalated') return [];
    // 단독 실행은 라우팅이 없다: 같은 단계 다시, 또는 취소
    if (run.kind === 'solo') return ['retry_stage', 'cancel'];
    const kind = run.escalation?.kind ?? 'stage_error';
    const out: EscalationAction[] = [];
    const routed = kind === 'checks' || kind === 'verify';
    if (kind === 'stage_error' || kind === 'merge') out.push('retry_stage');
    if (routed) out.push('retry_implement');
    if (kind === 'verify') out.push('reverify');
    if (run.branch && kind !== 'merge') out.push('redesign');
    if (routed || kind === 'merge') out.push('final');
    out.push('cancel');
    return out;
  }

  // ---------- 에이전트 실행 ----------
  #agentFor(run: Run, role: EngineRole): string {
    return role === 'solo' ? (run.soloAgent ?? DEFAULT_SOLO_AGENT) : run.config.roles[role];
  }

  #startStage(run: Run, kind: StageKind, round: number, role?: EngineRole): Stage {
    const stage = this.store.startStage(run.id, kind, round);
    const agent = role ? this.#agentFor(run, role) : undefined;
    this.emit(run.id, { type: 'stage.started', stage: kind, round, ...(role ? { role } : {}), ...(agent ? { agent } : {}) });
    return stage;
  }

  #endStage(run: Run, stage: Stage, outcome: string, output: unknown): void {
    this.store.endStage(stage.id, 'succeeded', outcome, { output });
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome });
  }

  async #runAgent<T>(
    run: Run,
    stage: Stage,
    role: EngineRole,
    prompt: string,
    schema: z.ZodType<T>,
    access: AgentAccess,
    signal: AbortSignal | undefined,
    opts: { resumeSessionId?: string; part?: string } = {},
  ): Promise<AgentOutcome<T>> {
    const { resumeSessionId, part } = opts;
    const agentId = this.#agentFor(run, role);
    const adapter = this.#adapters[agentId];
    if (!adapter) return { kind: 'failed', message: `어댑터가 없습니다: ${agentId}` };
    const runPaths = this.paths.run(run.id);
    // 한 단계에서 여러 번 부를 때(E2E 작성·판정) 파일 이름이 겹치지 않게
    const logName = `${stage.kind}-r${stage.round}-s${stage.id}${part ? `-${part}` : ''}`;
    mkdirSync(runPaths.prompts, { recursive: true });
    const promptFile = path.join(runPaths.prompts, `${logName}.md`);
    writeFileSync(promptFile, prompt);
    const isolation = run.config.isolation[agentId as keyof typeof run.config.isolation] ?? FULL_ISOLATION;
    const model = run.config.models[agentId as keyof typeof run.config.models] ?? DEFAULT_AGENT_MODELS[agentId as keyof typeof DEFAULT_AGENT_MODELS];
    const attemptId = this.store.startAttempt({ stageId: stage.id, runId: run.id, agent: agentId, role, isolation, logDir: runPaths.agents, promptFile, resumedSession: !!resumeSessionId });
    let handle;
    try {
      handle = adapter.run({
        role: role as AgentRole,
        cwd: this.#worktree(run),
        prompt,
        outputSchema: agentJsonSchema(schema),
        access,
        isolation,
        logDir: runPaths.agents,
        logName,
        timeoutMs: roleTimeoutSec(run, role) * 1000,
        ...(resumeSessionId ? { resumeSessionId } : {}),
        ...(model ? { model } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.store.endAttempt(attemptId, { outcome: 'spawn_error', error: message, durationMs: 0 });
      return { kind: 'failed', message };
    }
    if (handle.pid !== undefined) this.store.setAttemptProcess(attemptId, { pid: handle.pid });
    for await (const ev of handle.events) this.#forward(run, agentId, role, attemptId, ev);
    const r = await handle.result;
    this.store.endAttempt(attemptId, {
      outcome: r.outcome,
      ...(r.error ? { error: r.error } : {}),
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(r.meta.model ? { model: r.meta.model } : {}),
      ...(r.meta.sandbox ? { sandbox: r.meta.sandbox } : {}),
      ...(r.meta.cliVersion ? { cliVersion: r.meta.cliVersion } : {}),
      ...(r.usage ? { usage: r.usage } : {}),
      durationMs: r.meta.durationMs,
    });
    if (r.outcome === 'cancelled' && signal?.aborted) return { kind: 'interrupted' };
    if (r.outcome === 'limit') return { kind: 'limit', detail: r.limit?.detail ?? r.error ?? '사용 한도', agent: agentId, ...(r.limit?.resetAt ? { resetAt: r.limit.resetAt } : {}) };
    for (const w of r.warnings) this.#log(run.id, 'warn', `${agentId}: ${w}`);
    if (!r.ok) return { kind: 'failed', message: `${agentId} ${r.outcome}: ${r.error ?? ''}`.trim() };
    const parsed = schema.safeParse(r.structured);
    if (!parsed.success) return { kind: 'failed', message: `${agentId} 출력이 스키마와 맞지 않습니다: ${formatZodError(parsed.error)}` };
    // 구조화 출력(JSON)만 내고 끝내는 에이전트는 마지막 말이 작업 중간의 말("…확인하고 있습니다")로 남는다. 요약이 있으면 그것을 마지막 말로
    const summary = (parsed.data as { summary?: unknown }).summary;
    if (typeof summary === 'string' && summary.trim()) this.emit(run.id, { type: 'agent.message', agent: agentId, text: oneLine(summary, 200) });
    return { kind: 'ok', data: parsed.data, result: r };
  }

  /** 어댑터 이벤트 → 화면용 이벤트 (docs/ui-concept.md 8절) */
  #forward(run: Run, agent: string, role: string, attemptId: number, ev: AgentEvent): void {
    switch (ev.type) {
      case 'started':
        this.store.setAttemptProcess(attemptId, { sessionId: ev.sessionId });
        // 세션 ID는 받는 즉시 저장한다. 구현 중에 끊겨도 resume으로 이어 갈 수 있게
        if (role === 'implement' || role === 'solo') this.store.updateRun(run.id, { implSessionId: ev.sessionId });
        this.#activity(run.id, agent, 'thinking', `세션 시작${ev.model ? ` (${ev.model})` : ''}`, true);
        return;
      case 'activity':
        this.#activity(run.id, agent, ev.activity, ev.detail && this.#relative(run, ev.detail));
        return;
      case 'tool': {
        if (ev.status !== 'started' || ev.name === 'file_change') return;
        const label = ev.name === 'command' ? ev.detail : [ev.name, ev.detail].filter(Boolean).join(' ');
        this.#activity(run.id, agent, ev.activity, label && this.#relative(run, label));
        return;
      }
      case 'file_change':
        this.#activity(run.id, agent, 'editing', this.#relative(run, ev.paths.join(', ')));
        return;
      case 'message': {
        // 마지막 구조화 출력(JSON)은 말풍선이 아니라 보고 활동으로 보여 준다. 말 뒤에 붙어 와도 떼어 낸다
        const { prose, hasJson } = splitTrailingJson(ev.text);
        if (prose) this.emit(run.id, { type: 'agent.message', agent, text: oneLine(prose, 200) });
        if (hasJson) this.#activity(run.id, agent, 'reporting', '결과 보고', true);
        return;
      }
      case 'permission_denied':
        this.#log(run.id, 'warn', `${agent} 권한 거부: ${ev.tool} ${oneLine(ev.detail, 160)}`);
        return;
      case 'warning':
        this.#log(run.id, 'warn', `${agent}: ${oneLine(ev.message, 200)}`);
        return;
      case 'error':
        this.#log(run.id, 'error', `${agent}: ${oneLine(ev.message, 200)}`);
        return;
      default:
        return;
    }
  }

  /** 활동 설명의 worktree 절대 경로를 상대 경로로 (말풍선이 짧아지게) */
  #relative(run: Run, text: string): string {
    const wt = run.worktreePath;
    if (!wt) return text;
    const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const forms = [wt, wt.replace(/\\/g, '/')].map((v) => `${esc(v)}[\\\\/]?`);
    return text.replace(new RegExp(forms.join('|'), 'gi'), '');
  }

  /** 같은 에이전트의 활동은 바뀌었거나 1초가 지났을 때만 남긴다 */
  #activity(runId: string, agent: string, activity: AgentActivity, detail?: string, force = false): void {
    const now = this.#now();
    const last = this.#lastActivity.get(agent);
    if (!force && last && last.activity === activity && now - last.at < 1000) return;
    this.#lastActivity.set(agent, { activity, at: now });
    this.emit(runId, { type: 'agent.activity', agent, activity, ...(detail ? { detail: oneLine(detail, 160) } : {}) });
  }

  // ---------- 도우미 ----------
  #mustRun(id: string): Run {
    const run = this.store.getRun(id);
    if (!run) throw new Error(`실행 없음: ${id}`);
    return run;
  }

  #mustProject(id: string) {
    const p = this.store.getProject(id);
    if (!p) throw new Error(`프로젝트 없음: ${id}`);
    return p;
  }

  #worktree(run: Run): string {
    if (!run.worktreePath) throw new Error(`실행 ${run.id}에 worktree가 없습니다`);
    return run.worktreePath;
  }

  /** 대상 저장소의 CLAUDE.md, AGENTS.md를 base 커밋에서 읽는다 (구현이 바꾼 내용이 섞이지 않게) */
  #guidelines(run: Run): Guideline[] {
    const out: Guideline[] = [];
    for (const file of ['CLAUDE.md', 'AGENTS.md']) {
      const content = run.baseCommit ? showFileAt(this.#worktree(run), run.baseCommit, file) : null;
      if (content?.trim()) out.push({ file, content });
    }
    return out;
  }

  /** 승인되어 커밋된 spec과 기준 (마지막 앱 커밋 기준이라 에이전트가 고쳐도 영향 없음) */
  #approvedSpec(run: Run): { specMarkdown: string; criteria: Criterion[] } {
    if (run.kind === 'solo') {
      const imported = this.store.lastSucceededStage(run.id, 'design', 0)?.output as ImportedSpec | undefined;
      if (!imported) throw new Error(`단독 실행 ${run.id}에 채점 기준이 없습니다`);
      return { specMarkdown: imported.specMarkdown, criteria: imported.criteria };
    }
    return readSpec(this.#worktree(run), run.lastAppCommit as string, run.runDir as string);
  }

  // ---------- 조회 (CLI·화면용) ----------
  /** 설계 게이트에 보여 줄 설계 출력 */
  /** 설계 결재에 보여 줄 설계. 2회차부터는 직전 회차 설계도 준다 (무엇이 바뀌었는지 보여 주려고) */
  designForGate(runId: string): { round: number; design: DesignOutput; previous?: DesignOutput; branch: DesignGateBranch } | undefined {
    const run = this.#mustRun(runId);
    const design = this.store.lastSucceededStage(runId, 'design', run.designRound)?.output as DesignOutput | undefined;
    if (!design) return undefined;
    const previous = run.designRound > 1 ? (this.store.lastSucceededStage(runId, 'design', run.designRound - 1)?.output as DesignOutput | undefined) : undefined;
    // 브랜치를 이미 만들었으면(구현 뒤 설계 복귀) 그 이름 그대로
    const branch = run.branch ? { name: run.branch, fixed: true } : { name: this.#suggestBranch(run, design, design.slug), fixed: false };
    return { round: run.designRound, design, ...(previous ? { previous } : {}), branch: { ...branch, naming: run.config.branch ?? LEGACY_BRANCH_NAMING } };
  }

  /** 최종 게이트에 보여 줄 정보 */
  finalGateInfo(runId: string): FinalGateInfo {
    const run = this.#mustRun(runId);
    const wt = this.#worktree(run);
    // 기본 브랜치를 합쳤으면 그 지점부터: 기본 브랜치에 더해지는 변경만 보여 준다
    const base = this.#diffBase(run);
    const head = headCommit(wt);
    const files = git(wt, 'diff', '--name-only', `${base}..HEAD`).split('\n').filter(Boolean);
    const risky = riskyFiles(files);
    const report = this.store.lastSucceededStage(runId, 'verify')?.output;
    const project = this.#mustProject(run.projectId);
    const remote = gitRaw(project.repoPath, ['remote', 'get-url', PR_REMOTE]);
    const drift = baseDrift(project.repoPath, project.defaultBranch, head);
    const sync = run.stageInput.sync;
    return {
      branch: run.branch ?? '',
      base,
      head,
      defaultBranch: project.defaultBranch,
      ...drift,
      commits: Number(git(wt, 'rev-list', '--count', `${base}..HEAD`)),
      stat: git(wt, 'diff', '--stat', `${base}..HEAD`),
      report,
      risky,
      completion: run.config.completion,
      remote: remote.code === 0 ? remote.stdout.trim() : null,
      synced: sync && !sync.direct ? { behind: sync.behind, commits: sync.commits, conflicts: sync.conflicts } : null,
      implNotes: this.#implNotes(runId),
    };
  }

  #implNotes(runId: string): FinalGateInfo['implNotes'] {
    const stage = this.store.lastSucceededStage(runId, 'implement');
    const parsed = ImplementOutputSchema.safeParse(stage?.output);
    if (!stage || !parsed.success) return null;
    const concerns = parsed.data.concerns.map((c) => c.trim()).filter(Boolean);
    const unfinished = parsed.data.criteria.flatMap((c) => (c.status === 'done' ? [] : [{ id: c.id, status: c.status, note: c.note }]));
    return concerns.length || unfinished.length ? { round: stage.round, concerns, unfinished } : null;
  }

  /** 변경을 보여 줄 기준: 기본 브랜치와 만나는 지점 (기본 브랜치를 합쳤으면 합친 커밋). 그보다 앞이면 처음 base */
  #diffBase(run: Run): string {
    const base = run.baseCommit as string;
    const wt = this.#worktree(run);
    const project = this.#mustProject(run.projectId);
    const mb = gitRaw(wt, ['merge-base', 'HEAD', `refs/heads/${project.defaultBranch}`]);
    const point = mb.code === 0 ? mb.stdout.trim() : '';
    return point && point !== base && isAncestor(wt, base, point) ? point : base;
  }

}
