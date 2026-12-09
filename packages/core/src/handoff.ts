// 앱 밖에서 의뢰 넘기기: 다른 에이전트(예: 길드장의 Claude Code 세션)가 `hq submit`으로 의뢰를 붙이면
// 열려 있는 데스크톱 앱이 맡아 진행하고, 결재는 사람이 앱에서 한다. 붙인 쪽은 `hq wait`로 결과를 본다.
// 붙일 때 사람에게 확인받고 결재를 위임했으면(hq submit --delegate) 붙인 쪽이 머지·PR·취소를 뺀 결재를 hq decide로 한다 (설계 결정 56).
// 전부 맡겼으면(--delegate-all) 취소와, 조건이 맞을 때 머지·PR까지 한다 (결정 58).
import { existsSync } from 'node:fs';
import type { GateKind } from './events.js';
import { afterState } from './engine/after.js';
import { delegatedReturnsLeft } from './engine/delegate.js';
import { gateOf, isTerminal } from './engine/machine.js';
import { syncedBase } from './git.js';
import { prOutcome, type PrOutcome } from './pr-outcome.js';
import type { Run, Store } from './store.js';

/** HQ가 띄운 에이전트 프로세스에 붙이는 표시. 값은 역할. 에이전트가 HQ에 의뢰를 또 붙이지 않게 막는 데 쓴다 */
export const GUILD_AGENT_ENV = 'HQ_GUILD_AGENT';

/**
 * 앱(엔진)이 살아 있다는 표시 (설정 키). 엔진(서비스 서버)이 몇 초마다 고쳐 쓴다.
 * 엔진을 화면과 떼어 돌리면(docs/engine-detach.md) 뜻은 "엔진이 돈다"이고, 붙은 화면은 ui에 따로 적는다 (engine-detach.md 3.6절)
 */
export const DESKTOP_ALIVE_KEY = 'desktop.alive';
/**
 * 이보다 오래 고쳐 쓰지 않았으면 앱이 꺼진 것으로 본다. 앱의 git 호출은 동기라 큰 저장소의 worktree 만들기·머지가
 * 그동안 표시를 멈추게 하므로 넉넉히 (정상 종료면 바로 지운다)
 */
export const DESKTOP_ALIVE_STALE_MS = 45_000;
/** 붙인 뒤 이만큼 지나서 맡는다. `hq run`은 의뢰를 만들자마자 스스로 잡으므로 그 사이에 끼어들지 않게 */
export const ADOPT_MIN_AGE_MS = 2_000;
/** 앱이 열려 있는데 아무도 진행하지 않은 채 이만큼 지나면 멈춘 것으로 본다 (맡기까지 보통 5초 안) */
export const STALL_AFTER_MS = 20_000;
/** 다른 프로세스(hq run 등)의 소유권 heartbeat가 이보다 새로우면 그쪽이 진행 중 (엔진의 LEASE_STALE_MS와 같게) */
const OWNER_FRESH_MS = 30_000;

export interface DesktopAlive {
  /** 엔진(서비스 서버)의 pid */
  pid: number;
  /** 마지막으로 고쳐 쓴 시각 (ms) */
  at: number;
  /** 앱이 진행 중이거나 차례를 기다리게 둔 의뢰 (사용 한도 휴식 중 포함) */
  holding?: string[];
  /**
   * 엔진에 붙은 화면(Electron 주 프로세스)의 pid. 엔진을 떼어 돌릴 때만 있다.
   * 없으면 화면이 엔진을 자식으로 띄운 것이라 엔진이 돌면 화면도 열려 있다
   */
  ui?: number[];
}

export function markDesktopAlive(store: Store, pid: number, now = Date.now(), holding: readonly string[] = [], ui?: readonly number[]): void {
  store.setSetting(DESKTOP_ALIVE_KEY, { pid, at: now, holding: [...holding], ...(ui ? { ui: [...ui] } : {}) } satisfies DesktopAlive);
}

/** 앱(엔진)이 돌고 있으면 그 표시, 아니면 null */
export function desktopAlive(store: Store, now = Date.now()): DesktopAlive | null {
  const v = store.getSetting<DesktopAlive>(DESKTOP_ALIVE_KEY);
  if (!v || typeof v.at !== 'number' || now - v.at > DESKTOP_ALIVE_STALE_MS) return null;
  return v;
}

