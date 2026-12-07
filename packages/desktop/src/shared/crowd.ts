// 본부 화면의 길드원 무리: 동시에 진행하는 의뢰마다 파티(전략가·대장장이·감정사)를 꾸려 한 홀에 함께 그린다.
// 길드원은 직무이고, 에이전트는 그 길드원이 일할 때 쓰는 손이라 이름표 옆 표식으로만 보인다.
// 파티 0은 엘린·도른·미라이고, 1부터는 새 길드원이다(그림과 이름은 renderer/skin.ts). 파티 0의 셋은 늘 홀에 있고
// (파티 0이 맡은 의뢰가 있으면 아직 일을 시작하지 않은 길드원도 그 의뢰의 길드원으로),
// 둘째 파티부터는 의뢰에서 일을 시작한 길드원만 나오고, 일이 없는 동안은 주점에서 쉰다(일터에는 일하는 길드원만 서게).
// 일터 하나에는 ROOM_CAP명까지 그리고 나머지는 수만 센다.
// 고른 의뢰(또는 마우스를 올린 의뢰, 거래처 필터) 밖의 길드원은 흐리게 그린다. 순수 함수다.
import { DUTIES, homeRoom, type Duty, type MemberScene, type RoomId, type SceneState } from './scene.js';

/** 그림이 있는 파티 수. 이보다 많은 의뢰가 동시에 돌면 그 파티의 길드원은 그리지 않고 일터의 "+N"으로만 센다 */
export const PARTIES = 4;
/** 일터 하나에 그리는 길드원 수 (일터마다 자리가 셋) */
export const ROOM_CAP = 3;

/** 파티의 길드원 그림·이름 키. 파티 0은 직무 그대로 (design: 엘린), 1부터는 "직무#파티" (design#1: 세나) */
export function characterOf(duty: Duty, party: number): string {
  return party > 0 ? `${duty}#${party}` : duty;
}

/** 키에서 직무 */
export function dutyOfLook(character: string): Duty | null {
  const d = character.split('#')[0];
  return (DUTIES as readonly string[]).includes(d ?? '') ? (d as Duty) : null;
}

export interface StageRun {
  runId: string;
  projectId: string;
  createdAt: string;
  scene: SceneState;
}

/**
 * 파티 배정: 앞서 맡은 파티는 그대로 두고(길드원이 의뢰 도중에 바뀌지 않게), 새 의뢰는 비어 있는 가장 작은 번호를 접수 순서대로 받는다.
 * 의뢰가 끝나 홀을 떠나면 그 파티는 다음 의뢰가 쓴다
 */
export function assignParties(prev: ReadonlyMap<string, number>, runs: readonly Pick<StageRun, 'runId' | 'createdAt'>[]): Map<string, number> {
  const sorted = [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.runId.localeCompare(b.runId));
  const out = new Map<string, number>();
  const used = new Set<number>();
  for (const r of sorted) {
    const p = prev.get(r.runId);
    if (p === undefined || used.has(p)) continue;
    out.set(r.runId, p);
    used.add(p);
  }
  for (const r of sorted) {
    if (out.has(r.runId)) continue;
    let p = 0;
    while (used.has(p)) p++;
    out.set(r.runId, p);
    used.add(p);
  }
  return out;
}

/** 흐리게 하지 않을 길드원: 이 의뢰를 하는 길드원, 또는 이 거래처의 의뢰를 하는 길드원. null이면 모두 또렷하게 */
export type Focus = { runId: string } | { projectId: string } | null;

export interface Member extends Omit<MemberScene, 'joined' | 'agent'> {
  /** 그림·이름 키 (characterOf) */
  look: string;
  /** 일하는 에이전트 (맡은 의뢰가 없으면 null) */
  agent: string | null;
  /** 하는 의뢰 (일 없는 파티 0 길드원은 null) */
  runId: string | null;
  projectId: string | null;
  party: number;
  /** 일터 안의 자리 번호 */
  index: number;
  dim: boolean;
  /** 말풍선을 보일지: 또렷하게 그린 의뢰가 하나일 때 그 의뢰의 길드원만 (여러 의뢰의 말풍선은 서로 겹친다) */
  talk: boolean;
}

