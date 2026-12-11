// 화면 문구 (길드 본부 용어, ui-concept 2절). 화면 번들에 엔진 코드가 들어가지 않게 여기 따로 둔다.
import type { ArtifactKind, EscalationAction, GateKind, HqEvent, PrState, RunStatus, StageKind, StoredEvent, TryOutReason, TryOutState, VerifyReport } from '@hq/core';
import { PR_FOLLOW_DAYS, prOutcome, type PrOutcome } from '@hq/core/pr';

export const STATUS_TEXT: Record<RunStatus, string> = {
  queued: '의뢰 접수',
  designing: '전략 회의 중',
  awaiting_design_approval: '설계 결재 대기',
  implementing: '공방 작업 중',
  checking: '시험장 점검 중',
  verifying: '감정 중',
  awaiting_final_approval: '최종 결재 대기',
  completing: '보상 수령 중',
  done: '의뢰 완료',
  escalated: '길드장 호출',
  paused_usage_limit: '여관에서 휴식',
  cancelled: '의뢰 철회',
  failed: '의뢰 실패',
};

export type StatusTone = 'active' | 'gate' | 'done' | 'stopped' | 'rest' | 'review';

export function statusTone(s: RunStatus): StatusTone {
  if (s === 'awaiting_design_approval' || s === 'awaiting_final_approval' || s === 'escalated') return 'gate';
  if (s === 'done') return 'done';
  if (s === 'cancelled' || s === 'failed') return 'stopped';
  if (s === 'paused_usage_limit') return 'rest';
  return 'active';
}

/** PR로 납품한 의뢰의 결과 (의뢰 완료 대신 보인다). 머지돼야 의뢰 완료 */
export const PR_OUTCOME_TEXT: Record<PrOutcome, string> = { accepted: '의뢰 완료', reviewing: '납품 · 검수 중', returned: '돌려보냄', unwatched: '납품함' };
const PR_OUTCOME_TONE: Record<PrOutcome, StatusTone> = { accepted: 'done', reviewing: 'review', returned: 'stopped', unwatched: 'review' };
const PR_OUTCOME_HINT: Record<PrOutcome, string> = {
  accepted: '의뢰인이 납품 요청서(PR)를 머지했습니다',
  reviewing: '납품 요청서(PR)를 냈습니다. 의뢰인이 머지하면 의뢰 완료입니다',
  returned: '의뢰인이 납품 요청서(PR)를 머지하지 않고 닫았습니다. 작업이 반영되지 않았습니다',
  unwatched: `납품 요청서(PR)가 ${PR_FOLLOW_DAYS}일 넘게 열려 있어 저절로 확인하지 않습니다. 상세에서 다시 확인할 수 있습니다`,
};

/** 게시판·상세·장면·장부에 보이는 결과: 실행 상태에 PR 결과를 더한 것 (PR로 납품한 완료 실행은 PR 결과로) */
export function runLook(r: { status: RunStatus; prUrl: string | null; prState: PrState | null; finishedAt: string | null }, now = Date.now()): RunLook {
  return lookOf(r.status, prOutcome(r, now));
}

export interface RunLook {
  text: string;
  tone: StatusTone;
  outcome: PrOutcome | null;
  hint?: string;
}

/** 실행 상태와 PR 결과(이미 가른 것, 장부 줄)로 */
export function lookOf(status: RunStatus, outcome: PrOutcome | null): RunLook {
  if (!outcome) return { text: STATUS_TEXT[status], tone: statusTone(status), outcome };
  return { text: PR_OUTCOME_TEXT[outcome], tone: PR_OUTCOME_TONE[outcome], outcome, hint: PR_OUTCOME_HINT[outcome] };
}

/** 단계·호출 기록의 상태와 결과 (모르는 값은 그대로 보인다) */
export const RESULT_TEXT: Record<string, string> = {
  running: '진행 중',
  succeeded: '성공',
  failed: '실패',
  interrupted: '중단',
  ok: '정상',
  pass: '합격',
  fail: '불합격',
  blocked: '판정 불가',
  error: '오류',
  spawn_error: '실행 못 함',
  limit: '사용 한도',
  timeout: '시간 초과',
  cancelled: '취소',
  cached: '이전 결과 재사용',
  conflict: '충돌',
  synced: '기본 브랜치 합침',
  'sync-conflict': '기본 브랜치와 충돌',
  merged: '머지',
  pr: 'PR',
  imported: '가져옴',
};
export const resultText = (v: string | null | undefined): string => (v ? (RESULT_TEXT[v] ?? v) : '');