/** 화면(창)이 열려 있음: 엔진이 돌고, 떼어 돌리면 붙은 화면이 하나 이상 */
export function screenOpen(alive: DesktopAlive | null): boolean {
  return alive !== null && (!Array.isArray(alive.ui) || alive.ui.length > 0);
}

/**
 * 앱을 끄라는 요청 (설정 키). `hq app --quit`이 그때 도는 엔진(살아 있다는 표시의 pid)을 적어 두면, 그 엔진이 표시를 고쳐 쓸 때
 * 보고 지운 뒤 붙은 화면에 끄라고 알린다. 화면은 트레이의 끝내기처럼 정상 종료한다.
 * 엔진을 떼어 돌리면 화면만 끄고 엔진은 할 일을 마치면 스스로 끝난다. engine이면 엔진까지 끈다 (설계 결정 59).
 * pid를 적으므로 나중에 연 앱은 지난 요청에 꺼지지 않는다
 */
export const DESKTOP_QUIT_KEY = 'desktop.quit';

export interface DesktopQuitRequest {
  /** 받을 엔진의 pid (DesktopAlive.pid) */
  pid: number;
  /** 요청한 시각 (ms) */
  at: number;
  /** 엔진까지 끈다 (진행 중인 의뢰는 중단, 다음 엔진이 이어 감). 엔진이 화면의 자식이면 늘 함께 꺼진다 */
  engine?: boolean;
}

export function requestDesktopQuit(store: Store, pid: number, now = Date.now(), o: { engine?: boolean } = {}): void {
  store.setSetting(DESKTOP_QUIT_KEY, { pid, at: now, ...(o.engine ? { engine: true } : {}) } satisfies DesktopQuitRequest);
}

/**
 * 이 엔진(pid)을 향한 요청이 있으면 지우고 그 요청. 다른 엔진을 향한 요청은 그대로 둔다.
 * accept가 false면 지우지 않고 둔다 (지금은 전할 화면이 없어 나중에 가져갈 때)
 */
export function takeDesktopQuit(store: Store, pid: number, accept?: (request: DesktopQuitRequest) => boolean): DesktopQuitRequest | null {
  const v = store.getSetting<DesktopQuitRequest>(DESKTOP_QUIT_KEY);
  if (!v || v.pid !== pid || (accept && !accept(v))) return null;
  store.setSetting(DESKTOP_QUIT_KEY, null);
  return v;
}

/**
 * 열린 앱이 맡을 의뢰: 접수만 된 채(queued) 아무 프로세스도 잡지 않았고, 붙인 지 조금 지난 것.
 * 이미 시작한 의뢰나 다른 프로세스(hq run)가 잡은 의뢰는 건드리지 않는다.
 * 앞 실행을 기다리는 의뢰(차례 잇기, 설계 결정 62)는 맡을 것이 아니다: 앞 실행이 머지되거나 머지되지 않고 끝나면 앱이 깨운다
 */
export function runsToAdopt(store: Store, now = Date.now()): Run[] {
  return store
    .listRuns({ statuses: ['queued'], limit: 200 })
    .filter((r) => r.ownerPid === null && now - Date.parse(r.createdAt) >= ADOPT_MIN_AGE_MS && !waitsAfter(store, r));
}

/** 앞 실행을 기다리는 접수 실행인지 (앞 실행이 아직 머지되지도, 머지되지 않고 끝나지도 않음) */
export function waitsAfter(store: Store, run: Run): boolean {
  return run.status === 'queued' && run.afterRunId !== null && afterState(store.getRun(run.afterRunId)).kind === 'waiting';
}

/** 결재 회차: 설계는 설계 회차, 최종은 감정 회차, 호출은 구현 회차 (같은 결재에 결정이 이미 들어왔는지 볼 때) */
export function gateRound(run: Run, gate: GateKind): number {
  return gate === 'design' ? run.designRound : gate === 'final' ? run.verifyRound : run.implAttempt;
}

/** 결재 멈춤의 표시: 마지막 결재 대기 기록으로 만든다. lastWaitId가 없으면(기록 전) 회차로 */
function gateKeyOf(run: Run, gate: GateKind, lastWaitId: number | undefined): string {
  return `gate:${gate}:${lastWaitId ?? `r${gateRound(run, gate)}`}`;
}

/** 지금 기다리는 결재의 표시 (hq wait의 stop.key와 같음). 결재를 기다리지 않으면 null. hq decide가 세션이 읽은 결재인지 볼 때 */
export function gateStopKey(store: Store, run: Run): string | null {
  const gate = gateOf(run.status);
  if (!gate) return null;
  return gateKeyOf(run, gate, store.eventsOfType(run.id, ['gate.waiting']).at(-1)?.id);
}

