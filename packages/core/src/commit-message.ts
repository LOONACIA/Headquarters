// 앱이 대상 저장소에 남기는 커밋 메시지 (2026-12-06 길드장 결정, 설계 문서 결정 47)
// - 형식은 의뢰마다 설계 담당이 저장소의 최근 커밋을 보고 정한다. 관례가 없으면 `type(scope): 한국어 메시지`
// - 구현 커밋의 제목과 본문은 구현 담당이 쓰고, 의뢰서·감정·합치기 기록 커밋은 앱이 쓴다
// - 회차는 넣지 않는다. 의뢰 번호는 끝 표기(Headquarters-Run)로 남긴다
// - 공동 작성자는 그 일을 한 에이전트만 각 회사의 공식 표기로 붙인다 (거래처 설정으로 끌 수 있음)
import type { AgentId } from './agent.js';

export type CommitLanguage = 'ko' | 'en';

/** 설계 담당이 정한 이 의뢰의 커밋 형식 */
export interface CommitStyle {
  /** 머지 커밋과 PR 제목 */
  title: string;
  /** 앱 기록 커밋(의뢰서 승인·감정 결과·합치기) 제목의 앞머리 (예: 'chore(hq): ') */
  recordPrefix: string;
  /** 앱이 쓰는 기록 문구의 언어 */
  language: CommitLanguage;
  /** 구현 담당에게 주는 형식 안내 */
  guide: string;
}

/** 의뢰 번호 끝 표기. git log --grep 'Headquarters-Run: <번호>'로 한 의뢰의 커밋을 모은다 */
export const RUN_TRAILER = 'Headquarters-Run';
export const DEFAULT_RECORD_PREFIX = 'chore(hq): ';
export const DEFAULT_COMMIT_GUIDE =
  '`type(scope): 메시지` 형식으로 쓰고, 메시지는 한국어로 쓰세요. type은 feat(새 기능), fix(버그 수정), docs(문서), refactor(동작을 바꾸지 않는 구조 개선), test(테스트만), chore(설정·빌드·도구) 가운데 하나입니다. scope는 바뀐 화면이나 부품을 나타내는 짧은 영어 소문자 이름이고, 마땅치 않으면 빼도 됩니다. 예: `feat(booking): 대기 신청 추가`, `fix(public): 모바일 메뉴 겹침 수정`';

/**
 * 공동 작성자 공식 표기: Claude Code와 Codex CLI가 스스로 커밋할 때 붙이는 줄 그대로 (Codex는 실행 파일에서 확인).
 * Antigravity는 공식 표기가 없어 붙이지 않는다
 */
export const CO_AUTHOR_TRAILERS: Partial<Record<AgentId, string>> = {
  'claude-code': 'Co-Authored-By: Claude <noreply@anthropic.com>',
  codex: 'Co-authored-by: Codex <noreply@openai.com>',
};

const TITLE_MAX = 100;
const PREFIX_MAX = 40;
const BODY_MAX_LINES = 20;
const BODY_MAX_CHARS = 2_000;
const REASON_MAX = 160;
const GOAL_MAX = 300;
/** 앱이 붙이는 끝 표기와 겹치는 줄 (에이전트가 본문에 넣으면 지운다) */
const TRAILER_LINE = /^\s*(co-authored-by|signed-off-by|headquarters-[a-z-]+)\s*:/i;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * 저장소 기록만으로 만든 형식 안내. 비교 실험의 단독 실행에 쓴다:
 * 설계 담당의 안내에는 이 의뢰에 맞춘 예시(명세 내용)가 들어 있어 단독 실행에 주면 공정하지 않다
 */
export function guideFromHistory(subjects: readonly string[]): string {
  if (!subjects.length) return DEFAULT_COMMIT_GUIDE;
  return `이 저장소에서 사람이 남긴 최근 커밋 제목입니다. 같은 형식과 언어로 쓰세요. 관례가 뚜렷하지 않으면 다음을 따르세요: ${DEFAULT_COMMIT_GUIDE}\n\n${subjects
    .slice(0, 10)
    .map((s) => `- ${s}`)
    .join('\n')}`;
}

/** 설계 결과에 형식이 없을 때 (이 기능 전에 만든 의뢰, 설계 담당이 규칙에 맞지 않게 답함) */
export function defaultCommitStyle(title: string): CommitStyle {
  return { title: commitTitle(title) || '의뢰 결과', recordPrefix: DEFAULT_RECORD_PREFIX, language: 'ko', guide: DEFAULT_COMMIT_GUIDE };
}

/** 한 줄 제목: 첫 줄만, 공백을 정리하고 길면 자른다 */
export function commitTitle(s: string): string {
  return commitTitleLike(s, TITLE_MAX);
}

function commitTitleLike(s: string, max: number): string {
  const line = s.split(/\r?\n/).find((l) => l.trim()) ?? '';
  return clip(line.trim().replace(/\s+/g, ' '), max);
}

