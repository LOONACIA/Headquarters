// 브랜치 이름 규칙: [접두사/][날짜-]이름. 화면 번들에서도 쓰므로 node 모듈과 zod를 쓰지 않는다 (@hq/core/branch).

/** ai: 설계 담당이 작업 종류를 고름, user: 사용자 이름, custom: 직접 입력, none: 접두사 없음 */
export type BranchPrefixMode = 'ai' | 'user' | 'custom' | 'none';

export interface BranchNaming {
  prefix: BranchPrefixMode;
  /** user·custom일 때 쓰는 접두사 (예: gildong, team/gildong, hq) */
  value: string;
  /** 접두사 뒤에 날짜(YYYYMMDD-)를 붙임 */
  date: boolean;
}

/** 길드 설정을 고르지 않았을 때 */
export const DEFAULT_BRANCH_NAMING: BranchNaming = { prefix: 'ai', value: '', date: false };
/** 이 기능 전에 만든 의뢰 (의뢰에 저장된 설정이 없음): 예전 그대로 hq/<날짜>-<이름> */
export const LEGACY_BRANCH_NAMING: BranchNaming = { prefix: 'custom', value: 'hq', date: true };
/** 길드 기본값을 저장하는 설정 키 */
export const BRANCH_NAMING_SETTING_KEY = 'branchNaming';

/** 저장소에 관례가 없을 때 설계 담당이 고르는 작업 종류 */
export const AI_BRANCH_TYPES = ['feat', 'fix', 'docs', 'refactor', 'test', 'chore'] as const;
/** 설계 담당이 접두사를 내지 않았거나 규칙에 맞지 않을 때 */
export const AI_FALLBACK_PREFIX = 'feat';

/** 접두사: 영어 소문자·숫자와 . _ -, /로 나눈 단계 세 개까지 */
export const BRANCH_PREFIX_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*){0,2}$/;
export const BRANCH_PREFIX_MAX = 30;

export const BRANCH_PREFIX_TEXT: Record<BranchPrefixMode, string> = { ai: 'AI 추천', user: '사용자 이름', custom: '직접 입력', none: '없음' };

/** 접두사가 규칙에 맞지 않는 이유. 맞으면 null */
export function prefixProblem(prefix: string): string | null {
  if (!prefix) return '접두사를 적어 주세요';
  if (prefix.length > BRANCH_PREFIX_MAX) return `접두사는 ${BRANCH_PREFIX_MAX}자까지입니다`;
  if (!BRANCH_PREFIX_RE.test(prefix)) return '접두사는 영어 소문자, 숫자, . _ -만 쓰고, 단계는 /로 나눕니다 (예: gildong, team/gildong)';
  return null;
}

/** 설정이 저장할 만한지 (user·custom은 접두사가 있어야 함) */
export function namingProblem(n: BranchNaming): string | null {
  return n.prefix === 'user' || n.prefix === 'custom' ? prefixProblem(n.value) : null;
}

/** 설계 담당이 낸 접두사를 규칙에 맞게. 맞지 않으면 null */
export function cleanAiPrefix(p: unknown): string | null {
  if (typeof p !== 'string') return null;
  const v = p.trim().toLowerCase().replace(/\/+$/, '');
  return v && !prefixProblem(v) ? v : null;
}

/** 이 설정으로 붙는 접두사. 없으면 '' */
export function namingPrefix(n: BranchNaming, aiPrefix: string | null | undefined): string {
  if (n.prefix === 'ai') return cleanAiPrefix(aiPrefix) ?? AI_FALLBACK_PREFIX;
  if (n.prefix === 'user' || n.prefix === 'custom') return prefixProblem(n.value) ? '' : n.value;
  return '';
}

/** 브랜치 이름: [접두사/][날짜-]이름 */
export function composeBranch(n: BranchNaming, parts: { aiPrefix?: string | null; date: string; slug: string }): string {
  const prefix = namingPrefix(n, parts.aiPrefix);
  const rest = n.date ? `${parts.date}-${parts.slug}` : parts.slug;
  return prefix ? `${prefix}/${rest}` : rest;
}

/** 설정 화면의 미리보기 */
export function namingExample(n: BranchNaming, date = '20261206'): string {
  return composeBranch(n, { aiPrefix: 'fix', date, slug: 'cart-total' });
}

/** 한 줄 설명: "AI 추천 (예: fix/cart-total)" */
export function describeNaming(n: BranchNaming): string {
  const what = n.prefix === 'user' || n.prefix === 'custom' ? `${BRANCH_PREFIX_TEXT[n.prefix]} ${n.value}` : BRANCH_PREFIX_TEXT[n.prefix];
  return `${what}${n.date ? ' + 날짜' : ''} (예: ${namingExample(n)})`;
}

/**
 * git 브랜치 이름 규칙(git check-ref-format --branch)의 주요 부분. 화면에서 바로 알려 주려고 쓴다.
 * 엔진은 git으로 다시 확인한다.
 */
export function branchSyntaxProblem(name: string): string | null {
  if (!name.trim()) return '브랜치 이름을 적어 주세요';
  if (name !== name.trim() || /\s/.test(name)) return '브랜치 이름에 빈칸을 쓸 수 없습니다';
  if (name.length > 200) return '브랜치 이름이 너무 깁니다';
  if (/[\x00-\x1f\x7f~^:?*[\\]/.test(name)) return '브랜치 이름에 ~ ^ : ? * [ \\ 는 쓸 수 없습니다';
  if (name.startsWith('-')) return '브랜치 이름은 -로 시작할 수 없습니다';
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return '/를 처음이나 끝에 두거나 겹쳐 쓸 수 없습니다';
  if (name.includes('..') || name.includes('@{') || name === '@') return '브랜치 이름에 .. 이나 @{ 는 쓸 수 없습니다';
  if (name.endsWith('.') || name.split('/').some((p) => p.startsWith('.') || p.endsWith('.lock'))) return '각 부분은 .로 시작하거나 .lock으로 끝날 수 없습니다';
  if (/[^\x20-\x7e]/.test(name)) return '브랜치 이름은 영어, 숫자, 기호로 적어 주세요';
  return null;
}

/** 길드장이 고친 브랜치 이름에서 기록 폴더에 쓸 이름: 마지막 부분에서 날짜를 떼고 kebab-case로. 못 만들면 null */
export function slugFromBranch(branch: string): string | null {
  const last = branch.split('/').pop() ?? '';
  const s = last
    .replace(/^\d{8}-/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) ? s : null;
}

/** 사람 이름을 접두사로: 영어 이름만 (예: "Hong Gildong" → "hong-gildong"). 바꿀 수 없으면 null */
export function prefixFromName(name: string): string | null {
  const t = name.trim();
  if (!t || /[^\x20-\x7e]/.test(t)) return null;
  const s = t
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/[._-]{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, BRANCH_PREFIX_MAX)
    .replace(/[._-]+$/, '');
  return s && !prefixProblem(s) ? s : null;
}