/**
 * 사람이 봐야 하는 멈춤. key는 같은 멈춤인지 가린다 (hq wait --after로 이미 알린 멈춤을 건너뛸 때)
 * - gate: 결재를 기다림 (아직 결정 전)
 * - paused: 사용 한도로 쉬는데 재개 시각을 몰라 앱에서 재개해야 함
 * - app_closed: 앱이 닫혀 있고 다른 프로세스도 진행하지 않음 (앱을 열어야 이어 감)
 * - stalled: 앱은 열려 있는데 이 의뢰를 아무도 진행하지 않음 (시작 실패 등. 앱의 기록을 봐야 함)
 */
export interface RunStop {
  kind: 'gate' | 'paused' | 'app_closed' | 'stalled';
  key: string;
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
  /** 결재를 기다리던 중 길드장이 결정했고 아직 반영 전 (반영하는 동안 포함) */
  decided: boolean;
  /** 사람이 봐야 하는 멈춤 (없으면 진행 중이거나 끝남) */
  stop: RunStop | null;
  /**
   * 결재 위임 (설계 결정 56): 붙인 세션이 결재할 수 있는지와 아직 되돌려 보낼 수 있는 횟수. 위임하지 않았거나 사람이 거뒀으면 null.
   * 결재 멈춤(stop.kind gate)이어도 위임받았으면 세션이 hq gate로 읽고 hq decide로 정할 수 있다.
   * all: 머지·PR·취소까지 맡김 (결정 58). 아니면 그것들은 사람만
   */
  delegate: { returnsLeft: number; all: boolean } | null;
  finished: boolean;
  /** 앱(엔진)이 돌고 있어 붙인 의뢰를 맡아 진행함 */
  appRunning: boolean;
  /** 결재할 화면(창)이 열려 있음. 엔진을 떼어 돌리면 화면 없이 엔진만 돌 수 있다 (그때 결재하려면 hq app으로 연다) */
  screenOpen: boolean;
  /** 아무 프로세스도 잡지 않은 채 접수만 됨 (앱이 꺼져 있으면 여기서 멈춤). 앞 실행을 기다리는 동안은 아님 */
  waitingForApp: boolean;
  /**
   * 앞 실행 (차례 잇기, 설계 결정 62). state: 아직 기다림(waiting: on이 run이면 앞 실행이 진행 중, pr이면 PR 머지를 기다림),
   * 머지되어 시작할 차례(ready), 머지되지 않고 끝남(broken: 사람에게 넘어감). 앞 실행이 없으면 null
   */
  after: { id: string; state: 'waiting' | 'ready' | 'broken'; on?: 'run' | 'pr' } | null;
  /** 사용 한도로 쉬는 중이면 재개 시각 (ms, 모르면 null) */
  pausedUntil: number | null;
  branch: string | null;
  baseCommit: string | null;
  lastAppCommit: string | null;
  /** 이 의뢰가 바꾼 것을 볼 기준: 머지하려고 기본 브랜치를 합쳤으면 마지막으로 합친 커밋, 아니면 baseCommit (`diffBase..lastAppCommit`) */
  diffBase: string | null;
  worktreePath: string | null;
  prUrl: string | null;
  /** PR로 납품한 완료 실행의 결과 (머지됨, 검수 중, 돌려보냄, 확인 안 함). 그 밖에는 null */
  prOutcome: PrOutcome | null;
  step: number;
  stepCount: number;
  escalation: Run['escalation'];
  /** 마지막 감정 */
  report: { round: number; verdict: string; pass: number; fail: number; blocked: number } | null;
}

/** 앞 실행의 차례를 요약으로 */
function afterView(store: Store, id: string): { state: 'waiting' | 'ready' | 'broken'; on?: 'run' | 'pr' } {
  const s = afterState(store.getRun(id));
  return s.kind === 'waiting' ? { state: 'waiting', on: s.on } : { state: s.kind };
}

function diffBaseOf(store: Store, run: Run): string | null {
  if (!run.baseCommit || !run.lastAppCommit || run.lastAppCommit === run.baseCommit) return run.baseCommit;
  const repo = store.getProject(run.projectId)?.repoPath;
  return repo && existsSync(repo) ? syncedBase(repo, run.baseCommit, run.lastAppCommit) : run.baseCommit;
}