export const GATE_TEXT: Record<GateKind, string> = { design: '설계 결재', final: '최종 결재', escalation: '길드장 호출' };

/**
 * 앱 데이터의 의뢰 폴더 절대 경로 (…\runs\20261206-bb4e\). 의뢰 id는 날짜-16진 4자리.
 * 드라이브 글자 앞이 글자면 아니다(file:/// 안의 "e:/"). 앞 경로와 이어 붙은 글(cart.ts:12,C:\…)을 삼키지 않게 : , ; 에서 끊는다
 */
const RUN_DIR_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/][^\s"'<>|:,;]*?[\\/]runs[\\/]\d{8}-[0-9a-f]{4}[\\/]/g;

/**
 * 감정서 증거 등에서 의뢰 폴더의 절대 경로를 "…\" 로 줄인다 (그 아래 e2e\round-4\AC-5.png 같은 부분만 남김).
 * 바뀌지 않으면 null
 */
export function shortRunPaths(text: string): string | null {
  const out = text.replace(RUN_DIR_PATH, (m) => `…${m.at(-1)}`);
  return out === text ? null : out;
}

/**
 * 나눈 의뢰의 단계 표에서 줄마다 몇째 단계의 일인지 (1부터, 구현·시험·감정만. 나머지는 null).
 * 회차 번호로는 알 수 없다: 구현·시험 회차는 구현 횟수, 감정 회차는 감정 횟수를 세어 서로 어긋난다
 * (시험 실패로 다시 구현하면 구현만, 감정 불가로 다시 감정하면 감정만 오른다).
 * 그래서 시간 순서로 본다: 감정 줄은 감정서에 적힌 단계(output.step), 구현·시험 줄은 그 뒤 첫 감정의 단계를 따른다.
 * 그 사이에 설계가 끼면(설계 복귀) 알 수 없어 null. 뒤에 감정이 없는 마지막 줄들(진행 중)은 지금 단계(current)
 */
export function stepsOfStages(stages: readonly { kind: string; output?: unknown }[], current: number): (number | null)[] {
  const out: (number | null)[] = stages.map(() => null);
  let pending: number | null = current;
  for (let i = stages.length - 1; i >= 0; i--) {
    const s = stages[i]!;
    if (s.kind === 'design') pending = null;
    else if (s.kind === 'verify') {
      // 입력은 테스트도 넘기기 쉽게 느슨하다. 읽는 칸은 감정서 타입에 묶는다 (이름이 바뀌면 컴파일 오류)
      const step: unknown = (s.output as Partial<Pick<VerifyReport, 'step'>> | null | undefined)?.step;
      // 감정서가 없는 줄(오류로 끝남)은 같은 단계의 뒤 감정을 따른다
      if (typeof step === 'number') pending = step;
      out[i] = pending;
    } else if (s.kind === 'implement' || s.kind === 'checks') out[i] = pending;
  }
  return out;
}

/**
 * 작업 한 번이 의뢰에서 놓인 자리: 몇째 단계의 일인지(나누지 않았거나 모르면 null)와, 그 단계에서 몇 번째로 한 것인지(nth, 1부터).
 * 엔진의 회차 번호(stage.round)는 의뢰 전체로 이어 센다 (구현·시험은 구현 횟수, 감정은 감정 횟수). 화면의 '회차'는 같은 일을 다시 한 번호라
 * 구현·감정은 단계마다 1부터 다시 센다. 설계는 단계와 상관없이 엔진의 설계 회차 그대로다
 */
export interface RoundPlace {
  step: number | null;
  nth: number;
}

/** 엔진 회차 → 자리. 회차가 없는 작업(준비, 설치, 사전 점검, 완료 처리)과 0회차는 null */
export type RoundOf = (kind: StageKind, round: number) => RoundPlace | null;

const roundGroup = (kind: StageKind): 'design' | 'implement' | 'verify' | null =>
  kind === 'design' ? 'design' : kind === 'implement' || kind === 'checks' ? 'implement' : kind === 'verify' ? 'verify' : null;

/**
 * 작업 기록(시간 순서)으로 엔진 회차를 단계 안의 번호로 바꾸는 함수. current: 지금 단계.
 * 줄의 단계는 stepsOfStages로 정한다. 모르는 줄(설계 복귀 앞에서 감정 없이 끝난 구현·시험)은 복귀 뒤 이어 한 단계를 따른다:
 * 설계 복귀는 합격하지 못한 단계에서 일어나고 그 단계부터 다시 하기 때문이다 (앞 줄의 단계를 따르면 이미 합격한 단계로 셀 수 있음).
 * 기록에 아직 없는 회차(상세를 다시 읽기 전에 온 이벤트)는 지금 단계에서 그 뒤로 이어 센다
 */
export function roundsOf(stages: readonly { kind: StageKind; round: number; output?: unknown }[], current: number): RoundOf {
  const known = stepsOfStages(stages, current);
  const steps: number[] = [];
  let next = current;
  for (let i = stages.length - 1; i >= 0; i--) steps[i] = next = known[i] ?? next;
  const places = new Map<string, RoundPlace>();
  const counts = new Map<string, number>();
  const last = new Map<'implement' | 'verify', { round: number; place: RoundPlace }>();
  stages.forEach((s, i) => {
    const g = roundGroup(s.kind);
    const step = steps[i] ?? current;
    if (!g || g === 'design' || s.round <= 0 || places.has(`${g}:${s.round}`)) return;
    const n = (counts.get(`${g}:${step}`) ?? 0) + 1;
    counts.set(`${g}:${step}`, n);
    const place = { step, nth: n };
    places.set(`${g}:${s.round}`, place);
    if (s.round > (last.get(g)?.round ?? 0)) last.set(g, { round: s.round, place });
  });
  return (kind, round) => {
    const g = roundGroup(kind);
    if (!g || round <= 0) return null;
    if (g === 'design') return { step: null, nth: round };
    const seen = places.get(`${g}:${round}`);
    if (seen) return seen;
    const l = last.get(g);
    if (l && round > l.round) return l.place.step === current ? { step: current, nth: l.place.nth + (round - l.round) } : { step: current, nth: round - l.round };
    return l ? null : { step: current, nth: round };
  };
}

/** 회차 글: 다시 한 것만 "2회차" (처음이면 빈 글) */
export const retryText = (nth: number): string => (nth > 1 ? `${nth}회차` : '');

/** 자리 글: "단계 2 · 2회차", "단계 2", "2회차" 또는 빈 글. stepped: 단계로 나눈 의뢰 */
export function placeText(p: RoundPlace | null, stepped: boolean): string {
  if (!p) return '';
  return [stepped && p.step !== null ? `단계 ${p.step}` : '', retryText(p.nth)].filter(Boolean).join(' · ');
}

/** 토큰 수: 1000 아래는 그대로, 백만 아래는 k, 그 위는 M (Codex 구현 한 번이 캐시 읽기로 천만을 넘기도 한다) */
export function tokenText(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(n < 99_950_000 ? 1 : 0)}M`;
}

export const STAGE_TEXT: Record<StageKind, string> = {
  prepare: '준비',
  design: '설계',
  setup: '설치',
  baseline: '사전 점검',
  implement: '구현',
  checks: '시험',
  verify: '감정',
  complete: '완료 처리',
};

export const ARTIFACT_TEXT: Record<ArtifactKind, string> = {
  spec: '의뢰서',
  build: '완성품',
  check_result: '시험 결과표',
  e2e_tests: '시험 지침서',
  report: '감정서',
};

export const ESCALATION_ACTION_TEXT: Record<EscalationAction, { label: string; hint: string }> = {
  retry_implement: { label: '구현 다시', hint: '실패한 검사나 불합격 항목을 넘겨 공방에 다시 맡깁니다' },
  restart_step: { label: '처음부터 다시', hint: '이번 단계(나누지 않은 의뢰는 구현 전체)에서 바꾼 코드를 되돌리고, 메모와 함께 공방에 새로 맡깁니다' },
  reverify: { label: '다시 감정', hint: '감정 불가 항목을 한 번 더 감정합니다' },
  redesign: { label: '다시 설계', hint: '전략실에 메모와 함께 의뢰서 수정을 맡깁니다' },
  final: { label: '최종 결재로', hint: '통과하지 못한 상태 그대로 최종 결재로 보냅니다' },
  retry_stage: { label: '같은 작업 다시', hint: '오류가 난 작업(설계·구현·감정 등)을 처음부터 다시 합니다' },
  start_now: { label: '앞 의뢰 없이 시작', hint: '앞 의뢰를 기다리지 않고 지금의 기본 브랜치에서 시작합니다' },
  cancel: { label: '의뢰 철회', hint: '의뢰를 철회합니다 (브랜치는 남김)' },
};

/** 직접 써 보기가 꺼진 까닭 (엔진의 까닭 코드 → 길드 말). 없는 까닭은 엔진의 설명(종료 코드, 오류)을 그대로 보여 준다 */
export const TRY_OUT_REASON_TEXT: Partial<Record<TryOutReason, string>> = {
  manual: '길드장이 껐습니다',
  decided: '결재해서 껐습니다',
  cancelled: '철회해서 껐습니다',
  left: '최종 결재를 떠나 껐습니다',
  elsewhere: '다른 곳에서 결재하거나 철회해서 껐습니다',
};

export function tryOutNote(s: Pick<TryOutState, 'reason' | 'note'>): string | null {
  return (s.reason ? TRY_OUT_REASON_TEXT[s.reason] : undefined) ?? s.note;
}

/** 앞 의뢰가 머지되지 않고 끝난 까닭 (차례 잇기, 설계 결정 62) */
export const AFTER_WHY_TEXT: Record<string, string> = { cancelled: '철회됨', failed: '실패함', pr_closed: '납품 요청서(PR)를 돌려보냄', missing: '기록이 없음' };

/** 앞 의뢰와 그 차례를 한 줄로 */
export function afterText(a: { state: 'waiting' | 'ready' | 'broken'; on?: 'run' | 'pr'; why?: string }): string {
  if (a.state === 'waiting') return a.on === 'pr' ? '납품 요청서(PR)가 머지되기를 기다림' : '끝나고 머지되기를 기다림';
  if (a.state === 'ready') return '머지됨';
  return `머지되지 않고 끝남${a.why ? ` (${AFTER_WHY_TEXT[a.why] ?? a.why})` : ''}`;
}

export const ESCALATION_KIND_TEXT: Record<string, string> = {
  stage_error: '작업 오류가 반복됨',
  checks: '정해진 검사를 통과하지 못함',
  verify: '감정에서 불합격',
  merge: '완료 처리(머지·PR)를 하지 못함',
  after: '앞 의뢰가 머지되지 않고 끝남',
};

/** 길드장 호출을 쉬운 말로: 무슨 일인지, 무엇을 권하는지, 에이전트 상태를 볼 만한지 */
export interface EscalationAdvice {
  explain: string;
  /** 권하는 행동 (고를 수 있는 것 가운데). 없으면 null */
  recommend: EscalationAction | null;
  /** 에이전트 프로그램(설치·로그인) 문제일 수 있음 */
  checkAgents: boolean;
  /** 거래처 설정(개발 서버 명령·주소 등)을 고쳐야 풀릴 수 있음 */
  checkProject?: boolean;
}

/** 단계 오류의 원인 (어댑터의 결과 코드) */
const OUTCOME_ADVICE: Record<string, { explain: string; checkAgents?: boolean }> = {
  agent_error: { explain: '에이전트 프로그램이 오류로 끝났습니다. 로그인이 풀렸거나 네트워크·사용 한도 문제일 수 있습니다. 에이전트 상태를 확인한 뒤 같은 작업을 다시 해 보세요.', checkAgents: true },
  spawn_error: { explain: '에이전트 프로그램을 실행하지 못했습니다. 설치가 지워졌거나 경로가 바뀌었을 수 있습니다. 에이전트 상태를 확인하세요.', checkAgents: true },
  no_output: { explain: '에이전트가 정해진 형식의 결과를 내지 않았습니다. 같은 작업을 다시 하면 대개 풀립니다.' },
  timeout: { explain: '정해진 시간 안에 끝내지 못했습니다. 다시 해도 같으면 의뢰를 더 작게 나눠 붙이세요.' },
  sandbox_mismatch: { explain: 'Codex 샌드박스가 정한 대로 적용되지 않아 결과를 쓰지 않았습니다. 길드 설정의 Codex 샌드박스를 확인한 뒤 다시 해 보세요.' },
};

export function escalationAdvice(kind: string, reason: string | null, options: readonly EscalationAction[]): EscalationAdvice {
  const pick = (...want: EscalationAction[]) => want.find((a) => options.includes(a)) ?? null;
  const r = reason ?? '';
  if (kind === 'stage_error') {
    // 준비(작업 사본 만들기) 실패: 에이전트 문제가 아니라 저장소·거래처 쪽 문제다
    // 2026-12-08 전 사유는 "준비 단계가", 그 뒤는 "준비 작업이"
    if (/^준비 (단계가|작업이) /.test(r)) {
      return {
        // 거래처 설정 단추는 두지 않는다: 앱의 거래처 설정은 기본 브랜치를 바꾸지 못하고, 다음 의뢰부터 적용된다
        explain:
          '의뢰를 시작할 작업 사본을 만들지 못했습니다. 에이전트가 아니라 저장소 쪽 문제입니다. 등록할 때 정한 기본 브랜치가 없어졌거나 이름이 바뀌었을 수 있고, 저장소 폴더가 옮겨졌거나 작업 사본 폴더를 만들 수 없는 경우도 있습니다. 아래 자세한 사유를 보고 원인을 치운 뒤(예: 브랜치를 되살리거나 hq project edit로 기본 브랜치를 고침) 같은 작업을 다시 하세요.',
        recommend: pick('retry_stage'),
        checkAgents: false,
      };
    }
    // 개발 서버를 띄우지 못함: 같은 단계를 그대로 다시 하면 같은 오류가 나므로 원인부터 알린다
    if (/개발 서버: /.test(r)) {
      const taken = /다른 프로그램이 이미 (\S+)를 쓰고/.exec(r)?.[1];
      return {
        // 의뢰는 접수할 때의 거래처 설정을 끝까지 쓴다. 거래처 설정을 고쳐도 이 의뢰의 같은 작업 다시는 옛 주소로 띄운다
        explain: taken
          ? `감정에 쓸 개발 서버 주소(${taken})를 다른 프로그램이 이미 쓰고 있습니다. 그 프로그램을 끈 뒤 같은 작업을 다시 하세요. 그대로 다시 하면 같은 오류가 납니다. 주소를 바꿔야 한다면, 이 의뢰는 접수할 때의 설정을 쓰므로 거래처 설정을 고친 뒤 의뢰를 다시 붙여야 합니다.`
          : '개발 서버를 띄우지 못했습니다. 아래 자세한 사유와 기록 탭의 개발 서버 줄을 보세요. 잠깐의 문제였다면 같은 작업을 다시 하면 됩니다. 개발 서버 명령·주소가 틀렸다면, 이 의뢰는 접수할 때의 설정을 쓰므로 거래처 설정을 고친 뒤 의뢰를 다시 붙여야 합니다.',
        recommend: pick('retry_stage'),
        checkAgents: false,
        checkProject: true,
      };
    }
    const code = /\b(agent_error|spawn_error|no_output|timeout|sandbox_mismatch)\b/.exec(r)?.[1];
    const o = code ? OUTCOME_ADVICE[code] : undefined;
    return {
      explain: o?.explain ?? '같은 작업에서 오류가 되풀이됐습니다. 같은 작업을 처음부터 다시 하면 풀리는 경우가 많습니다. 되풀이되면 기록 탭에서 원인을 확인하세요.',
      recommend: pick('retry_stage'),
      checkAgents: o?.checkAgents === true,
    };
  }
  if (kind === 'checks') {
    return { explain: '구현 재시도를 다 썼는데도 정해진 검사가 실패합니다. 아래 실패를 보고, 고칠 수 있는 문제면 다시 구현을, 의뢰가 무리하거나 모호하면 다시 설계를 고르세요.', recommend: pick('retry_implement', 'redesign'), checkAgents: false };
  }
  if (kind === 'verify') {
    if (/스펙 결함|명세 결함/.test(r)) return { explain: '감정사가 의뢰서 자체가 모호하거나 틀렸다고 봤고, 설계 복귀를 이미 썼습니다. 무엇을 바라는지 메모로 적어 다시 설계하세요.', recommend: pick('redesign'), checkAgents: false };
    if (/판단할 수 없는/.test(r)) return { explain: '감정사가 판단하지 못한 기준이 남았습니다. 감정 불가 이유를 보고 다시 감정하거나, 직접 확인한 뒤 최종 결재로 보내세요.', recommend: pick('reverify', 'final'), checkAgents: false };
    return { explain: '구현 재시도를 다 썼는데 불합격 기준이 남았습니다. 아래 감정서를 보고, 고칠 수 있으면 다시 구현을, 기준이 무리하면 다시 설계를 고르세요.', recommend: pick('retry_implement', 'redesign'), checkAgents: false };
  }
  if (kind === 'after') {
    return {
      explain: '이 의뢰는 앞 의뢰가 머지된 뒤에 그 위에서 시작하기로 했는데, 앞 의뢰가 머지되지 않고 끝났습니다(철회·실패·PR 닫힘). 앞 의뢰의 변경 없이 지금의 기본 브랜치에서 시작해도 되는지 보고 고르세요. 앞 의뢰의 변경이 있어야 하는 일이면 철회하고, 앞 의뢰를 다시 붙인 뒤 그 뒤에 다시 붙이세요.',
      recommend: null,
      checkAgents: false,
    };
  }
  if (kind === 'merge') {
    return { explain: '머지나 PR을 하지 못했습니다. 이유를 보고 저장소를 정리한 뒤(기본 브랜치로 돌아가기, 남은 변경 커밋하기 등) 같은 작업을 다시 하세요.', recommend: pick('retry_stage'), checkAgents: false };
  }
  return { explain: '길드원이 스스로 풀지 못했습니다. 아래 내용을 보고 다음에 할 일을 골라 주세요.', recommend: null, checkAgents: false };
}

/** 결재에서 고른 것 (호출 응답은 ESCALATION_ACTION_TEXT) */
export const DECISION_TEXT: Record<string, string> = { approve: '승인', revise: '수정 요청', cancel: '철회', merge: '보상 수령(머지)', pr: '납품(PR)', rework: '고쳐 오게 함' };
export function decisionText(action: string): string {
  return (ESCALATION_ACTION_TEXT as Record<string, { label: string } | undefined>)[action]?.label ?? DECISION_TEXT[action] ?? action;
}

/** 납품 요청서(PR)의 상태: 의뢰인(저장소 주인)이 검수하는 중, 받아들임(머지), 돌려보냄(머지하지 않고 닫음) */
export const PR_STATE_TEXT: Record<PrState, string> = { open: '검수 중 (PR 열림)', merged: '받아들임 (PR 머지됨)', closed: '돌려보냄 (PR 닫힘)' };
/** 장부처럼 좁은 칸에 쓰는 짧은 말 */
export const PR_STATE_SHORT: Record<PrState, string> = { open: 'PR 열림', merged: 'PR 머지', closed: 'PR 닫힘' };

export const DEVSERVER_TEXT: Record<string, string> = { waiting: '차례 기다림', starting: '띄우는 중', ready: '준비됨', failed: '실패', stopped: '내림' };
export const APP_WINDOW_TEXT: Record<string, string> = { starting: '띄우는 중', captured: '찍음', failed: '찍지 못함' };

export const AGENT_DUTY_TEXT: Record<string, string> = { design: '전략가', implement: '대장장이', verify: '감정사' };

/** 에이전트 이름. 길드원(엘린 등)은 직무이고, 에이전트는 그 길드원이 일할 때 쓰는 손이다 */
export const AGENT_TEXT: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

export function agentText(agent: string): string {
  return AGENT_TEXT[agent] ?? agent;
}

/** 기록 문장에 쓰는 이름 (화면이 의뢰의 파티와 그 무렵의 직무 배정으로 정한다) */
export interface Names {
  /** 이 에이전트의 일을 하던 길드원 (길드장, 시험장 포함) */
  member(agent: string): string;
  /** 산출물을 보내거나 받는 길드원: 한 에이전트가 두 직무를 맡았으면 산출물로 고른다 (장면과 같은 규칙) */
  handoff(agent: string, artifact: ArtifactKind, side: 'from' | 'to', duty?: 'design' | 'implement' | 'verify'): string;
  /** 이 직무의 길드원 */
  duty(duty: 'design' | 'implement' | 'verify'): string;
  /** 에이전트 이름 (Claude Code 등) */
  agent(agent: string): string;
  /** 작업 한 번의 자리 ("단계 2 · 2회차", 처음이면 빈 글. placeText). 없으면 적지 않는다 (엔진 회차는 단계마다 다시 세지 않아 그대로 쓰지 않음) */
  place?(kind: StageKind, round: number): string;
}

const PLAIN: Names = { member: (a) => PARTY_TEXT[a] ?? a, handoff: (a) => PARTY_TEXT[a] ?? a, duty: (d) => AGENT_DUTY_TEXT[d] ?? d, agent: agentText };

/**
 * 받침에 맞는 조사만 돌려준다: particle('엘린', '이', '가') → '이', particle('미라', '이', '가') → '가'.
 * 한글이 아니면 끝 글자의 읽는 소리로 어림한다 (숫자 0·1·3·6·7·8, 영어 l·m·n은 받침이 있는 것으로).
 */
export function particle(word: string, withFinal: string, withoutFinal: string): string {
  const last = word.trim().slice(-1);
  const c = last.charCodeAt(0);
  const final = c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 !== 0 : /[013678lmnLMN]/.test(last);
  return final ? withFinal : withoutFinal;
}

/** 낱말 뒤에 받침에 맞는 조사를 붙인다: josa('설계 결재', '을', '를') → '설계 결재를' */
export const josa = (word: string, withFinal: string, withoutFinal: string): string => word + particle(word, withFinal, withoutFinal);

export const PARTY_TEXT: Record<string, string> = { 'guild-master': '길드장', checks: '시험장' };

export function clock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/** 결재를 기다린 시간 (게시판 카드). 10분이 안 되면 null: 방금 올라온 결재까지 시간을 달면 어수선하다 */
export function waitedText(ms: number): string | null {
  const m = Math.floor(ms / 60_000);
  if (m < 10) return null;
  if (m < 60) return `${m}분째`;
  const hrs = Math.floor(m / 60);
  return hrs < 24 ? `${hrs}시간째` : `${Math.floor(hrs / 24)}일째`;
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}초`;
  if (s < 3600) return `${Math.floor(s / 60)}분 ${s % 60}초`;
  return `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
}

/** 이벤트 한 줄 (기록 탭). 활동 이벤트는 너무 많아서 null */
export function describe(e: HqEvent, names: Names = PLAIN): string | null {
  const name = names.member;
  const place = (kind: StageKind, round: number) => (round > 0 ? (names.place?.(kind, round) ?? '') : '');
  switch (e.type) {
    case 'run.status': {
      // 접수할 때 거래처 설정과 다르게 맡긴 역할 (예: "이 의뢰만 감정사 Claude Code")
      const roles = Object.entries(e.roles ?? {}).flatMap(([r, a]) => (a ? [`${AGENT_DUTY_TEXT[r] ?? r} ${names.agent(a)}`] : []));
      return `상태: ${STATUS_TEXT[e.status]}${e.reason ? ` — ${e.reason}` : ''}${roles.length ? ` · 이 의뢰만 ${roles.join(', ')}` : ''}${e.after ? ` · 앞 의뢰 ${e.after}가 머지된 뒤에 시작` : ''}${e.attachments?.length ? ` · 첨부 자료 ${e.attachments.join(', ')}` : ''}`;
    }
    case 'stage.started':
      return `${STAGE_TEXT[e.stage]} 시작${place(e.stage, e.round) ? ` (${place(e.stage, e.round)})` : ''}${e.agent ? ` — ${e.role === 'design' || e.role === 'implement' || e.role === 'verify' ? names.duty(e.role) : name(e.agent)}(${names.agent(e.agent)})` : ''}`;
    case 'stage.ended':
      return `${STAGE_TEXT[e.stage]} 끝: ${resultText(e.outcome)}${e.detail ? ` — ${e.detail}` : ''}`;
    case 'agent.activity':
      return null;
    case 'agent.message':
      return `${name(e.agent)}: “${e.text}”`;
    case 'artifact.handoff':
      return `${ARTIFACT_TEXT[e.artifact]}: ${names.handoff(e.from, e.artifact, 'from', e.fromRole)} → ${names.handoff(e.to, e.artifact, 'to', e.toRole)}`;
    case 'gate.waiting':
      return `${josa(GATE_TEXT[e.gate], '을', '를')} 기다림${e.reason ? ` — ${e.reason}` : ''}`;
    case 'gate.decided':
      return `${GATE_TEXT[e.gate]}: ${decisionText(e.action)}${e.by === 'session' ? ` (맡긴 세션이 결재${e.note ? ` — ${e.note}` : ''})` : ''}`;
    case 'run.delegate':
      if (!e.delegated) return '결재 위임을 거둠 (이제 길드장만 결재)';
      return e.all ? '결재를 의뢰를 붙인 세션에 전부 맡김 (머지·PR은 감정에 모두 합격하고 조심할 파일·충돌이 없을 때만, 의뢰 철회도)' : '결재를 의뢰를 붙인 세션에 맡김 (머지·PR·의뢰 철회는 길드장만)';
    case 'check.result':
      return `${e.baseline ? '사전 점검' : '시험'} ${e.name}: ${e.passed ? '통과' : '실패'}${e.newFailures ? ` (새 실패 ${e.newFailures})` : ''}${e.baselineFailed ? ' (작업 전부터 실패)' : ''}`;
    case 'verify.result':
      return `감정 결과${place('verify', e.round) ? ` (${place('verify', e.round)})` : ''}: 합격 ${e.pass} · 불합격 ${e.fail} · 감정 불가 ${e.blocked}`;
    case 'devserver':
      return `개발 서버 ${DEVSERVER_TEXT[e.state] ?? e.state}: ${e.url}${e.detail ? ` — ${e.detail}` : ''}`;
    case 'app.window':
      return `앱 첫 화면 ${APP_WINDOW_TEXT[e.state] ?? e.state}: ${e.command}${e.detail ? ` — ${e.detail}` : ''}`;
    case 'e2e.result':
      return `E2E ${e.id}: ${e.pass ? '통과' : '실패'}${e.error ? ` — ${e.error}` : ''}`;
    case 'pr.created':
      return `PR을 만듦: ${e.url}`;
    case 'pr.state':
      return `납품 요청서 ${PR_STATE_TEXT[e.state]}${e.at ? ` (${new Date(e.at).toLocaleString()})` : ''}: ${e.url}`;
    case 'limit.paused':
      return `${josa(name(e.agent), '이', '가')} 여관에서 휴식 (${names.agent(e.agent)} 사용 한도${e.resetAt ? `, ${new Date(e.resetAt).toLocaleString()}까지` : ''})`;
    case 'limit.resumed':
      return '휴식을 마치고 다시 일함';
    case 'limit.handover': {
      const duty = `${names.duty(e.role)}(${AGENT_DUTY_TEXT[e.role] ?? e.role})`;
      const until = e.resetAt ? ` (${names.agent(e.from)} 한도는 ${new Date(e.resetAt).toLocaleString()}에 풀림)` : '';
      // 설계 결정 64: 길드장이 쉬는 의뢰를 다른 에이전트로 재개함, 다음 단계에서 원래 담당에게 돌려줌
      if (e.cause === 'chosen') return `${josa(names.agent(e.from), '이', '가')} 사용 한도로 쉬는 동안, 길드장이 ${duty}의 일을 ${names.agent(e.to)}에게 맡겨 이어 감${until}`;
      if (e.cause === 'returned') return `${duty}의 일을 다음 단계부터 원래 맡던 ${names.agent(e.to)}에게 돌려줌 (${names.agent(e.to)} 사용 한도가 풀림. 그동안은 ${josa(names.agent(e.from), '이', '가')} 맡음)`;
      return `${josa(names.agent(e.from), '이', '가')} 사용 한도에 걸려, ${duty}의 일을 ${josa(names.agent(e.to), '이', '가')} 이어받음${until}`;
    }
    case 'integrity.violation':
      return `경고: ${e.detail}`;
    case 'log':
      return e.message;
  }
}

export function describeStored(s: StoredEvent, names?: Names): { ts: number; text: string; level: 'info' | 'warn' | 'error' | 'good' } | null {
  const text = describe(s.event, names);
  // 다른 버전이 남긴 모르는 이벤트도 건너뛴다 (describe가 undefined를 돌려줌)
  if (text == null) return null;
  const e = s.event;
  const level =
    e.type === 'log'
      ? e.level
      : e.type === 'integrity.violation'
        ? 'warn'
        : (e.type === 'check.result' && !e.passed && !e.baseline) || (e.type === 'stage.ended' && ['error', 'fail', 'conflict'].includes(e.outcome))
          ? 'error'
          : (e.type === 'run.status' && e.status === 'done') || (e.type === 'verify.result' && e.fail === 0 && e.blocked === 0)
            ? 'good'
            : 'info';
  return { ts: s.ts, text, level };
}
