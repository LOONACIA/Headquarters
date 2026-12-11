// 엔진의 단계들이 함께 쓰는 상태와 도우미. 패키지 밖으로 내보내지 않는다.
// - 이벤트 발행, 상태 전이(move), 사람에게 넘김(escalate), 취소, 단계 실패·중단·사용 한도 처리
// - 에이전트 부르기(runAgent)와 어댑터 이벤트를 화면용 이벤트로 바꾸기
// - 승인된 의뢰서, 단계 진행 기록, 커밋 메시지
// 단계 실행기(stage-*.ts 등)는 이 클래스를 첫 인자 core로 받는다.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';
import { type AgentAccess, type AgentActivity, type AgentAdapter, type AgentEvent, type AgentRole, DEFAULT_AGENT_MODELS, FULL_ISOLATION } from '../agent.js';
import { type GateKind, type HqEvent, type RunStatus, STAGE_LABEL, type StageKind, type StoredEvent } from '../events.js';
import { gitRaw, removeWorktree, showFileAt, syncedBase } from '../git.js';
import { type DesktopE2eDriver, UiaE2e } from '../e2e/desktop.js';
import { ChromeE2e, type E2eDriver } from '../e2e/driver.js';
import { type AppWindowDriver, windowsAppCapture } from '../e2e/window.js';
import type { AppPaths } from '../paths.js';
import { attachmentsSection, listAttachments } from '../attachments.js';
import { agentJsonSchema, type Criterion, formatZodError, type VerifyResult } from '../schemas.js';
import type { EscalationInfo, Run, RunPatch, Stage, StepProgress, Store } from '../store.js';
import type { StageOutputs } from '../stage-output.js';
import { criteriaOfStep, stepCountOf } from '../steps.js';
import { assertTransition, gateOf, isTerminal } from './machine.js';
import {
  handoverCandidates,
  type HandoverRole,
  LIMIT_HANDOVER_SETTING_KEY,
  type LimitHandoverSettings,
  limitEndsAt,
  OWNER_USAGE_CAP,
  parseLimitHandover,
  returnRoles,
  stillLimited,
  surelyReleased,
  usageDropsAt,
} from './limit-handover.js';
import type { Guideline } from './prompts.js';
import { GhCli, type PrDriver, prTitle } from './pr.js';
import { type PathMasker, repoPathMasker } from '../redact.js';
import { gateRound } from '../handoff.js';
import { coAuthorTrailers, type CommitStyle, defaultCommitStyle, formatCommitMessage, RUN_TRAILER, syncTitle } from '../commit-message.js';
import type { AdvanceResult, AgentOutcome, ApprovedSpec, EngineDeps, EngineRole, ResumeChoices } from './types.js';
import { approvedSpecOf, errMessage, oneLine, splitTrailingJson } from './util.js';

/** 같은 단계의 인프라·에이전트 오류는 1회 자동 재시도 (설계 3.1절) */
const MAX_STAGE_FAILURES = 2;

/** 사용 한도로 쉬기 전 상태에서 에이전트를 부르던 역할 */
const PAUSED_ROLE: Partial<Record<RunStatus, EngineRole>> = { designing: 'design', implementing: 'implement', verifying: 'verify' };
/** 재개 후보의 준비 확인 결과를 두는 시간 */
const READY_TTL_MS = 60_000;

/** 역할별 시간 제한(초) */
function roleTimeoutSec(run: Run, role: EngineRole): number {
  const t = run.config.timeouts;
  return role === 'design' ? t.designSec : role === 'implement' ? t.implementSec : t.verifySec;
}

export class EngineCore {
  readonly store: Store;
  readonly paths: AppPaths;
  readonly adapters: Readonly<Record<string, AgentAdapter>>;
  readonly now: () => number;
  readonly e2e: E2eDriver;
  readonly desktopE2e: DesktopE2eDriver;
  readonly appWindow: AppWindowDriver;
  readonly pr: PrDriver;
  readonly #listeners = new Set<(e: StoredEvent) => void>();
  /** 활동 이벤트 묶기: 에이전트별 마지막 발행 */
  readonly #lastActivity = new Map<string, { activity: string; at: number }>();
  /** 사람이 골라 재개할 때의 후보를 거르는 준비 확인 결과 (readyResumeChoices). 상세를 읽을 때마다 CLI를 띄우지 않게 잠깐 둔다 */
  readonly #ready = new Map<string, { ok: boolean; at: number }>();
  /**
   * 사용 한도로 쉬는 의뢰에서 넘기기를 다시 해 볼 시각 (설계 11절). null이면 재개 시각까지 다시 해 보지 않는다.
   * 이 프로세스에만 둔다: 엔진을 다시 켜면 없으므로 그 의뢰의 첫 진행에서 바로 다시 해 본다
   */
  readonly #handoverRetry = new Map<string, number | null>();

  constructor(deps: EngineDeps) {
    this.store = deps.store;
    this.paths = deps.paths;
    this.adapters = deps.adapters;
    this.now = deps.now ?? Date.now;
    this.e2e = deps.e2e ?? new ChromeE2e();
    this.desktopE2e = deps.desktopE2e ?? new UiaE2e();
    this.appWindow = deps.appWindow ?? windowsAppCapture;
    this.pr = deps.pr ?? new GhCli();
  }