export function runBrief(store: Store, run: Run, now = Date.now()): RunBrief {
  const gate = gateOf(run.status) ?? null;
  const finished = isTerminal(run.status);
  const last = store
    .listStages(run.id)
    .filter((s) => s.kind === 'verify')
    .filter((s) => s.output)
    .at(-1);
  const rep = last?.output;
  const count = (v: string) => (rep?.results ?? []).filter((x) => x.verdict === v).length;

  // 결정했는지: 남은 결정이 있거나, 마지막 결재 대기 뒤에 결정 기록이 있음.
  // 엔진은 결정을 먼저 소비하고(기록을 남기고) git 작업 뒤에 상태를 옮기므로, 그 사이도 결정한 것으로 본다
  const gateEvents = gate ? store.eventsOfType(run.id, ['gate.waiting', 'gate.decided']) : [];
  const lastWait = gateEvents.findLast((e) => e.event.type === 'gate.waiting');
  const lastDecided = gateEvents.findLast((e) => e.event.type === 'gate.decided');
  const decided = gate ? store.pendingDecision(run.id, gate, gateRound(run, gate)) !== undefined || (!!lastWait && !!lastDecided && lastDecided.id > lastWait.id) : false;

  const alive = desktopAlive(store, now);
  const ownerFresh = run.ownerPid !== null && run.heartbeatAt !== null && now - run.heartbeatAt < OWNER_FRESH_MS;
  // 앞 실행을 기다리던 실행은 기다리는 동안 updated_at이 그대로다: 앞 실행이 끝나거나 그 PR의 머지·닫힘을 본 때부터 센다
  // (그러지 않으면 앞 실행이 끝나자마자, 앱이 깨우기 전에 멈춘 것으로 보인다)
  const pred = run.afterRunId && run.status === 'queued' ? store.getRun(run.afterRunId) : undefined;
  const settledAt = pred ? Math.max(Date.parse(pred.updatedAt), pred.finishedAt ? Date.parse(pred.finishedAt) : 0, pred.prCheckedAt ? Date.parse(pred.prCheckedAt) : 0) : 0;
  const quietFor = now - Math.max(Date.parse(run.updatedAt), run.heartbeatAt ?? 0, settledAt);
  const after = run.afterRunId ? { id: run.afterRunId, ...afterView(store, run.afterRunId) } : null;
  // 앞 실행을 기다리는 접수 상태는 멈춘 것이 아니다 (앞 실행이 머지되면 앱이 시작한다)
  const waitingAfter = run.status === 'queued' && after?.state === 'waiting';
  let stop: RunStop | null = null;
  if (finished) stop = null;
  else if (gate && !decided) stop = { kind: 'gate', key: gateKeyOf(run, gate, lastWait?.id) };
  else if (run.status === 'paused_usage_limit' && !run.pausedUntil) stop = { kind: 'paused', key: `paused:${run.updatedAt}` };
  else if (!alive && !ownerFresh) stop = { kind: 'app_closed', key: 'app_closed' };
  else if (alive && !ownerFresh && !waitingAfter && !(alive.holding ?? []).includes(run.id) && quietFor >= STALL_AFTER_MS) stop = { kind: 'stalled', key: `stalled:${run.status}:${run.updatedAt}` };

  return {
    id: run.id,
    projectId: run.projectId,
    goal: run.goal,
    status: run.status,
    reason: run.statusReason,
    gate,
    decided,
    stop,
    delegate: run.delegated && !finished ? { returnsLeft: delegatedReturnsLeft(store.delegatedDecisions(run.id)), all: run.delegatedAll } : null,
    finished,
    appRunning: alive !== null,
    screenOpen: screenOpen(alive),
    waitingForApp: run.status === 'queued' && run.ownerPid === null && !waitingAfter,
    after,
    pausedUntil: run.status === 'paused_usage_limit' ? run.pausedUntil : null,
    branch: run.branch,
    baseCommit: run.baseCommit,
    lastAppCommit: run.lastAppCommit,
    diffBase: diffBaseOf(store, run),
    worktreePath: finished ? null : run.worktreePath,
    prUrl: run.prUrl,
    prOutcome: prOutcome(run, now),
    step: run.step,
    stepCount: run.stepCount,
    escalation: run.escalation,
    report: rep && last ? { round: rep.round ?? last.round, verdict: rep.verdict ?? '?', pass: count('pass'), fail: count('fail'), blocked: count('blocked') } : null,
  };
}
