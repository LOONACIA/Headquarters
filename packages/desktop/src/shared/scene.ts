// 길드 본부 장면 모델: 실행 하나의 이벤트를 차례로 넣어 "누가 어느 방에서 무엇을 하는지"를 계산한다 (ui-concept 4~8절).
// 순수 함수다. 화면은 이 모델만 보고 그린다. 처음 열 때는 DB의 이벤트를 다시 넣어 장면을 복원한다.
// 길드원은 직무(전략가·대장장이·감정사)다. 에이전트는 그 직무를 맡아 일하는 손이고, 거래처의 역할 배정이나 사용 한도에 따라 바뀐다.
// 이벤트에는 에이전트 id만 오므로, 지금 단계를 맡은 직무(active)로 어느 길드원의 일인지 정한다 (한 에이전트가 두 직무를 맡을 수 있다).
import type { AgentActivity, ArtifactKind, GateKind, HqEvent, PrState, RunStatus, StageKind, StoredEvent } from '@hq/core';
import { DEFAULT_AGENT_ROLES } from '@hq/core/agents';

export type RoomId = 'reception' | 'strategy' | 'workshop' | 'testing' | 'appraisal' | 'office' | 'vault' | 'inn';

export const ROOM_LABEL: Record<RoomId, string> = {
  reception: '접수대',
  strategy: '전략실',
  workshop: '공방',
  testing: '시험장',
  appraisal: '감정소',
  office: '길드장 집무실',
  vault: '주점',
  inn: '여관',
};

/** 길드원의 직무: 전략가(설계), 대장장이(구현), 감정사(검증) */
export type Duty = 'design' | 'implement' | 'verify';
export const DUTIES: readonly Duty[] = ['design', 'implement', 'verify'];

/** 직무 → 맡은 에이전트 */
export type Roles = Record<Duty, string>;

export const DEFAULT_ROLES: Roles = DEFAULT_AGENT_ROLES;

export function isDuty(x: unknown): x is Duty {
  return x === 'design' || x === 'implement' || x === 'verify';
}

/** 장면에서 쓰는 몸짓: 엔진 활동 + 장면 전용(휴식, 축하, 호출 대기) */
export type Pose = AgentActivity | 'resting' | 'celebrating' | 'waiting';

export interface MemberScene {
  duty: Duty;
  /** 지금 이 직무를 맡은 에이전트 */
  agent: string;
  room: RoomId;
  pose: Pose;
  detail: string | null;
  /** 말풍선 (마지막 메시지) */
  message: { text: string; ts: number } | null;
  /** 이 실행에서 한 번이라도 일하거나 자리를 옮겼는지 (본부 화면이 엘린·도른·미라가 아닌 길드원은 이때부터 그린다) */
  joined: boolean;
}

export interface CheckFlag {
  name: string;
  passed: boolean;
  baseline: boolean;
}

export interface Handoff {
  eventId: number;
  ts: number;
  from: string;
  to: string;
  artifact: ArtifactKind;
  fromRoom: RoomId;
  toRoom: RoomId;
}

/** 에이전트 이벤트를 어느 직무의 일로 볼지 정하는 데 드는 것 (장면, 기록 문장) */
export interface DutyContext {
  roles: Roles;
  /** 지금 단계를 맡은 직무 (설계·구현·검증 단계 동안) */
  active: Duty | null;
}

export interface SceneState extends DutyContext {
  runId: string | null;
  status: RunStatus | null;
  statusReason: string | null;
  members: Record<Duty, MemberScene>;
  stage: { kind: StageKind; round: number } | null;
  /** 시험장 깃발: 마지막 검사 회차 */
  checks: CheckFlag[];
  /** 감정소 도장: 마지막 검증 */
  verdict: { round: number; pass: number; fail: number; blocked: number } | null;
  e2e: { id: string; pass: boolean }[];
  devServer: 'waiting' | 'starting' | 'ready' | 'failed' | 'stopped' | null;
  gate: GateKind | null;
  limit: { agent: string; resetAt: number | null } | null;
  handoffs: Handoff[];
  warnings: string[];
  prUrl: string | null;
  /** 의뢰인이 PR을 머지했는지·닫았는지 (pr.state 이벤트). 막 만든 PR은 null (열림과 같음) */
  prState: PrState | null;
  /** 끝난 시각 (마지막 run.status 이벤트가 끝난 상태일 때). PR을 따라가는 기간(30일)이 지났는지 가른다 */
  finishedAt: string | null;
  lastEventId: number;
}

const STAGE_ROOM: Partial<Record<StageKind, RoomId>> = {
  design: 'strategy',
  implement: 'workshop',
  verify: 'appraisal',
  checks: 'testing',
  baseline: 'testing',
  setup: 'workshop',
  complete: 'vault',
  prepare: 'reception',
};

