// 대상 저장소에 커밋하거나 PR로 내보내는 글에서 이 컴퓨터의 경로를 가린다.
// 앱 데이터 폴더(작업 사본, 의뢰 기록, 감정 증거)와 사용자 홈 폴더의 경로에는 OS 사용자 이름이 들어 있다.
// 앱 안(DB, 화면)에는 실제 경로를 그대로 둔다. 감정서의 그림을 열어야 하기 때문이다.
import os from 'node:os';

export interface LocalPathMask {
  /** 경로 (구분자는 \ 이든 / 이든) */
  path: string;
  /** 바꿔 넣을 글 */
  label: string;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 경로 하나를 \, /, 겹친 \\(JSON 안), Git Bash의 /c/… 모양까지 잡는 정규식 */
function pathPattern(p: string, caseInsensitive: boolean): RegExp | null {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return null; // 드라이브나 / 하나만이면 가리지 않는다
  const [first, ...rest] = parts as [string, ...string[]];
  const drive = /^([A-Za-z]):$/.exec(first);
  const head = drive ? `(?:${escapeRe(first)}|[\\\\/]${escapeRe((drive[1] as string).toLowerCase())})` : `[\\\\/]*${escapeRe(first)}`;
  const body = [head, ...rest.map(escapeRe)].join('[\\\\/]+');
  // 이름 중간에서 끊지 않는다 (C:\Users\kim 이 C:\Users\kimchi 를 잡지 않게)
  return new RegExp(`${body}(?![A-Za-z0-9_.-])`, caseInsensitive ? 'gi' : 'g');
}

export interface PathMasker {
  text(s: string): string;
  /** 객체·배열 안의 모든 글을 가린 사본 */
  deep<T>(value: T): T;
}

/** 긴(구체적인) 경로부터 가린다: 작업 사본 → 앱 데이터 → 홈 */
export function localPathMasker(masks: readonly LocalPathMask[], o: { caseInsensitive?: boolean } = {}): PathMasker {
  const ci = o.caseInsensitive ?? process.platform === 'win32';
  const rules = [...masks]
    .filter((m) => m.path)
    .sort((a, b) => b.path.length - a.path.length)
    .map((m) => ({ re: pathPattern(m.path, ci), label: m.label }))
    .filter((r): r is { re: RegExp; label: string } => r.re !== null);
  const text = (s: string): string => rules.reduce((acc, r) => acc.replace(r.re, r.label), s);
  const deep = <T>(value: T): T => {
    if (typeof value === 'string') return text(value) as T;
    if (Array.isArray(value)) return value.map((v) => deep(v)) as T;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v)])) as T;
    return value;
  };
  return { text, deep };
}

/** 엔진이 대상 저장소에 쓰는 글에 쓰는 기본 가림: 작업 사본, 앱 데이터 폴더(와 따로 둔 작업 사본 폴더), 홈 */
export function repoPathMasker(o: { appRoot: string; worktrees?: string; worktree?: string; home?: string }): PathMasker {
  const masks: LocalPathMask[] = [
    ...(o.worktree ? [{ path: o.worktree, label: '<작업 사본>' }] : []),
    ...(o.worktrees ? [{ path: o.worktrees, label: '<작업 사본 폴더>' }] : []),
    { path: o.appRoot, label: '<앱 데이터>' },
    { path: o.home ?? os.homedir(), label: '~' },
  ];
  return localPathMasker(masks);
}