  // ---------- 이벤트 ----------
  onEvent(listener: (e: StoredEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(runId: string, event: HqEvent): void {
    const stored = this.store.insertEvent(runId, event, this.now());
    for (const l of this.#listeners) {
      try {
        l(stored);
      } catch {
        // 화면 쪽 오류가 엔진을 멈추지 않게 한다
      }
    }
  }

  log(runId: string, level: 'info' | 'warn' | 'error', message: string): void {
    this.emit(runId, { type: 'log', level, message });
  }

  /** 사용 한도에 걸리면 다른 에이전트에게 넘기기 (길드 설정, 설계 11절. 정하지 않았으면 켬, 길드장이 직접 쓰는 에이전트는 Claude Code) */
  limitHandover(): LimitHandoverSettings {
    return parseLimitHandover(this.store.getSetting(LIMIT_HANDOVER_SETTING_KEY));
  }

  // ---------- 상태 전이 ----------
  move(run: Run, to: RunStatus, patch: RunPatch = {}, reason?: string): Run {
    assertTransition(run.status, to);
    const next = this.store.transition(run.id, run.status, to, {
      ...(run.status === 'escalated' ? { escalation: null } : {}),
      ...patch,
      statusReason: reason ?? null,
      ...(isTerminal(to) ? { finishedAt: new Date(this.now()).toISOString() } : {}),
    });
    this.emit(run.id, { type: 'run.status', status: to, from: run.status, ...(reason ? { reason } : {}) });
    const gate = gateOf(to);
    if (gate) this.emit(run.id, { type: 'gate.waiting', gate, round: gateRound(next, gate), ...(reason ? { reason } : {}) });
    return next;
  }

  escalate(run: Run, reason: string, kind: EscalationInfo['kind']): AdvanceResult {
    const next = this.move(run, 'escalated', { escalation: { from: run.status, kind } }, reason);
    return { runId: run.id, status: next.status, gate: 'escalation', reason };
  }

  waiting(run: Run, gate: GateKind): AdvanceResult {
    return { runId: run.id, status: run.status, gate, ...(run.statusReason ? { reason: run.statusReason } : {}) };
  }

  cancel(run: Run, reason: string): AdvanceResult {
    const next = this.move(run, 'cancelled', {}, reason);
    this.cleanupWorktree(next);
    return { runId: run.id, status: 'cancelled', reason };
  }

  /** 실패·취소한 실행은 worktree만 정리하고 브랜치는 남긴다 (설계 9절) */
  cleanupWorktree(run: Run): void {
    if (!run.worktreePath) return;
    const project = this.store.getProject(run.projectId);
    if (project && existsSync(run.worktreePath)) this.removeWorktree(run, project.repoPath);
  }

  /** worktree 정리는 뒷정리라서 실패해도 실행을 멈추지 않는다. 남은 폴더는 경고로 알린다 */
  removeWorktree(run: Run, repo: string): void {
    if (!run.worktreePath) return;
    try {
      removeWorktree(repo, run.worktreePath);
    } catch (e) {
      gitRaw(repo, ['worktree', 'prune']);
      this.log(run.id, 'warn', `worktree를 지우지 못했습니다 (${e instanceof Error ? e.message : String(e)}). 다른 프로세스가 쓰고 있을 수 있습니다. 나중에 직접 지우세요: ${run.worktreePath}`);
    }
  }

  /** 단계가 실패했을 때: 1회 자동 재시도, 또 실패하면 사람에게 */
  stageFailed(run: Run, stage: Stage, message: string, kind: EscalationInfo['kind'] = 'stage_error'): AdvanceResult | undefined {
    this.store.endStage(stage, 'failed', 'error', { detail: message });
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome: 'error', detail: message });
    const failures = this.store.countStageErrors(run.id, stage.kind, stage.round, run.stageFloor);
    if (failures < MAX_STAGE_FAILURES) {
      this.log(run.id, 'warn', `${STAGE_LABEL[stage.kind]} 작업 오류, 한 번 더 시도합니다: ${message}`);
      return undefined;
    }
    return this.escalate(run, `${STAGE_LABEL[stage.kind]} 작업이 ${failures}번 실패했습니다: ${message}`, kind);
  }

  /**
   * 같은 일을 다시 하는 것이면 앞 시도의 오류 (stageFailed의 자동 재시도나 사람이 시킨 "같은 작업 다시").
   * 새 단계를 시작하기 전에 부른다. 다시 맡는 에이전트가 같은 실패(구조화 출력 형식, 앱의 규칙 검사)를 되풀이하지 않게 프롬프트에 넣는다.
   * 이 의뢰의 마지막 단계가 같은 단계·회차의 작업 오류여야 하고, 그 뒤 사람이 다른 길을 고르지 않았어야 한다.
   * 구현은 실패한 회차 번호를 다시 쓰므로, 설계 복귀·최종 결재로·고쳐 오기 뒤의 구현이 같은 회차여도 앞 오류는 그 일과 상관없다
   */
  previousError(run: Run, kind: StageKind, round: number): string | undefined {
    const last = this.store.listStages(run.id).at(-1);
    if (!last || last.kind !== kind || last.round !== round || last.status !== 'failed' || last.outcome !== 'error' || !last.detail?.trim()) return undefined;
    const since = last.endedAt ?? last.startedAt;
    const decided = (['design', 'final', 'escalation'] as const).flatMap((g) => this.store.decisionsOf(run.id, g)).filter((d) => d.createdAt >= since);
    const sameWork = decided.every((d) => d.gate === 'escalation' && (d.decision as { action?: string }).action === 'retry_stage');
    return sameWork ? last.detail : undefined;
  }

