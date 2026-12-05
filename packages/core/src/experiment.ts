// 비교 실험 지표 (설계 13절, ②계획 M6). 파이프라인 실행과 단독 실행을 같은 잣대로 센다.
// 지표: 기준 통과율, 재시도 횟수, 소요 시간(대기 제외), 비용(에이전트별), 사람 개입 횟수.
import { readSpec, type ImportedSpec } from './engine/engine.js';
import { countVerdicts } from './engine/route.js';
import type { RunStatus, StageKind } from './events.js';
import type { VerifyResult } from './schemas.js';
import type { Run, Store } from './store.js';

/** 실행 시간에서 뺄 단계: 기준선(캐시를 쓰는지가 실행마다 다름), 완료(머지·PR은 파이프라인만 함) */
const EXCLUDED_STAGES: readonly StageKind[] = ['baseline', 'complete'];

export interface AgentUsageSummary {
  agent: string;
  roles: string[];
  calls: number;
  durationMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Claude만 알려 준다(구독이라 실제 청구액은 아님). 모르면 null */
  costUsd: number | null;
  models: string[];
  /** 호출마다 기록한 격리 설정 (JSON) */
  isolation: string[];
}

export interface CriteriaScore {
  total: number;
  pass: number;
  fail: number;
  blocked: number;
}

export interface RunMetrics {
  runId: string;
  kind: 'pipeline' | 'solo';
  status: RunStatus;
  statusReason: string | null;
  /** 채점 기준(acceptance.json)의 설계 회차 */
  specRound: number | null;
  /** 마지막 검증의 판정. 검증을 못 했으면 null */
  criteria: CriteriaScore | null;
  passRate: number | null;
  /** 마지막 정해진 검사의 통과 여부. 검사가 없거나 못 돌렸으면 null */
  checksPassed: boolean | null;
  implAttempts: number;
  implRetries: number;
  designReturns: number;
  verifyRounds: number;
  /** 게이트 결정 수 (설계·최종 결재, 길드장 호출 응답. 개발용 자동 결정 포함) */
  decisions: number;
  /** 그중 길드장 호출 응답 수 */
  escalations: number;
  /** 대기(게이트, 사용 한도)를 뺀 실행 시간: 단계 시간의 합 (기준선, 완료 제외) */
  activeMs: number;
  agents: AgentUsageSummary[];
  verifier: { agent: string; models: string[]; isolation: string[] } | null;
}

export interface ExperimentResult {
  projectId: string;
  goal: string;
  soloAgent: string;
  solo: RunMetrics;
  /** 기준을 가져온 파이프라인 실행. 기록이 없으면 null */
  pipeline: RunMetrics | null;
  /** 두 쪽 채점 기준이 같은 설계 회차인지 */
  sameSpec: boolean | null;
  /** 검증 에이전트, 모델, 격리 설정이 같은지 */
  sameVerifier: boolean | null;
  /** 두 쪽에서 모두 쓴 에이전트의 격리 설정이 같은지 */
  sameIsolation: boolean | null;
  notes: string[];
}

const uniq = (xs: Iterable<string>) => [...new Set(xs)].sort();
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function specRound(store: Store, run: Run): number | null {
  if (run.kind === 'solo') {
    const imported = store.lastSucceededStage(run.id, 'design', 0)?.output as ImportedSpec | undefined;
    return imported?.designRound ?? null;
  }
  const project = store.getProject(run.projectId);
  if (!project || !run.lastAppCommit || !run.runDir) return null;
  try {
    return readSpec(project.repoPath, run.lastAppCommit, run.runDir).designRound;
  } catch {
    return null;
  }
}