/** 에이전트가 쓴 본문: 공동 작성자 같은 끝 표기 줄은 앱이 붙이므로 지우고, 빈 줄과 길이를 정리한다 */
export function commitBody(s: string): string {
  const out: string[] = [];
  for (const raw of s.replace(/\r\n?/g, '\n').split('\n')) {
    const l = raw.trimEnd();
    if (TRAILER_LINE.test(l)) continue;
    if (l || (out.length && out[out.length - 1] !== '')) out.push(l);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return clip(out.slice(0, BODY_MAX_LINES).join('\n'), BODY_MAX_CHARS);
}

/** 기록 커밋 앞머리: 한 줄로, 끝에 빈칸 하나 */
function prefixOf(p: string): string {
  const t = clip(commitTitle(p), PREFIX_MAX);
  return t ? `${t} ` : '';
}

export interface VerdictCounts {
  pass: number;
  fail: number;
  blocked: number;
}

/** "12개 모두 합격", "11개 합격·1개 판단 못 함" */
export function verdictSummary(c: VerdictCounts, language: CommitLanguage): string {
  const total = c.pass + c.fail + c.blocked;
  if (language === 'en') {
    if (c.pass === total) return `all ${total} passed`;
    return [c.pass && `${c.pass} passed`, c.fail && `${c.fail} failed`, c.blocked && `${c.blocked} undecided`].filter(Boolean).join(', ');
  }
  if (c.pass === total) return `${total}개 모두 합격`;
  return [c.pass && `${c.pass}개 합격`, c.fail && `${c.fail}개 불합격`, c.blocked && `${c.blocked}개 판단 못 함`].filter(Boolean).join('·');
}

export type RecordCommit =
  | { kind: 'spec'; revised: boolean; criteria: number }
  | ({ kind: 'verify' } & VerdictCounts)
  | { kind: 'sync'; branch: string };

/** 앱 기록 커밋 제목 (회차는 넣지 않는다) */
export function recordTitle(style: Pick<CommitStyle, 'recordPrefix' | 'language'>, r: RecordCommit): string {
  const en = style.language === 'en';
  const text =
    r.kind === 'spec'
      ? en
        ? `approve ${r.revised ? 'revised ' : ''}spec (${r.criteria} criteria)`
        : `의뢰서 ${r.revised ? '다시 ' : ''}승인, 기준 ${r.criteria}개`
      : r.kind === 'verify'
        ? en
          ? `verification (${verdictSummary(r, 'en')})`
          : `감정 결과, ${verdictSummary(r, 'ko')}`
        : en
          ? `merge ${r.branch}`
          : `${r.branch} 합치기`;
  return commitTitle(`${prefixOf(style.recordPrefix)}${text}`);
}

/** 감정 커밋 본문: 합격하지 못한 기준만 한 줄씩 */
export function verifyBody(results: readonly { id: string; verdict: 'pass' | 'fail' | 'blocked'; reason: string }[], language: CommitLanguage): string {
  const label = language === 'en' ? { fail: 'failed', blocked: 'undecided' } : { fail: '불합격', blocked: '판단 못 함' };
  return results
    .flatMap((r) => (r.verdict === 'pass' ? [] : [`${r.id} ${label[r.verdict]}: ${clip(r.reason.replace(/\s+/g, ' ').trim(), REASON_MAX)}`]))
    .join('\n');
}

/**
 * 머지 커밋 본문: 목표, 판정 요약, 기록 위치.
 * 목표는 첫 줄만 쓴다: 의뢰 목표는 대개 "요약 한 줄 + 목록"이라 다 이으면 긴 한 줄이 된다 (실제 시험에서 발견). 자세한 것은 기록 폴더의 의뢰서에
 */
export function mergeBody(i: { goal: string; counts: VerdictCounts | null; runDir: string; language: CommitLanguage }): string {
  const goal = commitTitleLike(i.goal, GOAL_MAX);
  const en = i.language === 'en';
  const lines = [en ? `Goal: ${goal}` : `목표: ${goal}`];
  if (i.counts) {
    const total = i.counts.pass + i.counts.fail + i.counts.blocked;
    if (en) lines.push(i.counts.pass === total ? `All ${total} acceptance criteria passed` : `Acceptance criteria (${total}): ${verdictSummary(i.counts, 'en')}`);
    else lines.push(i.counts.pass === total ? `완료 기준 ${total}개 모두 합격` : `완료 기준 ${total}개 중 ${verdictSummary(i.counts, 'ko')}`);
  }
  lines.push(en ? `Record: ${i.runDir}/` : `기록: ${i.runDir}/`);
  return lines.join('\n');
}

/** 그 일을 한 에이전트들의 공동 작성자 줄 (공식 표기가 없는 에이전트는 빠진다, 중복 없음) */
export function coAuthorTrailers(agents: readonly string[]): string[] {
  return [...new Set(agents.flatMap((a) => CO_AUTHOR_TRAILERS[a as AgentId] ?? []))];
}

/** 제목, 빈 줄, 본문, 빈 줄, 끝 표기 */
export function formatCommitMessage(m: { title: string; body?: string; trailers?: readonly string[] }): string {
  const parts = [commitTitle(m.title)];
  const body = m.body?.trim();
  if (body) parts.push(body);
  if (m.trailers?.length) parts.push(m.trailers.join('\n'));
  return `${parts.join('\n\n')}\n`;
}
