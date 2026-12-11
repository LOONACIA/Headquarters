// 백엔드 서비스: 화면이 부르는 메서드를 엔진과 저장소 호출로 바꾼다. stdio와 상관없이 테스트할 수 있다.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CODEX_SANDBOX_SETTING_KEY, isWindowsSandboxSetting, secretPaths, type WindowsSandboxSelector, type WindowsSandboxStatus } from '@hq/adapters';
import {
  afterState,
  currentHqSkill,
  DESKTOP_ALIVE_KEY,
  hqSkillDirs,
  HQ_SKILL_TARGETS,
  isHqSkillTarget,
  hqSkillStatuses,
  installHqSkill,
  uninstallHqSkill,
  desktopAlive,
  markDesktopAlive,
  NewerSchemaError,
  runsToAdopt,
  takeDesktopQuit,
  waitsAfter,
  type DesktopQuitRequest,
  detectUserName,
  Engine,
  delegateHandles,
  gateOf,
  inspectRepo,
  isTerminal,
  listAttachments,
  parseCrew,
  planAttachments,
  prOutcome,
  approvedSpecOf,
  registerProject,
  removeProject,
  runMetrics,
  syncedBase,
  updateProjectSettings,
  suggestProjectConfig,
  type AgentAdapter,
  type HqSkillTarget,
  type AppPaths,
  type Run,
  type Store,
  type StoredEvent,
} from '@hq/core';
import type { AfterView, CodexSandboxView, Decision, GateView, MethodName, Params, Push, Result, RunDetail, RunSummary } from './protocol/rpc.js';
import { sameWaiting, type Notice, type WaitingGate } from './protocol/attention.js';
import { goalHeadline, MAX_GOALS } from './protocol/goals.js';
import { LEDGER_EVENT_TYPES, mainMergeCounts, waitTimes, type LedgerRow } from './protocol/ledger.js';
import { TYPICAL_EVENT_TYPES, typicalTimes } from './protocol/typical.js';
import { diffArtifact } from './diff-artifact.js';
import { Driver } from './driver.js';
import { UsageTracker } from './usage.js';

export interface ServiceOptions {
  store: Store;
  paths: AppPaths;
  adapters: Readonly<Record<string, AgentAdapter>>;
  version: string;
  fakeAgents?: boolean;
  /** 동시에 진행하는 실행 수를 이 값으로 정한다 (테스트용). 없으면 앱 설정(기본: 제한 없음) */
  concurrency?: number | null;
  /** Codex 어댑터와 함께 쓰는 샌드박스 고르기 (가짜 에이전트 모드면 없음) */
  codexSandbox?: WindowsSandboxSelector;
  push: (p: Push) => void;
  /** 사용량 읽기 간격 (테스트용) */
  usage?: Partial<Omit<ConstructorParameters<typeof UsageTracker>[0], 'adapters' | 'onChange'>>;
  /** 엔진 옵션 (테스트용) */
  engine?: Partial<ConstructorParameters<typeof Engine>[0]>;
  resumeMarginMs?: number;
  /** 스킬 폴더 (테스트용). 주지 않은 곳은 기본: ~/.claude/skills(CLAUDE_CONFIG_DIR가 있으면 그 아래), ~/.agents/skills */
  skillsDirs?: Partial<Record<HqSkillTarget, string>>;
  /**
   * 엔진을 화면과 떼어 돌릴 때(docs/engine-detach.md): 지금 붙은 화면의 pid. 살아 있다는 표시에 함께 적는다 (engine-detach.md 3.6절).
   * 주면 밖에서 앱을 끄라고 할 때(hq app --quit) 화면만 끄고 엔진은 계속 돈다 (--engine이면 엔진까지, 결정 59)
   */
  screens?: () => number[];
  /**
   * 다른 프로세스가 DB를 이 코드보다 새 판으로 올린 것을 처음 봤을 때 (설계 결정 63, 밖의 의뢰 맡기 차례마다 봄).
   * 그 뒤로 이 서비스는 밖의 의뢰를 맡지 않는다. 엔진을 끝낼지는 부른 쪽이 정한다
   */
  onNewerSchema?: (e: NewerSchemaError) => void;
}

/** 앱 설정: 동시에 진행하는 실행 수 (null이면 제한 없음) */
const CONCURRENCY_KEY = 'concurrency';
/** 결재를 기다리는 상태 */
const GATE_STATUSES = ['awaiting_design_approval', 'awaiting_final_approval', 'escalated'] as const;
export const MAX_CONCURRENCY = 10;

function sandboxView(s: WindowsSandboxStatus): CodexSandboxView {
  return { ...s, secretPaths: s.denyRead ? secretPaths() : [] };
}

