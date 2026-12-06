// 의뢰 한 건의 지표 (설계 11절 기록, 장부). 원래 비교 실험(걷어냄, 설계 결정 49)에서 쓰던 잣대다.
// 지표: 기준 통과율, 재시도 횟수, 소요 시간(대기 제외), 비용(에이전트별), 사람 개입 횟수.
import { readSpec } from './engine/engine.js';
import { countVerdicts } from './engine/route.js';
import type { RunStatus, StageKind } from './events.js';
import type { VerifyResult } from './schemas.js';
import type { Run, Store } from './store.js';

/** 실행 시간에서 뺄 단계: 기준선(캐시를 쓰는지가 실행마다 다름), 완료(머지·PR) */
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

const uniq = (xs: Iterable<string>) => [...new Set(xs)].sort();

function specRound(store: Store, run: Run): number | null {
  if (run.kind !== 'pipeline') return null;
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
