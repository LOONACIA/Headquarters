// 백엔드 서비스: 화면이 부르는 메서드를 엔진과 저장소 호출로 바꾼다. stdio와 상관없이 테스트할 수 있다.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CODEX_SANDBOX_SETTING_KEY, isWindowsSandboxSetting, secretPaths, type WindowsSandboxSelector, type WindowsSandboxStatus } from '@hq/adapters';
import {
  currentHqSkill,
  defaultSkillsDir,
  DESKTOP_ALIVE_KEY,
  hqSkillStatus,
  installHqSkill,
  uninstallHqSkill,
  defaultBranch,
  desktopAlive,
  markDesktopAlive,
  runsToAdopt,
  detectUserName,
  Engine,
  formatZodError,
  gateOf,
  gitRaw,
  isGitRepo,
  isTerminal,
  PROJECT_ID_PATTERN,
  ProjectConfigSchema,
  projectIdFrom,
  readSpec,
  removeProject,
  removeRunWorktree,
  repoRoot,
  runMetrics,
  suggestProjectConfig,
  detectProjectConfig,
  type AgentAdapter,
  type AppPaths,
  type Run,
  type Store,
  type StoredEvent,
} from '@hq/core';
import type { CodexSandboxView, Decision, GateView, MethodName, Methods, Params, Push, Result, RunSummary } from '../shared/rpc.js';
import { finishNotice, gateNotice, sameWaiting, type WaitingGate } from '../shared/attention.js';
import { rolesProblem } from '../shared/agents.js';
import { goalHeadline, MAX_GOALS } from '../shared/goals.js';
import { LEDGER_EVENT_TYPES, mainMergeCounts, waitTimes, type LedgerRow } from '../shared/ledger.js';
import { diffArtifact } from './diff-artifact.js';
import { Driver } from './driver.js';
import { TryOuts } from './tryout.js';
import { UsageTracker } from './usage.js';

export interface ServiceOptions {
  store: Store;
  paths: AppPaths;
  adapters: Readonly<Record<string, AgentAdapter>>;
  version: string;
  fakeAgents?: boolean;
  /** 동시에 진행하는 실행 수를 이 값으로 정한다 (테스트용). 없으면 앱 설정(기본: 제한 없음) */
  concurrency?: number | null;
  /** Codex 어댑터와 함께 쓰는 샌드박스 고르기 (가짜 길드원 모드면 없음) */
  codexSandbox?: WindowsSandboxSelector;
  push: (p: Push) => void;
  /** 사용량 읽기 간격 (테스트용) */
  usage?: Partial<Omit<ConstructorParameters<typeof UsageTracker>[0], 'adapters' | 'onChange'>>;
  /** 엔진 옵션 (테스트용) */
  engine?: Partial<ConstructorParameters<typeof Engine>[0]>;
  resumeMarginMs?: number;
  /** Claude Code 스킬 폴더 (테스트용). 없으면 ~/.claude/skills (CLAUDE_CONFIG_DIR가 있으면 그 아래) */
  skillsDir?: string;
}

/** 앱 설정: 동시에 진행하는 실행 수 (null이면 제한 없음) */
const CONCURRENCY_KEY = 'concurrency';
export const MAX_CONCURRENCY = 10;

function sandboxView(s: WindowsSandboxStatus): CodexSandboxView {
  return { ...s, secretPaths: s.denyRead ? secretPaths() : [] };
}

type Handler<M extends MethodName> = (params: Params<M>) => Promise<Result<M>> | Result<M>;

export class HqService {
  readonly engine: Engine;
  readonly driver: Driver;
  readonly usage: UsageTracker;
  readonly tryOuts: TryOuts;
  readonly #o: ServiceOptions;
  /** 결재·철회를 처리하는 중인 의뢰 (그동안 직접 써 보기를 띄우지 않는다) */
  readonly #deciding = new Set<string>();
  /** 시작할 때 지난번 백엔드가 남긴 써 보기 프로세스 정리 */
  readonly #tryOutRecovery: Promise<unknown>;
  /** 다른 프로세스(CLI)에서 결재·철회했는지 보는 타이머 */
  readonly #tryOutWatch: ReturnType<typeof setInterval>;
  /** 시작할 때 정해 준 동시 진행 제한 (테스트용). 설정에서 바꾸면 그때부터는 설정을 따른다 */
  #concurrencyOverride: number | null | undefined;
  readonly #handlers: { [M in MethodName]: Handler<M> };