/** 사람(길드장)과 시험장 같은 비에이전트 참가자의 방 */
const PARTY_ROOM: Record<string, RoomId> = { 'guild-master': 'office', checks: 'testing' };

export function initialScene(o: { runId?: string | null; roles?: Roles } = {}): SceneState {
  const roles = { ...(o.roles ?? DEFAULT_ROLES) };
  const member = (duty: Duty): MemberScene => ({ duty, agent: roles[duty], room: homeRoom(duty), pose: 'idle', detail: null, message: null, joined: false });
  return {
    runId: o.runId ?? null,
    status: null,
    statusReason: null,
    roles,
    active: null,
    members: { design: member('design'), implement: member('implement'), verify: member('verify') },
    stage: null,
    checks: [],
    verdict: null,
    e2e: [],
    devServer: null,
    gate: null,
    limit: null,
    handoffs: [],
    warnings: [],
    prUrl: null,
    prState: null,
    finishedAt: null,
    lastEventId: 0,
  };
}

/** 쉬는 자리: 직무의 일터 */
export function homeRoom(duty: Duty): RoomId {
  return duty === 'design' ? 'strategy' : duty === 'implement' ? 'workshop' : 'appraisal';
}

/**
 * 이 에이전트의 이벤트가 어느 직무의 일인지: 지금 단계의 직무를 그 에이전트가 맡았으면 그 직무,
 * 아니면 그 에이전트가 맡은 첫 직무. 맡은 직무가 없으면 null
 */
export function dutyOf(c: DutyContext, agent: string): Duty | null {
  if (c.active && c.roles[c.active] === agent) return c.active;
  return DUTIES.find((d) => c.roles[d] === agent) ?? null;
}

/** 이벤트 하나를 지난 뒤의 직무 배정. 단계 시작이 그 직무의 에이전트를 알려 준다 (사용 한도로 넘긴 뒤의 기록을 처음부터 다시 읽어도 맞게) */
export function nextDuties(c: DutyContext, e: HqEvent): DutyContext {
  if (e.type === 'stage.started') {
    if (!isDuty(e.role)) return c.active === null ? c : { ...c, active: null };
    return { roles: e.agent ? { ...c.roles, [e.role]: e.agent } : c.roles, active: e.role };
  }
  if (e.type === 'limit.handover') return { ...c, roles: { ...c.roles, [e.role]: e.to } };
  return c;
}

/**
 * 산출물을 주고받는 에이전트가 맡은 직무 (장면의 방과 기록 문장이 함께 쓴다). 이벤트가 직무를 실었으면(fromRole·toRole) 그것을 쓴다.
 * 2026-12-08 전 기록은 짐작한다: 한 에이전트가 두 직무를 맡았으면 산출물로 고른다 (돌려보낸 감정서·시험 결과표는 틀릴 수 있다)
 */
export function handoffDuty(roles: Roles, agent: string, artifact: ArtifactKind, side: 'from' | 'to', said?: Duty): Duty | null {
  if (said) return said;
  const mine = DUTIES.filter((d) => roles[d] === agent);
  if (mine.length < 2) return mine[0] ?? null;
  const prefer: Duty = side === 'from' ? (artifact === 'spec' ? 'design' : artifact === 'build' ? 'implement' : 'verify') : artifact === 'spec' || artifact === 'report' ? 'implement' : 'verify';
  return mine.includes(prefer) ? prefer : mine[0]!;
}

const KEEP_HANDOFFS = 6;

function setAll(s: SceneState, f: (m: MemberScene) => Partial<MemberScene>): void {
  for (const m of Object.values(s.members)) Object.assign(m, f(m));
}

function rest(s: SceneState): void {
  setAll(s, (m) => ({ room: homeRoom(m.duty), pose: 'idle', detail: null }));
}

function applyStatus(s: SceneState, status: RunStatus): void {
  s.status = status;
  s.gate = status === 'awaiting_design_approval' ? 'design' : status === 'awaiting_final_approval' ? 'final' : status === 'escalated' ? 'escalation' : null;
  if (status !== 'paused_usage_limit') s.limit = null;
  switch (status) {
    case 'awaiting_design_approval':
    case 'awaiting_final_approval':
    case 'escalated':
      rest(s);
      // 결재를 올린 길드원은 집무실 앞에서 기다린다
      if (s.gate === 'design') Object.assign(s.members.design, { room: 'office', pose: 'waiting' });
      if (s.gate === 'final') Object.assign(s.members.verify, { room: 'office', pose: 'waiting' });
      return;
    case 'completing':
      setAll(s, () => ({ room: 'vault', pose: 'idle', detail: null }));
      return;
    case 'done':
      // PR로 납품했으면 의뢰인이 머지할 때까지 주점에서 기다린다 (축하는 머지된 뒤)
      setAll(s, () => ({ room: 'vault', pose: s.prUrl && s.prState !== 'merged' ? 'idle' : 'celebrating', detail: null }));
      return;
    case 'cancelled':
    case 'failed':
      rest(s);
      return;
    case 'paused_usage_limit':
      return;
    default:
      // 결재가 끝나 다시 일을 시작하면 집무실 앞에서 기다리던 길드원은 제자리로 돌아간다
      for (const m of Object.values(s.members)) if (m.pose === 'waiting' || m.pose === 'celebrating') Object.assign(m, { room: homeRoom(m.duty), pose: 'idle', detail: null });
      return;
  }
}

