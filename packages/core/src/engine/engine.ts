// 파이프라인 엔진 (설계 3·11절).
// - advance(runId)는 게이트, 일시정지, 종료 상태에 닿을 때까지 단계를 실행하고 돌아온다.
// - 게이트 결정은 decisions 테이블에 저장되는 입력값이다. CLI와 ③ 데스크톱 앱이 같은 경로를 쓴다.
// - 단계 실행기는 멱등이다. 중단된 단계는 같은 회차로 다시 실행한다.
// - 검사 실패, 검증 fail·blocked는 route()로 구현 재시도, 재검증, 재설계, 사람에게 넘김 중 하나로 보낸다 (설계 3.2절).
// - 단계로 나눈 의뢰(설계 3.3절)는 구현·검사·감정을 단계마다 돌고, 마지막 단계가 합격하면 최종 결재로 간다.
// 이 파일은 바깥 면이다: 진행(advance)과 취소, 결재 받기, 직접 써 보기, PR 따라가기, 결재 화면용 조회.
// 단계 실행은 stage-*.ts·apply-route.ts·verify-agent.ts·escalation.ts·step-commits.ts, 단계들이 함께 쓰는 도우미는 core.ts.
import { spawnSync } from 'node:child_process';
import { existsSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import type { GateKind, HqEvent, StoredEvent } from '../events.js';
import { BRANCH_NAMING_SETTING_KEY, type BranchNaming, DEFAULT_BRANCH_NAMING } from '../branch-name.js';
import { roleDiff, type RoleOverride, withRoleOverride } from '../agent.js';
import type { AppPaths } from '../paths.js';
import { copyAttachments, removeTree } from '../attachments.js';
import { BranchNamingSchema, type DesignOutput, formatZodError } from '../schemas.js';
import type { Run, RunCrew, Store } from '../store.js';
import { removeRunWorktree } from '../prune.js';
import { processInfoSync, type ProcInfo } from '../orphans.js';
import { gitRaw } from '../git.js';
import { type TryOutReason, TryOuts, type TryOutState } from '../tryout.js';
import { gateOf, isTerminal } from './machine.js';
import { LIMIT_HANDOVER_SETTING_KEY, type LimitHandoverSettings } from './limit-handover.js';
import { gateRound, gateStopKey } from '../handoff.js';
import { completionBlockers, delegableActions, type DelegatedCompletion, delegatedFields, type DelegatedInput, delegatedReturnsLeft, isReturnAction, MAX_DELEGATED_RETURNS } from './delegate.js';
import type { AdvanceResult, CancelResult, DesignGateBranch, DesignGateLock, EngineDeps, EscalationAction, EscalationGateInfo, FinalGateInfo, GateDecision, ResumeChoices, ResumeWait } from './types.js';
import { localDate } from './util.js';
import { EngineCore } from './core.js';
import { applyDesignDecision, checkBranch, designForGate, designStage } from './stage-design.js';
import { afterState, checkAfter, queuedStage } from './after.js';
import { implementStage } from './stage-implement.js';
import { checksStage } from './stage-checks.js';
import { verifyStage } from './stage-verify.js';
import { applyFinalDecision, completeStage, finalGateInfo } from './stage-complete.js';
import { applyEscalationDecision, escalationForGate, escalationOptions } from './escalation.js';
import { followPrs, type PrFollowResult } from './pr-follow.js';

export class LeaseError extends Error {
  constructor(runId: string, pid: number | null) {
    super(`다른 hq 프로세스(pid ${pid ?? '?'})가 실행 ${runId}를 진행하고 있습니다`);
    this.name = 'LeaseError';
  }
}

/** 다른 프로세스의 heartbeat가 이보다 오래되면 죽은 것으로 본다 */
export const LEASE_STALE_MS = 30_000;
/** 진행 중에 취소 요청을 확인하는 간격. heartbeat는 HEARTBEAT_TICKS번에 한 번 */
const TICK_MS = 1_000;
const HEARTBEAT_TICKS = 5;
/** 취소 사유 (다른 프로세스나 화면에서 요청) */
export const CANCEL_REASON = '취소 요청을 받음';
const ALREADY_DECIDED = '이미 결재했습니다. 이 실행의 차례가 오면 그 결재대로 이어 갑니다';
/** 사용 한도 재개 시각에서 조금 더 기다린다 (시계 차이와 한도 해제 지연) */
const RESUME_MARGIN_MS = 5_000;
/** 쉬는 동안 넘기기를 다시 해 볼 시각에서 더 기다린다 (사용량 창의 리셋 시각은 분 단위로만 읽힘) */
const HANDOVER_RETRY_MARGIN_MS = 60_000;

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

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 남은 에이전트 프로세스의 시작 시각이 시도를 기록한 때에서 이만큼 안이어야 그 에이전트로 본다 (Codex는 띄우기 직전에 샌드박스를 동기로 확인해 늦을 수 있다) */
const AGENT_SPAWN_WINDOW_MS = 5 * 60_000;

export class Engine {
  readonly store: Store;
  readonly paths: AppPaths;
  /** 단계들이 함께 쓰는 상태와 도우미 (core.ts) */
  readonly #core: EngineCore;
  readonly #pid: number;
  readonly #isAlive: (pid: number) => boolean;
  readonly #processInfo: (pid: number) => Pick<ProcInfo, 'name' | 'created'> | undefined;
  /** 이 인스턴스에서 진행 중인 실행 (같은 프로세스에서 취소를 바로 전하려고) */
  readonly #active = new Map<string, AbortController>();
  /** 직접 써 보기 (최종 결재 동안 작업 폴더에서 띄운 개발 서버·앱). 엔진이 결재·취소를 반영하기 전에 끈다 */
  readonly tryOuts: TryOuts;
  readonly #tryOutListeners = new Set<(state: TryOutState) => void>();
  /** 결재·취소를 처리하는 중인 실행 (그동안 써 보기를 띄우지 않는다) */
  readonly #deciding = new Set<string>();
  #tryOutRecovery: Promise<unknown> = Promise.resolve();
  #tryOutWatch: ReturnType<typeof setInterval> | undefined;
  readonly #tryOutWatchMs: number;

  constructor(deps: EngineDeps) {
    this.#core = new EngineCore(deps);
    this.store = deps.store;
    this.paths = deps.paths;
    this.#pid = deps.pid ?? process.pid;
    this.#isAlive = deps.isAlive ?? defaultIsAlive;
    this.#processInfo = deps.processInfo ?? processInfoSync;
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
      ...(t.hidden ? { hidden: true } : {}),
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
    return this.#core.onEvent(listener);
  }

  emit(runId: string, event: HqEvent): void {
    return this.#core.emit(runId, event);
  }

  // ---------- 실행 만들기와 결정 ----------
  /**
   * crew: 길드장이 고른 길드원 (화면의 꾸밈 값, 엔진은 읽지 않음).
   * roles: 이 실행만 프로젝트 설정과 다르게 맡길 역할 (예: 웹 화면 일이라 검증을 Antigravity에게). 실행의 설정 사본에 들어가 끝까지 쓴다.
   * delegated: 결재 위임 (설계 결정 56). 붙인 세션이 사람에게 확인받은 뒤에만 켠다 (hq submit --delegate).
   * delegatedAll: 머지·PR·취소까지 맡김 (결정 58, hq submit --delegate-all). delegated를 함께 켠다.
   * after: 앞 실행 (차례 잇기, 결정 62). 같은 프로젝트의 실행이고 머지되지 않고 끝난 것이 아니어야 한다 (짧게 줄인 ID도 받음)
   * attachments: 붙일 참고 자료의 절대 경로 (파일·폴더, 결정 65). 실행 폴더로 복사해 두고 모든 담당에게 읽기만 연다
   */
  createRun(projectId: string, goal: string, o: { crew?: RunCrew; roles?: RoleOverride; delegated?: boolean; delegatedAll?: boolean; after?: string; attachments?: readonly string[] } = {}): Run {
    const project = this.store.getProject(projectId);
    if (!project) throw new Error(`프로젝트 없음: ${projectId}`);
    if (!goal.trim()) throw new Error('목표가 비어 있습니다');
    const roles = withRoleOverride(project.config.roles, o.roles);
    const after = o.after?.trim() ? checkAfter(this.store, projectId, o.after) : undefined;
    const id = this.#newRunId();
    // 자료는 실행을 만들기 전에 복사한다: 없거나 너무 크면 실행 없이 거절.
    // 실행을 만들지 못하면 복사한 자료와 그때 생긴 실행 폴더를 지운다 (실행 폴더에는 아직 다른 것이 없어, 비었을 때만 지움)
    const runDir = this.paths.run(id);
    const discard = () => {
      removeTree(runDir.attachments);
      try {
        rmdirSync(runDir.root);
      } catch {
        /* 비어 있지 않거나 없음 */
      }
    };
    let attached: ReturnType<typeof copyAttachments> = { entries: [], skippedLinks: 0 };
    if (o.attachments?.length) {
      try {
        attached = copyAttachments(o.attachments, runDir.attachments);
      } catch (e) {
        discard();
        throw e;
      }
    }
    // 브랜치 이름 규칙은 의뢰를 붙일 때의 것을 쓴다 (거래처 설정, 없으면 길드 설정)
    const config = { ...project.config, roles, branch: project.config.branch ?? this.guildBranchNaming() };
    const delegated = o.delegated === true || o.delegatedAll === true;
    let run: Run;
    try {
      run = this.store.insertRun({ id, projectId, goal: goal.trim(), config, ...(o.crew ? { crew: o.crew } : {}), ...(delegated ? { delegated: true } : {}), ...(o.delegatedAll ? { delegatedAll: true } : {}), ...(after ? { afterRunId: after } : {}) });
    } catch (e) {
      discard();
      throw e;
    }
    // 설정 사본에는 세 역할이 다 들어가 고른 것과 그때의 기본값을 가를 수 없으므로, 프로젝트 설정과 다른 역할만 접수 이벤트에 남긴다
    const changed = roleDiff(roles, project.config.roles);
    const names = attached.entries.map((e) => (e.kind === 'dir' ? `${e.name}/` : e.name));
    this.emit(id, { type: 'run.status', status: 'queued', ...(Object.keys(changed).length ? { roles: changed } : {}), ...(after ? { after } : {}), ...(names.length ? { attachments: names } : {}) });
    if (attached.skippedLinks) this.#core.log(id, 'warn', `첨부 폴더 안의 링크(심볼릭 링크·정션) ${attached.skippedLinks}개는 따라가지 않고 뺐습니다`);
    if (delegated) this.emit(id, { type: 'run.delegate', delegated: true, ...(o.delegatedAll ? { all: true as const } : {}) });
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

  /** 사용 한도에 걸리면 다른 에이전트에게 넘기기 (길드 설정, 설계 11절. 정하지 않았으면 켬, 길드장이 직접 쓰는 에이전트는 Claude Code) */
  limitHandover(): LimitHandoverSettings {
    return this.#core.limitHandover();
  }

  setLimitHandover(s: LimitHandoverSettings): LimitHandoverSettings {
    if (typeof s?.enabled !== 'boolean' || !Array.isArray(s.ownerAgents)) throw new Error('넘기기 설정은 enabled(참·거짓)와 ownerAgents(에이전트 목록)가 있어야 합니다');
    const unknown = s.ownerAgents.filter((a) => !(a in this.#core.adapters));
    if (unknown.length) throw new Error(`모르는 에이전트입니다: ${unknown.join(', ')}`);
    const v = { enabled: s.enabled, ownerAgents: [...new Set(s.ownerAgents)] };
    this.store.setSetting(LIMIT_HANDOVER_SETTING_KEY, v);
    return v;
  }

  /**
   * 사용 한도로 쉬는 실행을 다른 에이전트로 재개할 때 고를 수 있는 것 (설계 결정 64). 쉬는 중이 아니면 null.
   * 준비 확인(설치·로그인)이 실패하는 에이전트는 뺀다 (확인 결과는 1분 둔다)
   */
  resumeChoices(runId: string): Promise<ResumeChoices | null> {
    return this.#core.readyResumeChoices(this.#core.mustRun(runId));
  }

  /**
   * 사용 한도로 쉬는 실행을 사람이 고른 에이전트로 지금 재개한다 (설계 결정 64): 그 역할을 넘기고 쉬기 전 상태로 돌린다.
   * 진행은 부른 쪽이 advance()·driveRun으로 한다 (재개 시각을 기다리던 진행기는 상태가 바뀐 것을 보고 이어 간다)
   */
  resumeWith(runId: string, agent: string): Promise<Run> {
    this.store.assertSchema();
    return this.#core.resumeWith(runId, agent);
  }

  #newRunId(): string {
    const date = localDate(this.#core.now());
    let id = '';
    do id = `${date}-${Math.random().toString(16).slice(2, 6)}`;
    while (this.store.getRun(id));
    return id;
  }

  /** 게이트 결정을 저장한다. 실제 반영은 다음 advance()에서 한다 */
  submitDecision(runId: string, gate: GateKind, decision: GateDecision): void {
    const run = this.#core.mustRun(runId);
    this.#checkDecision(run, gate, decision);
    this.#insertDecision(runId, gate, decision);
  }

  /**
   * 결정을 넣는다. 화면과 다른 프로세스(hq decide, hq resume)가 같은 DB를 쓰므로, 지금 결재인지·반영 전 결정이 없는지를
   * 쓰기 잠금 안에서 다시 보고 넣는다. recheck: 그 안에서 더 볼 것 (받지 않으면 던진다). 결정에는 답한 결재 대기(key)를 남긴다
   */
  #insertDecision<T>(runId: string, gate: GateKind, decision: GateDecision, meta: { by?: 'session'; note?: string } = {}, recheck?: (run: Run, key: string | null) => T): T | undefined {
    let out: T | undefined;
    const inserted = this.store.locked(() => {
      const run = this.#core.mustRun(runId);
      if (gateOf(run.status) !== gate) throw new Error(`지금은 ${gate} 결정을 받을 수 없습니다 (상태: ${run.status})`);
      const key = gateStopKey(this.store, run);
      out = recheck?.(run, key);
      const round = gateRound(run, gate);
      if (this.store.pendingDecision(runId, gate, round)) return false;
      this.store.insertDecision(runId, gate, round, decision, { key, ...meta });
      return true;
    });
    if (!inserted) throw new Error(ALREADY_DECIDED);
    return out;
  }

  /** 결재를 위임받은 세션이 지금 고를 수 있는 행동 (되돌려 보낼 횟수까지 따져서). 위임하지 않았거나 결재 중이 아니면 빈 목록 */
  delegatedActions(runId: string): string[] {
    const run = this.#core.mustRun(runId);
    const gate = gateOf(run.status);
    if (!gate || !run.delegated) return [];
    const left = delegatedReturnsLeft(this.store.delegatedDecisions(runId));
    return this.#delegable(run, gate).filter((a) => left > 0 || !isReturnAction(gate, a));
  }

  /**
   * 전부 맡긴 실행의 최종 결재에서 세션이 고를 수 있는 완료(거래처의 완료 방식)와 그것을 막는 까닭 (설계 결정 58).
   * 전부 맡기지 않았거나 최종 결재가 아니면 null. 최종 결재 정보를 읽지 못하면(작업 사본이 없어짐 등) 그것도 막는 까닭이다
   */
  delegatedCompletion(runId: string): DelegatedCompletion | null {
    const run = this.#core.mustRun(runId);
    if (!run.delegatedAll || run.status !== 'awaiting_final_approval') return null;
    const action = run.config.completion;
    let info: FinalGateInfo;
    try {
      info = finalGateInfo(this.#core, runId);
    } catch (e) {
      return { action, blockers: [`최종 결재 정보를 읽지 못했습니다: ${e instanceof Error ? e.message : String(e)}`] };
    }
    // 이 결재 전에 완료 처리를 하다 막혀 돌아왔으면(막힘·충돌·오류) 다시 하지 않는다: 같은 일을 되풀이하지 않고 사람이 본다.
    // 고쳐 오게 한 뒤에는 다시 할 수 있다 (사용자의 저장소 상태는 완료 처리가 다시 확인한다)
    const stages = this.store.listStages(runId);
    const last = stages.at(-1);
    const completionFailed = last?.kind === 'complete' && last.status !== 'succeeded' ? (last.detail ?? '완료 처리가 끝나지 않았습니다') : null;
    // 머지·push하는 것은 브랜치다. 감정한 커밋(lastAppCommit)과 다르면 감정받지 않은 커밋이 섞인다
    const tip = run.branch ? gitRaw(this.#core.worktree(run), ['rev-parse', '--verify', '-q', `refs/heads/${run.branch}^{commit}`]).stdout.trim() : '';
    const moved = !run.lastAppCommit || tip !== run.lastAppCommit || info.head !== run.lastAppCommit;
    const blockers = completionBlockers({
      completion: action,
      finalUnpassed: run.stageInput.finalUnpassed === true,
      report: info.report,
      ...(info.steps ? { steps: info.steps } : {}),
      commits: info.commits,
      risky: info.risky,
      conflicts: info.conflicts,
      synced: stages.some((s) => s.kind === 'complete' && s.outcome === 'sync-conflict'),
      moved,
      remote: info.remote,
      completionFailed,
    });
    return { action, blockers };
  }

  /** 위임받은 세션이 이 결재에서 고를 수 있는 행동 (횟수 한도는 빼고) */
  #delegable(run: Run, gate: GateKind): string[] {
    return delegableActions(run, gate, gate === 'escalation' ? this.escalationOptions(run.id) : [], gate === 'final' ? this.delegatedCompletion(run.id) : null);
  }

  /**
   * 결재를 위임받은 세션의 결정 (설계 결정 56, hq decide). 반영은 사람의 결재처럼 다음 advance()에서 한다.
   * 받지 않는 것: 위임하지 않았거나 거둔 실행, 세션이 읽은 결재(key)가 지금 결재가 아님, 그 결재에 이미 결정이 들어옴(반영한 것 포함),
   * 고를 수 없는 행동(머지·PR·취소는 전부 맡겼을 때만, 머지·PR은 막는 까닭이 없고 거래처의 완료 방식일 때만), 행동이 쓰지 않는 칸,
   * 되돌려 보낼 횟수를 다 씀, 근거 없음.
   * returnsLeft: 이 결정 뒤에 남은 되돌려 보낼 횟수
   */
  decideAsDelegate(runId: string, input: DelegatedInput): { gate: GateKind; action: string; returnsLeft: number } {
    const run = this.#core.mustRun(runId);
    const gate = gateOf(run.status);
    if (!gate) throw new Error(`지금은 결재를 기다리지 않습니다 (상태: ${run.status})`);
    // 결재가 바뀌었으면 행동을 따지기 전에 알린다 (다른 결재의 행동 목록으로 거절하면 헷갈린다). 잠금 안에서 한 번 더 본다
    const stale = (now: string | null) => new Error(`읽은 결재(${input.key})가 지금 결재(${now})와 다릅니다. 지금 결재를 다시 읽고 정하세요`);
    const now = gateStopKey(this.store, run);
    if (input.key !== now) throw stale(now);
    const allowed = this.#delegable(run, gate);
    if (!allowed.includes(input.action)) throw new Error(`결재를 위임받은 세션은 고를 수 없는 행동입니다: ${input.action} (지금 고를 수 있는 것: ${allowed.join(', ')}). ${this.#refusedWhy(run, gate, input.action)}`);
    const note = input.note?.trim() ?? '';
    if (!note) throw new Error('근거(note)를 적어 주세요. 기록과 화면에 남습니다');
    const feedback = input.feedback?.trim() ?? '';
    const answers = Object.fromEntries(Object.entries(input.answers ?? {}).flatMap(([k, v]) => (typeof v === 'string' && v.trim() ? [[k, v.trim()]] : [])));
    const fields = delegatedFields(gate, input.action);
    if (feedback && !fields.feedback) throw new Error(`${input.action}은 feedback을 쓰지 않습니다 (설계 수정 요청, 고쳐 오게 하기, 재설계, 처음부터 다시만 씀). 빼고 다시 보내세요`);
    if (Object.keys(answers).length && !fields.answers) throw new Error(`${input.action}은 answers를 쓰지 않습니다 (설계 수정 요청만 씀). 빼고 다시 보내세요`);
    const returning = isReturnAction(gate, input.action);
    let decision: GateDecision;
    if (input.action === 'cancel') decision = { action: 'cancel' };
    else if (gate === 'design' && input.action === 'approve') decision = { action: 'approve' };
    else if (gate === 'design') {
      if (!feedback && Object.keys(answers).length === 0) throw new Error('수정 요청에는 질문의 답(answers)이나 고칠 점(feedback)이 있어야 합니다');
      decision = { action: 'revise', answers, feedback };
    } else if (gate === 'final') decision = input.action === 'rework' ? { action: 'rework', feedback } : ({ action: input.action } as GateDecision);
    else decision = feedback ? ({ action: input.action, feedback } as GateDecision) : ({ action: input.action } as GateDecision);
    const finishing = input.action === 'merge' || input.action === 'pr' || input.action === 'cancel';
    this.#checkDecision(run, gate, decision);
    // 다른 프로세스가 바꿀 수 있는 것은 쓰기 잠금 안에서만 본다 (밖에서 보고 쓰면 그 사이에 끼어든다):
    // 사람이 위임을 거둠, 앱이 이 결재 대기의 결정(사람의 것 포함)을 이미 받거나 반영하고 아직 상태를 옮기기 전, 다른 세션이 남은 횟수를 씀
    const left = this.#insertDecision(runId, gate, decision, { by: 'session', note }, (cur, key) => {
      if (!cur.delegated) throw new Error('이 실행은 결재를 맡기지 않았습니다 (붙일 때 위임하지 않았거나 사람이 거뒀습니다). 사람이 결재합니다');
      if (finishing && !cur.delegatedAll) throw new Error('이 실행은 머지·PR·취소까지 맡기지 않았습니다. 사람이 결재합니다');
      if (key !== input.key) throw stale(key);
      if (this.store.hasDecisionFor(runId, input.key)) throw new Error(ALREADY_DECIDED);
      const n = delegatedReturnsLeft(this.store.delegatedDecisions(runId));
      if (returning && n <= 0) throw new Error(`위임받은 세션이 일을 되돌려 보낼 수 있는 ${MAX_DELEGATED_RETURNS}번을 다 썼습니다. 이 결재는 사람이 합니다`);
      return n;
    }) as number;
    return { gate, action: input.action, returnsLeft: returning ? left - 1 : left };
  }

  /** 위임받은 세션이 고를 수 없는 행동의 까닭 (거절 글에 붙임) */
  #refusedWhy(run: Run, gate: GateKind, action: string): string {
    const finishing = action === 'merge' || action === 'pr' || action === 'cancel';
    if (finishing && !run.delegatedAll) return '머지·PR·취소는 전부 맡긴 실행(hq submit --delegate-all)에서만 세션이 합니다. 사람이 결재합니다';
    if (gate === 'final' && (action === 'merge' || action === 'pr')) {
      const c = this.delegatedCompletion(run.id);
      if (c && c.action !== action) return `이 프로젝트의 완료 방식은 ${c.action}입니다. 세션은 그것만 고를 수 있습니다`;
      if (c?.blockers.length) return `지금은 세션이 ${action}할 수 없습니다: ${c.blockers.join('; ')}. 사람이 결재합니다`;
    }
    return '';
  }

  /**
   * 앞 실행을 기다리는 실행을 기다리지 않고 시작하게 한다 (차례 잇기, 설계 결정 62): 앞 실행을 떼고, 다음 advance()가 지금의 기본 브랜치에서 준비한다.
   * 앞 실행의 PR을 확인하지 못해 오래 기다릴 때도 쓴다. 이미 시작했거나 끝났거나 앞 실행이 없으면 던진다
   */
  startNow(runId: string): Run {
    const run = this.#core.mustRun(runId);
    const after = run.afterRunId;
    if (run.status !== 'queued' || !after) throw new Error(`앞 실행을 기다리는 실행이 아닙니다 (상태: ${run.status})`);
    // 앞 실행이 이미 머지됨: 떼면 PR로 머지된 변경(원격 기본 브랜치)을 빼고 시작하므로, 그대로 두고 곧 시작하게 한다
    if (afterState(this.store.getRun(after)).kind === 'ready') throw new Error(`앞 실행 ${after}이(가) 이미 머지되어 곧 그 위에서 시작합니다`);
    if (!this.store.clearAfter(run.id, after)) throw new Error('그사이 실행이 시작했거나 바뀌었습니다. 다시 읽어 주세요');
    this.#core.log(run.id, 'info', `앞 실행 ${after}을(를) 기다리지 않고 시작합니다`);
    return this.#core.mustRun(run.id);
  }

  /**
   * 결재 위임을 거둔다 (사람이 화면에서). 그 뒤 결재는 사람만 한다. 세션이 넣었지만 아직 반영하지 않은 결정은 지우고 기록에 남긴다
   * (그 결재는 사람이 다시 한다). 이미 거뒀으면 그대로
   */
  revokeDelegation(runId: string): Run {
    const run = this.#core.mustRun(runId);
    const dropped = this.store.revokeDelegation(run.id);
    if (dropped) {
      this.emit(run.id, { type: 'run.delegate', delegated: false });
      for (const d of dropped) {
        const action = (d.decision as { action?: string } | null)?.action ?? '?';
        this.emit(run.id, { type: 'log', level: 'warn', message: `반영 전이던 위임받은 세션의 결재(${action})를 거뒀습니다. 이 결재는 사람이 다시 합니다${d.note ? ` (세션의 근거: ${d.note})` : ''}` });
      }
    }
    return this.#core.mustRun(run.id);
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
    if (this.store.pendingDecision(runId, gate, gateRound(run, gate))) throw new Error(ALREADY_DECIDED);
  }

  /**
   * 결재를 받는다 (화면용). 받을 수 있는 결정이면 그 실행의 직접 써 보기를 먼저 끄고 저장한다.
   * 결재를 반영하면 작업 폴더를 머지·정리하거나 다시 구현하는데, 켜 둔 프로세스가 폴더를 붙잡으면 Windows에서 지우지 못한다.
   * submitDecision을 바로 불러도 advance()가 반영하기 전에 끄지만, 이것은 결재하는 즉시 끈다 (진행 차례를 기다리는 동안에도)
   */
  async decide(runId: string, gate: GateKind, decision: GateDecision): Promise<void> {
    await this.#tryOutRecovery;
    this.#checkDecision(this.#core.mustRun(runId), gate, decision);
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
    this.#core.mustRun(runId);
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
    const run = this.#core.mustRun(runId);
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
  /** by: 결재를 위임받은 세션이 한 결재 (다른 프로세스의 hq decide라 앱이 집어 가야 함). id: 결정 번호 (처음 본 결정인지 가릴 때) */
  decidedGate(runId: string): { id: number; gate: GateKind; action: string; by?: 'session' } | undefined {
    const run = this.#core.mustRun(runId);
    const gate = gateOf(run.status);
    if (!gate) return undefined;
    const pending = this.store.pendingDecision(runId, gate, gateRound(run, gate));
    return pending ? { id: pending.id, gate, action: (pending.decision as { action: string }).action, ...(pending.by ? { by: pending.by } : {}) } : undefined;
  }

  // ---------- PR 따라가기 ----------
  /** PR로 끝낸 실행의 PR이 머지됐는지·닫혔는지 확인한다 (pr-follow.ts). runIds·force는 사람이 바로 확인할 때 */
  followPrs(o: { runIds?: readonly string[]; force?: boolean; signal?: AbortSignal } = {}): Promise<PrFollowResult[]> {
    return followPrs(this.#core, o);
  }

  // ---------- 진행 ----------
  /**
   * 사람이 손대야 하는 곳(결재, 시각을 모르는 사용 한도)이나 끝까지 진행한다.
   * signal은 도는 단계도 중단한다(다음에 그 단계를 다시 함). pause는 도는 단계를 끝까지 두고 다음 단계를 시작하기 전에 멈춘다
   * (엔진을 쉬는 틈에 다시 켤 때, docs/engine-detach.md 3.8절). 둘 다 interrupted로 돌려주고 상태는 그대로라 다시 부르면 이어 간다
   */
  async advance(runId: string, options: { signal?: AbortSignal; pause?: AbortSignal } = {}): Promise<AdvanceResult> {
    // 다른 프로세스가 DB를 이 코드보다 새 판으로 올렸으면 새 단계를 시작하지 않는다 (NewerSchemaError, 설계 결정 63). 단계마다 다시 본다
    this.store.assertSchema();
    this.#acquire(runId);
    // 바깥 신호(Ctrl+C)와 다른 프로세스의 취소 요청(hq cancel)을 한 신호로 모은다
    const inner = new AbortController();
    const onOuter = () => inner.abort();
    if (options.signal?.aborted) inner.abort();
    else options.signal?.addEventListener('abort', onOuter, { once: true });
    this.#active.set(runId, inner);
    let ticks = 0;
    const tick = setInterval(() => {
      if (++ticks % HEARTBEAT_TICKS === 0) this.store.heartbeat(runId, this.#pid, this.#core.now());
      if (!inner.signal.aborted && this.store.cancelRequested(runId)) inner.abort();
    }, TICK_MS);
    tick.unref();
    try {
      this.#cleanupStale(runId);
      for (;;) {
        let run = this.#core.mustRun(runId);
        if (this.tryOuts.get(runId)) {
          await this.#releaseTryOut(run);
          run = this.#core.mustRun(runId);
        }
        if (run.cancelRequestedAt && !isTerminal(run.status)) return this.#core.cancel(run, CANCEL_REASON);
        if (inner.signal.aborted || options.pause?.aborted) return { runId, status: run.status, interrupted: true };
        this.store.assertSchema();
        const stop = await this.#step(run, inner.signal);
        if (stop) {
          // 단계가 취소 요청으로 멈췄으면 중단이 아니라 취소로 끝낸다
          const after = this.#core.mustRun(runId);
          if (after.cancelRequestedAt && !isTerminal(after.status)) return this.#core.cancel(after, CANCEL_REASON);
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
    const run = this.#core.mustRun(runId);
    if (isTerminal(run.status)) return { state: 'finished', status: run.status };
    if (!run.cancelRequestedAt) this.store.updateRun(runId, { cancelRequestedAt: new Date(this.#core.now()).toISOString() });
    const active = this.#active.get(runId);
    if (active) {
      active.abort();
      return { state: 'requested', ownerPid: this.#pid };
    }
    if (!this.store.acquireLease(runId, this.#pid, this.#core.now(), LEASE_STALE_MS, this.#isAlive)) {
      return { state: 'requested', ownerPid: this.#core.mustRun(runId).ownerPid };
    }
    try {
      this.#cleanupStale(runId);
      this.#core.cancel(this.#core.mustRun(runId), CANCEL_REASON);
      return { state: 'cancelled' };
    } finally {
      this.store.releaseLease(runId, this.#pid);
    }
  }

  /**
   * 사용 한도로 멈춘 실행을 재개 시각까지 기다린다 (개발용 CLI의 자동 재개, 설계 11절).
   * 그 전에 넘기기를 다시 해 볼 시각이 있으면(넘겨받지 못한 까닭이 먼저 풀림) 그때 돌아온다.
   * ready면 advance()로 이어 간다. 다른 곳에서 취소하거나 재개하면 changed,
   * 재개 시각을 모르면 manual(사람이 재개). marginMs는 두 시각 모두에 더하는 여유(주지 않으면 각자의 기본값)
   */
  async waitForResume(runId: string, o: { signal?: AbortSignal; pollMs?: number; marginMs?: number } = {}): Promise<ResumeWait> {
    const pollMs = o.pollMs ?? 1_000;
    const margin = o.marginMs ?? RESUME_MARGIN_MS;
    const retryMargin = o.marginMs ?? HANDOVER_RETRY_MARGIN_MS;
    for (;;) {
      if (o.signal?.aborted) return 'aborted';
      const run = this.#core.mustRun(runId);
      if (run.status !== 'paused_usage_limit') return 'changed';
      if (!run.pausedUntil) return 'manual';
      const retryAt = this.#core.handoverRetryAt(runId);
      const left = Math.min(run.pausedUntil + margin, retryAt === null ? Infinity : retryAt + retryMargin) - this.#core.now();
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
    if (!this.store.acquireLease(runId, this.#pid, this.#core.now(), LEASE_STALE_MS, this.#isAlive)) {
      throw new LeaseError(runId, this.#core.mustRun(runId).ownerPid);
    }
  }

  #cleanupStale(runId: string): { interruptedStages: number; killed: number[] } {
    const killed: number[] = [];
    for (const a of this.store.openAttempts(runId)) {
      if (a.pid && this.#isAlive(a.pid)) {
        // pid만으로는 그 에이전트인지 모른다. Windows는 PID를 금방 다시 쓰고, hq가 죽으면 에이전트도 libuv의 작업 개체로 함께 끝나므로
        // 남은 것은 대개 그 PID를 받은 남의 프로세스다 (사용자가 연 claude.exe일 수도 있다). 실행 파일 이름과 시작 시각이 맞을 때만 끈다
        const info = this.#processInfo(a.pid);
        const expected = AGENT_IMAGES[a.agent];
        const started = Date.parse(a.startedAt);
        if (info && expected && info.name.toLowerCase() === expected && info.created >= started - 1000 && info.created <= started + AGENT_SPAWN_WINDOW_MS) {
          spawnSync('taskkill', ['/PID', String(a.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          killed.push(a.pid);
        }
      }
      this.store.endAttempt(a.id, { outcome: 'interrupted', error: '이전 프로세스가 끝나지 않은 채 남음', durationMs: Math.max(0, this.#core.now() - Date.parse(a.startedAt)) });
    }
    const running = this.store.listStages(runId).filter((s) => s.status === 'running');
    for (const s of running) this.store.endStage(s, 'interrupted', 'interrupted', { detail: '이전 hq 프로세스가 중단됨' });
    if (running.length || killed.length) {
      this.#core.log(runId, 'warn', `이전 프로세스가 남긴 단계 ${running.length}개를 중단 처리했습니다${killed.length ? `, 에이전트 프로세스 ${killed.join(', ')} 종료` : ''}`);
    }
    return { interruptedStages: running.length, killed };
  }

  async #step(run: Run, signal: AbortSignal | undefined): Promise<AdvanceResult | undefined> {
    // 비교 실험의 단독 실행은 걷어냈다(설계 결정 49). 예전 앱 데이터에 끝나지 않은 단독 실행이 남아 있으면 취소한다
    if (run.kind === 'solo' && !isTerminal(run.status)) return this.#core.cancel(run, '단독 실행(비교 실험)은 더 이상 지원하지 않습니다');
    switch (run.status) {
      case 'queued':
        return queuedStage(this.#core, run, signal);
      case 'designing':
        return designStage(this.#core, run, signal);
      case 'awaiting_design_approval':
        return applyDesignDecision(this.#core, run);
      case 'implementing':
        return implementStage(this.#core, run, signal);
      case 'checking':
        return checksStage(this.#core, run, signal);
      case 'verifying':
        return verifyStage(this.#core, run, signal);
      case 'awaiting_final_approval':
        return applyFinalDecision(this.#core, run);
      case 'completing':
        return completeStage(this.#core, run, signal);
      case 'paused_usage_limit':
        return this.#core.resumeFromPause(run);
      case 'escalated':
        return applyEscalationDecision(this.#core, run);
      default:
        return { runId: run.id, status: run.status };
    }
  }

  /** 설계 결재에서 고친 브랜치 이름을 쓸 수 있는지. 쓸 수 있으면 null */
  checkBranch(runId: string, name: string): string | null {
    return checkBranch(this.#core, runId, name);
  }

  /** 길드장 호출 화면에 보여 줄 것 */
  escalationForGate(runId: string): EscalationGateInfo {
    return escalationForGate(this.#core, runId);
  }

  /** 사람에게 넘긴 실행에서 지금 고를 수 있는 행동 */
  escalationOptions(runId: string): EscalationAction[] {
    return escalationOptions(this.#core, runId);
  }

  // ---------- 조회 (CLI·화면용) ----------
  /** 설계 결재에 보여 줄 설계. 2회차부터는 직전 회차 설계도 준다 (무엇이 바뀌었는지 보여 주려고) */
  designForGate(runId: string): { round: number; design: DesignOutput; previous?: DesignOutput; branch: DesignGateBranch; lock?: DesignGateLock } | undefined {
    return designForGate(this.#core, runId);
  }

  /** 최종 게이트에 보여 줄 정보 */
  finalGateInfo(runId: string): FinalGateInfo {
    return finalGateInfo(this.#core, runId);
  }
}
