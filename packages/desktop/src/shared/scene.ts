// 길드 본부 장면 모델: 실행 하나의 이벤트를 차례로 넣어 "누가 어느 방에서 무엇을 하는지"를 계산한다 (ui-concept 4~8절).
// 순수 함수다. 화면은 이 모델만 보고 그린다. 처음 열 때는 DB의 이벤트를 다시 넣어 장면을 복원한다.
import type { AgentActivity, ArtifactKind, GateKind, HqEvent, PrState, RunStatus, StageKind, StoredEvent } from '@hq/core';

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

/** 장면에서 쓰는 몸짓: 엔진 활동 + 장면 전용(휴식, 축하, 호출 대기) */
export type Pose = AgentActivity | 'resting' | 'celebrating' | 'waiting';

export interface AgentScene {
  id: string;
  room: RoomId;
  pose: Pose;
  detail: string | null;
  /** 말풍선 (마지막 메시지) */
  message: { text: string; ts: number } | null;
  /** 이 실행에서 맡은 직무 */
  duties: string[];
  /** 이 실행에서 한 번이라도 일하거나 자리를 옮겼는지 (본부 화면이 둘째 파티부터는 이때부터 그린다) */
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

export interface SceneState {
  runId: string | null;
  status: RunStatus | null;
  statusReason: string | null;
  /** 직무 → 에이전트 */
  roles: { design: string; implement: string; verify: string };
  agents: Record<string, AgentScene>;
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
  lastEventId: number;
}

export const DEFAULT_AGENTS = ['claude-code', 'codex', 'antigravity'] as const;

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

export function initialScene(o: { runId?: string | null; roles?: SceneState['roles']; agents?: readonly string[] } = {}): SceneState {
  const roles = o.roles ?? { design: 'claude-code', implement: 'codex', verify: 'antigravity' };
  const ids = [...new Set([...(o.agents ?? DEFAULT_AGENTS), roles.design, roles.implement, roles.verify])];
  const agents: Record<string, AgentScene> = {};
  for (const id of ids) agents[id] = { id, room: homeRoom(id, roles), pose: 'idle', detail: null, message: null, duties: duties(id, roles), joined: false };
  return {
    runId: o.runId ?? null,
    status: null,
    statusReason: null,
    roles,
    agents,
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
    lastEventId: 0,
  };
}

function duties(id: string, roles: SceneState['roles']): string[] {
  const out: string[] = [];
  if (roles.design === id) out.push('design');
  if (roles.implement === id) out.push('implement');
  if (roles.verify === id) out.push('verify');
  return out;
}

/** 쉬는 자리: 맡은 직무의 방, 없으면 접수대 */
export function homeRoom(id: string, roles: SceneState['roles']): RoomId {
  if (roles.design === id) return 'strategy';
  if (roles.implement === id) return 'workshop';
  if (roles.verify === id) return 'appraisal';
  return 'reception';
}

/** 산출물을 주고받는 쪽의 방 */
export function partyRoom(s: SceneState, party: string, artifact?: ArtifactKind): RoomId {
  if (PARTY_ROOM[party]) return PARTY_ROOM[party];
  if (party === s.roles.design && artifact === 'spec') return 'strategy';
  return s.agents[party]?.room ?? 'reception';
}

const KEEP_HANDOFFS = 6;

function setAll(s: SceneState, f: (a: AgentScene) => Partial<AgentScene>): void {
  for (const a of Object.values(s.agents)) Object.assign(a, f(a));
}

function rest(s: SceneState): void {
  setAll(s, (a) => ({ room: homeRoom(a.id, s.roles), pose: 'idle', detail: null }));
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
      for (const id of s.gate === 'design' ? [s.roles.design] : s.gate === 'final' ? [s.roles.verify] : []) {
        const a = s.agents[id];
        if (a) Object.assign(a, { room: 'office', pose: 'waiting' });
      }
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
      for (const a of Object.values(s.agents)) if (a.pose === 'waiting' || a.pose === 'celebrating') Object.assign(a, { room: homeRoom(a.id, s.roles), pose: 'idle', detail: null });
      return;
  }
}

export function reduceScene(state: SceneState, stored: StoredEvent): SceneState {
  const s: SceneState = structuredClone(state);
  s.lastEventId = Math.max(s.lastEventId, stored.id);
  const e: HqEvent = stored.event;
  switch (e.type) {
    case 'run.status':
      s.statusReason = e.reason ?? null;
      applyStatus(s, e.status);
      break;
    case 'stage.started': {
      s.stage = { kind: e.stage, round: e.round };
      if (e.stage === 'checks' || e.stage === 'baseline') s.checks = [];
      if (e.stage === 'verify') {
        s.verdict = null;
        s.e2e = [];
      }
      const agent = e.agent ? s.agents[e.agent] : undefined;
      const room = STAGE_ROOM[e.stage];
      if (agent && room) Object.assign(agent, { room, pose: 'thinking', detail: null });
      break;
    }
    case 'stage.ended': {
      for (const a of Object.values(s.agents)) if (a.pose !== 'waiting' && a.pose !== 'celebrating' && a.pose !== 'resting') Object.assign(a, { pose: 'idle', detail: null });
      break;
    }
    case 'agent.activity': {
      const a = s.agents[e.agent];
      if (a) Object.assign(a, { pose: e.activity, detail: e.detail ?? null });
      break;
    }
    case 'agent.message': {
      const a = s.agents[e.agent];
      if (a) a.message = { text: e.text, ts: stored.ts };
      break;
    }
    case 'artifact.handoff': {
      const h: Handoff = { eventId: stored.id, ts: stored.ts, from: e.from, to: e.to, artifact: e.artifact, fromRoom: partyRoom(s, e.from, e.artifact), toRoom: partyRoom(s, e.to, e.artifact) };
      if (e.to === 'checks') h.toRoom = 'testing';
      if (e.to === s.roles.implement) h.toRoom = 'workshop';
      if (e.to === s.roles.verify) h.toRoom = 'appraisal';
      if (e.to === s.roles.design && e.from !== 'guild-master') h.toRoom = 'strategy';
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
    case 'limit.paused': {
      s.limit = { agent: e.agent, resetAt: e.resetAt ?? null };
      const a = s.agents[e.agent];
      if (a) Object.assign(a, { room: 'inn', pose: 'resting', detail: null });
      break;
    }
    // 한도에 걸린 길드원은 여관으로, 넘겨받은 길드원이 그 역할을 의뢰 끝까지 맡는다
    case 'limit.handover': {
      s.roles = { ...s.roles, [e.role]: e.to };
      for (const a of Object.values(s.agents)) a.duties = duties(a.id, s.roles);
      const from = s.agents[e.from];
      if (from) Object.assign(from, { room: 'inn', pose: 'resting', detail: null });
      const to = s.agents[e.to];
      if (to) Object.assign(to, { room: homeRoom(to.id, s.roles), pose: 'idle', detail: null });
      break;
    }
    case 'limit.resumed':
      s.limit = null;
      for (const a of Object.values(s.agents)) if (a.pose === 'resting') Object.assign(a, { room: homeRoom(a.id, s.roles), pose: 'idle' });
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
  for (const a of Object.values(s.agents)) if (!a.joined && (a.pose !== 'idle' || a.room !== homeRoom(a.id, s.roles))) a.joined = true;
  return s;
}

export function buildScene(base: SceneState, events: readonly StoredEvent[]): SceneState {
  return events.reduce(reduceScene, base);
}