/** 이 에이전트의 일을 하는 길드원 (지금 단계 기준) */
function memberFor(s: SceneState, agent: string): MemberScene | undefined {
  const d = dutyOf(s, agent);
  return d ? s.members[d] : undefined;
}

export function reduceScene(state: SceneState, stored: StoredEvent): SceneState {
  const s: SceneState = structuredClone(state);
  s.lastEventId = Math.max(s.lastEventId, stored.id);
  const e: HqEvent = stored.event;
  Object.assign(s, nextDuties(s, e));
  switch (e.type) {
    case 'run.status':
      s.statusReason = e.reason ?? null;
      s.finishedAt = e.status === 'done' || e.status === 'cancelled' || e.status === 'failed' ? new Date(stored.ts).toISOString() : null;
      applyStatus(s, e.status);
      break;
    case 'stage.started': {
      s.stage = { kind: e.stage, round: e.round };
      if (e.stage === 'checks' || e.stage === 'baseline') s.checks = [];
      if (e.stage === 'verify') {
        s.verdict = null;
        s.e2e = [];
      }
      const room = STAGE_ROOM[e.stage];
      if (isDuty(e.role) && room) Object.assign(s.members[e.role], { room, pose: 'thinking', detail: null });
      break;
    }
    case 'stage.ended': {
      for (const m of Object.values(s.members)) if (m.pose !== 'waiting' && m.pose !== 'celebrating' && m.pose !== 'resting') Object.assign(m, { pose: 'idle', detail: null });
      break;
    }
    case 'agent.activity': {
      const m = memberFor(s, e.agent);
      if (m) Object.assign(m, { pose: e.activity, detail: e.detail ?? null });
      break;
    }
    case 'agent.message': {
      const m = memberFor(s, e.agent);
      if (m) m.message = { text: e.text, ts: stored.ts };
      break;
    }
    case 'artifact.handoff': {
      const room = (party: string, side: 'from' | 'to'): RoomId => {
        if (PARTY_ROOM[party]) return PARTY_ROOM[party];
        const d = handoffDuty(s.roles, party, e.artifact, side, side === 'from' ? e.fromRole : e.toRole);
        if (!d) return 'reception';
        // 보내는 쪽은 지금 서 있는 곳(의뢰서는 전략실), 받는 쪽은 그 직무의 일터
        if (side === 'to') return homeRoom(d);
        return e.artifact === 'spec' ? 'strategy' : s.members[d].room;
      };
      const h: Handoff = { eventId: stored.id, ts: stored.ts, from: e.from, to: e.to, artifact: e.artifact, fromRoom: room(e.from, 'from'), toRoom: room(e.to, 'to') };
      s.handoffs = [...s.handoffs, h].slice(-KEEP_HANDOFFS);
      break;
    }
    case 'check.result': {
      const flag = { name: e.name, passed: e.passed, baseline: e.baseline === true };
      s.checks = [...s.checks.filter((c) => c.name !== e.name || c.baseline !== flag.baseline), flag];
      break;
    }
    case 'verify.result':
      s.verdict = { round: e.round, pass: e.pass, fail: e.fail, blocked: e.blocked };
      break;
    case 'e2e.result':
      s.e2e = [...s.e2e.filter((x) => x.id !== e.id), { id: e.id, pass: e.pass }];
      break;
    case 'devserver':
      s.devServer = e.state;
      break;
    // 데스크톱 앱 첫 화면: 시험장의 등을 같이 쓴다 (찍고 나면 앱을 끄므로 꺼진 등)
    case 'app.window':
      s.devServer = e.state === 'captured' ? 'stopped' : e.state;
      break;
    // 넘겨받을 에이전트가 없어 한도가 풀리기를 기다림: 그 일을 하던 길드원이 여관에서 쉰다
    case 'limit.paused': {
      s.limit = { agent: e.agent, resetAt: e.resetAt ?? null };
      const m = memberFor(s, e.agent);
      if (m) Object.assign(m, { room: 'inn', pose: 'resting', detail: null });
      break;
    }
    // 다른 에이전트가 넘겨받음: 길드원은 그대로 일터에 남아 표식(에이전트)만 바꿔 이어 간다
    case 'limit.handover':
      Object.assign(s.members[e.role], { room: homeRoom(e.role), pose: 'idle', detail: null });
      break;
    case 'limit.resumed':
      s.limit = null;
      for (const m of Object.values(s.members)) if (m.pose === 'resting') Object.assign(m, { room: homeRoom(m.duty), pose: 'idle' });
      break;
    case 'pr.created':
      s.prUrl = e.url;
      break;
    case 'pr.state':
      s.prState = e.state;
      // 끝난 뒤에 의뢰인이 답함: 머지하면 축하, 닫으면(돌려보냄) 각자 자리로
      if (s.status === 'done' && e.state === 'merged') setAll(s, () => ({ room: 'vault', pose: 'celebrating', detail: null }));
      else if (s.status === 'done' && e.state === 'closed') rest(s);
      break;
    case 'integrity.violation':
      s.warnings = [...s.warnings, e.detail].slice(-5);
      break;
    default:
      break;
  }
  for (const m of Object.values(s.members)) {
    m.agent = s.roles[m.duty];
    if (!m.joined && (m.pose !== 'idle' || m.room !== homeRoom(m.duty))) m.joined = true;
  }
  return s;
}