  constructor(o: ServiceOptions) {
    this.#o = o;
    this.#concurrencyOverride = o.concurrency;
    this.engine = new Engine({ store: o.store, paths: o.paths, adapters: o.adapters, ...o.engine });
    this.tryOuts = new TryOuts({ logDir: (runId) => path.join(o.paths.run(runId).root, 'try-out'), onChange: (state) => o.push({ type: 'tryout', state }) });
    this.#tryOutRecovery = this.tryOuts.recover(o.store.listRuns({ limit: 500 }).map((r) => r.id)).catch(() => 0);
    // 같은 앱 안의 결재·철회는 먼저 끄고, 상태 이벤트로도 끈다. 다른 프로세스(CLI)에서 한 것은 이벤트가 오지 않아 몇 초마다 본다
    this.#tryOutWatch = setInterval(() => {
      for (const id of this.tryOuts.liveRuns()) {
        const run = o.store.getRun(id);
        if (!run || gateOf(run.status) !== 'final' || (!this.#deciding.has(id) && this.engine.decidedGate(id))) void this.#leaveFinal(id, '다른 곳에서 결재하거나 철회해서 껐습니다');
      }
    }, 3_000);
    this.#tryOutWatch.unref?.();
    this.usage = new UsageTracker({ adapters: o.adapters, onChange: (usage) => o.push({ type: 'usage', usage }), ...o.usage });
    // 길드원이 일한 단계가 끝나면 그 길드원의 사용량을 다시 읽는다 (stage.ended에는 길드원이 없어 시작 때 기억해 둔다)
    const stageAgents = new Map<string, string>();
    this.engine.onEvent((event) => {
      o.push({ type: 'event', event });
      const e = event.event;
      this.#onAttentionEvent(event.runId, e);
      // 최종 결재를 떠나면 직접 써 보기를 끈다. 다시 최종 결재로 오면 지난 회차의 끈 이유를 지운다
      if (e.type === 'run.status') {
        if (gateOf(e.status) !== 'final') void this.#leaveFinal(event.runId, '최종 결재를 떠나 껐습니다');
        else this.tryOuts.forget(event.runId);
      }
      if (e.type !== 'stage.started' && e.type !== 'stage.ended') return;
      const key = `${event.runId}|${e.stage}|${e.round}`;
      if (e.type === 'stage.started') {
        if (e.agent) stageAgents.set(key, e.agent);
        return;
      }
      const agent = e.agent ?? stageAgents.get(key);
      stageAgents.delete(key);
      if (agent) this.usage.afterStage(agent);
    });
    this.usage.start();
    this.driver = new Driver(this.engine, o.store, {
      concurrency: this.#concurrency(),
      onChange: (runId, driving) => o.push({ type: 'driver', runId, driving }),
      log: (level, message) => o.push({ type: 'log', level, message }),
      ...(o.resumeMarginMs !== undefined ? { resumeMarginMs: o.resumeMarginMs } : {}),
    });
    this.#handlers = {
      'app.info': () => ({ version: o.version, home: o.paths.root, fakeAgents: o.fakeAgents === true, concurrency: this.#concurrency() }),
      'app.branchNaming': () => this.engine.guildBranchNaming(),
      'app.setBranchNaming': ({ naming }) => this.engine.setGuildBranchNaming(naming),
      'app.detectUserName': ({ repoPath }) => detectUserName(repoPath),
      'runs.checkBranch': ({ runId, branch }) => ({ problem: this.engine.checkBranch(this.#run(runId).id, branch) }),
      'app.setConcurrency': ({ concurrency }) => {
        if (concurrency !== null && !(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= MAX_CONCURRENCY)) {
          throw new Error(`동시 진행 제한은 1~${MAX_CONCURRENCY}건이거나 제한 없음이어야 합니다`);
        }
        o.store.setSetting(CONCURRENCY_KEY, concurrency);
        this.#concurrencyOverride = undefined;
        this.driver.setConcurrency(this.#concurrency());
        return { concurrency: this.#concurrency() };
      },
      'agents.check': async () =>
        Promise.all(
          Object.entries(o.adapters).map(async ([agent, a]) => {
            try {
              const r = await a.checkReady();
              return { agent, ok: r.ok, ...(r.version ? { version: r.version } : {}), ...(r.detail ? { error: r.detail } : {}) };
            } catch (e) {
              return { agent, ok: false, error: e instanceof Error ? e.message : String(e) };
            }
          }),
        ),
      'agents.usage': ({ refresh }) => (refresh ? this.usage.refresh({ force: true }) : this.usage.current()),
      // 스킬 글은 부를 때마다 다시 읽는다 (앱을 업데이트하면 "이전 것"으로 보이게)
      'skill.status': () => hqSkillStatus(o.skillsDir ?? defaultSkillsDir(), currentHqSkill()),
      'skill.install': () => installHqSkill(o.skillsDir ?? defaultSkillsDir(), currentHqSkill()),
      'skill.uninstall': () => uninstallHqSkill(o.skillsDir ?? defaultSkillsDir(), currentHqSkill()),
      'codex.sandbox': async ({ refresh }) => {
        if (!o.codexSandbox) return null;
        if (refresh) o.codexSandbox.invalidate();
        return sandboxView(await o.codexSandbox.status());
      },
      'codex.setSandbox': async ({ setting }) => {
        if (!isWindowsSandboxSetting(setting)) throw new Error(`Codex 샌드박스는 auto, mxc, elevated, unelevated 가운데 하나여야 합니다: ${String(setting)}`);
        if (!o.codexSandbox) return null;
        o.store.setSetting(CODEX_SANDBOX_SETTING_KEY, setting);
        o.codexSandbox.invalidate();
        return sandboxView(await o.codexSandbox.status());
      },
      'projects.list': () => o.store.listProjects(),
      'projects.inspect': ({ path: dir }) => {
        const draft = this.#inspect(dir);
        return draft.existing ? draft : { ...draft, detected: detectProjectConfig(draft.repoPath) };
      },
      'projects.suggest': async ({ repoPath }) => {
        const adapter = o.adapters['claude-code'];
        if (!adapter) return { ok: false, error: 'Claude Code 어댑터가 없습니다' };
        const logDir = path.join(o.paths.root, 'project-suggest', `${path.basename(repoPath)}-${Date.now()}`);
        const r = await suggestProjectConfig({ adapter, repo: repoPath, logDir });
        return r.ok ? { ok: true, suggestion: r.suggestion } : { ok: false, error: r.error };
      },
      'projects.add': ({ repoPath, id, config }) => {
        const draft = this.#inspect(repoPath);
        if (draft.existing) throw new Error(`이미 등록된 저장소입니다: ${draft.existing}`);
        if (!PROJECT_ID_PATTERN.test(id)) throw new Error(`프로젝트 ID는 영어 소문자, 숫자, -만 (32자 이내): ${id}`);
        if (o.store.getProject(id)) throw new Error(`이미 있는 프로젝트 ID입니다: ${id}`);
        const parsed = ProjectConfigSchema.safeParse(config ?? {});
        if (!parsed.success) throw new Error(`설정이 올바르지 않습니다: ${formatZodError(parsed.error)}`);
        const roles = rolesProblem(parsed.data.roles);
        if (roles) throw new Error(`역할 배정: ${roles}`);
        return o.store.insertProject({ id, name: draft.name, repoPath: draft.repoPath, defaultBranch: draft.defaultBranch, config: parsed.data });
      },
      'projects.update': ({ id, config }) => {
        const cur = o.store.getProject(id);
        if (!cur) throw new Error(`없는 거래처입니다: ${id}`);
        const patch = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
        const parsed = ProjectConfigSchema.safeParse({ ...cur.config, ...patch });
        if (!parsed.success) throw new Error(`설정이 올바르지 않습니다: ${formatZodError(parsed.error)}`);
        const roles = rolesProblem(parsed.data.roles);
        if (roles) throw new Error(`역할 배정: ${roles}`);
        return o.store.updateProject(id, { config: parsed.data });
      },
      'projects.remove': ({ id }) => {
        const r = removeProject(o.store, o.paths, id);
        return { runs: r.runs, worktrees: r.worktrees, warnings: r.warnings };
      },
      'runs.list': ({ projectId, limit }) => o.store.listRuns({ ...(projectId ? { projectId } : {}), limit: limit ?? 100 }).map((r) => this.#summary(r)),
      'runs.get': ({ runId }) => {
        const run = this.#run(runId);
        return { ...this.#summary(run), stages: o.store.listStages(run.id), attempts: o.store.listAttempts(run.id), gateView: this.#gateView(run), tryOut: this.tryOuts.get(run.id) };
      },
      'runs.events': ({ runId, afterId }) => o.store.eventsAfter(runId, afterId ?? 0, 20_000),
      'runs.create': ({ projectId, goal }) => {
        const run = this.engine.createRun(projectId, goal);
        this.driver.ensure(run.id);
        return run;
      },
      'runs.createMany': ({ projectId, goals }) => {
        const list = (goals ?? []).map((g) => g.trim()).filter(Boolean);
        if (list.length === 0) throw new Error('붙일 의뢰가 없습니다');
        if (list.length > MAX_GOALS) throw new Error(`한 번에 ${MAX_GOALS}건까지 붙일 수 있습니다 (${list.length}건)`);
        if (!o.store.getProject(projectId)) throw new Error(`없는 거래처입니다: ${projectId}`);
        const runs = list.map((goal) => this.engine.createRun(projectId, goal));
        for (const run of runs) this.driver.ensure(run.id);
        return runs;
      },
      'runs.decide': async (p) => {
        const run = this.#run(p.runId);
        const d = p as Params<'runs.decide'> & Decision;
        // 결재하면 엔진이 작업 폴더를 머지·정리하거나 다시 구현한다. 그 전에 그 폴더에서 띄운 것을 끈다.
        // 받지 못할 결재(이미 결재함, 고칠 점 없이 고쳐 오게 하기)는 엔진이 거절하도록 끄지 않고 넘긴다
        const accepted = gateOf(run.status) === d.gate && !this.engine.decidedGate(run.id) && !(d.decision.action === 'rework' && !('feedback' in d.decision && d.decision.feedback.trim()));
        this.#deciding.add(run.id);
        try {
          await this.#tryOutRecovery;
          if (accepted) await this.tryOuts.stop(run.id, '결재해서 껐습니다');
          this.engine.submitDecision(run.id, d.gate, d.decision);
        } finally {
          this.#deciding.delete(run.id);
        }
        this.driver.ensure(run.id);
        this.#publishAttention();
        return { ok: true };
      },
      'runs.attention': () => (this.#waiting = this.#attention()),
      'runs.cancel': async ({ runId }) => {
        const run = this.#run(runId);
        this.#deciding.add(run.id);
        try {
          await this.#tryOutRecovery;
          await this.tryOuts.stop(run.id, '철회해서 껐습니다');
          return this.engine.requestCancel(run.id);
        } finally {
          this.#deciding.delete(run.id);
        }
      },
      'runs.tryOut': async ({ runId }) => {
        const run = this.#run(runId);
        await this.#tryOutRecovery;
        // 결재를 처리하는 동안 띄우면 머지·정리할 작업 폴더를 다시 붙잡는다
        if (this.#deciding.has(run.id) || this.engine.decidedGate(run.id)) throw new Error('결재를 처리하는 중이라 띄우지 않습니다');
        return this.tryOuts.start(this.#o.store.getRun(run.id) ?? run);
      },
      'runs.stopTryOut': async ({ runId }) => {
        await this.tryOuts.stop(this.#run(runId).id, '길드장이 껐습니다');
        return { ok: true };
      },
      'runs.resume': ({ runId }) => {
        const run = this.#run(runId);
        if (isTerminal(run.status)) throw new Error(`이미 끝난 실행입니다: ${run.id}`);
        this.driver.ensure(run.id);
        return { ok: true };
      },
      'runs.artifact': ({ runId, kind, round }) => this.#artifact(this.#run(runId), kind, round),
      'projects.ledger': ({ projectId }) => {
        const runs = o.store.listRuns({ ...(projectId ? { projectId } : {}), limit: 1000 }).filter((r) => r.kind === 'pipeline').reverse();
        const now = Date.now();
        const names = new Map(o.store.listProjects().map((p) => [p.id, p.name]));
        return runs.map((run): LedgerRow => {
          const m = runMetrics(o.store, run);
          const known = m.agents.filter((a) => a.costUsd !== null);
          const merges = mainMergeCounts(o.store.listStages(run.id));
          return {
            runId: run.id,
            project: names.get(run.projectId) ?? run.projectId,
            goal: run.goal,
            status: run.status,
            createdAt: run.createdAt,
            finishedAt: run.finishedAt,
            criteria: m.criteria ? { pass: m.criteria.pass, total: m.criteria.total } : null,
            designRounds: run.designRound,
            designReturns: run.designReturns,
            implAttempts: run.implAttempt - merges.syncImpls,
            mainMerges: merges.mainMerges,
            verifyRounds: run.verifyRound,
            steps: run.stepCount,
            decisions: m.decisions,
            escalations: m.escalations,
            activeMs: m.activeMs,
            ...waitTimes(o.store.eventsOfType(run.id, LEDGER_EVENT_TYPES), now),
            costUsd: known.length ? known.reduce((n, a) => n + (a.costUsd ?? 0), 0) : null,
          };
        });
      },
      'runs.screenshot': ({ runId, file }) => {
        const root = path.resolve(o.paths.run(this.#run(runId).id).root);
        const full = path.resolve(root, file);
        if (!full.startsWith(root + path.sep) || !/\.(png|jpe?g)$/i.test(full) || !existsSync(full)) return null;
        const type = /\.png$/i.test(full) ? 'image/png' : 'image/jpeg';
        return { dataUrl: `data:${type};base64,${readFileSync(full).toString('base64')}` };
      },
    };
  }

  async call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    const h = this.#handlers[method] as Handler<M> | undefined;
    if (!h) throw new Error(`알 수 없는 메서드: ${method}`);
    return h(params ?? ({} as Params<M>));
  }

  /** 앱을 열 때: 끝나지 않았고 결재를 기다리지 않는 실행을 이어 간다 (결재했지만 반영되기 전에 앱을 닫은 실행 포함) */
  resumeUnfinished(): string[] {
    const out: string[] = [];
    for (const run of this.#o.store.listRuns({ limit: 500 })) {
      if (isTerminal(run.status) || (gateOf(run.status) && !this.engine.decidedGate(run.id))) continue;
      if (run.status === 'paused_usage_limit' && !run.pausedUntil) continue;
      this.driver.ensure(run.id);
      out.push(run.id);
    }
    return out;
  }

  #handoffs: ReturnType<typeof setInterval> | undefined;

  /**
   * 앱 밖(hq submit, 다른 에이전트)에서 붙인 의뢰를 몇 초마다 찾아 맡고, 앱이 살아 있다는 표시를 고쳐 쓴다.
   * 결재는 앱에서 받는다. 앱을 열 때 이어 가기(resumeUnfinished) 뒤에 켠다
   */
  watchHandoffs(everyMs = 3_000): void {
    if (this.#handoffs) return;
    const tick = () => {
      try {
        // 진행 중인 의뢰도 함께 적는다 (hq wait가 '앱은 열렸는데 아무도 진행하지 않음'을 가리게)
        markDesktopAlive(this.#o.store, process.pid, Date.now(), this.driver.held());
        for (const run of runsToAdopt(this.#o.store)) {
          // 이번에 열린 동안 맡은 적이 있는 의뢰는 다시 맡지 않는다 (시작에 실패해 접수 상태로 남아도. 다시 열면 이어 가기가 맡음)
          if (this.driver.seen(run.id)) continue;
          this.driver.ensure(run.id);
          this.#o.push({ type: 'log', level: 'info', message: `밖에서 붙인 의뢰를 맡았습니다: ${goalHeadline(run.goal)} (${run.id})` });
        }
      } catch {
        // 저장소가 잠깐 잠김 등: 다음 차례에 다시
      }
    };
    tick();
    this.#handoffs = setInterval(tick, everyMs);
    this.#handoffs.unref?.();
  }

  async close(): Promise<void> {
    if (this.#handoffs) clearInterval(this.#handoffs);
    // 앱이 꺼졌다고 바로 알 수 있게 (hq submit이 "앱이 열려 있지 않음"을 알림)
    if (desktopAlive(this.#o.store)?.pid === process.pid) this.#o.store.setSetting(DESKTOP_ALIVE_KEY, null);
    clearInterval(this.#tryOutWatch);
    await this.tryOuts.stopAll();
    this.usage.stop();
    await this.driver.stopAll();
  }

  /** 동시 진행 제한 (null이면 제한 없음): 앱 설정, 없으면 제한 없음 */
  #concurrency(): number | null {
    if (this.#concurrencyOverride !== undefined) return this.#concurrencyOverride;
    return this.#o.store.getSetting<number | null>(CONCURRENCY_KEY) ?? null;
  }

  /** 최종 결재를 떠난 의뢰: 써 보기를 끄고, 엔진이 결재를 처리하며 지우지 못한 작업 폴더(써 보기가 붙잡고 있었음)를 다시 지운다 */
  async #leaveFinal(runId: string, note: string): Promise<void> {
    if (!this.tryOuts.get(runId)) return;
    await this.tryOuts.stop(runId, note);
    const run = this.#o.store.getRun(runId);
    if (!run?.worktreePath || (run.status !== 'done' && run.status !== 'cancelled') || !existsSync(run.worktreePath)) return;
    const project = this.#o.store.getProject(run.projectId);
    if (!project) return;
    const r = removeRunWorktree(project.repoPath, run.worktreePath, this.#o.paths.worktrees);
    this.engine.emit(run.id, {
      type: 'log',
      level: r.ok ? 'info' : 'warn',
      message: r.ok ? `직접 써 보기를 끈 뒤 남아 있던 작업 폴더를 지웠습니다: ${run.worktreePath}` : `직접 써 보기를 끈 뒤에도 작업 폴더를 지우지 못했습니다 (${r.error ?? '까닭 모름'}): ${run.worktreePath}`,
    });
  }

  #run(runId: string): Run {
    const id = this.#o.store.resolveRunId(runId);
    const run = id ? this.#o.store.getRun(id) : undefined;
    if (!run) throw new Error(`실행을 찾을 수 없습니다: ${runId}`);
    return run;
  }

  /** 결재를 기다리는 의뢰: 모든 거래처, 오래 기다린 것부터. 결재했지만 아직 반영 전인 것은 뺀다 */
  #attention(): WaitingGate[] {
    return this.#o.store
      .listRuns({ statuses: ['awaiting_design_approval', 'awaiting_final_approval', 'escalated'], limit: 500 })
      .flatMap((run): WaitingGate[] => {
        const gate = gateOf(run.status);
        if (!gate || this.engine.decidedGate(run.id)) return [];
        return [{ runId: run.id, projectId: run.projectId, gate, title: goalHeadline(run.goal), since: Date.parse(run.updatedAt) || 0 }];
      })
      .sort((a, b) => a.since - b.since || a.runId.localeCompare(b.runId));
  }

  #waiting: WaitingGate[] = [];

  #publishAttention(): void {
    const next = this.#attention();
    if (sameWaiting(next, this.#waiting)) return;
    this.#waiting = next;
    this.#o.push({ type: 'attention', waiting: next });
  }

  /** 결재·상태가 바뀌면 결재 대기 목록을 다시 알리고, 결재 시작과 완료·실패는 Windows 알림 글을 보낸다 */
  #onAttentionEvent(runId: string, e: StoredEvent['event']): void {
    if (e.type !== 'gate.waiting' && e.type !== 'gate.decided' && e.type !== 'run.status') return;
    this.#publishAttention();
    const title = () => goalHeadline(this.#o.store.getRun(runId)?.goal ?? runId);
    if (e.type === 'gate.waiting') this.#o.push({ type: 'notice', notice: gateNotice(runId, e.gate, title(), e.reason) });
    else if (e.type === 'run.status') {
      const n = finishNotice(runId, e.status, title(), e.reason);
      if (n) this.#o.push({ type: 'notice', notice: n });
    }
  }

  #summary(run: Run): RunSummary {
    const decided = this.engine.decidedGate(run.id);
    return { run, gate: decided ? null : (gateOf(run.status) ?? null), driving: this.driver.state(run.id), ...(decided ? { decided } : {}) };
  }

  #inspect(dir: string) {
    const abs = path.resolve(dir);
    if (!existsSync(abs) || !isGitRepo(abs)) throw new Error(`git 저장소가 아닙니다: ${abs}`);
    const repoPath = path.resolve(repoRoot(abs));
    const existing = this.#o.store.findProjectByRepo(repoPath)?.id ?? null;
    return {
      repoPath,
      id: projectIdFrom(repoPath, (x) => this.#o.store.getProject(x) !== undefined),
      name: path.basename(repoPath),
      defaultBranch: defaultBranch(repoPath),
      existing,
    };
  }

  #gateView(run: Run): GateView | null {
    if (this.engine.decidedGate(run.id)) return null;
    const gate = gateOf(run.status);
    if (gate === 'design') {
      const d = this.engine.designForGate(run.id);
      const back = run.stageInput.design;
      const returned = back ? { specDefects: back.specDefects.map((x) => ({ id: x.id, reason: x.reason })), feedback: back.feedback } : undefined;
      return d
        ? { gate, round: d.round, design: d.design, branch: d.branch, ...(d.previous ? { previousCriteria: d.previous.criteria } : {}), ...(returned ? { returned } : {}), ...(d.lock ? { lock: d.lock } : {}) }
        : null;
    }
    if (gate === 'final') {
      try {
        return { gate, info: this.engine.finalGateInfo(run.id) };
      } catch {
        return null;
      }
    }
    if (gate === 'escalation') return { gate, info: this.engine.escalationForGate(run.id), reason: run.statusReason };
    return null;
  }

  #artifact(run: Run, kind: Params<'runs.artifact'>['kind'], round: number | undefined): Result<'runs.artifact'> {
    const project = this.#o.store.getProject(run.projectId);
    if (!project) return null;
    const spec = (): { specMarkdown: string; criteria: unknown[] } | null => {
      // 걷어낸 비교 실험의 단독 실행 기록: 가져온 채점 기준이 0회차 설계 단계 출력에 있다
      if (run.kind === 'solo') return (this.#o.store.lastSucceededStage(run.id, 'design', 0)?.output as { specMarkdown: string; criteria: unknown[] } | undefined) ?? null;
      if (run.runDir && run.lastAppCommit && run.lastAppCommit !== run.baseCommit) {
        try {
          return readSpec(project.repoPath, run.lastAppCommit, run.runDir);
        } catch {
          /* 아직 승인 전 */
        }
      }
      const d = this.engine.designForGate(run.id);
      return d ? d.design : null;
    };
    switch (kind) {
      case 'spec': {
        const s = spec();
        return s ? { name: 'spec.md', text: s.specMarkdown } : null;
      }
      case 'acceptance': {
        const s = spec();
        return s ? { name: 'acceptance.json', text: JSON.stringify(s.criteria, null, 2) } : null;
      }
      case 'report': {
        const reports = this.#o.store.listStages(run.id).filter((s) => s.kind === 'verify' && s.status === 'succeeded' && s.round > 0);
        const st = round ? reports.find((s) => s.round === round) : reports.at(-1);
        return st ? { name: `report-${st.round}.json`, text: JSON.stringify(st.output, null, 2) } : null;
      }
      case 'diff': {
        if (!run.baseCommit || !run.lastAppCommit) return null;
        return diffArtifact(project.repoPath, run.baseCommit, run.lastAppCommit);
      }
    }
  }
}