export function runMetrics(store: Store, run: Run): RunMetrics {
  const stages = store.listStages(run.id);
  const lastVerify = [...stages].reverse().find((s) => s.kind === 'verify' && s.status === 'succeeded' && s.round > 0);
  const results = (lastVerify?.output as { results?: VerifyResult[] } | undefined)?.results;
  const criteria = results ? { total: results.length, ...countVerdicts(results) } : null;
  const lastChecks = [...stages].reverse().find((s) => s.kind === 'checks' && (s.status === 'succeeded' || s.status === 'failed'));
  const checksPassed = run.config.checks.length === 0 || !lastChecks ? null : lastChecks.status === 'succeeded';
  let activeMs = 0;
  for (const s of stages) {
    if (!s.endedAt || EXCLUDED_STAGES.includes(s.kind)) continue;
    activeMs += Math.max(0, Date.parse(s.endedAt) - Date.parse(s.startedAt));
  }

  const byAgent = new Map<string, { roles: Set<string>; calls: number; durationMs: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; cost: number | null; models: Set<string>; isolation: Set<string> }>();
  const verify = { models: new Set<string>(), isolation: new Set<string>(), calls: 0 };
  for (const a of store.listAttempts(run.id)) {
    let u = byAgent.get(a.agent);
    if (!u) byAgent.set(a.agent, (u = { roles: new Set(), calls: 0, durationMs: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, cost: null, models: new Set(), isolation: new Set() }));
    u.roles.add(a.role);
    u.calls++;
    u.durationMs += a.durationMs ?? 0;
    u.inputTokens += a.inputTokens ?? 0;
    u.cachedInputTokens += a.cachedInputTokens ?? 0;
    u.outputTokens += a.outputTokens ?? 0;
    if (a.costUsd !== null) u.cost = (u.cost ?? 0) + a.costUsd;
    if (a.model) u.models.add(a.model);
    const iso = JSON.stringify(a.isolation);
    u.isolation.add(iso);
    if (a.role === 'verify') {
      verify.calls++;
      if (a.model) verify.models.add(a.model);
      verify.isolation.add(iso);
    }
  }
  const agents: AgentUsageSummary[] = [...byAgent].map(([agent, u]) => ({
    agent,
    roles: uniq(u.roles),
    calls: u.calls,
    durationMs: u.durationMs,
    inputTokens: u.inputTokens,
    cachedInputTokens: u.cachedInputTokens,
    outputTokens: u.outputTokens,
    costUsd: u.cost,
    models: uniq(u.models),
    isolation: uniq(u.isolation),
  }));
  return {
    runId: run.id,
    kind: run.kind,
    status: run.status,
    statusReason: run.statusReason,
    specRound: specRound(store, run),
    criteria,
    passRate: criteria && criteria.total ? criteria.pass / criteria.total : null,
    checksPassed,
    implAttempts: run.implAttempt,
    implRetries: run.implRetries,
    designReturns: run.designReturns,
    verifyRounds: run.verifyRound,
    decisions: store.countDecisions(run.id),
    escalations: store.countDecisions(run.id, 'escalation'),
    activeMs,
    agents,
    verifier: verify.calls ? { agent: run.config.roles.verify, models: uniq(verify.models), isolation: uniq(verify.isolation) } : null,
  };
}

/** 단독 실행 하나와 기준을 가져온 파이프라인 실행을 비교한다 */
export function experimentResult(store: Store, soloRunId: string): ExperimentResult {
  const soloRun = store.getRun(soloRunId);
  if (!soloRun) throw new Error(`실행 없음: ${soloRunId}`);
  if (soloRun.kind !== 'solo') throw new Error(`단독 실행이 아닙니다: ${soloRunId}`);
  const pipelineRun = soloRun.specFrom ? store.getRun(soloRun.specFrom) : undefined;
  const solo = runMetrics(store, soloRun);
  const pipeline = pipelineRun ? runMetrics(store, pipelineRun) : null;
  const notes: string[] = [];
  if (!pipeline) notes.push(`기준을 가져온 파이프라인 실행(${soloRun.specFrom ?? '?'}) 기록이 없습니다`);
  if (pipelineRun && !['done', 'cancelled', 'failed'].includes(pipelineRun.status)) notes.push('파이프라인 실행이 아직 끝나지 않았습니다');
  if (!['done', 'cancelled', 'failed'].includes(soloRun.status)) notes.push('단독 실행이 아직 끝나지 않았습니다');

  const sameSpec = pipeline && pipeline.specRound !== null && solo.specRound !== null ? pipeline.specRound === solo.specRound : null;
  if (sameSpec === false) notes.push(`채점 기준의 설계 회차가 다릅니다 (파이프라인 r${pipeline?.specRound}, 단독 r${solo.specRound})`);

  const pv = pipeline?.verifier;
  const sv = solo.verifier;
  const sameVerifier = pv && sv ? pv.agent === sv.agent && sameSet(pv.models, sv.models) && sameSet(pv.isolation, sv.isolation) : null;
  if (sameVerifier === false) notes.push('검증 에이전트, 모델, 격리 설정 중 다른 것이 있습니다');

  let sameIsolation: boolean | null = null;
  if (pipeline) {
    for (const s of solo.agents) {
      const p = pipeline.agents.find((a) => a.agent === s.agent);
      if (!p) continue;
      const same = sameSet(p.isolation, s.isolation) && s.isolation.length === 1;
      sameIsolation = (sameIsolation ?? true) && same;
      if (!same) notes.push(`${s.agent}의 격리 설정이 두 쪽에서 다릅니다`);
    }
  }
  return {
    projectId: soloRun.projectId,
    goal: soloRun.goal,
    soloAgent: soloRun.soloAgent ?? '?',
    solo,
    pipeline,
    sameSpec,
    sameVerifier,
    sameIsolation,
    notes,
  };
}