/**
 * 의뢰를 시작할 때의 역할 배정. 의뢰 기록의 배정(runs.config.roles)은 사용 한도로 넘기면 넘겨받은 에이전트로 바뀌므로,
 * 기록의 limit.handover를 거꾸로 되짚는다. 이것으로 기록을 처음부터 읽어야 넘기기 전 이벤트(구현 단계 전에 옛 대장장이에게
 * 건넨 의뢰서 등)의 에이전트를 직무로 찾는다 (다시 열어도 실시간으로 본 것과 같게)
 */
export function startRoles(current: Roles, events: readonly StoredEvent[]): Roles {
  const roles = { ...current };
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!.event;
    if (e.type === 'limit.handover') roles[e.role] = e.from;
  }
  return roles;
}

export function buildScene(base: SceneState, events: readonly StoredEvent[]): SceneState {
  return events.reduce(reduceScene, base);
}

/** 일하는 몸짓인지: 쉬거나(여관 포함) 축하하거나 결재를 기다리는 것은 일이 아니다. 말을 계속 보일지 가른다 */
export function isWorking(pose: Pose): boolean {
  return pose !== 'idle' && pose !== 'resting' && pose !== 'celebrating' && pose !== 'waiting';
}

/** 일이 끝난 길드원의 마지막 말을 남겨 두는 시간 (일하는 동안은 계속 보인다) */
export const MESSAGE_KEEP_MS = 60_000;

/** 길드원의 마지막 말을 지금 보일지: 일하는 중이면 늘, 아니면 말한 뒤 MESSAGE_KEEP_MS 동안만 */
export function messageShown(m: Pick<MemberScene, 'pose' | 'message'>, now: number): boolean {
  return !!m.message && (isWorking(m.pose) || now - m.message.ts < MESSAGE_KEEP_MS);
}

/**
 * 맵에 보일 결과 표시: 감정 도장, 검사 깃발, E2E 핀. 그 결과로 판단하는 동안만 보인다.
 * - 깃발은 검사(사전 점검)부터 그 뒤 감정까지, 도장과 핀은 감정 동안. 결과를 보고 결재나 길드장 호출을 기다리는 동안은 그대로다.
 * - 불합격·실패처럼 다시 하게 만든 결과는 고치는 동안(다시 구현, 설계 복귀)도 남긴다: 무엇 때문에 다시 하는지. 고친 것을 검사하면 지운다.
 * - 합격한 결과는 다음 단계로 넘어가거나 완료 처리를 시작하면 지난 결과라 숨긴다. 끝난 의뢰도 숨긴다 (주점에서 축하하는데 감정소에 도장이 남지 않게)
 */
export function shownResults(s: SceneState): Pick<SceneState, 'verdict' | 'checks' | 'e2e'> {
  const live = s.status !== 'done' && s.status !== 'cancelled' && s.status !== 'failed';
  const kind = live ? s.stage?.kind : undefined;
  const verifying = kind === 'verify';
  const reworking = kind === 'implement' || kind === 'design' || kind === 'setup';
  const v = s.verdict;
  const verdictBad = !!v && (v.fail > 0 || v.blocked > 0);
  // 사전 점검의 실패는 원래 있던 것이라 다시 하게 만든 결과가 아니다
  const checksBad = s.checks.some((c) => !c.passed && !c.baseline);
  return {
    verdict: verifying || (verdictBad && reworking) ? v : null,
    checks: verifying || kind === 'checks' || kind === 'baseline' || (checksBad && reworking) ? s.checks : [],
    e2e: verifying || (verdictBad && reworking) ? s.e2e : [],
  };
}
