// 파이프라인 엔진 (설계 3절, ②계획 "엔진 동작").
// - advance(runId)는 게이트, 일시정지, 종료 상태에 닿을 때까지 단계를 실행하고 돌아온다.
// - 게이트 결정은 decisions 테이블에 저장되는 입력값이다. CLI와 ③ 데스크톱 앱이 같은 경로를 쓴다.
// - 단계 실행기는 멱등이다. 중단된 단계는 같은 회차로 다시 실행한다.
// - 검사 실패, 검증 fail·blocked는 route()로 구현 재시도, 재검증, 재설계, 사람에게 넘김 중 하나로 보낸다 (설계 3.2절).
// - 단계로 나눈 의뢰(설계 3.3절)는 구현·검사·감정을 단계마다 돌고, 마지막 단계가 합격하면 최종 결재로 간다.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';
import { DEFAULT_AGENT_MODELS, FULL_ISOLATION, type AgentAccess, type AgentActivity, type AgentAdapter, type AgentEvent, type AgentRole, type AgentRunResult } from '../agent.js';
import { STAGE_LABEL, type GateKind, type HqEvent, type RunStatus, type StageKind, type StoredEvent } from '../events.js';
import {
  addWorktreeDetached,
  commitAll,
  commitAllVerified,
  commitCount,
  commitHooks,
  commitMerge,
  commitPaths,
  commitTree,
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
  syncedBase,
  treeOf,
  treeWithEntry,
  unmergedPaths,
} from '../git.js';
import { checksConfigHash, COMMIT_HOOK_CHECK, extractFailures, judgeCheck, type CheckOutcome, type CheckVerdict } from '../checks.js';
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
  VerifyOutputSchema,
  type Criterion,
  type DesignOutput,
  type ImplementOutput,
  type StepPlan,
  E2eWriteOutputSchema,
  type VerifyOutput,
  type VerifyResult,
} from '../schemas.js';
import { runShellCommand, shellEnv } from '../shell.js';
import { ARTIFACTS_ENV, collectArtifacts } from './artifacts.js';
import { riskyFiles } from '../risky.js';
import type { EscalationInfo, ImplementInput, Run, RunPatch, Stage, StageInput, StepProgress, Store } from '../store.js';
import { criteriaOfStep, firstChangedStep, stepCountOf, stepOf, stepProblem } from '../steps.js';
import { removeRunWorktree } from '../prune.js';
import { TryOuts, type TryOutReason, type TryOutState } from '../tryout.js';
import { assertTransition, gateOf, isTerminal } from './machine.js';
import { handoverCandidates, LIMIT_HANDOVER_SETTING_KEY, OWNER_USAGE_CAP, parseLimitHandover, stillLimited, type LimitHandoverSettings } from './limit-handover.js';
import {
  designPrompt,
  implementPrompt,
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
import { gateRound } from '../handoff.js';
import {
  coAuthorTrailers,
  commitBody,
  commitTitle,
  defaultCommitStyle,
  formatCommitMessage,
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
  report: unknown;
}

/** 설계 결재: 단계로 나눈 의뢰에서 합격한 단계가 있을 때(설계 복귀) 승인하면 어디부터 다시 하는지 */
export interface DesignGateLock {
  /** 합격해 잠긴 단계 수 (1..passed) */
  passed: number;
  /** 승인하면 다시 구현할 첫 단계. passed보다 작거나 같으면 합격한 단계의 기준이 바뀐 것이다 */
  restart: number;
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

/** 구현 커밋을 커밋 훅이 막았을 때 구현 단계 출력에 남기는 것. 검사 단계가 검사 실패로 바꿔 구현 담당에게 돌린다 */
interface CommitHookFailure {
  hooks: string[];
  exitCode: number | null;
  timedOut: boolean;
  /** 훅 출력 끝부분 (전체는 logFile) */
  output: string;
  durationMs: number;
  logFile: string;
}

/** 사람에게 넘긴 실행에서 고를 수 있는 행동 (설계 3.2절 끝) */
export const ESCALATION_ACTIONS = ['retry_implement', 'restart_step', 'reverify', 'redesign', 'final', 'retry_stage', 'cancel'] as const;
export type EscalationAction = (typeof ESCALATION_ACTIONS)[number];
export type EscalationDecision =
  | { action: 'retry_implement' }
  /**
   * 지금 단계(나누지 않은 의뢰는 구현 전체)를 처음부터: 앱이 브랜치를 그 단계의 구현 시작점으로 되감고(그사이 기록은 기록 커밋으로 다시 남김) 새 세션에 맡긴다.
   * 메모는 앞선 시도가 막힌 곳과 함께 구현 담당에게 간다 (2026-12-07 길드장 결정)
   */
  | { action: 'restart_step'; feedback?: string }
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
  /** 직접 써 보기 시간 (테스트용): 저절로 끄는 시간, 띄운 앱이 닫혔는지 보는 간격, 다른 프로세스의 결재를 보는 간격 */
  tryOut?: { maxMs?: number; pollMs?: number; watchMs?: number };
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
  /** consoleErrors는 개수, consoleErrorTexts는 앞의 3개 글 (예전 감정서에는 없음) */
  tests: { id: string; pass: boolean; error: string | null; durationMs: number; screenshot: string | null; consoleErrors: number; consoleErrorTexts?: string[] }[];
  missing: string[];
  ignored: string[];
  /** 테스트를 쓸 때 검증자가 남긴 메모 */
  notes: string;
  /** 단계로 나눈 의뢰: 앞 단계에서 합격한 E2E를 앱이 다시 돌린 결과 (설계 3.3절) */
  prior?: { id: string; pass: boolean; error: string | null; screenshot: string | null }[];
}

/** report-N.json의 window 절: 데스크톱 앱 첫 화면 (경로는 run 폴더 기준) */
type AppWindowReport = { command: string; log: string } & ({ screenshot: string; title: string; width: number; height: number; readyMs: number; blank: boolean } | { error: string });

/** criteria: 판정한 기준 (앞 단계 E2E가 다시 실패하면 그 기준이 더해짐). 없으면 감정에 넘긴 기준 그대로 */
type VerifyRun = { stop: AdvanceResult | undefined } | { data: VerifyOutput; model: string | null; verifierModifiedFiles: boolean; e2e?: E2eReport; criteria?: readonly Criterion[] };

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
  | { kind: 'limit'; resetAt?: number; detail: string; agent: string; role: EngineRole }
  | { kind: 'failed'; message: string };

/** 엔진이 에이전트를 부르는 역할 */
type EngineRole = 'design' | 'implement' | 'verify';

/** 역할별 시간 제한(초) */
function roleTimeoutSec(run: Run, role: EngineRole): number {
  const t = run.config.timeouts;
  return role === 'design' ? t.designSec : role === 'implement' ? t.implementSec : t.verifySec;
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
/** 앱 기록 폴더. 단계 커밋을 정리하거나 되감을 때 코드와 나눈다 */
const RECORD_DIR = '.headquarters';

/** 승인된 의뢰서 (단계는 나눈 의뢰에만 있다, 설계 3.3절) */
export interface ApprovedSpec {
  specMarkdown: string;
  criteria: Criterion[];
  designRound: number;
  /** 나누지 않았으면 빈 배열 */
  steps: StepPlan[];
  splitReason: string;
}

/** 커밋에 있는 승인된 spec과 acceptance.json */
export function readSpec(cwd: string, commit: string, runDir: string): ApprovedSpec {
  const spec = showFileAt(cwd, commit, `${runDir}/spec.md`);
  const acceptance = showFileAt(cwd, commit, `${runDir}/acceptance.json`);
  if (spec === null || acceptance === null) throw new Error(`승인된 spec을 찾을 수 없습니다: ${runDir}`);
  const a = JSON.parse(acceptance) as { criteria: Criterion[]; designRound?: number; steps?: StepPlan[]; splitReason?: string };
  return { specMarkdown: spec, criteria: a.criteria, designRound: a.designRound ?? 0, steps: a.steps ?? [], splitReason: a.splitReason ?? '' };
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
  /** 직접 써 보기 (최종 결재 동안 작업 폴더에서 띄운 개발 서버·앱). 엔진이 결재·취소를 반영하기 전에 끈다 */
  readonly tryOuts: TryOuts;
  readonly #tryOutListeners = new Set<(state: TryOutState) => void>();
  /** 결재·취소를 처리하는 중인 실행 (그동안 써 보기를 띄우지 않는다) */
  readonly #deciding = new Set<string>();
  #tryOutRecovery: Promise<unknown> = Promise.resolve();
  #tryOutWatch: ReturnType<typeof setInterval> | undefined;
  readonly #tryOutWatchMs: number;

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
    const t = deps.tryOut ?? {};
    this.#tryOutWatchMs = t.watchMs ?? 3_000;
    this.tryOuts = new TryOuts({
      logDir: (runId) => path.join(this.paths.run(runId).root, 'try-out'),
      onChange: (state) => {
        for (const l of this.#tryOutListeners) {
          try {
            l(state);
          } catch {
            // 화면 쪽 오류가 엔진을 멈추지 않게 한다
          }
        }
      },
      ...(t.maxMs !== undefined ? { maxMs: t.maxMs } : {}),
      ...(t.pollMs !== undefined ? { pollMs: t.pollMs } : {}),
    });
    // 최종 결재를 떠나면 써 보기를 끈다. 다시 최종 결재로 오면 지난 회차의 끈 이유를 지운다
    this.onEvent(({ runId, event: e }) => {
      if (e.type !== 'run.status') return;
      if (gateOf(e.status) === 'final') this.tryOuts.forget(runId);
      else void this.#leaveFinal(runId, 'left', '최종 결재를 떠나 껐습니다');
    });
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

  /** 사용 한도에 걸리면 다른 길드원에게 넘기기 (길드 설정, 설계 11절. 정하지 않았으면 켬, 길드장이 직접 쓰는 길드원은 Claude Code) */
  limitHandover(): LimitHandoverSettings {
    return parseLimitHandover(this.store.getSetting(LIMIT_HANDOVER_SETTING_KEY));
  }

  setLimitHandover(s: LimitHandoverSettings): LimitHandoverSettings {
    if (typeof s?.enabled !== 'boolean' || !Array.isArray(s.ownerAgents)) throw new Error('넘기기 설정은 enabled(참·거짓)와 ownerAgents(길드원 목록)가 있어야 합니다');
    const unknown = s.ownerAgents.filter((a) => !(a in this.#adapters));
    if (unknown.length) throw new Error(`모르는 길드원입니다: ${unknown.join(', ')}`);
    const v = { enabled: s.enabled, ownerAgents: [...new Set(s.ownerAgents)] };
    this.store.setSetting(LIMIT_HANDOVER_SETTING_KEY, v);
    return v;
  }

  #newRunId(): string {
    const date = localDate(this.#now());
    let id = '';
    do id = `${date}-${Math.random().toString(16).slice(2, 6)}`;
    while (this.store.getRun(id));
    return id;
  }

  /** 게이트 결정을 저장한다. 실제 반영은 다음 advance()에서 한다 */
  submitDecision(runId: string, gate: GateKind, decision: GateDecision): void {
    const run = this.#mustRun(runId);
    this.#checkDecision(run, gate, decision);
    this.store.insertDecision(runId, gate, this.#gateRound(run, gate), decision);
  }

  /** 받을 수 없는 결정이면 던진다 */
  #checkDecision(run: Run, gate: GateKind, decision: GateDecision): void {
    const runId = run.id;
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
    if (this.store.pendingDecision(runId, gate, this.#gateRound(run, gate))) throw new Error('이미 결재했습니다. 이 실행의 차례가 오면 그 결재대로 이어 갑니다');
  }

  /**
   * 결재를 받는다 (화면용). 받을 수 있는 결정이면 그 실행의 직접 써 보기를 먼저 끄고 저장한다.
   * 결재를 반영하면 작업 폴더를 머지·정리하거나 다시 구현하는데, 켜 둔 프로세스가 폴더를 붙잡으면 Windows에서 지우지 못한다.
   * submitDecision을 바로 불러도 advance()가 반영하기 전에 끄지만, 이것은 결재하는 즉시 끈다 (진행 차례를 기다리는 동안에도)
   */
  async decide(runId: string, gate: GateKind, decision: GateDecision): Promise<void> {
    await this.#tryOutRecovery;
    this.#checkDecision(this.#mustRun(runId), gate, decision);
    this.#deciding.add(runId);
    try {
      await this.tryOuts.stop(runId, 'decided', '결재해서 껐습니다');
      this.submitDecision(runId, gate, decision);
    } finally {
      this.#deciding.delete(runId);
    }
  }

  /** 취소한다 (화면용). 그 실행의 직접 써 보기를 먼저 끈 뒤 requestCancel */
  async cancel(runId: string): Promise<CancelResult> {
    await this.#tryOutRecovery;
    this.#mustRun(runId);
    this.#deciding.add(runId);
    try {
      await this.tryOuts.stop(runId, 'cancelled', '취소해서 껐습니다');
      return this.requestCancel(runId);
    } finally {
      this.#deciding.delete(runId);
    }
  }

  // ---------- 직접 써 보기 (최종 결재 동안 작업 폴더에서 띄운 개발 서버·앱) ----------
  onTryOut(listener: (state: TryOutState) => void): () => void {
    this.#tryOutListeners.add(listener);
    return () => this.#tryOutListeners.delete(listener);
  }

  tryOut(runId: string): TryOutState | null {
    return this.tryOuts.get(runId);
  }

  /** 띄운다. 최종 결재를 기다리고, 아직 결재하지 않은 실행만 */
  async startTryOut(runId: string): Promise<TryOutState> {
    await this.#tryOutRecovery;
    const run = this.#mustRun(runId);
    // 결재를 처리하는 동안 띄우면 머지·정리할 작업 폴더를 다시 붙잡는다
    if (this.#deciding.has(runId) || this.decidedGate(runId)) throw new Error('결재를 처리하는 중이라 띄우지 않습니다');
    const state = this.tryOuts.start(run);
    this.#watchTryOuts();
    return state;
  }

  stopTryOut(runId: string): Promise<void> {
    return this.tryOuts.stop(runId, 'manual', '껐습니다');
  }

  /** 앱을 열 때: 지난번 앱이 비정상으로 끝나 남은 써 보기 프로세스를 정리한다. 그동안 써 보기·결재·취소는 기다린다 */
  recoverTryOuts(): Promise<number> {
    const p = this.tryOuts.recover(this.store.listRuns({ limit: 500 }).map((r) => r.id)).catch(() => 0);
    this.#tryOutRecovery = p;
    return p;
  }

  /** 앱을 끌 때 */
  async closeTryOuts(): Promise<void> {
    clearInterval(this.#tryOutWatch);
    this.#tryOutWatch = undefined;
    await this.tryOuts.stopAll();
  }

  /** 다른 프로세스(CLI)에서 결재·취소한 것은 이벤트가 오지 않아 켜 둔 동안 몇 초마다 본다 */
  #watchTryOuts(): void {
    if (this.#tryOutWatch) return;
    this.#tryOutWatch = setInterval(() => {
      const live = this.tryOuts.liveRuns();
      if (!live.length) {
        clearInterval(this.#tryOutWatch);
        this.#tryOutWatch = undefined;
        return;
      }
      for (const id of live) {
        const run = this.store.getRun(id);
        if (!run || gateOf(run.status) !== 'final' || (!this.#deciding.has(id) && this.decidedGate(id))) void this.#leaveFinal(id, 'elsewhere', '다른 곳에서 결재하거나 취소해서 껐습니다');
      }
    }, this.#tryOutWatchMs);
    this.#tryOutWatch.unref?.();
  }

  /** 최종 결재를 떠난 실행: 써 보기를 끄고, 결재를 반영하며 지우지 못한 작업 폴더(써 보기가 붙잡고 있었음)를 다시 지운다 */
  async #leaveFinal(runId: string, reason: TryOutReason, note: string): Promise<void> {
    if (!this.tryOuts.get(runId)) return;
    await this.tryOuts.stop(runId, reason, note);
    const run = this.store.getRun(runId);
    if (!run?.worktreePath || (run.status !== 'done' && run.status !== 'cancelled') || !existsSync(run.worktreePath)) return;
    const project = this.store.getProject(run.projectId);
    if (!project) return;
    const r = removeRunWorktree(project.repoPath, run.worktreePath, this.paths.worktrees);
    this.emit(run.id, {
      type: 'log',
      level: r.ok ? 'info' : 'warn',
      message: r.ok ? `직접 써 보기를 끈 뒤 남아 있던 작업 폴더를 지웠습니다: ${run.worktreePath}` : `직접 써 보기를 끈 뒤에도 작업 폴더를 지우지 못했습니다 (${r.error ?? '까닭 모름'}): ${run.worktreePath}`,
    });
  }

  /** 결재를 반영하거나 취소하기 전: 이 프로세스에서 켜 둔 써 보기를 끈다 (작업 폴더를 붙잡지 않게) */
  async #releaseTryOut(run: Run): Promise<void> {
    if (!this.tryOuts.get(run.id)) return;
    if (run.cancelRequestedAt || gateOf(run.status) !== 'final' || this.decidedGate(run.id)) await this.tryOuts.stop(run.id, 'decided', '결재를 반영하려고 껐습니다');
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
    return gateRound(run, gate);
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
        let run = this.#mustRun(runId);
        if (this.tryOuts.get(runId)) {
          await this.#releaseTryOut(run);
          run = this.#mustRun(runId);
        }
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
    // 비교 실험의 단독 실행은 걷어냈다(설계 결정 49). 예전 앱 데이터에 끝나지 않은 단독 실행이 남아 있으면 취소한다
    if (run.kind === 'solo' && !isTerminal(run.status)) return this.#cancel(run, '단독 실행(비교 실험)은 더 이상 지원하지 않습니다');
    switch (run.status) {
      case 'queued':
        return this.#prepare(run);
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

  /**
   * 담당이 사용 한도에 걸림 (설계 11절). 다른 길드원에게 넘길 수 있으면 넘기고 같은 단계를 이어 간다(undefined).
   * 넘길 길드원이 없거나 길드 설정에서 껐으면 재개 시각까지 쉰다
   */
  async #limitReached(run: Run, stage: Stage, limit: { resetAt?: number; detail: string; agent: string; role: EngineRole }): Promise<AdvanceResult | undefined> {
    this.store.endStage(stage.id, 'failed', 'limit', { detail: limit.detail });
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome: 'limit', detail: limit.detail });
    // 이미 지난 재개 시각으로 자동 재개하면 곧바로 다시 막혀 되풀이된다. 그때는 사람이 재개한다
    const resetAt = limit.resetAt && limit.resetAt > this.#now() ? limit.resetAt : undefined;
    if (await this.#handover(run, limit.role, limit.agent, resetAt)) return undefined;
    if (limit.resetAt && !resetAt) this.#log(run.id, 'warn', `${limit.agent} 한도의 재개 시각(${new Date(limit.resetAt).toLocaleString()})이 이미 지났습니다. 자동으로 재개하지 않습니다`);
    const next = this.#move(this.#mustRun(run.id), 'paused_usage_limit', { pausedFrom: run.status, pausedUntil: resetAt ?? null }, limit.detail);
    this.emit(run.id, { type: 'limit.paused', agent: limit.agent, ...(resetAt ? { resetAt } : {}) });
    return { runId: run.id, status: next.status, reason: limit.detail };
  }

  /**
   * 한도에 걸린 역할을 넘겨받을 길드원을 찾아 이 의뢰의 역할 배정을 바꾼다. 넘겼으면 true.
   * 넘긴 역할은 의뢰가 끝날 때까지 넘겨받은 길드원이 맡는다 (돌아가면 세션이 또 끊김). 구현이면 앞 담당의 세션은 버린다
   */
  async #handover(stale: Run, role: EngineRole, blocked: string, resetAt: number | undefined): Promise<boolean> {
    const settings = this.limitHandover();
    if (!settings.enabled) return false;
    const run = this.#mustRun(stale.id);
    const limitedAgents = { ...run.limitedAgents, [blocked]: resetAt ?? null };
    const coders = this.store
      .listAttempts(run.id)
      .filter((a) => a.role === 'implement')
      .map((a) => a.agent);
    const candidates = handoverCandidates({ role, roles: run.config.roles, agents: Object.keys(this.#adapters), limited: stillLimited(limitedAgents, this.#now()), coders });
    for (const agent of candidates) {
      const why = await this.#cannotTakeOver(agent, settings);
      if (why) {
        this.#log(run.id, 'info', `${agent}에게 넘기지 않습니다: ${why}`);
        continue;
      }
      const roles = { ...run.config.roles, [role]: agent };
      this.store.updateRun(run.id, { config: { ...run.config, roles }, limitedAgents, ...(role === 'implement' ? { implSessionId: null } : {}) });
      // 한도 메시지 원본은 바로 앞 stage.ended(limit)의 detail에 남는다
      this.emit(run.id, { type: 'limit.handover', role, from: blocked, to: agent, ...(resetAt ? { resetAt } : {}) });
      return true;
    }
    this.#log(run.id, 'info', `${STAGE_LABEL[role]}을(를) 넘겨받을 길드원이 없어 한도가 풀리기를 기다립니다`);
    return false;
  }

  /** 넘겨받지 못하는 까닭 (준비 안 됨, 길드장 몫의 사용률). 받을 수 있으면 null */
  async #cannotTakeOver(agent: string, settings: LimitHandoverSettings): Promise<string | null> {
    const adapter = this.#adapters[agent];
    if (!adapter) return '어댑터가 없습니다';
    try {
      const ready = await adapter.checkReady();
      if (!ready.ok) return `준비되지 않았습니다${ready.detail ? ` (${oneLine(ready.detail, 120)})` : ''}`;
    } catch (e) {
      return `준비 확인에 실패했습니다 (${oneLine(errMessage(e), 120)})`;
    }
    if (!settings.ownerAgents.includes(agent)) return null;
    // 길드장이 직접 쓰는 길드원: 사용률을 읽지 못하면 길드장 몫을 지키는 쪽으로 넘기지 않는다
    const owner = '길드장이 직접 쓰는 길드원';
    if (!adapter.readUsage) return `${owner}인데 사용량을 읽을 수 없습니다`;
    try {
      const u = await adapter.readUsage();
      if (!u.ok || u.windows.length === 0) return `${owner}인데 사용량을 읽지 못했습니다${u.error ? ` (${oneLine(u.error, 120)})` : ''}`;
      const top = Math.max(...u.windows.map((w) => w.usedPercent));
      return top >= OWNER_USAGE_CAP ? `${owner}이라 사용률 ${OWNER_USAGE_CAP}% 아래일 때만 넘겨받습니다 (지금 ${top}%)` : null;
    } catch (e) {
      return `${owner}인데 사용량을 읽지 못했습니다 (${oneLine(errMessage(e), 120)})`;
    }
  }

  #resumeFromPause(run: Run): AdvanceResult | undefined {
    if (run.pausedUntil && this.#now() < run.pausedUntil) {
      return { runId: run.id, status: run.status, reason: `재개 가능 시각: ${new Date(run.pausedUntil).toLocaleString()}` };
    }
    const to = run.pausedFrom ?? 'designing';
    // 풀리는 시각을 모르던 한도는 쉬고 나면 풀렸다고 본다 (다시 넘겨받을 수 있게)
    const limitedAgents = Object.fromEntries(Object.entries(run.limitedAgents).filter(([, until]) => until !== null));
    this.#move(run, to, { pausedFrom: null, pausedUntil: null, limitedAgents });
    this.emit(run.id, { type: 'limit.resumed' });
    return undefined;
  }

  // ---------- 준비: detached worktree (설계 5.1절) ----------
  /**
   * 실패하면(저장소 폴더가 옮겨짐, 기본 브랜치가 없어짐, 작업 사본 폴더를 만들 수 없음 등) 다른 단계처럼 한 번 더 해 보고 길드장을 부른다.
   * 예전에는 오류를 던져 의뢰가 접수 상태로 남았다 (앱의 기록에만 남고, 밖에서 붙인 쪽은 알 수 없었음)
   */
  #prepare(run: Run): AdvanceResult | undefined {
    const stage = this.store.startStage(run.id, 'prepare', 0);
    this.emit(run.id, { type: 'stage.started', stage: 'prepare', round: 0 });
    let worktree: string;
    let base = run.baseCommit;
    try {
      const project = this.#mustProject(run.projectId);
      worktree = run.worktreePath ?? this.paths.worktree(project.id, run.id);
      if (!(existsSync(worktree) && gitRaw(worktree, ['rev-parse', 'HEAD']).code === 0)) {
        rmSync(worktree, { recursive: true, force: true });
        gitRaw(project.repoPath, ['worktree', 'prune']);
        base = git(project.repoPath, 'rev-parse', `refs/heads/${project.defaultBranch}`);
        mkdirSync(path.dirname(worktree), { recursive: true });
        addWorktreeDetached(project.repoPath, worktree, base);
      }
      base ??= headCommit(worktree);
    } catch (e) {
      return this.#stageFailed(run, stage, oneLine(errMessage(e), 500));
    }
    this.store.endStage(stage.id, 'succeeded', 'ok', { output: { worktree, base } });
    this.emit(run.id, { type: 'stage.ended', stage: 'prepare', round: 0, outcome: 'ok' });
    this.#move(run, 'designing', { worktreePath: worktree, baseCommit: base, lastAppCommit: base, designRound: Math.max(run.designRound, 1) });
    return undefined;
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
      // 단계로 나눈 의뢰에서 합격한 단계는 잠근다 (설계 3.3절)
      ...(run.implAttempt > 0 && run.step > 1 ? { lockedSteps: run.step - 1 } : {}),
      ...this.#branchPromptInput(run),
      recentCommits: this.#recentCommits(run),
    });
    const r = await this.#runAgent(run, stage, 'design', prompt, DesignOutputSchema, 'read-only', signal);
    if (r.kind === 'interrupted') return this.#interrupted(run, stage);
    if (r.kind === 'limit') return this.#limitReached(run, stage, r);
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

  /** 앱이 보증해야 하는 규칙: e2e는 개발 서버가 있을 때만, ID 중복 없음, 나눴으면 단계마다 기준이 있음 */
  #checkDesign(run: Run, design: DesignOutput): DesignOutput | string {
    const ids = design.criteria.map((c) => c.id);
    if (new Set(ids).size !== ids.length) return `완료 기준 ID가 중복됩니다: ${ids.join(', ')}`;
    // 나누지 않았으면(단계 0~1개) 모든 기준을 단계 1로 둔다
    const d = design.steps.length <= 1 ? { ...design, criteria: design.criteria.map((c) => ({ ...c, step: 1 })) } : design;
    const problem = stepProblem(d);
    if (problem) return problem;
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
    // 구현 뒤에 설계로 돌아왔으면: 재시도 횟수는 0부터, 구현 담당은 새 세션, 코드는 그대로 (설계 3.2절)
    const respec = run.implAttempt > 0;
    // 단계 (설계 3.3절): 처음이면 단계 1부터. 설계 복귀면 합격한 단계는 그대로 두고 지금 단계부터,
    // 합격한 단계의 기준이 바뀌었으면(길드장이 결재에서 승인함) 바뀐 가장 앞 단계부터
    const stepCount = stepCountOf(design);
    let step = 1;
    let steps: StepProgress[] = [{ base: run.baseCommit as string, passedRound: null }];
    if (respec) {
      const changed = run.step > 1 ? firstChangedStep(this.#approvedSpec(run).criteria, design.criteria, run.step - 1) : null;
      step = Math.min(changed ?? run.step, stepCount);
      steps = this.#stepProgress(run)
        .slice(0, step)
        .map((p, i) => (i === step - 1 ? { ...p, passedRound: null } : p));
      if (step < run.step) this.#log(run.id, 'warn', `합격한 단계 ${step}의 기준이 바뀌어 단계 ${step}부터 다시 구현합니다`);
    }
    const dir = path.join(wt, runDir);
    mkdirSync(dir, { recursive: true });
    // 저장소에 커밋하는 글에는 이 컴퓨터의 경로(사용자 이름이 든 앱 데이터·홈 폴더)를 가린다
    const mask = this.#repoMask(wt);
    writeFileSync(path.join(dir, 'spec.md'), mask.text(design.specMarkdown.endsWith('\n') ? design.specMarkdown : `${design.specMarkdown}\n`));
    // 나누지 않은 의뢰의 기록은 이 기능 전과 같은 모양 (단계 번호 없음)
    const acceptance = {
      runId: run.id,
      goal: run.goal,
      designRound: run.designRound,
      ...(stepCount > 1 ? { steps: design.steps, splitReason: design.splitReason } : {}),
      criteria: stepCount > 1 ? design.criteria : design.criteria.map(({ step: _s, ...c }) => c),
      openQuestions: design.openQuestions.map((q) => ({ ...q, decision: q.proposal })),
    };
    writeFileSync(path.join(dir, 'acceptance.json'), `${JSON.stringify(mask.deep(acceptance), null, 2)}\n`);
    const first = run.lastAppCommit === run.baseCommit;
    const message = this.#recordMessage(run, { kind: 'spec', revised: !first }, ['design']);
    const commit = commitPaths(wt, [runDir], message) ?? headCommit(wt);
    const stageInput: StageInput = respec ? { implement: { kind: 'respec' } } : {};
    if (!respec && stepCount > 1) this.#log(run.id, 'info', `작업을 ${stepCount}단계로 나눴습니다: ${design.steps.map((p, i) => `${i + 1}. ${p.name}`).join(', ')}`);
    this.#move(run, 'implementing', {
      slug,
      branch,
      runDir,
      lastAppCommit: commit,
      stageInput,
      step,
      stepCount,
      // 이 단계의 구현 시작점: 처음이면 의뢰서 커밋. 설계 복귀면 그 단계의 원래 시작점을 그대로 둔다 (의뢰서 수정은 단계를 정리할 때 기록 커밋에 묶임)
      steps: steps.map((p, i) => (i === step - 1 && !p.start ? { ...p, start: commit } : p)),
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
    const input = run.stageInput.implement;
    const retry = input && input.kind !== 'respec' ? this.#retryInput(input, run) : undefined;
    const sync = input?.kind === 'sync' ? input : undefined;
    // 합치다 충돌한 경우: 중단 뒤나 에이전트가 합치기를 취소한 뒤라면 다시 합쳐 충돌 상태로 맡긴다
    if (sync?.conflicts.length) {
      const wt = this.#worktree(run);
      if (!mergeInProgress(wt) && !isAncestor(wt, sync.target, 'HEAD')) gitRaw(wt, ['merge', '--no-ff', '--no-edit', sync.target]);
    }
    // 이어받기: 같은 회차를 앞 담당이 하다 사용 한도로 멈춰 다른 길드원에게 넘겼다 (설계 11절). 새 세션, 작업 폴더의 변경을 이어 간다
    const previous = !newAttempt && last ? this.store.listAttempts(run.id).filter((a) => a.stageId === last.id).at(-1) : undefined;
    const handedOver = previous !== undefined && previous.agent !== this.#agentFor(run, 'implement');
    // 이어 가기: 같은 회차가 중단·실패했으면 같은 세션. 재시도·합치기: 구현 담당의 같은 세션(설계 6절). 설계 복귀·처음부터 다시: 새 세션
    const mode = handedOver
      ? 'handover'
      : !newAttempt && run.implSessionId
        ? 'continue'
        : sync
          ? 'sync'
          : input?.kind === 'restart'
            ? 'restart'
            : retry
              ? 'retry'
              : input?.kind === 'respec'
                ? 'respec'
                : 'new';
    const resumeSessionId = (mode === 'continue' || mode === 'retry' || mode === 'sync') && run.implSessionId ? run.implSessionId : undefined;
    const stage = this.#startStage(run, 'implement', attempt, 'implement');
    const spec = this.#approvedSpec(run);
    const stepped = stepCountOf(spec) > 1;
    const prompt = implementPrompt({
      specMarkdown: spec.specMarkdown,
      criteria: spec.criteria,
      checks: run.config.checks,
      guidelines: this.#guidelines(run),
      runDir: run.runDir as string,
      mode,
      ...(retry ? { retry } : {}),
      baselineFailures: this.#baselineFailures(run),
      ...(run.config.devServer && this.#stepCriteria(run, spec).some((c) => c.verify === 'e2e') ? { devServer: run.config.devServer } : {}),
      commitGuide: this.#commitStyle(run).guide,
      commitHooks: commitHooks(this.#worktree(run)),
      // 기본 브랜치를 합쳤으면 단계를 마칠 때 커밋을 정리하지 않는다 (#squashStep). 받은 제목이 그대로 남으니 이번 것만 쓰게
      ...(sync || this.#stepHasMerge(run) ? { commitsKept: true } : {}),
      // 단계로 나눈 의뢰: 의뢰서 전체와 "이번에는 단계 k만" (설계 3.3절)
      ...(stepped ? { step: { n: run.step, plan: spec.steps } } : {}),
    });
    const r = await this.#runAgent(run, stage, 'implement', prompt, ImplementOutputSchema, 'workspace-write', signal, resumeSessionId ? { resumeSessionId } : {});
    if (r.kind === 'interrupted') return this.#interrupted(run, stage);
    if (r.kind === 'limit') return this.#limitReached(run, stage, r);
    if (r.kind === 'failed') return this.#stageFailed(run, stage, r.message);

    const err = await this.#afterImplement(run.id, stage, r.data, r.result.sessionId, sync?.conflicts.length ? sync : undefined, signal);
    if (err === 'cancelled') return this.#interrupted(this.#mustRun(run.id), stage);
    if (err) return this.#stageFailed(run, stage, err, 'merge');
    return undefined;
  }

  /**
   * 구현이 끝난 뒤: 보호 파일 복구, 앱 커밋, 검사로.
   * sync: 기본 브랜치를 합치다 충돌한 것을 구현 담당이 해결함. 두 부모를 둔 커밋으로 합치기를 마무리한다. 마무리할 수 없으면 오류 문구.
   * 구현 커밋은 저장소의 커밋 훅을 거친다. 훅이 막으면 커밋하지 않고 검사로 넘겨, 검사 단계가 훅 실패를 검사 실패로 다룬다.
   * 충돌을 푼 합치기 커밋은 commit-tree로 만들어 훅을 거치지 않는다
   */
  async #afterImplement(
    runId: string,
    stage: Stage,
    data: Record<string, unknown> & { commitTitle: string; commitBody: string },
    sessionId: string | undefined,
    sync: { target: string; conflicts: string[] } | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> {
    const run = this.#mustRun(runId);
    const wt = this.#worktree(run);
    // 구현 담당이 쓴 제목과 본문 (비었으면 의뢰 제목), 끝 표기는 앱이 붙인다
    const message = this.#commitMessage(run, {
      title: commitTitle(data.commitTitle) || this.#commitStyle(run).title,
      body: commitBody(data.commitBody),
      roles: ['implement'],
    });
    let integrity: { protectedFilesModified: boolean; agentCommitted: boolean };
    let commit: string | null;
    let hook: CommitHookFailure | undefined;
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
      const c = await commitAllVerified(wt, message, { exclude: run.setupExcludes, timeoutMs: run.config.timeouts.checkSec * 1000, ...(signal ? { signal } : {}) });
      if ('cancelled' in c) return 'cancelled';
      if ('hookFailed' in c) {
        commit = null;
        const logFile = path.join(this.paths.run(run.id).checks, `a${stage.round}-commit-hook.log`);
        mkdirSync(path.dirname(logFile), { recursive: true });
        writeFileSync(logFile, `${c.hookFailed.output}\n`);
        hook = { ...c.hookFailed, output: trimTail(c.hookFailed.output, RETRY_TAIL_CHARS), logFile };
        this.#log(run.id, 'warn', `커밋 훅(${c.hookFailed.hooks.join(', ')})이 구현 ${stage.round}회차의 커밋을 막았습니다${c.hookFailed.timedOut ? ' (시간 초과)' : ''}. 정해진 검사 실패처럼 구현 담당에게 돌려 고치게 합니다`);
      } else commit = c.commit;
    }
    if (!commit && !hook) this.#log(run.id, 'warn', `구현 ${stage.round}회차에서 바뀐 파일이 없습니다`);
    this.store.tx(() => {
      const { implement: _done, ...rest } = run.stageInput;
      const next = this.store.updateRun(run.id, { lastAppCommit: commit ?? run.lastAppCommit, stageInput: rest, ...(sessionId ? { implSessionId: sessionId } : {}) });
      this.#endStage(run, stage, 'ok', { ...data, integrity, commit, ...(hook ? { hook } : {}) });
      this.emit(run.id, { type: 'artifact.handoff', from: this.#agentFor(run, 'implement'), to: 'checks', artifact: 'build', ...(commit ? { ref: commit } : {}) });
      this.#move(next, 'checking');
    });
    return undefined;
  }

  /** 이 회차 구현의 커밋을 커밋 훅이 막았으면 그 내용 */
  #hookFailureOf(run: Run, round: number): CommitHookFailure | undefined {
    const last = this.store.lastStage(run.id, 'implement');
    if (!last || last.round !== round || last.status !== 'succeeded') return undefined;
    return (last.output as { hook?: CommitHookFailure } | null)?.hook;
  }

  #retryInput(input: Exclude<ImplementInput, { kind: 'respec' }>, run: Run): RetryInput {
    if (input.kind === 'sync') return { kind: 'sync', defaultBranch: this.#mustProject(run.projectId).defaultBranch, commits: input.commits, conflicts: input.conflicts, checks: input.checks };
    if (input.kind === 'feedback') return { kind: 'feedback', feedback: input.feedback, ...(input.unpassed ? { unpassed: true } : {}) };
    if (input.kind === 'restart') return { kind: 'restart', feedback: input.feedback, checks: input.checks, failures: input.failures };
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

  async #runCheck(run: Run, name: string, command: string, logName: string, signal: AbortSignal | undefined, env?: Record<string, string>): Promise<CheckOutcome | 'cancelled'> {
    const wt = this.#worktree(run);
    const r = await runShellCommand({
      command,
      cwd: wt,
      logFile: path.join(this.paths.run(run.id).checks, logName),
      timeoutMs: run.config.timeouts.checkSec * 1000,
      ...(signal ? { signal } : {}),
      ...(env ? { env } : {}),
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
    // 커밋 훅이 이번 구현의 커밋을 막았으면 첫 검사 실패로 (나머지 검사도 돌려 한 번에 돌려준다).
    // 머지 직전에 기본 브랜치를 합친 코드의 검사는 구현 회차가 같아도 따로다 (그 전에 최종 결재로 보내며 훅 없이 커밋했다)
    const hook = run.stageInput.sync?.direct ? undefined : this.#hookFailureOf(run, round);
    if (hook) {
      results.push({
        name: COMMIT_HOOK_CHECK,
        command: `git commit (${hook.hooks.join(', ')})`,
        exitCode: hook.exitCode,
        timedOut: hook.timedOut,
        failures: [],
        parsed: false,
        tail: hook.output,
        durationMs: hook.durationMs,
        logFile: hook.logFile,
        passed: false,
        newFailures: [hook.timedOut ? '커밋 훅이 시간 안에 끝나지 않아 커밋하지 못함' : `커밋 훅이 커밋을 막음 (종료 코드 ${hook.exitCode ?? '?'})`],
        baselineFailed: false,
      });
      this.emit(run.id, { type: 'check.result', name: COMMIT_HOOK_CHECK, passed: false, exitCode: hook.exitCode, durationMs: hook.durationMs, newFailures: 1 });
    }
    // 검사 산출물 (설계 7.3절): 검사 단계마다 빈 폴더. 감정 담당과 길드장이 거기 남은 그림을 본다
    const artifactsDir = this.paths.run(run.id).artifacts(stage.id);
    mkdirSync(artifactsDir, { recursive: true });
    const checkEnv = { ...shellEnv(), [ARTIFACTS_ENV]: artifactsDir };
    for (const c of run.config.checks) {
      const o = await this.#runCheck(run, c.name, c.command, `a${round}-${c.name}.log`, signal, checkEnv);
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
    if (failed.length) {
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
    const checksStage = this.store.lastSucceededStage(run.id, 'checks', run.implAttempt);
    const checks = (checksStage?.output as CheckVerdict[] | undefined) ?? [];
    const artifacts = checksStage ? collectArtifacts(this.paths.run(run.id).artifacts(checksStage.id)) : null;
    const previouslyBlocked = run.stageInput.verify?.blocked ?? [];
    // 최종 결재에서 고쳐 오게 한 요청: 감정사가 명세 밖 변경으로 오해하지 않게, 요청대로 고쳐졌는지도 보게
    const guildRequests = this.store.decisionsOf(run.id, 'final').flatMap((d) => {
      const x = d.decision as FinalDecision;
      return d.consumed && x.action === 'rework' ? [x.feedback] : [];
    });
    // 단계로 나눈 의뢰: 이번 단계의 기준과 이번 단계의 변경만 판정한다. 의뢰서는 전체를 준다 (설계 3.3절)
    const stepped = stepCountOf(spec) > 1;
    const current = this.#stepCriteria(run, spec);
    const diff = diffForReview(wt, this.#verifyDiffBase(run));
    const context: VerifyPromptInput = {
      specMarkdown: spec.specMarkdown,
      criteria: current,
      checks,
      diff: diff.diff,
      diffTruncated: diff.truncated,
      diffStat: diff.stat,
      guidelines: this.#guidelines(run),
      ...(previouslyBlocked.length ? { previouslyBlocked } : {}),
      ...(guildRequests.length ? { guildRequests } : {}),
      ...(stepped ? { step: { n: run.step, plan: spec.steps } } : {}),
      ...(artifacts ? { artifacts } : {}),
    };
    // 데스크톱 앱: 감정 전에 첫 창을 찍어 감정사에게 준다
    const shot = await this.#captureWindow(run, stage, signal);
    if (shot === 'aborted') return this.#interrupted(run, stage);
    if (shot) context.appWindow = shot.context;
    // 앞 단계에서 합격한 E2E 테스트: 앱이 다시 돌려 깨지지 않았는지 본다. 이번 단계에 e2e 기준이 없어도 개발 서버를 띄운다
    const prior = stepped && run.config.devServer !== null ? this.#priorE2eTests(run, spec.criteria) : [];
    // e2e 기준(또는 다시 돌릴 앞 단계 E2E)이 있고 개발 서버가 설정되어 있으면 2단계(테스트 작성 → 실행 → 판정), 아니면 한 번에 판정
    const useE2e = run.config.devServer !== null && (current.some((c) => c.verify === 'e2e') || prior.length > 0);
    const v = useE2e ? await this.#verifyE2e(run, stage, context, signal, { prior, criteria: spec.criteria }) : await this.#verifyReview(run, stage, context, signal);
    if ('stop' in v) return v.stop;

    // 앞 단계 E2E가 다시 실패하면 그 기준도 이번에 판정했다
    const judged = v.criteria ?? current;
    const results = normalizeResults(judged, v.data.results);
    const counts = countVerdicts(results);
    const implStage = this.store.lastSucceededStage(run.id, 'implement', run.implAttempt);
    const implIntegrity = (implStage?.output as { integrity?: { protectedFilesModified: boolean } } | undefined)?.integrity;
    const decision: RouteDecision = route({
      checksPassed: checks.every((c) => c.passed),
      results,
      reverifiedThisAttempt: run.reverifiedAttempt === run.implAttempt,
      designReturns: run.designReturns,
      maxDesignReturns: MAX_DESIGN_RETURNS,
      implRetries: run.implRetries,
      maxImplRetries: run.config.maxImplRetries,
    });
    const report = {
      runId: run.id,
      round,
      attempt: run.implAttempt,
      // 단계로 나눈 의뢰만: 이 감정이 판정한 단계 (회차는 의뢰 전체로 이어 센다)
      ...(stepped ? { step: run.step } : {}),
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
      ...(artifacts ? { artifacts: this.#artifactsReport(run, artifacts) } : {}),
      notes: v.data.notes,
      integrity: { protectedFilesModified: implIntegrity?.protectedFilesModified ?? false, verifierModifiedFiles: v.verifierModifiedFiles },
      verifier: { agent: run.config.roles.verify, model: v.model },
      next: decision.action,
    };
    const reportPath = `${run.runDir}/report-${round}.json`;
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
    // 새 검사·검증 결과가 나왔으니 "통과하지 못한 채 최종 게이트로 보냄" 표시는 지운다 (다시 보내면 그때 다시 단다)
    const { verify: _v, finalUnpassed: _u, ...rest } = run.stageInput;
    switch (decision.action) {
      case 'final': {
        const ref = source.kind === 'verify' ? { ref: source.reportPath } : {};
        // 합격한 단계는 구현 커밋 하나와 기록 커밋 하나로 정리한다 (재시도로 쌓인 커밋을 되감음)
        const tidy = this.#squashStep(run);
        const cur: Run = { ...run, ...tidy };
        // 단계로 나눈 의뢰: 이 단계를 잠그고(합격 회차를 남김) 다음 단계는 새 세션으로. 마지막 단계면 최종 결재로 (설계 3.3절)
        const steps = cur.stepCount > 1 ? this.#stepProgress(cur).map((p, i) => (i === cur.step - 1 ? { ...p, passedRound: cur.verifyRound } : p)) : tidy.steps;
        if (steps && cur.step < cur.stepCount) {
          const next = cur.step + 1;
          const head = cur.lastAppCommit as string;
          this.emit(run.id, { type: 'artifact.handoff', from: roles.verify, to: roles.implement, artifact: 'report', ...ref });
          this.#move(
            run,
            'implementing',
            { ...tidy, step: next, steps: [...steps, { base: head, start: head, passedRound: null }], implRetries: 0, implSessionId: null, stageInput: rest },
            `단계 ${cur.step}/${cur.stepCount} 합격. 다음 단계(${next}/${cur.stepCount})를 구현합니다`,
          );
          return undefined;
        }
        this.emit(run.id, { type: 'artifact.handoff', from: roles.verify, to: 'guild-master', artifact: 'report', ...ref });
        this.#move(run, 'awaiting_final_approval', { ...tidy, stageInput: rest, ...(steps ? { steps } : {}) });
        return undefined;
      }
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
  async #agentStop(run: Run, stage: Stage, r: Exclude<AgentOutcome<unknown>, { kind: 'ok' }>): Promise<AdvanceResult | undefined> {
    if (r.kind === 'interrupted') return this.#interrupted(run, stage);
    if (r.kind === 'limit') return this.#limitReached(run, stage, r);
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

  /** 감정서의 산출물 (결재 화면이 그림을 연다). 경로는 의뢰 폴더 기준 */
  #artifactsReport(run: Run, a: NonNullable<ReturnType<typeof collectArtifacts>>) {
    const root = this.paths.run(run.id).root;
    const rel = (f: string) => path.relative(root, f).replaceAll('\\', '/');
    return {
      dir: rel(a.dir),
      images: a.images.map((f) => ({ file: rel(f.file), name: f.name, bytes: f.bytes })),
      ...(a.moreImages ? { moreImages: a.moreImages } : {}),
      ...(a.tooLarge.length ? { tooLarge: a.tooLarge.map((f) => f.name) } : {}),
      ...(a.others.length ? { others: a.others.map((f) => f.name) } : {}),
    };
  }

  /** 리뷰만: 한 번 호출로 판정 */
  async #verifyReview(run: Run, stage: Stage, context: VerifyPromptInput, signal: AbortSignal | undefined): Promise<VerifyRun> {
    const wt = this.#worktree(run);
    const before = new Set(this.#untrackedAndModified(wt));
    const r = await this.#runAgent(run, stage, 'verify', verifyPrompt(context), VerifyOutputSchema, 'read-only', signal);
    const verifierModifiedFiles = this.#restoreAfterVerify(run, stage.round, before);
    if (r.kind !== 'ok') return { stop: await this.#agentStop(run, stage, r) };
    return { data: r.data, model: r.result.meta.model ?? null, verifierModifiedFiles };
  }

  /**
   * E2E (설계 7.2절, S4-P): 개발 서버 → 첫 화면 DOM → ① 검증자가 테스트 작성 → 앱이 별도 프로세스에서 실행 →
   * 개발 서버 끔 → ② 같은 대화를 이어 판정. 개발 서버·러너 실패는 인프라 오류(자동 재시도 1회 후 사람에게).
   * 단계로 나눈 의뢰(설계 3.3절): 개발 서버를 띄운 뒤 앞 단계에서 합격한 E2E 테스트(prior)를 앱이 먼저 다시 돌린다.
   * 실패한 것은 그 기준을 이번 감정에 더해 감정사가 테스트를 새로 쓰고 판정한다. 쓸 e2e 테스트가 없으면 개발 서버를 끄고 한 번에 판정한다.
   */
  async #verifyE2e(
    run: Run,
    stage: Stage,
    context: VerifyPromptInput,
    signal: AbortSignal | undefined,
    opts: { prior?: readonly { id: string; code: string }[]; criteria?: readonly Criterion[] } = {},
  ): Promise<VerifyRun> {
    const round = stage.round;
    const wt = this.#worktree(run);
    const dev = run.config.devServer as NonNullable<Run['config']['devServer']>;
    const runRoot = this.paths.run(run.id).root;
    const e2eDir = this.paths.run(run.id).e2e(round);
    mkdirSync(e2eDir, { recursive: true });
    let e2eIds = context.criteria.filter((c) => c.verify === 'e2e').map((c) => c.id);
    const verifier = run.config.roles.verify;
    let modified = false;
    let server: DevServerHandle | undefined;
    let write: { data: { tests: { id: string; code: string }[]; review: { id: string; observation: string }[]; notes: string }; sessionId: string | undefined } | undefined;
    let prior: E2eReport['prior'];
    let tests: { id: string; code: string }[] = [];
    let ignored: string[] = [];
    let results: RunnerTestResult[] = [];
    // 같은 주소의 개발 서버를 다른 의뢰(같은 거래처를 함께 진행)가 쓰는 중이면 끝날 때까지 기다린다
    let releasePort: () => void;
    try {
      releasePort = await acquireDevServerPort(dev.url, {
        ...(signal ? { signal } : {}),
        onWait: () => this.emit(run.id, { type: 'devserver', state: 'waiting', url: dev.url, detail: '같은 주소를 쓰는 다른 실행의 검증이 끝나기를 기다림' }),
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

      if (opts.prior?.length) {
        const perTest = run.config.timeouts.e2eTestSec * 1000;
        let rerun: RunnerTestResult[];
        try {
          rerun = await this.#e2e.run(dev.url, opts.prior, {
            shotsDir: path.join(e2eDir, 'prior'),
            testTimeoutMs: perTest,
            timeoutMs: opts.prior.length * (perTest + 20_000) + 60_000,
            ...(signal ? { signal } : {}),
          });
        } catch (e) {
          if (isAbort(e)) return { stop: this.#interrupted(run, stage) };
          return { stop: this.#stageFailed(run, stage, `앞 단계 E2E 다시 실행: ${errMessage(e)}`) };
        }
        writeFileSync(path.join(e2eDir, 'prior-results.json'), `${JSON.stringify(rerun, null, 2)}\n`);
        prior = rerun.map((r) => ({ id: r.id, pass: r.pass, error: r.error, screenshot: r.screenshot ? path.relative(runRoot, r.screenshot).replaceAll('\\', '/') : null }));
        const failed = rerun.filter((r) => !r.pass);
        this.#log(
          run.id,
          failed.length ? 'warn' : 'info',
          `앞 단계에서 합격한 E2E ${rerun.length}개를 다시 돌렸습니다: ${failed.length ? `${failed.map((r) => r.id).join(', ')} 실패, 이번 검증에서 다시 판정합니다` : '모두 통과'}`,
        );
        if (failed.length) {
          const ids = new Set(failed.map((r) => r.id));
          const again = (opts.criteria ?? []).filter((c) => ids.has(c.id) && !context.criteria.some((x) => x.id === c.id));
          context.criteria = [...context.criteria, ...again];
          context.priorFailures = failed.map((r) => ({ id: r.id, step: stepOf(again.find((c) => c.id === r.id) ?? {}), error: r.error ?? '' }));
          e2eIds = context.criteria.filter((c) => c.verify === 'e2e').map((c) => c.id);
        }
      }

      // 쓸 e2e 테스트가 없으면(이번 단계에 e2e 기준이 없고 앞 단계 E2E가 모두 통과) 개발 서버를 끄고 한 번에 판정한다
      if (e2eIds.length) {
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
        if (w.kind !== 'ok') return { stop: await this.#agentStop(run, stage, w) };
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
      }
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

    if (!write) {
      const r = await this.#verifyReview(run, stage, context, signal);
      if ('stop' in r) return r;
      return { ...r, criteria: context.criteria, e2e: { url: dev.url, devServerReadyMs: server?.readyMs ?? 0, tests: [], missing: [], ignored: [], notes: '', ...(prior ? { prior } : {}) } };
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
    if (j.kind !== 'ok') return { stop: await this.#agentStop(run, stage, j) };
    return {
      data: j.data,
      model: j.result.meta.model ?? null,
      verifierModifiedFiles: modified,
      criteria: context.criteria,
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
          // 길드장이 감정서에서 무슨 오류인지 볼 수 있게 앞의 몇 개만 (report는 저장소에 커밋되니 짧게).
          // 러너가 글을 400자로 줄이고 출처를 붙여 온다. 경로 가림은 자르기 전에 (잘린 경로는 가림 패턴에 안 맞아 사용자 이름 일부가 남음)
          ...(r.consoleErrors.length
            ? {
                consoleErrorTexts: r.consoleErrors.slice(0, 3).map((e) => {
                  const t = this.#repoMask(wt).text(e);
                  return t.length > 600 ? `${t.slice(0, 600)}…` : t;
                }),
              }
            : {}),
        })),
        missing,
        ignored,
        notes: write.data.notes,
        ...(prior ? { prior } : {}),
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
      const { sync: _s, complete: _c, verify: _v, finalUnpassed, ...rest } = run.stageInput;
      this.#move(
        run,
        'implementing',
        {
          implRetries: run.implRetries + 1,
          stageFloor: this.store.lastStage(run.id)?.id ?? 0,
          stageInput: { ...rest, implement: { kind: 'feedback', feedback: d.feedback.trim(), ...(finalUnpassed ? { unpassed: true } : {}) } },
        },
        '최종 결재에서 수정을 요청함',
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
    const out = this.store.lastSucceededStage(run.id, 'design', run.designRound)?.output as { commit?: CommitStyle | null; specMarkdown?: string } | undefined;
    return out?.commit ?? defaultCommitStyle(prTitle(out?.specMarkdown ?? null, run.goal));
  }

  /** 제목과 본문에 끝 표기(의뢰 번호, 그 일을 한 에이전트)를 붙이고 이 컴퓨터의 경로를 가린다. 회차는 넣지 않는다 */
  #commitMessage(run: Run, m: { title: string; body?: string; roles: readonly EngineRole[] }): string {
    const coAuthors = coAuthorTrailers(m.roles.flatMap((r) => this.#agentsFor(run, r)));
    const message = formatCommitMessage({ title: m.title, ...(m.body ? { body: m.body } : {}), trailers: [`${RUN_TRAILER}: ${run.id}`, ...coAuthors] });
    return this.#repoMask(this.#worktree(run)).text(message);
  }

  /** 앱 기록 커밋: 의뢰서와 완료 기준, 감정 보고서, 기본 브랜치 합치기 */
  #recordMessage(run: Run, r: RecordCommit, roles: readonly EngineRole[]): string {
    return this.#commitMessage(run, { title: recordTitle(this.#commitStyle(run), r), roles });
  }

  /**
   * 이 의뢰의 구현 커밋 제목 (브랜치 차례대로, 충돌을 푼 합치기 포함). 머지 본문에 "바뀐 것"으로 적는다.
   * 정리한 단계는 그 구현 커밋 하나, 정리하지 못한 단계(기본 브랜치를 합침)는 구현 단계가 남긴 커밋. 되감아 브랜치에서 빠진 커밋은 적지 않는다
   */
  #implementSubjects(run: Run, repo: string): string[] {
    const wanted = new Set([
      ...run.steps.flatMap((p) => (p.commit ? [p.commit] : [])),
      ...this.store.listStages(run.id).flatMap((s) => {
        const c = s.kind === 'implement' && s.status === 'succeeded' ? (s.output as { commit?: unknown } | null)?.commit : undefined;
        return typeof c === 'string' ? [c] : [];
      }),
    ]);
    const tip = run.lastAppCommit ?? run.branch;
    if (!tip || !run.baseCommit) return [];
    const onBranch = gitRaw(repo, ['rev-list', '--reverse', '--first-parent', `${run.baseCommit}..${tip}`]);
    if (onBranch.code !== 0) return [];
    return onBranch.stdout
      .split('\n')
      .filter((c) => wanted.has(c))
      .flatMap((c) => {
        const r = gitRaw(repo, ['log', '-1', '--format=%s', c]);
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
      results: run.stepCount > 1 ? this.#latestResults(run, design?.criteria ?? []) : (this.#lastReport(run)?.results ?? []),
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
      roles: ['design', 'implement'],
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
      case 'restart_step': {
        const failedChecks = lastChecks?.round === run.implAttempt && lastChecks.status === 'failed' ? (lastChecks.output as CheckVerdict[]).filter((c) => !c.passed) : [];
        const failures = failedChecks.length ? [] : (report?.results ?? []).filter((x) => x.verdict === 'fail');
        const restarted = this.#restartStep(run);
        const stepped = run.stepCount > 1;
        this.#move(
          run,
          'implementing',
          {
            implRetries: 0,
            implSessionId: null,
            stageFloor: floor,
            ...restarted,
            stageInput: { ...rest, implement: { kind: 'restart', feedback: d.feedback?.trim() ?? '', checks: failedChecks, failures } },
          },
          stepped ? `사람이 단계 ${run.step}을 처음부터 다시 시킴` : '사람이 구현을 처음부터 다시 시킴',
        );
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
        this.#commitHookRejected(run);
        // 통과하지 못한 채 보내도 이 단계의 커밋은 정리한다 (합격한 단계와 같은 모양)
        const tidy = this.#squashStep(this.#mustRun(run.id));
        const { sync: _s, ...kept } = rest;
        // 단계로 나눈 의뢰를 중간 단계에서 보내면 뒤 단계는 구현하지 않은 상태다 (일부 납품 기능은 두지 않음, 설계 3.3절)
        const left = run.step < run.stepCount ? `, 단계 ${run.step}/${run.stepCount}에서 멈춰 뒤 단계는 구현하지 않음` : '';
        // 검사·검증에서 넘어왔으면 통과하지 못한 구현이다 (머지 실패에서 넘어왔으면 통과한 구현 그대로)
        const unpassed = run.escalation?.kind === 'checks' || run.escalation?.kind === 'verify';
        this.#move(run, 'awaiting_final_approval', { ...tidy, stageInput: { ...kept, ...(unpassed ? { finalUnpassed: true as const } : {}) } }, `사람이 최종 결재로 보냄 (검사나 검증을 통과하지 못한 상태${left})`);
        return undefined;
      }
    }
  }

  /**
   * 이 단계의 구현을 시작한 커밋. 단계 1은 의뢰서 커밋, 그 뒤 단계는 앞 단계를 마친 커밋.
   * 이 칸이 생기기 전에 시작한 의뢰의 단계 1은 브랜치의 첫 커밋(의뢰서 커밋)으로 본다
   */
  #stepStart(run: Run, wt: string): string | undefined {
    const p = this.#stepProgress(run)[run.step - 1];
    if (!p) return undefined;
    if (p.start) return p.start;
    if (run.step > 1) return p.base;
    const first = gitRaw(wt, ['rev-list', '--reverse', '--first-parent', `${p.base}..HEAD`]);
    return first.code === 0 ? first.stdout.split('\n')[0]?.trim() || undefined : undefined;
  }

  /**
   * 이 단계의 커밋을 되감거나 다시 묶을 수 있으면 그 시작점. 작업 사본이 있고, 이 단계를 시작한 뒤 기본 브랜치를 합치지 않았어야 한다.
   * 합쳤으면 되감을 때 합친 다른 작업의 변경까지 빠진다 (머지 직전에만 생기는 드문 경우라 그때는 커밋을 그대로 쌓는다)
   */
  #rewindableStart(run: Run): { wt: string; start: string } | undefined {
    const wt = run.worktreePath;
    if (!run.branch || !wt || !existsSync(wt)) return undefined;
    const start = this.#stepStart(run, wt);
    if (!start || !isAncestor(wt, start, 'HEAD')) return undefined;
    const merges = gitRaw(wt, ['rev-list', '--merges', '-n', '1', `${start}..HEAD`]);
    return merges.code === 0 && merges.stdout.trim() === '' ? { wt, start } : undefined;
  }

  /** 이 단계를 시작한 뒤 기본 브랜치를 합친 커밋이 있는지 (있으면 #rewindableStart가 막아 단계를 마칠 때 커밋을 정리하지 않는다) */
  #stepHasMerge(run: Run): boolean {
    const wt = run.worktreePath;
    const from = this.#stepProgress(run)[run.step - 1]?.base ?? run.baseCommit;
    if (!wt || !existsSync(wt) || !from) return false;
    const merges = gitRaw(wt, ['rev-list', '--merges', '-n', '1', `${from}..HEAD`]);
    return merges.code === 0 && merges.stdout.trim() !== '';
  }

  #canRestartStep(run: Run): boolean {
    return this.#rewindableStart(run) !== undefined;
  }

  /** 단계의 기록 커밋 메시지: 그 사이 기록 폴더에서 바뀐 것(감정 보고서, 의뢰서 수정)을 적는다 */
  #stepRecordMessage(run: Run, wt: string, from: string, to: string): string {
    const changed = gitRaw(wt, ['diff', '--name-only', from, to, '--', RECORD_DIR]).stdout.split('\n').filter(Boolean);
    const report = changed.some((f) => /\/report-\d+\.json$/.test(f));
    const spec = changed.some((f) => /\/(spec\.md|acceptance\.json)$/.test(f));
    if (!report) return this.#recordMessage(run, { kind: 'spec', revised: true }, ['design']);
    return this.#recordMessage(run, { kind: 'verify', withSpec: spec }, spec ? ['design'] : []);
  }

  /** 마지막 구현이 쓴 커밋 제목과 본문으로 만든 구현 커밋 메시지 */
  #lastImplementMessage(run: Run): string {
    const last = this.store
      .listStages(run.id)
      .filter((s) => s.kind === 'implement' && s.status === 'succeeded')
      .at(-1);
    const out = (last?.output ?? null) as Partial<ImplementOutput> | null;
    return this.#commitMessage(run, { title: commitTitle(out?.commitTitle ?? '') || this.#commitStyle(run).title, body: commitBody(out?.commitBody ?? ''), roles: ['implement'] });
  }

  /**
   * 단계를 마칠 때(감정 합격, 길드장이 최종 결재로 보냄) 이 단계의 커밋을 구현 커밋 하나와 기록 커밋 하나로 정리한다 (2026-12-07 길드장 결정).
   * 재시도로 쌓인 구현 커밋과 불합격 감정 보고서 커밋은 브랜치에 남지 않는다. 불합격 보고서 파일은 기록 커밋에 함께 담긴다.
   * 구현 커밋은 기록 폴더(.headquarters)를 뺀 지금 코드와 마지막 구현이 쓴 제목·본문, 기록 커밋은 이 단계의 감정 보고서와 의뢰서 수정.
   * 트리는 그대로라 작업 폴더는 건드리지 않는다. 이미 그 모양이면 커밋을 다시 만들지 않는다.
   * 되감을 수 없으면(기본 브랜치를 합침) 그대로 두고, 정리하다 실패해도 의뢰는 멈추지 않는다
   */
  #squashStep(run: Run): { lastAppCommit?: string; steps?: StepProgress[] } {
    const at = this.#rewindableStart(run);
    if (!at) return {};
    const { wt, start } = at;
    try {
      const head = headCommit(wt);
      const list = git(wt, 'rev-list', '--reverse', `${start}..HEAD`).split('\n').filter(Boolean);
      if (!list.length) return {};
      const startTree = treeOf(wt, start);
      const headTree = treeOf(wt, head);
      const codeTree = treeWithEntry(wt, head, RECORD_DIR, start);
      const plan: { tree: string; message: string; code: boolean }[] = [];
      if (codeTree !== startTree) plan.push({ tree: codeTree, message: this.#lastImplementMessage(run), code: true });
      if (headTree !== codeTree) plan.push({ tree: headTree, message: this.#stepRecordMessage(run, wt, start, head), code: false });
      const messageOf = (c: string) => git(wt, 'log', '-1', '--format=%B', c).trim();
      const same = plan.length === list.length && plan.every((c, i) => treeOf(wt, list[i] as string) === c.tree && messageOf(list[i] as string) === c.message.trim());
      let commits: string[];
      if (same) commits = list;
      else {
        let parent = start;
        commits = plan.map((c) => (parent = commitTree(wt, c.tree, parent, c.message)));
        git(wt, 'reset', '-q', '--soft', parent);
      }
      const code = plan.findIndex((c) => c.code);
      const steps = this.#stepProgress(run);
      const { commit: _old, ...current } = steps[run.step - 1] as StepProgress;
      steps[run.step - 1] = { ...current, start, ...(code >= 0 ? { commit: commits[code] as string } : {}) };
      if (!same) {
        const what = run.stepCount > 1 ? `단계 ${run.step}` : '구현';
        this.#log(run.id, 'info', `${what}의 커밋 ${list.length}개를 ${commits.length ? commits.map((c, i) => `${plan[i]?.code ? '구현' : '기록'} 커밋 ${c.slice(0, 7)}`).join('와 ') : '없음'}으로 정리했습니다`);
      }
      return { lastAppCommit: commits.at(-1) ?? start, steps };
    } catch (e) {
      this.#log(run.id, 'warn', `커밋을 정리하지 못해 그대로 둡니다: ${oneLine(e instanceof Error ? e.message : String(e), 300)}`);
      return {};
    }
  }

  /**
   * 단계를 처음부터: 브랜치를 이 단계의 구현 시작점으로 되감는다 (2026-12-07 길드장 결정). 구현 커밋은 브랜치에서 빠진다.
   * 그사이 생긴 기록(감정 보고서, 의뢰서 수정)은 기록 커밋 하나로 다시 남긴다. 설치가 만든 경로(node_modules 등)는 그대로 둔다
   */
  #restartStep(run: Run): { lastAppCommit: string; steps: StepProgress[] } {
    const { wt, start } = this.#rewindableStart(run) as { wt: string; start: string };
    const head = headCommit(wt);
    const dropped = git(wt, 'rev-list', '--count', `${start}..HEAD`);
    const pathspec = ['.', ...[RECORD_DIR, ...run.setupExcludes].map((p) => `:(exclude)${p}`)];
    git(wt, 'restore', `--source=${start}`, '--staged', '--worktree', '--', ...pathspec);
    removeUntracked(wt, pathspec);
    const recordTree = treeWithEntry(wt, start, RECORD_DIR, head);
    const target = recordTree === treeOf(wt, start) ? start : commitTree(wt, recordTree, start, this.#stepRecordMessage(run, wt, start, head));
    git(wt, 'reset', '-q', '--soft', target);
    const what = run.stepCount > 1 ? `단계 ${run.step}의 구현` : '구현';
    this.#log(
      run.id,
      'info',
      `${what}을 되돌렸습니다: 커밋 ${dropped}개를 구현 시작점(${start.slice(0, 7)})으로 되감고${target === start ? '' : `, 검증 보고서 같은 기록은 기록 커밋 ${target.slice(0, 7)}으로 다시 남겼습니다`}. 새 대화로 처음부터 다시 맡깁니다`,
    );
    const steps = this.#stepProgress(run);
    const { commit: _old, ...current } = steps[run.step - 1] as StepProgress;
    steps[run.step - 1] = { ...current, start, passedRound: null };
    return { lastAppCommit: target, steps };
  }

  /**
   * 커밋 훅이 막아 커밋하지 못한 구현을, 길드장이 통과하지 못한 채 최종 결재로 보내면 훅 없이 커밋한다.
   * 그대로 두면 머지·PR에서 마지막 구현이 빠진다
   */
  #commitHookRejected(run: Run): void {
    const last = this.store.lastStage(run.id, 'implement');
    const out = last?.status === 'succeeded' && last.round === run.implAttempt ? (last.output as ({ hook?: unknown } & Partial<ImplementOutput>) | null) : null;
    if (!out?.hook || !run.worktreePath || !existsSync(run.worktreePath)) return;
    const message = this.#commitMessage(run, { title: commitTitle(out.commitTitle ?? '') || this.#commitStyle(run).title, body: commitBody(out.commitBody ?? ''), roles: ['implement'] });
    const commit = commitAll(run.worktreePath, message, { exclude: run.setupExcludes });
    if (!commit) return;
    this.store.updateRun(run.id, { lastAppCommit: commit });
    this.#log(run.id, 'warn', `커밋 훅을 통과하지 못한 마지막 구현을 훅 없이 커밋했습니다 (${commit.slice(0, 7)}). 사람이 최종 결재로 보냈습니다`);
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
    const kind = run.escalation?.kind ?? 'stage_error';
    const out: EscalationAction[] = [];
    const routed = kind === 'checks' || kind === 'verify';
    if (kind === 'stage_error' || kind === 'merge') out.push('retry_stage');
    if (routed) out.push('retry_implement');
    if (routed && this.#canRestartStep(run)) out.push('restart_step');
    if (kind === 'verify') out.push('reverify');
    if (run.branch && kind !== 'merge') out.push('redesign');
    if (routed || kind === 'merge') out.push('final');
    out.push('cancel');
    return out;
  }

  // ---------- 에이전트 실행 ----------
  #agentFor(run: Run, role: EngineRole): string {
    return run.config.roles[role];
  }

  /** 이 의뢰에서 그 역할을 맡아 일한 길드원 (사용 한도로 넘겼으면 둘 이상). 아직 아무도 일하지 않았으면 지금 담당 */
  #agentsFor(run: Run, role: EngineRole): string[] {
    const worked = this.store
      .listAttempts(run.id)
      .filter((a) => a.role === role)
      .map((a) => a.agent);
    return worked.length ? [...new Set(worked)] : [this.#agentFor(run, role)];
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
    if (r.outcome === 'limit') return { kind: 'limit', detail: r.limit?.detail ?? r.error ?? '사용 한도', agent: agentId, role, ...(r.limit?.resetAt ? { resetAt: r.limit.resetAt } : {}) };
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
        if (role === 'implement') this.store.updateRun(run.id, { implSessionId: ev.sessionId });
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
  #approvedSpec(run: Run): ApprovedSpec {
    return readSpec(this.#worktree(run), run.lastAppCommit as string, run.runDir as string);
  }

  // ---------- 단계로 나눈 의뢰 (설계 3.3절) ----------
  /** 이번 단계의 기준. 나누지 않은 의뢰는 모든 기준 */
  #stepCriteria(run: Run, spec: ApprovedSpec): Criterion[] {
    return stepCountOf(spec) > 1 ? criteriaOfStep(spec.criteria, run.step) : spec.criteria;
  }

  /** 지금 단계까지의 진행 기록. 빠진 칸(이 기능 전에 시작한 의뢰)은 처음 base로 채운다 */
  #stepProgress(run: Run): StepProgress[] {
    const out = run.steps.slice(0, run.step).map((p) => ({ ...p }));
    while (out.length < run.step) out.push({ base: (out.at(-1)?.base ?? run.baseCommit) as string, passedRound: null });
    return out;
  }

  /**
   * 감정에 넘길 변경의 기준점: 단계 2부터는 앞 단계가 합격한 커밋 (이번 단계의 변경만).
   * 기본 브랜치를 합쳤으면(머지 직전, 드묾) 단계와 상관없이 기본 브랜치에 더해지는 변경 전체를 본다. 합친 커밋을 지나는 diff에는 다른 작업의 변경이 섞이기 때문이다
   */
  #verifyDiffBase(run: Run): string {
    const whole = this.#diffBase(run);
    if (run.step <= 1 || whole !== run.baseCommit) return whole;
    return this.#stepProgress(run)[run.step - 1]?.base ?? whole;
  }

  /** 앞 단계에서 합격한 E2E 테스트: 앞 단계 기준마다, 합격한 회차 가운데 가장 나중 것에서 통과한 테스트 코드 */
  #priorE2eTests(run: Run, criteria: readonly Criterion[]): { id: string; code: string }[] {
    const ids = new Set(criteria.filter((c) => c.verify === 'e2e' && stepOf(c) < run.step).map((c) => c.id));
    const byId = new Map<string, { id: string; code: string }>();
    for (const p of this.#stepProgress(run).slice(0, run.step - 1)) {
      if (p.passedRound === null) continue;
      const report = this.store.lastSucceededStage(run.id, 'verify', p.passedRound)?.output as { e2e?: { tests?: { id: string; pass: boolean }[] } } | undefined;
      const passed = new Set((report?.e2e?.tests ?? []).filter((t) => t.pass).map((t) => t.id));
      const file = path.join(this.paths.run(run.id).e2e(p.passedRound), 'tests.json');
      if (!passed.size || !existsSync(file)) continue;
      let written: { tests?: { id: string; code: string }[] };
      try {
        written = JSON.parse(readFileSync(file, 'utf8')) as typeof written;
      } catch {
        continue;
      }
      // 앱은 기준마다 첫 테스트만 실행했다
      const seen = new Set<string>();
      for (const t of written.tests ?? []) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        if (ids.has(t.id) && passed.has(t.id)) byId.set(t.id, { id: t.id, code: t.code });
      }
    }
    return [...byId.values()];
  }

  // ---------- 조회 (CLI·화면용) ----------
  /** 설계 결재에 보여 줄 설계. 2회차부터는 직전 회차 설계도 준다 (무엇이 바뀌었는지 보여 주려고) */
  designForGate(runId: string): { round: number; design: DesignOutput; previous?: DesignOutput; branch: DesignGateBranch; lock?: DesignGateLock } | undefined {
    const run = this.#mustRun(runId);
    const design = this.store.lastSucceededStage(runId, 'design', run.designRound)?.output as DesignOutput | undefined;
    if (!design) return undefined;
    const previous = run.designRound > 1 ? (this.store.lastSucceededStage(runId, 'design', run.designRound - 1)?.output as DesignOutput | undefined) : undefined;
    // 브랜치를 이미 만들었으면(구현 뒤 설계 복귀) 그 이름 그대로
    const branch = run.branch ? { name: run.branch, fixed: true } : { name: this.#suggestBranch(run, design, design.slug), fixed: false };
    const lock = this.#designLock(run, design);
    return { round: run.designRound, design, ...(previous ? { previous } : {}), branch: { ...branch, naming: run.config.branch ?? LEGACY_BRANCH_NAMING }, ...(lock ? { lock } : {}) };
  }

  /** 합격한 단계가 있는 의뢰가 설계로 돌아왔을 때: 승인하면 다시 구현할 첫 단계 (#approveDesign과 같은 계산) */
  #designLock(run: Run, design: DesignOutput): DesignGateLock | undefined {
    if (run.implAttempt === 0 || run.step <= 1 || !run.runDir || !run.lastAppCommit || !run.worktreePath) return undefined;
    const passed = run.step - 1;
    let before: Criterion[];
    try {
      before = this.#approvedSpec(run).criteria;
    } catch {
      return undefined;
    }
    const changed = firstChangedStep(before, design.criteria, passed);
    return { passed, restart: Math.min(changed ?? run.step, stepCountOf(design)) };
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
      ...(run.stepCount > 1 ? { steps: this.#stepReports(run) } : {}),
    };
  }

  /** 단계마다 마지막 감정서: 합격한 단계는 합격 회차, 지금 단계는 그 단계의 마지막 감정 */
  #stepReports(run: Run): StepGateInfo[] {
    let plan: StepPlan[] = [];
    try {
      plan = this.#approvedSpec(run).steps;
    } catch {
      // 의뢰서를 읽지 못하면 이름 없이
    }
    const progress = this.#stepProgress(run);
    const verifies = this.store.listStages(run.id).filter((s) => s.kind === 'verify' && s.status === 'succeeded' && s.round > 0);
    return Array.from({ length: run.stepCount }, (_, i) => {
      const step = i + 1;
      const passedRound = progress[i]?.passedRound ?? null;
      const last = step === run.step ? verifies.filter((s) => ((s.output as { step?: number } | null)?.step ?? 1) === step).at(-1) : undefined;
      const round = passedRound ?? last?.round ?? null;
      const report = round === null ? null : (this.store.lastSucceededStage(run.id, 'verify', round)?.output ?? null);
      return { step, name: plan[i]?.name ?? `단계 ${step}`, goal: plan[i]?.goal ?? '', passed: passedRound !== null, round, report };
    });
  }

  /** 기준마다 가장 나중 판정 (단계로 나눈 의뢰는 단계마다 감정이 따로라서 모아 본다). 나누지 않은 의뢰는 마지막 감정서와 같다 */
  #latestResults(run: Run, criteria: readonly Criterion[]): VerifyResult[] {
    const latest = new Map<string, VerifyResult>();
    for (const s of this.store.listStages(run.id)) {
      if (s.kind !== 'verify' || s.status !== 'succeeded' || s.round === 0) continue;
      for (const r of (s.output as { results?: VerifyResult[] } | null)?.results ?? []) latest.set(r.id, r);
    }
    return criteria.flatMap((c) => {
      const r = latest.get(c.id);
      return r ? [r] : [];
    });
  }

  #implNotes(runId: string): FinalGateInfo['implNotes'] {
    const stage = this.store.lastSucceededStage(runId, 'implement');
    const parsed = ImplementOutputSchema.safeParse(stage?.output);
    if (!stage || !parsed.success) return null;
    const concerns = parsed.data.concerns.map((c) => c.trim()).filter(Boolean);
    const unfinished = parsed.data.criteria.flatMap((c) => (c.status === 'done' ? [] : [{ id: c.id, status: c.status, note: c.note }]));
    return concerns.length || unfinished.length ? { round: stage.round, concerns, unfinished } : null;
  }

  /** 변경을 보여 줄 기준: 기본 브랜치를 합쳤으면 마지막으로 합친 기본 브랜치 커밋, 아니면 처음 base (앱 변경 탭과 같은 규칙) */
  #diffBase(run: Run): string {
    return syncedBase(this.#worktree(run), run.baseCommit as string, 'HEAD');
  }

}