type Handler<M extends MethodName> = (params: Params<M>) => Promise<Result<M>> | Result<M>;

export class HqService {
  readonly engine: Engine;
  readonly driver: Driver;
  readonly usage: UsageTracker;
  readonly #o: ServiceOptions;
  /** 시작할 때 정해 준 동시 진행 제한 (테스트용). 설정에서 바꾸면 그때부터는 설정을 따른다 */
  #concurrencyOverride: number | null | undefined;
  readonly #handlers: { [M in MethodName]: Handler<M> };

  constructor(o: ServiceOptions) {
    this.#o = o;
    this.#concurrencyOverride = o.concurrency;
    this.engine = new Engine({ store: o.store, paths: o.paths, adapters: o.adapters, ...o.engine });
    // 직접 써 보기는 엔진이 맡는다 (결재·취소 전에 끄기, 최종 결재를 떠나면 끄기, 다른 프로세스의 결재 보기)
    this.engine.onTryOut((state) => o.push({ type: 'tryout', state }));
    void this.engine.recoverTryOuts();
    this.usage = new UsageTracker({ adapters: o.adapters, onChange: (usage) => o.push({ type: 'usage', usage }), ...o.usage });
    // 에이전트가 일한 단계가 끝나면 그 에이전트의 사용량을 다시 읽는다 (stage.ended에는 에이전트가 없어 시작 때 기억해 둔다)
    const stageAgents = new Map<string, string>();
    this.engine.onEvent((event) => {
      o.push({ type: 'event', event });
      const e = event.event;
      this.#onAttentionEvent(event.runId, e);
      // 차례 잇기 (설계 결정 62): 앞 실행이 끝나거나 PR 상태가 바뀌면 그 실행을 기다리던 실행을 다시 본다.
      // 이벤트는 엔진의 쓰기 트랜잭션 안에서 오기도 하므로 그것이 끝난 뒤에 (진행기가 곧바로 다음 실행을 잡아 쓰기 시작한다)
      if ((e.type === 'run.status' && isTerminal(e.status)) || e.type === 'pr.state') {
        const runId = event.runId;
        setImmediate(() => this.#wakeAfter(runId));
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
    this.driver = new Driver(this.engine, {
      concurrency: this.#concurrency(),
      onChange: (runId, driving) => o.push({ type: 'driver', runId, driving }),
      log: (level, message) => o.push({ type: 'log', level, message }),
      ...(o.resumeMarginMs !== undefined ? { resumeMarginMs: o.resumeMarginMs } : {}),
    });
    this.#handlers = {
      'app.info': () => ({ version: o.version, home: o.paths.root, fakeAgents: o.fakeAgents === true, concurrency: this.#concurrency() }),
      'app.branchNaming': () => this.engine.guildBranchNaming(),
      'app.setBranchNaming': ({ naming }) => this.engine.setGuildBranchNaming(naming),
      'app.limitHandover': () => this.engine.limitHandover(),
      'app.setLimitHandover': ({ settings }) => this.engine.setLimitHandover(settings),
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
      'skill.status': () => hqSkillStatuses(hqSkillDirs(o.skillsDirs), currentHqSkill()),
      'skill.install': ({ target }) => {
        if (!isHqSkillTarget(target)) throw new Error(`스킬을 설치하는 곳은 ${HQ_SKILL_TARGETS.join(', ')} 중 하나입니다: ${String(target)}`);
        const dirs = hqSkillDirs(o.skillsDirs);
        const wanted = currentHqSkill();
        installHqSkill(dirs[target], wanted);
        return hqSkillStatuses(dirs, wanted);
      },
      'skill.uninstall': ({ target }) => {
        if (!isHqSkillTarget(target)) throw new Error(`스킬을 설치하는 곳은 ${HQ_SKILL_TARGETS.join(', ')} 중 하나입니다: ${String(target)}`);
        const dirs = hqSkillDirs(o.skillsDirs);
        const wanted = currentHqSkill();
        uninstallHqSkill(dirs[target], wanted);
        return hqSkillStatuses(dirs, wanted);
      },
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
      'projects.inspect': ({ path: dir }) => inspectRepo(o.store, dir, { detect: true }),
      'projects.suggest': async ({ repoPath }) => {
        const adapter = o.adapters['claude-code'];
        if (!adapter) return { ok: false, error: 'Claude Code 어댑터가 없습니다' };
        const logDir = path.join(o.paths.root, 'project-suggest', `${path.basename(repoPath)}-${Date.now()}`);
        const r = await suggestProjectConfig({ adapter, repo: repoPath, logDir });
        return r.ok ? { ok: true, suggestion: r.suggestion } : { ok: false, error: r.error };
      },
      'projects.add': ({ repoPath, id, config }) => registerProject(o.store, { repoPath, id, config }),
      'projects.update': ({ id, config }) => updateProjectSettings(o.store, id, { config }),
      'projects.remove': ({ id }) => {
        const r = removeProject(o.store, o.paths, id);
        return { runs: r.runs, worktrees: r.worktrees, warnings: r.warnings };
      },
      'runs.list': ({ projectId, statuses, limit }) => o.store.listRuns({ ...(projectId ? { projectId } : {}), ...(statuses?.length ? { statuses } : {}), limit: limit ?? 100 }).map((r) => this.#summary(r)),
      'runs.get': async ({ runId }) => {
        // 재개 후보는 준비 확인(CLI를 띄움)을 기다린 뒤 실행을 읽는다: 그사이 쉬기가 끝났으면 후보를 버린다 (쉬는 중이 아니면 기다리지 않음)
        const choices = await this.engine.resumeChoices(this.#run(runId).id);
        const run = this.#run(runId);
        const resumeChoices = run.status === 'paused_usage_limit' ? choices : null;
        const gate = gateOf(run.status);
        const delegate = run.delegated && gate ? { handles: delegateHandles(gate, this.engine.delegatedActions(run.id)), all: run.delegatedAll, completion: this.engine.delegatedCompletion(run.id) } : null;
        return {
          ...this.#summary(run),
          stages: o.store.listStages(run.id),
          attempts: o.store.listAttempts(run.id),
          gateView: this.#gateView(run),
          tryOut: this.engine.tryOut(run.id),
          delegate,
          resumeChoices,
          attachments: this.#attachments(run.id),
        };
      },
      'runs.events': ({ runId, afterId }) => o.store.eventsAfter(runId, afterId ?? 0, 20_000),
      'runs.create': ({ projectId, goal, crew, roles, after, attachments }) => {
        const run = this.engine.createRun(projectId, goal, { crew: parseCrew(crew), ...(roles ? { roles } : {}), ...(after ? { after } : {}), ...(attachments?.length ? { attachments } : {}) });
        this.#start(run);
        return run;
      },
      'runs.createMany': ({ projectId, goals, roles, after, chain, attachments }) => {
        const list = (goals ?? []).map((g) => g.trim()).filter(Boolean);
        if (list.length === 0) throw new Error('만들 목표가 없습니다');
        if (list.length > MAX_GOALS) throw new Error(`한 번에 ${MAX_GOALS}건까지 만들 수 있습니다 (${list.length}건)`);
        if (!o.store.getProject(projectId)) throw new Error(`없는 프로젝트입니다: ${projectId}`);
        // 자료는 먼저 확인한다: 둘째 의뢰에서 거절되어 앞 의뢰만 붙는 일이 없게
        if (attachments?.length) planAttachments(attachments, this.engine.paths.run('_').attachments);
        // chain: 둘째부터 바로 앞 의뢰 뒤에 (하나씩 머지된 뒤에 다음이 시작). 아니면 모두 같은 앞 실행(있으면)을 기다린다
        const runs: Run[] = [];
        for (const goal of list) {
          const prev = chain ? runs.at(-1)?.id : undefined;
          const first = prev ?? after;
          try {
            runs.push(this.engine.createRun(projectId, goal, { ...(roles ? { roles } : {}), ...(first ? { after: first } : {}), ...(attachments?.length ? { attachments } : {}) }));
          } catch (e) {
            // 중간에 실패하면(자료 복사 중 디스크가 참 등) 이미 만든 실행은 시작하고, 몇 건이 만들어졌는지 알린다: 다시 붙여 겹치지 않게
            if (!runs.length) throw e;
            for (const run of runs) this.#start(run);
            throw new Error(`실행 ${runs.length}건(${runs.map((r) => r.id).join(', ')})은 만들었고 나머지 ${list.length - runs.length}건은 만들지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        for (const run of runs) this.#start(run);
        return runs;
      },
      // 본부 화면이 고르지 않은 직무를 쉬는 길드원으로 채울 때 (의뢰가 홀에 나올 때 한 번)
      'runs.setCrew': ({ runId, crew }) => o.store.setCrew(this.#run(runId).id, crew),
      'runs.decide': async (p) => {
        const run = this.#run(p.runId);
        const d = p as Params<'runs.decide'> & Decision;
        // 엔진이 받을 수 있는 결재인지 보고, 그 실행의 직접 써 보기를 끈 뒤 저장한다
        await this.engine.decide(run.id, d.gate, d.decision);
        this.driver.ensure(run.id);
        this.#publishAttention();
        return { ok: true };
      },
      'runs.attention': () => (this.#waiting = this.#attention()),
      'runs.cancel': ({ runId }) => this.engine.cancel(this.#run(runId).id),
      'runs.revokeDelegation': ({ runId }) => {
        // 거두면 차례를 기다리던 세션의 결정도 지워진다: 다시 사람의 결재를 기다리므로 대기열에서 빼고 결재 대기를 다시 알린다
        const run = this.engine.revokeDelegation(this.#run(runId).id);
        if (gateOf(run.status) && !this.engine.decidedGate(run.id)) this.driver.dequeue(run.id);
        this.#publishAttention();
        return run;
      },
      'runs.tryOut': ({ runId }) => this.engine.startTryOut(this.#run(runId).id),
      'runs.stopTryOut': async ({ runId }) => {
        await this.engine.stopTryOut(this.#run(runId).id);
        return { ok: true };
      },
      'runs.followPr': async ({ runId }) => {
        const run = this.#run(runId);
        if (!run.prUrl) throw new Error(`PR로 끝낸 실행이 아닙니다: ${run.id}`);
        // 이미 머지됐거나 닫힌 PR은 다시 보지 않는다 (적어 둔 상태를 돌려줌)
        const [r] = await this.engine.followPrs({ runIds: [run.id], force: true });
        return { state: r?.state ?? this.#run(run.id).prState, error: r?.error ?? null };
      },
      'runs.resume': async ({ runId, agent }) => {
        const run = this.#run(runId);
        if (isTerminal(run.status)) throw new Error(`이미 끝난 실행입니다: ${run.id}`);
        // 고른 에이전트로 지금 재개 (설계 결정 64): 재개 시각을 기다리던 진행기는 상태가 바뀐 것을 보고 이어 가고, 진행기에 없으면 넣는다
        if (agent !== undefined) await this.engine.resumeWith(run.id, agent);
        this.driver.ensure(run.id);
        return { ok: true };
      },
      'runs.startNow': ({ runId }) => {
        const run = this.engine.startNow(this.#run(runId).id);
        this.driver.ensure(run.id);
        return run;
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
            pr: run.prUrl ? { url: run.prUrl, state: run.prState } : null,
            prOutcome: prOutcome(run, now),
          };
        });
      },
      'projects.typicalTimes': ({ projectId }) => {
        // 최근에 끝낸 의뢰 20건까지. 이 거래처 것이 모자라면 모든 거래처로
        const sample = (pid?: string) =>
          typicalTimes(
            o.store
              .listRuns({ ...(pid ? { projectId: pid } : {}), statuses: ['done'], limit: 20 })
              .filter((r) => r.kind === 'pipeline')
              .map((run) => ({ steps: run.stepCount, stages: o.store.listStages(run.id), events: o.store.eventsOfType(run.id, TYPICAL_EVENT_TYPES) })),
          );
        const own = sample(projectId);
        return own.samples >= 3 ? { ...own, scope: 'project' } : { ...sample(), scope: 'all' };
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

  /**
   * 할 일이 있음 (떼어 돈 엔진이 스스로 끝나도 되는지, engine-detach.md 3.4절): 진행 중이거나 차례를 기다리는 실행(사용 한도 재개 대기 포함),
   * 그리고 밖(hq submit)에서 붙여 곧 맡을 의뢰. 결재 대기만 있는 의뢰는 할 일이 아니다 (사람이 화면을 열어야 진행)
   */
  busy(): boolean {
    if (this.driver.held().length > 0) return true;
    if (runsToAdopt(this.#o.store, Number.POSITIVE_INFINITY).some((r) => !this.driver.seen(r.id))) return true;
    // 세션이 밖(hq decide)에서 결재했지만 다음 차례(3초)가 아직 넣지 않은 의뢰
    return this.#o.store.listRuns({ statuses: GATE_STATUSES, limit: 500 }).some((r) => this.engine.decidedGate(r.id)?.by === 'session');
  }

  /** 쉬는 틈에 멈춘다 (엔진을 다시 켤 때, engine-detach.md 3.8절): 새 단계·새 의뢰를 시작하지 않고 도는 단계가 끝날 때까지 */
  drain(): Promise<void> {
    return this.driver.drain();
  }

  /** 앱을 열 때: 끝나지 않았고 결재를 기다리지 않는 실행을 이어 간다 (결재했지만 반영되기 전에 앱을 닫은 실행 포함) */
  resumeUnfinished(): string[] {
    // 앞 엔진(쉬는 틈에 다시 켜며 넘김, 또는 비정상 종료)이 살아 있다는 표시에 남긴 진행 중인 실행도 이어 간다.
    // 그동안 화면에서 누른 재개(재개 시각을 모르는 사용 한도)는 DB에 남지 않고 그 목록에만 있다
    const prev = desktopAlive(this.#o.store);
    const inherited = new Set(prev && prev.pid !== process.pid ? (prev.holding ?? []) : []);
    if (prev && prev.pid !== process.pid) this.#predecessor = prev.pid;
    const out: string[] = [];
    for (const run of this.#o.store.listRuns({ limit: 500 })) {
      if (isTerminal(run.status) || (gateOf(run.status) && !this.engine.decidedGate(run.id))) continue;
      if (run.status === 'paused_usage_limit' && !run.pausedUntil && !inherited.has(run.id)) continue;
      // 앞 실행을 기다리는 실행은 진행할 것이 없다 (앞 실행이 머지되면 깨운다, #wakeAfter)
      if (waitsAfter(this.#o.store, run)) continue;
      this.driver.ensure(run.id);
      out.push(run.id);
    }
    return out;
  }

  #handoffs: ReturnType<typeof setInterval> | undefined;
  /** 화면에 알린 밖(hq decide)의 결정 번호 */
  #seenOutside = new Set<number>();
  /** 밖(hq app --quit)에서 엔진까지 끄라고 해서 알렸음: 더 맡지 않는다 */
  #quitAsked = false;
  /** 앞 실행을 기다려 맡지 않은 실행 가운데 화면에 알린 것 (차례 잇기: 밖에서 붙인 것을 게시판이 알게) */
  readonly #announced = new Set<string>();
  /** DB가 이 코드보다 새 판으로 올라간 것을 봄: 더 맡지 않는다 (설계 결정 63) */
  #outdated = false;
  /** 끝내는 중: 살아 있다는 표시를 다시 쓰지 않는다 (지운 표시를 화면이 떨어질 때 되살리지 않게) */
  #closing = false;
  /** 이 엔진이 시작할 때 살아 있다는 표시에 있던 앞 엔진의 pid: 그 앞으로 남은 끄라는 요청(hq app --quit)도 받는다 */
  #predecessor: number | null = null;

  /**
   * 앱 밖(hq submit, 다른 에이전트)에서 붙인 의뢰를 몇 초마다 찾아 맡고, 앱이 살아 있다는 표시를 고쳐 쓴다.
   * 결재는 앱에서 받고, 결재를 위임한 의뢰는 붙인 세션이 밖(hq decide)에서 한 결재도 찾아 이어 간다 (설계 결정 56).
   * 앱을 열 때 이어 가기(resumeUnfinished) 뒤에 켠다
   */
  watchHandoffs(everyMs = 3_000): void {
    if (this.#handoffs) return;
    const tick = () => {
      try {
        // DB가 새 판으로 올라감: 옛 판 코드로 더 맡거나 이어 가지 않는다 (진행 중인 실행도 새 단계를 시작하지 않음)
        if (this.#outdated) return;
        const newer = this.#o.store.newerSchema();
        if (newer !== null) {
          this.#outdated = true;
          this.#o.onNewerSchema?.(new NewerSchemaError(newer));
          return;
        }
        this.#markAlive();
        // 밖에서 끄라고 함: 화면(주 프로세스)이 트레이의 끝내기처럼 정상 종료한다.
        // 엔진이 화면의 자식이면 함께 닫힌다 (진행 중인 실행은 다음에 이어 감). 떼어 돌면 화면만 끄고, 엔진까지 끄라고 했을 때만 엔진도
        const quit = this.#quitAsked ? null : this.#takeQuit();
        if (quit) {
          const engine = !this.#o.screens || quit.engine === true;
          if (engine) this.#quitAsked = true;
          this.#o.push({ type: 'quit', ...(engine ? { engine: true } : {}) });
        }
        // 끄는 중이면 맡지 않는다. 쉬는 틈에 다시 켜는 중이면 맡되 시작하지 않고 다음 엔진에 넘긴다 (Driver.ensure).
        // 그래야 그동안 붙인 의뢰와 세션의 결재가 '아무도 진행하지 않음'으로 보이지 않고, 세션의 결재가 화면에도 알려진다
        if (this.#quitAsked) return;
        // 앞 실행이 다른 프로세스(hq cancel, hq run)에서 끝났거나 앱이 꺼진 사이에 끝난 실행을 기다리던 실행 (이벤트가 오지 않음).
        // 밖의 의뢰 맡기보다 먼저: 앱에서 만든 실행을 밖에서 만든 것으로 맡아 기록하지 않게
        this.#wakeAfter();
        for (const run of runsToAdopt(this.#o.store)) {
          // 이번에 열린 동안 맡은 적이 있는 의뢰는 다시 맡지 않는다 (시작에 실패해 접수 상태로 남아도. 다시 열면 이어 가기가 맡음)
          if (this.driver.seen(run.id)) continue;
          this.driver.ensure(run.id);
          this.#o.push({ type: 'log', level: 'info', message: `밖에서 만든 실행을 맡았습니다: ${goalHeadline(run.goal)} (${run.id})` });
        }
        // 밖(hq submit --after)에서 붙여 앞 실행을 기다리는 실행은 맡지 않으므로(진행기 알림이 없음) 화면에 한 번 알려 목록을 다시 읽게 한다
        for (const run of this.#o.store.listWaitingAfter()) {
          if (run.ownerPid !== null || this.#announced.has(run.id) || this.driver.seen(run.id)) continue;
          this.#announced.add(run.id);
          this.#o.push({ type: 'driver', runId: run.id, driving: null });
        }
        // 결재를 위임받은 세션이 밖(hq decide)에서 결재한 의뢰를 이어 간다 (설계 결정 56). 앱에서 한 결재는 runs.decide가 바로 넣는다.
        // 다른 프로세스의 결정이라 이벤트가 없으므로, 처음 본 결정은 화면에 알려 결재 대기·결재 패널을 거두게 한다 (차례를 기다리는 동안에도)
        const fresh: string[] = [];
        for (const run of this.#o.store.listRuns({ statuses: GATE_STATUSES, limit: 500 })) {
          const decided = this.engine.decidedGate(run.id);
          if (decided?.by !== 'session') continue;
          this.driver.ensure(run.id);
          if (this.#seenOutside.has(decided.id)) continue;
          this.#seenOutside.add(decided.id);
          fresh.push(run.id);
        }
        if (fresh.length) {
          this.#publishAttention();
          for (const runId of fresh) this.#o.push({ type: 'decided', runId });
        }
      } catch {
        // 저장소가 잠깐 잠김 등: 다음 차례에 다시
      }
    };
    tick();
    this.#handoffs = setInterval(tick, everyMs);
    this.#handoffs.unref?.();
  }

  /**
   * 밖(hq app --quit)에서 끄라는 요청. 다시 켜는 틈에 앞 엔진 앞으로 남은 요청(앞 엔진이 보기 전에 끝남)도 받되,
   * 화면만 끄는 요청은 화면이 다시 붙은 뒤에 가져간다 (붙기 전에 가져가면 알림이 아무에게도 가지 않고 요청만 사라짐).
   * 1분이 지난 것은 버린다 (나중에 연 화면이 지난 요청에 꺼지지 않게)
   */
  #takeQuit(): DesktopQuitRequest | null {
    const own = takeDesktopQuit(this.#o.store, process.pid);
    if (own || this.#predecessor === null) return own;
    const now = Date.now();
    const stale = (r: DesktopQuitRequest) => now - r.at > 60_000;
    const r = takeDesktopQuit(this.#o.store, this.#predecessor, (q) => stale(q) || q.engine === true || (this.#o.screens?.().length ?? 1) > 0);
    return r && !stale(r) ? r : null;
  }

  /** 진행 중인 의뢰와 붙은 화면도 함께 적는다 (hq wait가 '앱은 열렸는데 아무도 진행하지 않음'을, hq app이 화면이 열렸는지를 가리게) */
  #markAlive(): void {
    markDesktopAlive(this.#o.store, process.pid, Date.now(), this.driver.held(), this.#o.screens?.());
  }

  /**
   * 화면이 붙거나 떨어졌을 때 (떼어 돈 엔진): 살아 있다는 표시를 다음 차례(3초)까지 기다리지 않고 바로 고쳐 쓴다.
   * 막 연 화면을 hq app이 못 보거나 hq app --quit이 '화면이 없다'며 그냥 돌아가지 않게. 밖의 의뢰를 맡기 시작하기 전에는 적지 않는다
   */
  screensChanged(): void {
    if (!this.#handoffs || this.#closing) return;
    try {
      this.#markAlive();
    } catch {
      // 저장소가 잠깐 잠김: 다음 차례에 적힘
    }
  }

  #prs: { timer: ReturnType<typeof setInterval>; abort: AbortController } | undefined;

  /**
   * PR로 끝낸 실행의 PR이 머지됐는지·닫혔는지 몇 분마다 확인한다 (엔진의 followPrs가 실행마다 간격을 정한다).
   * 바뀌면 엔진이 pr.state 이벤트를 내고, 화면은 그 이벤트로 다시 읽는다. 앱을 열 때 켠다
   */
  watchPrs(everyMs = 60_000, firstMs = 10_000): void {
    if (this.#prs) return;
    const abort = new AbortController();
    let busy = false;
    const tick = () => {
      if (busy || abort.signal.aborted) return;
      busy = true;
      this.engine
        .followPrs({ signal: abort.signal })
        .then((checked) => {
          for (const r of checked) this.#o.push({ type: 'pr', runId: r.runId });
        })
        .catch(() => {}) // 저장소가 잠깐 잠김 등: 다음 차례에 다시
        .finally(() => (busy = false));
    };
    const first = setTimeout(tick, firstMs);
    first.unref?.();
    abort.signal.addEventListener('abort', () => clearTimeout(first), { once: true });
    const timer = setInterval(tick, everyMs);
    timer.unref?.();
    this.#prs = { timer, abort };
  }

  /**
   * 끝낸다. handover: 쉬는 틈에 멈춘 뒤 다음 엔진에 넘기며 끝남 (engine-detach.md 3.8절) — 살아 있다는 표시를 지우지 않고 넘길 실행을 적어 둔다.
   * 다음 엔진이 뜰 때까지 hq wait가 '앱이 닫힘'이나 '아무도 진행하지 않음'으로 보지 않게 (다음 엔진이 못 뜨면 45초 뒤 닫힘으로 보임)
   */
  async close(o: { handover?: boolean } = {}): Promise<void> {
    this.#closing = true;
    if (this.#handoffs) clearInterval(this.#handoffs);
    if (this.#prs) {
      clearInterval(this.#prs.timer);
      this.#prs.abort.abort();
    }
    if (o.handover && this.#handoffs) {
      try {
        this.#markAlive();
      } catch {
        // 저장소가 잠깐 잠김: 표시는 45초 뒤 낡음
      }
    }
    // 앱이 꺼졌다고 바로 알 수 있게 (hq submit이 "앱이 열려 있지 않음"을 알림)
    else if (desktopAlive(this.#o.store)?.pid === process.pid) this.#o.store.setSetting(DESKTOP_ALIVE_KEY, null);
    await this.engine.closeTryOuts();
    this.usage.stop();
    await this.driver.stopAll();
  }

  /** 막 만든 실행을 진행기에 넣는다. 앞 실행을 기다리면 넣지 않는다 (앞 실행이 머지되면 깨운다) */
  #start(run: Run): void {
    if (!waitsAfter(this.#o.store, run)) this.driver.ensure(run.id);
    else this.#announced.add(run.id);
  }

  /**
   * 차례 잇기 (설계 결정 62): 앞 실행이 머지됐거나 머지되지 않고 끝나 더 기다리지 않는 접수 실행을 진행기에 넣는다.
   * 진행기가 준비를 시작하거나 사람에게 넘긴다. runId를 주면 그 실행을 기다리던 것만
   */
  #wakeAfter(runId?: string): void {
    if (this.#outdated || this.#closing || this.#quitAsked) return;
    try {
      for (const run of this.#o.store.listWaitingAfter(runId)) {
        if (this.driver.state(run.id) || waitsAfter(this.#o.store, run)) continue;
        this.driver.ensure(run.id);
      }
    } catch {
      // 저장소가 잠깐 잠김: 밖의 의뢰 맡기 차례(3초)에 다시
    }
  }

  /** 동시 진행 제한 (null이면 제한 없음): 앱 설정, 없으면 제한 없음 */
  #concurrency(): number | null {
    if (this.#concurrencyOverride !== undefined) return this.#concurrencyOverride;
    return this.#o.store.getSetting<number | null>(CONCURRENCY_KEY) ?? null;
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
      .listRuns({ statuses: GATE_STATUSES, limit: 500 })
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

  /** 결재·상태가 바뀌면 결재 대기 목록을 다시 알리고, 결재 시작과 완료·실패·납품, PR을 돌려보냄은 알림거리(Notice)로 보낸다 (글은 화면이 짓는다) */
  #onAttentionEvent(runId: string, e: StoredEvent['event']): void {
    if (e.type === 'pr.state') {
      if (e.state === 'closed') this.#o.push({ type: 'notice', notice: { kind: 'returned', runId, title: goalHeadline(this.#o.store.getRun(runId)?.goal ?? runId), url: e.url } });
      return;
    }
    // 재개 시각을 모르는 사용 한도 멈춤: 사람이 재개해야 한다 (설계 결정 64). 시각을 알면 진행기가 저절로 재개하므로 알리지 않는다
    if (e.type === 'limit.paused') {
      if (!e.resetAt) {
        const run = this.#o.store.getRun(runId);
        this.#o.push({ type: 'notice', notice: { kind: 'paused', runId, title: goalHeadline(run?.goal ?? runId), ...(run?.statusReason ? { reason: run.statusReason } : {}) } });
      }
      return;
    }
    if (e.type !== 'gate.waiting' && e.type !== 'gate.decided' && e.type !== 'run.status') return;
    this.#publishAttention();
    const title = () => goalHeadline(this.#o.store.getRun(runId)?.goal ?? runId);
    const reason = 'reason' in e && e.reason ? { reason: e.reason } : {};
    let notice: Notice | null = null;
    // 결재를 세션에 맡긴 의뢰에서 세션이 맡아 정하는 결재는 알리지 않는다: 세션이 정하거나, 사람이 봐야 하면 세션이 대화에서 알린다.
    // 세션이 머지·PR을 고를 수 없는 최종 결재(전부 맡기지 않음, 조건이 맞지 않음)와 세션이 최종 결재로 돌려보내기·취소밖에 못 하는 결재
    // (머지·PR이 막힘, 되돌려 보낼 횟수를 다 씀)는 알린다 (설계 결정 56, 58).
    // 세션이 완료를 고를 수 있는지는 git으로 본다(충돌 등). 이 이벤트는 엔진의 쓰기 트랜잭션 안에서 오기도 하므로(감정 끝),
    // 잠금을 쥔 채 git을 부르지 않게 트랜잭션이 끝난 뒤(마이크로태스크)에 본다
    if (e.type === 'gate.waiting') {
      const gate = e.gate;
      queueMicrotask(() => {
        let handles = false;
        try {
          handles = delegateHandles(gate, this.engine.delegatedActions(runId));
        } catch {
          // 세션이 맡는지 알 수 없으면 알린다 (마이크로태스크에서 던지면 백엔드 프로세스가 죽는다)
        }
        if (!handles) this.#o.push({ type: 'notice', notice: { kind: 'gate', runId, gate, title: title(), ...reason } });
      });
    }
    // 세션이 취소했으면 사람에게 알린다 (사람이 취소한 것은 사람이 안다). 세션의 머지·PR은 완료·납품 알림으로 간다
    else if (e.type === 'gate.decided' && e.by === 'session' && e.action === 'cancel') notice = { kind: 'cancelled', runId, title: title(), ...(e.note ? { reason: e.note } : {}) };
    else if (e.type === 'run.status' && (e.status === 'done' || e.status === 'failed')) {
      // PR로 납품했으면 아직 완료가 아니다 (의뢰인이 머지해야 반영됨)
      const prUrl = e.status === 'done' ? this.#o.store.getRun(runId)?.prUrl : null;
      notice = prUrl ? { kind: 'delivered', runId, title: title(), url: prUrl } : { kind: e.status, runId, title: title(), ...reason };
    }
    if (notice) this.#o.push({ type: 'notice', notice });
  }

  #summary(run: Run): RunSummary {
    const decided = this.engine.decidedGate(run.id);
    const after = this.#afterView(run);
    return { run, gate: decided ? null : (gateOf(run.status) ?? null), driving: this.driver.state(run.id), ...(decided ? { decided } : {}), ...(after ? { after } : {}) };
  }

  /** 앞 실행과 그 차례 (차례 잇기, 설계 결정 62) */
  #afterView(run: Run): AfterView | undefined {
    if (!run.afterRunId) return undefined;
    const pred = this.#o.store.getRun(run.afterRunId);
    const s = afterState(pred);
    return {
      runId: run.afterRunId,
      title: pred ? goalHeadline(pred.goal) : null,
      state: s.kind,
      ...(s.kind === 'waiting' ? { on: s.on } : {}),
      ...(s.kind === 'broken' ? { why: s.why } : {}),
    };
  }

  /** 붙일 때 복사해 둔 참고 자료 (결정 65) */
  #attachments(runId: string): RunDetail['attachments'] {
    const dir = this.engine.paths.run(runId).attachments;
    const entries = listAttachments(dir);
    return entries.length ? { dir, entries } : null;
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
      if (run.kind === 'solo') return this.#o.store.lastSucceededStage(run.id, 'design', 0)?.output ?? null;
      // 승인한 의뢰서 (예전 의뢰는 대상 저장소 기록 폴더의 커밋에서). 승인 전이거나 찾지 못하면 지금 설계
      try {
        const approved = approvedSpecOf(run, project.repoPath);
        if (approved) return approved;
      } catch {
        /* 예전 의뢰의 브랜치를 지움 등 */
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
        // 머지하려고 기본 브랜치를 합쳤으면 그 뒤부터 (합쳐 들어온 남의 변경은 빼고)
        return diffArtifact(project.repoPath, syncedBase(project.repoPath, run.baseCommit, run.lastAppCommit), run.lastAppCommit);
      }
    }
  }
}