  interrupted(run: Run, stage: Stage): AdvanceResult {
    this.store.endStage(stage, 'interrupted', 'interrupted');
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome: 'interrupted' });
    return { runId: run.id, status: run.status, interrupted: true };
  }

  /**
   * 담당이 사용 한도에 걸림 (설계 11절). 다른 에이전트에게 넘길 수 있으면 넘기고 같은 단계를 이어 간다(undefined).
   * 넘길 에이전트가 없거나 길드 설정에서 껐으면 재개 시각까지 쉰다
   */
  async limitReached(run: Run, stage: Stage, limit: { resetAt?: number; detail: string; agent: string; role: EngineRole }): Promise<AdvanceResult | undefined> {
    this.store.endStage(stage, 'failed', 'limit', { detail: limit.detail });
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome: 'limit', detail: limit.detail });
    // 이미 지난 재개 시각으로 자동 재개하면 곧바로 다시 막혀 되풀이된다. 그때는 사람이 재개한다
    const resetAt = limit.resetAt && limit.resetAt > this.now() ? limit.resetAt : undefined;
    if (await this.handover(run, limit.role, limit.agent, resetAt)) return undefined;
    if (limit.resetAt && !resetAt) this.log(run.id, 'warn', `${limit.agent} 한도의 재개 시각(${new Date(limit.resetAt).toLocaleString()})이 이미 지났습니다. 자동으로 재개하지 않습니다`);
    // 쉬는 동안 사람이 다른 에이전트로 재개해도 막힌 담당을 알게 남긴다 (단계 경계에서 아직 막힌 담당에게 돌려주지 않게)
    const cur = this.mustRun(run.id);
    const limitedAgents = { ...cur.limitedAgents, [limit.agent]: { until: resetAt ?? null, at: this.now() } };
    const next = this.move(cur, 'paused_usage_limit', { pausedFrom: run.status, pausedUntil: resetAt ?? null, limitedAgents }, limit.detail);
    this.emit(run.id, { type: 'limit.paused', agent: limit.agent, ...(resetAt ? { resetAt } : {}) });
    return { runId: run.id, status: next.status, reason: limit.detail };
  }

  /**
   * 한도에 걸린 역할을 넘겨받을 에이전트를 찾아 이 의뢰의 역할 배정을 바꾼다. 넘겼으면 true.
   * 넘긴 역할은 넘겨받은 에이전트가 계속 맡는다 (돌아가면 세션이 또 끊김, 단계 경계에서는 돌려줌: returnAtNextStep). 구현이면 앞 담당의 세션은 버린다.
   * 넘기지 못했는데 받지 못한 까닭이 재개 시각(resetAt) 전에 풀리면 그 시각을 적어 두어, 쉬는 동안 다시 해 본다(retryHandover)
   */
  async handover(stale: Run, role: EngineRole, blocked: string, resetAt: number | undefined): Promise<boolean> {
    const settings = this.limitHandover();
    this.#handoverRetry.set(stale.id, null);
    if (!settings.enabled) return false;
    const run = this.mustRun(stale.id);
    const now = this.now();
    const blockedMark = { until: resetAt ?? null, at: now };
    const limitedAgents = { ...run.limitedAgents, [blocked]: blockedMark };
    const coders = this.coders(run);
    const pick = (limited: readonly string[]) => handoverCandidates({ role, roles: run.config.roles, agents: Object.keys(this.adapters), limited, coders });
    const candidates = pick(stillLimited(limitedAgents, now));
    /** 받지 못한 에이전트가 받을 수 있게 되는 시각 (아는 것만) */
    const lifts: { agent: string; at: number }[] = [];
    for (const agent of candidates) {
      const no = await this.cannotTakeOver(agent, settings);
      if (no) {
        this.log(run.id, 'info', `${agent}에게 넘기지 않습니다: ${no.why}`);
        if (no.until) lifts.push({ agent, at: no.until });
        continue;
      }
      const done = this.store.locked(() => {
        // 넘겨받을 수 있는지 보는 사이(준비 확인·사용량 읽기) 사람이 쉬는 의뢰를 다른 에이전트로 재개했으면 손대지 않는다 (resumeWith)
        const cur = this.mustRun(run.id);
        if (cur.status !== run.status || cur.config.roles[role] !== blocked) return false;
        const roles = { ...cur.config.roles, [role]: agent };
        this.store.updateRun(run.id, { config: { ...cur.config, roles }, limitedAgents: { ...cur.limitedAgents, [blocked]: blockedMark }, ...(role === 'implement' ? { implSessionId: null } : {}) });
        // 한도 메시지 원본은 바로 앞 stage.ended(limit)의 detail에 남는다
        this.emit(run.id, { type: 'limit.handover', role, from: blocked, to: agent, ...(resetAt ? { resetAt } : {}) });
        return true;
      });
      this.#handoverRetry.delete(run.id);
      return done;
    }
    // 이 의뢰에서 앞서 한도에 걸렸던 에이전트는 막힌 것으로 보는 때가 지나면 받을 수 있다
    for (const agent of pick([blocked])) {
      const mark = limitedAgents[agent];
      const ends = mark ? limitEndsAt(mark) : 0;
      if (!candidates.includes(agent) && ends > now) lifts.push({ agent, at: ends });
    }
    // 재개 시각을 모르면 쉬는 동안 아무도 진행하지 않으므로(길드장이 재개) 다시 해 볼 시각을 두지 않는다
    const next = resetAt ? lifts.filter((l) => l.at < resetAt).sort((a, b) => a.at - b.at)[0] : undefined;
    this.#handoverRetry.set(run.id, next?.at ?? null);
    this.log(
      run.id,
      'info',
      `${STAGE_LABEL[role]}을(를) 넘겨받을 에이전트가 없어 한도가 풀리기를 기다립니다${next ? `. ${new Date(next.at).toLocaleString()}에 ${next.agent}에게 다시 넘겨 봅니다` : ''}`,
    );
    return false;
  }

  /** 넘겨받지 못하는 까닭(준비 안 됨, 길드장 몫의 사용률)과, 알면 그 까닭이 풀리는 시각. 받을 수 있으면 null */
  async cannotTakeOver(agent: string, settings: LimitHandoverSettings): Promise<{ why: string; until?: number } | null> {
    const adapter = this.adapters[agent];
    if (!adapter) return { why: '어댑터가 없습니다' };
    try {
      const ready = await adapter.checkReady();
      if (!ready.ok) return { why: `준비되지 않았습니다${ready.detail ? ` (${oneLine(ready.detail, 120)})` : ''}` };
    } catch (e) {
      return { why: `준비 확인에 실패했습니다 (${oneLine(errMessage(e), 120)})` };
    }
    if (!settings.ownerAgents.includes(agent)) return null;
    // 사람이 직접 쓰는 에이전트: 사용률을 읽지 못하면 사람 몫을 지키는 쪽으로 넘기지 않는다
    const owner = '사람이 직접 쓰는 에이전트';
    if (!adapter.readUsage) return { why: `${owner}인데 사용량을 읽을 수 없습니다` };
    try {
      const u = await adapter.readUsage();
      if (!u.ok || u.windows.length === 0) return { why: `${owner}인데 사용량을 읽지 못했습니다${u.error ? ` (${oneLine(u.error, 120)})` : ''}` };
      const top = Math.max(...u.windows.map((w) => w.usedPercent));
      if (top < OWNER_USAGE_CAP) return null;
      const why = `${owner}라 사용률 ${OWNER_USAGE_CAP}% 아래일 때만 넘겨받습니다 (지금 ${top}%)`;
      const until = usageDropsAt(u.windows, OWNER_USAGE_CAP, this.now());
      return until ? { why, until } : { why };
    } catch (e) {
      return { why: `${owner}인데 사용량을 읽지 못했습니다 (${oneLine(errMessage(e), 120)})` };
    }
  }

  /** 쉬는 의뢰에서 넘기기를 다시 해 볼 시각 (없으면 null) */
  handoverRetryAt(runId: string): number | null {
    return this.#handoverRetry.get(runId) ?? null;
  }

  /**
   * 쉬는 동안 넘기기를 다시 해 본다 (설계 11절): 적어 둔 시각이 지났거나, 이 프로세스에서 아직 해 보지 않았을 때(엔진을 다시 켬).
   * 넘겼으면 쉬기 전 단계로 돌아가 넘겨받은 에이전트가 이어 간다 (true)
   */
  async retryHandover(run: Run): Promise<boolean> {
    const at = this.#handoverRetry.get(run.id);
    if (at === null || (at !== undefined && this.now() < at)) return false;
    // 쉬게 한 역할. 그 역할은 아직 막힌 에이전트가 맡고 있다
    const role = run.pausedFrom ? PAUSED_ROLE[run.pausedFrom] : undefined;
    if (!role) {
      this.#handoverRetry.set(run.id, null);
      return false;
    }
    if (!(await this.handover(run, role, run.config.roles[role], run.pausedUntil ?? undefined))) return false;
    this.move(this.mustRun(run.id), run.pausedFrom ?? 'designing', { pausedFrom: null, pausedUntil: null });
    this.emit(run.id, { type: 'limit.resumed' });
    return true;
  }

  async resumeFromPause(run: Run): Promise<AdvanceResult | undefined> {
    if (run.pausedUntil && this.now() < run.pausedUntil) {
      if (await this.retryHandover(run)) return undefined;
      // 다시 넘겨 보는 사이 사람이 재개했으면 바뀐 상태로 이어 간다
      if (this.mustRun(run.id).status !== 'paused_usage_limit') return undefined;
      return { runId: run.id, status: run.status, reason: `재개 가능 시각: ${new Date(run.pausedUntil).toLocaleString()}` };
    }
    this.#handoverRetry.delete(run.id);
    const to = run.pausedFrom ?? 'designing';
    // 풀리는 시각을 모르던 한도는 쉬고 나면 풀렸다고 본다 (다시 넘겨받을 수 있게)
    const limitedAgents = Object.fromEntries(Object.entries(run.limitedAgents).filter(([, m]) => m.until !== null));
    this.move(run, to, { pausedFrom: null, pausedUntil: null, limitedAgents });
    this.emit(run.id, { type: 'limit.resumed' });
    return undefined;
  }

  /** 이 의뢰에서 구현을 맡았던 에이전트 (감정을 넘겨받지 않음) */
  coders(run: Run): string[] {
    return [
      ...new Set(
        this.store
          .listAttempts(run.id)
          .filter((a) => a.role === 'implement')
          .map((a) => a.agent),
      ),
    ];
  }

  /**
   * 사용 한도로 쉬는 실행을 사람이 다른 에이전트로 재개할 때 고를 수 있는 것 (설계 결정 64). 쉬는 중이 아니면 null.
   * 넘길 때의 규칙(구현한 에이전트는 감정하지 않고, 감정 담당은 구현하지 않음)은 지키고, 막힌 기록과 사람 몫의 사용률 상한은 사람이 넘는다
   */
  resumeChoices(run: Run): ResumeChoices | null {
    const role = run.status === 'paused_usage_limit' && run.pausedFrom ? PAUSED_ROLE[run.pausedFrom] : undefined;
    if (!role) return null;
    const limited = stillLimited(run.limitedAgents, this.now());
    const owners = this.limitHandover().ownerAgents;
    const agents = handoverCandidates({ role, roles: run.config.roles, agents: Object.keys(this.adapters), limited: [], coders: this.coders(run) });
    return {
      role,
      from: run.config.roles[role],
      choices: agents.map((agent) => ({
        agent,
        ...(limited.includes(agent) ? { limitedUntil: run.limitedAgents[agent]?.until ?? null } : {}),
        ...(owners.includes(agent) ? { owner: true as const } : {}),
      })),
    };
  }

  /**
   * resumeChoices에서 준비 확인(설치·로그인)이 실패하는 에이전트를 뺀 것: 화면·CLI가 보이는 후보. 고르면 늘 실패할 단추를 보이지 않는다.
   * 확인 결과는 READY_TTL_MS 동안 둔다 (resumeWith는 고른 때 다시 확인한다)
   */
  async readyResumeChoices(run: Run): Promise<ResumeChoices | null> {
    const c = this.resumeChoices(run);
    if (!c) return null;
    const ok = await Promise.all(c.choices.map((x) => this.#isReady(x.agent)));
    return { ...c, choices: c.choices.filter((_, i) => ok[i]) };
  }

  async #isReady(agent: string): Promise<boolean> {
    const hit = this.#ready.get(agent);
    if (hit && this.now() - hit.at < READY_TTL_MS) return hit.ok;
    let ok = false;
    try {
      ok = (await this.adapters[agent]?.checkReady())?.ok ?? false;
    } catch {
      ok = false;
    }
    this.#ready.set(agent, { ok, at: this.now() });
    return ok;
  }

  /**
   * 사용 한도로 쉬는 실행을 사람이 고른 에이전트로 지금 재개한다 (설계 결정 64). 재개 시각을 기다리지 않는다.
   * 엔진이 넘길 때처럼 그 역할을 고른 에이전트에게 넘기고(구현이면 앞 담당의 세션은 버림), 쉬기 전 상태로 돌린다. 진행은 부른 쪽이 한다.
   * 고른 에이전트의 막힌 기록은 지운다 (사람이 풀렸다고 봄). 고를 수 없거나 준비되지 않았으면 던진다
   */
  async resumeWith(runId: string, agent: string): Promise<Run> {
    const before = this.resumeChoices(this.mustRun(runId));
    if (!before) throw new Error(`사용 한도로 쉬는 실행이 아닙니다 (상태: ${this.mustRun(runId).status})`);
    if (!before.choices.some((c) => c.agent === agent)) {
      throw new Error(`${agent}에게는 ${STAGE_LABEL[before.role]}을(를) 맡길 수 없습니다 (고를 수 있는 에이전트: ${before.choices.map((c) => c.agent).join(', ') || '없음'})`);
    }
    const no = await this.cannotTakeOver(agent, { enabled: true, ownerAgents: [] });
    if (no) throw new Error(`${agent}: ${no.why}`);
    return this.store.locked(() => {
      const run = this.mustRun(runId);
      const now = this.resumeChoices(run);
      if (!now || now.role !== before.role || now.from !== before.from || !now.choices.some((c) => c.agent === agent)) throw new Error('그사이 실행이 바뀌었습니다. 다시 읽어 주세요');
      const { [agent]: _cleared, ...limitedAgents } = run.limitedAgents;
      const roles = { ...run.config.roles, [now.role]: agent };
      const next = this.store.updateRun(run.id, { config: { ...run.config, roles }, limitedAgents, ...(now.role === 'implement' ? { implSessionId: null } : {}) });
      this.emit(run.id, { type: 'limit.handover', role: now.role, from: now.from, to: agent, ...(run.pausedUntil ? { resetAt: run.pausedUntil } : {}), cause: 'chosen' });
      this.move(next, run.pausedFrom ?? 'designing', { pausedFrom: null, pausedUntil: null });
      this.#handoverRetry.delete(run.id);
      this.emit(run.id, { type: 'limit.resumed', agent });
      return this.mustRun(run.id);
    });
  }

  /**
   * 단계로 나눈 의뢰의 다음 단계를 열 때: 사용 한도로 넘겼던 구현·감정을 원래 담당에게 돌려준다 (설계 결정 64).
   * 다음 단계의 구현·감정은 어차피 새 세션이라 끊기는 세션이 없다. 원래 담당의 한도가 풀렸다고 확실히 알 때만 돌려준다 (surelyReleased).
   * 돌려준 배정을 준다 (바꿀 것이 없으면 지금 배정). 저장은 부른 쪽이 상태를 옮기며 한다
   */
  returnAtNextStep(run: Run): Run['config']['roles'] {
    const original: Partial<Record<HandoverRole, string>> = {};
    for (const { event: e } of this.store.eventsOfType(run.id, ['limit.handover'])) {
      if (e.type === 'limit.handover') original[e.role] ??= e.from;
    }
    if (!original.implement && !original.verify) return run.config.roles;
    const back = returnRoles({ roles: run.config.roles, original, released: surelyReleased(run.limitedAgents, this.now()), coders: this.coders(run) });
    if (!back.implement && !back.verify) return run.config.roles;
    for (const role of ['implement', 'verify'] as const) {
      const to = back[role];
      if (to) this.emit(run.id, { type: 'limit.handover', role, from: run.config.roles[role], to, cause: 'returned' });
    }
    // 돌려받는 담당은 이 의뢰의 배정에 있던 에이전트다 (넘기기 기록의 from)
    return { ...run.config.roles, ...(back as Partial<Run['config']['roles']>) };
  }

  /** 에이전트가 정상으로 끝나지 않았을 때 단계 처리 */
  async agentStop(run: Run, stage: Stage, r: Exclude<AgentOutcome<unknown>, { kind: 'ok' }>): Promise<AdvanceResult | undefined> {
    if (r.kind === 'interrupted') return this.interrupted(run, stage);
    if (r.kind === 'limit') return this.limitReached(run, stage, r);
    return this.stageFailed(run, stage, r.message);
  }

  /** 대상 저장소에 커밋하거나 PR로 내보내는 글의 경로 가림 */
  repoMask(worktree: string): PathMasker {
    return repoPathMasker({ appRoot: this.paths.root, worktrees: this.paths.worktrees, worktree });
  }

  // ---------- 커밋 메시지 (결정 47) ----------
  /** 이 의뢰의 커밋 형식: 설계 담당이 정한 것. 없으면(이 기능 전의 의뢰, 규칙에 맞지 않는 답) 기본 형식과 spec 첫 제목 */
  commitStyle(run: Run): CommitStyle {
    const out = this.store.lastSucceededStage(run.id, 'design', run.designRound)?.output;
    return out?.commit ?? defaultCommitStyle(prTitle(out?.specMarkdown ?? null, run.goal));
  }

  /** 제목과 본문에 끝 표기(의뢰 번호, 그 일을 한 에이전트)를 붙이고 이 컴퓨터의 경로를 가린다. 회차는 넣지 않는다 */
  commitMessage(run: Run, m: { title: string; body?: string; roles: readonly EngineRole[] }): string {
    const coAuthors = coAuthorTrailers(m.roles.flatMap((r) => this.agentsFor(run, r)));
    const message = formatCommitMessage({ title: m.title, ...(m.body ? { body: m.body } : {}), trailers: [`${RUN_TRAILER}: ${run.id}`, ...coAuthors] });
    return this.repoMask(this.worktree(run)).text(message);
  }

  /** 앱이 기본 브랜치를 작업 사본에 합치는 커밋 (충돌 없이 합쳐질 때) */
  syncMessage(run: Run, branch: string): string {
    return this.commitMessage(run, { title: syncTitle(this.commitStyle(run), branch), roles: [] });
  }

  lastReport(run: Run): { results: VerifyResult[]; round: number } | undefined {
    const st = this.store.lastSucceededStage(run.id, 'verify');
    return st && st.round > 0 ? { results: st.output.results, round: st.round } : undefined;
  }

  // ---------- 에이전트 실행 ----------
  agentFor(run: Run, role: EngineRole): string {
    return run.config.roles[role];
  }

  /** 이 의뢰에서 그 역할을 맡아 일한 에이전트 (사용 한도로 넘겼으면 둘 이상). 아직 아무도 일하지 않았으면 지금 담당 */
  agentsFor(run: Run, role: EngineRole): string[] {
    const worked = this.store
      .listAttempts(run.id)
      .filter((a) => a.role === role)
      .map((a) => a.agent);
    return worked.length ? [...new Set(worked)] : [this.agentFor(run, role)];
  }

  startStage<K extends StageKind>(run: Run, kind: K, round: number, role?: EngineRole): Stage<K> {
    const stage = this.store.startStage(run.id, kind, round);
    const agent = role ? this.agentFor(run, role) : undefined;
    this.emit(run.id, { type: 'stage.started', stage: kind, round, ...(role ? { role } : {}), ...(agent ? { agent } : {}) });
    return stage;
  }

  /** 성공으로 끝냄. output은 단계 종류에 맞는 모양만 받는다 (stage-output.ts) */
  endStage<K extends StageKind>(run: Run, stage: { id: number; kind: K; round: number }, outcome: string, output: StageOutputs[K]): void {
    this.store.endStage(stage, 'succeeded', outcome, { output });
    this.emit(run.id, { type: 'stage.ended', stage: stage.kind, round: stage.round, outcome });
  }

  async runAgent<T>(
    run: Run,
    stage: Stage,
    role: EngineRole,
    prompt: string,
    schema: z.ZodType<T>,
    access: AgentAccess,
    signal: AbortSignal | undefined,
    opts: { resumeSessionId?: string; part?: string; readDirs?: readonly string[] } = {},
  ): Promise<AgentOutcome<T>> {
    const { resumeSessionId, part, readDirs } = opts;
    const agentId = this.agentFor(run, role);
    const adapter = this.adapters[agentId];
    if (!adapter) return { kind: 'failed', message: `어댑터가 없습니다: ${agentId}` };
    const runPaths = this.paths.run(run.id);
    // 한 단계에서 여러 번 부를 때(E2E 작성·판정) 파일 이름이 겹치지 않게
    const logName = `${stage.kind}-r${stage.round}-s${stage.id}${part ? `-${part}` : ''}`;
    // 첨부 자료(결정 65): 모든 담당에게 읽기를 열고, 새 대화면 프롬프트 끝에 목록을 붙인다 (이어 가는 대화는 이미 받았음)
    const attached = listAttachments(runPaths.attachments);
    if (attached.length && !resumeSessionId) prompt = `${prompt.trimEnd()}\n\n${attachmentsSection(runPaths.attachments, attached)}`;
    const dirs = [...(readDirs ?? []), ...(attached.length ? [runPaths.attachments] : [])];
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
        cwd: this.worktree(run),
        prompt,
        outputSchema: agentJsonSchema(schema),
        access,
        isolation,
        logDir: runPaths.agents,
        logName,
        timeoutMs: roleTimeoutSec(run, role) * 1000,
        ...(resumeSessionId ? { resumeSessionId } : {}),
        ...(dirs.length ? { readDirs: dirs } : {}),
        ...(model ? { model } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.store.endAttempt(attemptId, { outcome: 'spawn_error', error: message, durationMs: 0 });
      return { kind: 'failed', message };
    }
    if (handle.pid !== undefined) this.store.setAttemptProcess(attemptId, { pid: handle.pid });
    for await (const ev of handle.events) this.forward(run, agentId, role, attemptId, ev);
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
    for (const w of r.warnings) this.log(run.id, 'warn', `${agentId}: ${w}`);
    if (!r.ok) return { kind: 'failed', message: `${agentId} ${r.outcome}: ${r.error ?? ''}`.trim() };
    const parsed = schema.safeParse(r.structured);
    if (!parsed.success) return { kind: 'failed', message: `${agentId} 출력이 스키마와 맞지 않습니다: ${formatZodError(parsed.error)}` };
    // 구조화 출력(JSON)만 내고 끝내는 에이전트는 마지막 말이 작업 중간의 말("…확인하고 있습니다")로 남는다. 요약이 있으면 그것을 마지막 말로
    const summary = (parsed.data as { summary?: unknown }).summary;
    if (typeof summary === 'string' && summary.trim()) this.emit(run.id, { type: 'agent.message', agent: agentId, text: oneLine(summary, 200) });
    return { kind: 'ok', data: parsed.data, result: r };
  }

  /** 어댑터 이벤트 → 화면용 이벤트 (docs/ui-concept.md 8절) */
  forward(run: Run, agent: string, role: string, attemptId: number, ev: AgentEvent): void {
    switch (ev.type) {
      case 'started':
        this.store.setAttemptProcess(attemptId, { sessionId: ev.sessionId });
        // 세션 ID는 받는 즉시 저장한다. 구현 중에 끊겨도 resume으로 이어 갈 수 있게
        if (role === 'implement') this.store.updateRun(run.id, { implSessionId: ev.sessionId });
        this.activity(run.id, agent, 'thinking', `세션 시작${ev.model ? ` (${ev.model})` : ''}`, true);
        return;
      case 'activity':
        this.activity(run.id, agent, ev.activity, ev.detail && this.relative(run, ev.detail));
        return;
      case 'tool': {
        if (ev.status !== 'started' || ev.name === 'file_change') return;
        const label = ev.name === 'command' ? ev.detail : [ev.name, ev.detail].filter(Boolean).join(' ');
        this.activity(run.id, agent, ev.activity, label && this.relative(run, label));
        return;
      }
      case 'file_change':
        this.activity(run.id, agent, 'editing', this.relative(run, ev.paths.join(', ')));
        return;
      case 'message': {
        // 마지막 구조화 출력(JSON)은 말풍선이 아니라 보고 활동으로 보여 준다. 말 뒤에 붙어 와도 떼어 낸다
        const { prose, hasJson } = splitTrailingJson(ev.text);
        if (prose) this.emit(run.id, { type: 'agent.message', agent, text: oneLine(prose, 200) });
        if (hasJson) this.activity(run.id, agent, 'reporting', '결과 보고', true);
        return;
      }
      case 'permission_denied':
        this.log(run.id, 'warn', `${agent} 권한 거부: ${ev.tool} ${oneLine(ev.detail, 160)}`);
        return;
      case 'warning':
        this.log(run.id, 'warn', `${agent}: ${oneLine(ev.message, 200)}`);
        return;
      case 'error':
        this.log(run.id, 'error', `${agent}: ${oneLine(ev.message, 200)}`);
        return;
      default:
        return;
    }
  }

  /** 활동 설명의 worktree 절대 경로를 상대 경로로 (말풍선이 짧아지게) */
  relative(run: Run, text: string): string {
    const wt = run.worktreePath;
    if (!wt) return text;
    const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const forms = [wt, wt.replace(/\\/g, '/')].map((v) => `${esc(v)}[\\\\/]?`);
    return text.replace(new RegExp(forms.join('|'), 'gi'), '');
  }

  /** 같은 에이전트의 활동은 바뀌었거나 1초가 지났을 때만 남긴다 */
  activity(runId: string, agent: string, activity: AgentActivity, detail?: string, force = false): void {
    const now = this.now();
    const last = this.#lastActivity.get(agent);
    if (!force && last && last.activity === activity && now - last.at < 1000) return;
    this.#lastActivity.set(agent, { activity, at: now });
    this.emit(runId, { type: 'agent.activity', agent, activity, ...(detail ? { detail: oneLine(detail, 160) } : {}) });
  }

  // ---------- 도우미 ----------
  mustRun(id: string): Run {
    const run = this.store.getRun(id);
    if (!run) throw new Error(`실행 없음: ${id}`);
    return run;
  }

  mustProject(id: string) {
    const p = this.store.getProject(id);
    if (!p) throw new Error(`프로젝트 없음: ${id}`);
    return p;
  }

  worktree(run: Run): string {
    if (!run.worktreePath) throw new Error(`실행 ${run.id}에 worktree가 없습니다`);
    return run.worktreePath;
  }

  /** 대상 저장소의 CLAUDE.md, AGENTS.md를 base 커밋에서 읽는다 (구현이 바꾼 내용이 섞이지 않게) */
  guidelines(run: Run): Guideline[] {
    const out: Guideline[] = [];
    for (const file of ['CLAUDE.md', 'AGENTS.md']) {
      const content = run.baseCommit ? showFileAt(this.worktree(run), run.baseCommit, file) : null;
      if (content?.trim()) out.push({ file, content });
    }
    return out;
  }

  /**
   * 승인된 의뢰서와 기준. 앱 데이터(DB)에 있어 에이전트가 손댈 수 없다.
   * 예전 의뢰는 대상 저장소 기록 폴더의 커밋에서 한 번 읽어 DB로 옮긴다 (그 뒤로는 작업 사본의 기록 파일이 바뀌어도 영향 없음)
   */
  approvedSpec(run: Run): ApprovedSpec {
    if (run.approvedSpec) return run.approvedSpec;
    const spec = approvedSpecOf(run, this.worktree(run));
    if (!spec) throw new Error(`실행 ${run.id}에 승인된 의뢰서가 없습니다`);
    this.store.setApprovedSpec(run.id, spec);
    return spec;
  }

  // ---------- 단계로 나눈 의뢰 (설계 3.3절) ----------
  /** 이번 단계의 기준. 나누지 않은 의뢰는 모든 기준 */
  stepCriteria(run: Run, spec: ApprovedSpec): Criterion[] {
    return stepCountOf(spec) > 1 ? criteriaOfStep(spec.criteria, run.step) : spec.criteria;
  }

  /** 지금 단계까지의 진행 기록. 빠진 칸(이 기능 전에 시작한 의뢰)은 처음 base로 채운다 */
  stepProgress(run: Run): StepProgress[] {
    const out = run.steps.slice(0, run.step).map((p) => ({ ...p }));
    while (out.length < run.step) out.push({ base: (out.at(-1)?.base ?? run.baseCommit) as string, passedRound: null });
    return out;
  }

  /** 변경을 보여 줄 기준: 기본 브랜치를 합쳤으면 마지막으로 합친 기본 브랜치 커밋, 아니면 처음 base (앱 변경 탭과 같은 규칙) */
  diffBase(run: Run): string {
    return syncedBase(this.worktree(run), run.baseCommit as string, 'HEAD');
  }
}
