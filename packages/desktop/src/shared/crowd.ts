// 본부 화면의 길드원 무리: 동시에 진행하는 의뢰마다 파티(전략가·대장장이·감정사 한 명씩)를 꾸려 한 홀에 함께 그린다.
// 길드원은 직무이고, 에이전트는 그 길드원이 일할 때 쓰는 손이라 이름표 옆 표식으로만 보인다.
// 직무마다 명단이 있다(전략가: 엘린·세나·오렌·하루, 그림과 이름은 renderer/skin.ts). 파티는 길드장이 새 의뢰에서 고르고,
// 고르지 않은 직무는 의뢰가 홀에 나올 때 쉬는 길드원 중 앞 사람이 맡는다(assignCrews). 명단의 첫 셋(엘린·도른·미라)은 늘 홀에 있고
// (맡은 의뢰가 있으면 아직 일을 시작하지 않았어도 그 의뢰의 길드원으로), 다른 길드원은 의뢰에서 일을 시작해야 나오고
// 일이 없는 동안은 주점에서 쉰다(일터에는 일하는 길드원만 서게). 일터 하나에는 ROOM_CAP명까지 그리고 나머지는 수만 센다.
// 고른 의뢰(또는 마우스를 올린 의뢰, 거래처 필터) 밖의 길드원은 흐리게 그린다. 순수 함수다.
import { DUTIES, homeRoom, type Duty, type MemberScene, type RoomId, type SceneState } from './scene.js';

/** 직무마다 그림이 있는 길드원 수. 한 직무를 이보다 많은 의뢰가 함께 쓰면 견습생이 맡고, 본부에는 그리지 않고 일터의 "+N"으로만 센다 */
export const ROSTER = 4;
/** 일터 하나에 그리는 길드원 수 (일터마다 자리가 셋) */
export const ROOM_CAP = 3;

/** 직무 명단의 n번째 길드원 키. 0은 직무 그대로 (design: 엘린), 1부터는 "직무#n" (design#1: 세나). ROSTER부터는 견습생 */
export function characterOf(duty: Duty, n: number): string {
  return n > 0 ? `${duty}#${n}` : duty;
}

/** 키에서 직무 */
export function dutyOfLook(character: string): Duty | null {
  const d = character.split('#')[0];
  return (DUTIES as readonly string[]).includes(d ?? '') ? (d as Duty) : null;
}