export interface Crowd {
  members: Member[];
  /** 일터마다 그리지 못한 길드원 수 */
  more: Partial<Record<RoomId, number>>;
  /** 홀에 있지만 자리가 차서 그리지 않은 길드원 (그림 키). 다시 그릴 때 정문으로 드나들지 않고 그 자리에 바로 나타난다 */
  hidden: string[];
}

const REST_POSES = new Set<MemberScene['pose']>(['idle', 'resting', 'celebrating']);

function focused(m: Pick<Member, 'runId' | 'projectId'>, focus: Focus): boolean {
  if (!focus) return true;
  return 'runId' in focus ? m.runId === focus.runId : m.projectId === focus.projectId;
}

export function layoutCrowd(runs: readonly StageRun[], parties: ReadonlyMap<string, number>, focus: Focus): Crowd {
  const all: Omit<Member, 'index' | 'dim' | 'talk'>[] = [];
  const busy = new Set<string>();
  for (const r of runs) {
    const party = parties.get(r.runId) ?? 0;
    for (const m of Object.values(r.scene.members)) {
      if (!m.joined && party > 0) continue;
      const look = characterOf(m.duty, party);
      if (busy.has(look)) continue;
      busy.add(look);
      const room = party > 0 && m.pose === 'idle' ? 'vault' : m.room;
      all.push({ look, duty: m.duty, agent: m.agent, runId: r.runId, projectId: r.projectId, party, room, pose: m.pose, detail: m.detail, message: m.message });
    }
  }
  // 파티 0의 셋은 맡은 일이 없어도 자기 일터에서 쉰다
  for (const duty of DUTIES)
    if (!busy.has(duty)) all.push({ look: duty, duty, agent: null, runId: null, projectId: null, party: 0, room: homeRoom(duty), pose: 'idle', detail: null, message: null });

  const clear = new Set(all.filter((m) => m.runId && focused(m, focus)).map((m) => m.runId));
  const members: Member[] = [];
  const more: Partial<Record<RoomId, number>> = {};
  const hidden: string[] = [];
  const byRoom = new Map<RoomId, typeof all>();
  for (const m of all) byRoom.set(m.room, [...(byRoom.get(m.room) ?? []), m]);
  for (const [room, list] of byRoom) {
    // 그릴 사람: 그림이 있는 파티, 흐리지 않은 사람, 일하는 사람, 앞 파티 순서
    const rank = (m: (typeof all)[number]) => [m.party < PARTIES ? 0 : 1, focused(m, focus) ? 0 : 1, REST_POSES.has(m.pose) ? 1 : 0, m.party];
    const ranked = [...list].sort((a, b) => cmp(rank(a), rank(b)) || DUTIES.indexOf(a.duty) - DUTIES.indexOf(b.duty));
    const shown = ranked.filter((m) => m.party < PARTIES).slice(0, ROOM_CAP);
    if (list.length > shown.length) more[room] = list.length - shown.length;
    for (const m of list) if (!shown.includes(m)) hidden.push(m.look);
    // 자리는 흐림과 상관없이 정한다 (마우스를 올릴 때마다 자리를 바꾸지 않게): 일하는 사람이 작업 자리
    shown
      .sort((a, b) => cmp([REST_POSES.has(a.pose) ? 1 : 0, a.party], [REST_POSES.has(b.pose) ? 1 : 0, b.party]) || DUTIES.indexOf(a.duty) - DUTIES.indexOf(b.duty))
      .forEach((m, index) => {
        const dim = !focused(m, focus);
        members.push({ ...m, index, dim, talk: !dim && clear.size === 1 && m.runId !== null });
      });
  }
  return { members, more, hidden };
}

function cmp(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}
