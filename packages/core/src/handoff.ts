// 앱 밖에서 의뢰 넘기기: 다른 에이전트(예: 길드장의 Claude Code 세션)가 `hq submit`으로 의뢰를 붙이면
// 열려 있는 데스크톱 앱이 맡아 진행하고, 결재는 길드장이 앱에서 한다. 붙인 쪽은 `hq wait`로 결과를 본다.
import type { GateKind } from './events.js';
import { gateOf, isTerminal } from './engine/machine.js';
import type { Run, Store } from './store.js';

/** 길드원(HQ가 띄운 에이전트) 프로세스에 붙이는 표시. 값은 역할. 길드원이 HQ에 의뢰를 또 붙이지 않게 막는 데 쓴다 */
export const GUILD_AGENT_ENV = 'HQ_GUILD_AGENT';

/** 데스크톱 앱이 살아 있다는 표시 (설정 키). 앱이 몇 초마다 고쳐 쓴다 */
export const DESKTOP_ALIVE_KEY = 'desktop.alive';
/** 이보다 오래 고쳐 쓰지 않았으면 앱이 꺼진 것으로 본다 */
export const DESKTOP_ALIVE_STALE_MS = 15_000;
/** 붙인 뒤 이만큼 지나서 맡는다. `hq run`은 의뢰를 만들자마자 스스로 잡으므로 그 사이에 끼어들지 않게 */
export const ADOPT_MIN_AGE_MS = 2_000;

export interface DesktopAlive {
  pid: number;
  /** 마지막으로 고쳐 쓴 시각 (ms) */
  at: number;
}

export function markDesktopAlive(store: Store, pid: number, now = Date.now()): void {
  store.setSetting(DESKTOP_ALIVE_KEY, { pid, at: now } satisfies DesktopAlive);
}

/** 앱이 열려 있으면 그 표시, 아니면 null */
export function desktopAlive(store: Store, now = Date.now()): DesktopAlive | null {
  const v = store.getSetting<DesktopAlive>(DESKTOP_ALIVE_KEY);
  if (!v || typeof v.at !== 'number' || now - v.at > DESKTOP_ALIVE_STALE_MS) return null;
  return v;
}

/**
 * 열린 앱이 맡을 의뢰: 접수만 된 채(queued) 아무 프로세스도 잡지 않았고, 붙인 지 조금 지난 것.
 * 이미 시작한 의뢰나 다른 프로세스(hq run)가 잡은 의뢰는 건드리지 않는다
 */
export function runsToAdopt(store: Store, now = Date.now()): Run[] {
  return store.listRuns({ statuses: ['queued'], limit: 200 }).filter((r) => r.ownerPid === null && now - Date.parse(r.createdAt) >= ADOPT_MIN_AGE_MS);
}

/** 결재 회차: 설계는 설계 회차, 최종은 감정 회차, 호출은 구현 회차 (같은 결재에 결정이 이미 들어왔는지 볼 때) */
export function gateRound(run: Run, gate: GateKind): number {
  return gate === 'design' ? run.designRound : gate === 'final' ? run.verifyRound : run.implAttempt;
}

/** 붙인 쪽(에이전트)에게 줄 요약 */
export interface RunBrief {
  id: string;
  projectId: string;
  goal: string;
  status: Run['status'];
  reason: string | null;
  /** 결재를 기다리는 중이면 그 결재 */
  gate: GateKind | null;
  /** 결재를 기다리던 중 길드장이 결정했고 아직 반영 전 */
  decided: boolean;
  /** 이 결재 대기를 가리키는 표시 (결재·회차·지금까지 결정 수). 같은 결재를 다시 기다리는지 알 때 (hq wait --until next) */
  gateKey: string | null;
  finished: boolean;
  /** 아무 프로세스도 잡지 않은 채 접수만 됨 (앱이 꺼져 있으면 여기서 멈춤) */
  waitingForApp: boolean;
  branch: string | null;
  baseCommit: string | null;
  lastAppCommit: string | null;
  worktreePath: string | null;
  prUrl: string | null;
  step: number;
  stepCount: number;
  escalation: Run['escalation'];
  /** 마지막 감정 */
  report: { round: number; verdict: string; pass: number; fail: number; blocked: number } | null;
}

export function runBrief(store: Store, run: Run): RunBrief {
  const gate = gateOf(run.status) ?? null;
  const last = store
    .listStages(run.id)
    .filter((s) => s.kind === 'verify' && s.output && typeof s.output === 'object')
    .at(-1);
  const rep = last?.output as { round?: number; verdict?: string; results?: { verdict?: string }[] } | undefined;
  const count = (v: string) => (rep?.results ?? []).filter((x) => x.verdict === v).length;
  const decisions = gate ? (['design', 'final', 'escalation'] as const).reduce((n, g) => n + store.decisionsOf(run.id, g).length, 0) : 0;
  return {
    id: run.id,
    projectId: run.projectId,
    goal: run.goal,
    status: run.status,
    reason: run.statusReason,
    gate,
    decided: gate ? store.pendingDecision(run.id, gate, gateRound(run, gate)) !== undefined : false,
    gateKey: gate ? `${gate}:${gateRound(run, gate)}:${decisions}` : null,
    finished: isTerminal(run.status),
    waitingForApp: run.status === 'queued' && run.ownerPid === null,
    branch: run.branch,
    baseCommit: run.baseCommit,
    lastAppCommit: run.lastAppCommit,
    worktreePath: isTerminal(run.status) ? null : run.worktreePath,
    prUrl: run.prUrl,
    step: run.step,
    stepCount: run.stepCount,
    escalation: run.escalation,
    report: rep && last ? { round: rep.round ?? last.round, verdict: rep.verdict ?? '?', pass: count('pass'), fail: count('fail'), blocked: count('blocked') } : null,
  };
}