/** 키에서 명단 순서 (엘린 0, 세나 1 …, 견습생은 ROSTER부터) */
export function rosterIndex(look: string): number {
  const n = Number(look.split('#')[1] ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** 의뢰를 맡은 파티: 직무마다 길드원 키 */
export type Crew = Record<Duty, string>;
/** 정해 둔 것만 (길드장이 고르지 않은 직무는 비어 있음) */
export type CrewPick = Partial<Record<Duty, string>>;

export interface StageRun {
  runId: string;
  projectId: string;
  createdAt: string;
  scene: SceneState;
}

/**
 * 홀에 나온 의뢰마다 파티를 정한다. 이미 정한 길드원(길드장이 고른 것, 앞서 채운 것)은 그대로 두고(의뢰 도중에 바뀌지 않게),
 * 빈 직무는 쉬는 길드원 중 명단 앞 사람부터 채운다(엘린 → 세나 → 오렌 → 하루 → 견습생).
 * reserved: 아직 홀에 나오지 않은(순서를 기다리는) 의뢰가 고른 길드원. 빈 직무를 채울 때 피한다.
 * 같은 길드원을 두 의뢰가 정해 두었으면 먼저 접수한 의뢰가 쓰고, 뒤 의뢰의 그 직무는 쉬는 길드원으로 채운다
 */
export function assignCrews(runs: readonly { runId: string; createdAt: string; crew: CrewPick }[], reserved: ReadonlySet<string>): Map<string, Crew> {
  const sorted = [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.runId.localeCompare(b.runId));
  const used = new Set<string>();
  const kept = new Map<string, CrewPick>();
  for (const r of sorted) {
    const keep: CrewPick = {};
    for (const d of DUTIES) {
      const m = r.crew[d];
      if (!m || dutyOfLook(m) !== d || used.has(m)) continue;
      keep[d] = m;
      used.add(m);
    }
    kept.set(r.runId, keep);
  }
  const out = new Map<string, Crew>();
  for (const r of sorted) {
    const keep = kept.get(r.runId) ?? {};
    const crew = {} as Crew;
    for (const d of DUTIES) {
      let m = keep[d];
      if (!m) {
        let n = 0;
        while (used.has(characterOf(d, n)) || reserved.has(characterOf(d, n))) n++;
        m = characterOf(d, n);
        used.add(m);
      }
      crew[d] = m;
    }
    out.set(r.runId, crew);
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
  /** 하는 의뢰 (일 없는 엘린·도른·미라는 null) */
  runId: string | null;
  projectId: string | null;
  /** 명단 순서 (rosterIndex). 0(엘린·도른·미라)이 아니면 의뢰를 맡을 때 정문으로 들어온다 */
  rank: number;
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

/** crews: 의뢰마다 파티 (assignCrews). 모르는 의뢰는 엘린·도른·미라 */
export function layoutCrowd(runs: readonly StageRun[], crews: ReadonlyMap<string, CrewPick>, focus: Focus): Crowd {
  const all: Omit<Member, 'index' | 'dim' | 'talk'>[] = [];
  const busy = new Set<string>();
  for (const r of runs) {
    const crew = crews.get(r.runId);
    for (const m of Object.values(r.scene.members)) {
      const look = crew?.[m.duty] ?? m.duty;
      const rank = rosterIndex(look);
      if (!m.joined && rank > 0) continue;
      if (busy.has(look)) continue;
      busy.add(look);
      const room = rank > 0 && m.pose === 'idle' ? 'vault' : m.room;
      all.push({ look, duty: m.duty, agent: m.agent, runId: r.runId, projectId: r.projectId, rank, room, pose: m.pose, detail: m.detail, message: m.message });
    }
  }
  // 엘린·도른·미라는 맡은 일이 없어도 자기 일터에서 쉰다
  for (const duty of DUTIES)
    if (!busy.has(duty)) all.push({ look: duty, duty, agent: null, runId: null, projectId: null, rank: 0, room: homeRoom(duty), pose: 'idle', detail: null, message: null });

  const clear = new Set(all.filter((m) => m.runId && focused(m, focus)).map((m) => m.runId));
  const members: Member[] = [];
  const more: Partial<Record<RoomId, number>> = {};
  const hidden: string[] = [];
  const byRoom = new Map<RoomId, typeof all>();
  for (const m of all) byRoom.set(m.room, [...(byRoom.get(m.room) ?? []), m]);
  for (const [room, list] of byRoom) {
    // 그릴 사람: 그림이 있는 길드원, 흐리지 않은 사람, 일하는 사람, 명단 앞 순서
    const order = (m: (typeof all)[number]) => [m.rank < ROSTER ? 0 : 1, focused(m, focus) ? 0 : 1, REST_POSES.has(m.pose) ? 1 : 0, m.rank];
    const ranked = [...list].sort((a, b) => cmp(order(a), order(b)) || DUTIES.indexOf(a.duty) - DUTIES.indexOf(b.duty));
    const shown = ranked.filter((m) => m.rank < ROSTER).slice(0, ROOM_CAP);
    if (list.length > shown.length) more[room] = list.length - shown.length;
    for (const m of list) if (!shown.includes(m)) hidden.push(m.look);
    // 자리는 흐림과 상관없이 정한다 (마우스를 올릴 때마다 자리를 바꾸지 않게): 일하는 사람이 작업 자리
    shown
      .sort((a, b) => cmp([REST_POSES.has(a.pose) ? 1 : 0, a.rank], [REST_POSES.has(b.pose) ? 1 : 0, b.rank]) || DUTIES.indexOf(a.duty) - DUTIES.indexOf(b.duty))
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
