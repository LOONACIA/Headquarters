// git 호출 (설계 9절). 모든 호출에 긴 경로와 한글 경로 설정을 넣는다.
// 커밋 작성자는 사용자의 git 설정을 그대로 쓴다 (결정 35).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { cleanEnv, spawnLines } from './proc.js';

const BASE_ARGS = ['-c', 'core.longpaths=true', '-c', 'core.quotepath=false'];

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly result: GitResult,
  ) {
    super(`git ${args.join(' ')} 실패 (${result.code}): ${(result.stderr || result.stdout).trim().slice(0, 500)}`);
    this.name = 'GitError';
  }
}

export function gitRaw(cwd: string, args: readonly string[], options: { input?: string; env?: NodeJS.ProcessEnv } = {}): GitResult {
  const r = spawnSync('git', [...BASE_ARGS, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...(options.env ?? process.env), GIT_TERMINAL_PROMPT: '0' },
    ...(options.input !== undefined ? { input: options.input } : {}),
  });
  if (r.error) return { code: null, stdout: '', stderr: r.error.message };
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * 원격과 주고받는 git(fetch, push). 이벤트 루프를 막지 않고(heartbeat), 시간 제한과 취소가 있다.
 * stdout은 줄 단위로 모으고 stderr는 끝부분만 남긴다.
 */
export async function gitAsync(cwd: string, args: readonly string[], o: { timeoutMs: number; signal?: AbortSignal }): Promise<GitResult & { timedOut: boolean; cancelled: boolean }> {
  const lines: string[] = [];
  const p = spawnLines({
    command: 'git',
    args: [...BASE_ARGS, ...args],
    cwd,
    env: cleanEnv(process.env, { GIT_TERMINAL_PROMPT: '0' }),
    timeoutMs: o.timeoutMs,
    ...(o.signal ? { signal: o.signal } : {}),
    onLine: (l) => lines.push(l),
  });
  const r = await p.exit;
  const stderr = r.spawnError ?? (r.timedOut ? `시간 초과 (${Math.round(o.timeoutMs / 1000)}초) ${r.stderrTail}` : r.stderrTail);
  return { code: r.spawnError ? null : r.code, stdout: lines.join('\n'), stderr, timedOut: r.timedOut, cancelled: r.cancelled };
}

/** 성공하면 stdout(끝 공백 제거), 실패하면 GitError */
export function git(cwd: string, ...args: string[]): string {
  const r = gitRaw(cwd, args);
  if (r.code !== 0) throw new GitError(args, r);
  return r.stdout.replace(/\s+$/, '');
}

export function isGitRepo(dir: string): boolean {
  return gitRaw(dir, ['rev-parse', '--is-inside-work-tree']).stdout.trim() === 'true';
}

export function repoRoot(dir: string): string {
  return git(dir, 'rev-parse', '--show-toplevel');
}

export function headCommit(cwd: string): string {
  return git(cwd, 'rev-parse', 'HEAD');
}

export function currentBranch(cwd: string): string | null {
  const r = gitRaw(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** 기본 브랜치: origin/HEAD가 있으면 그것, 없으면 main/master 중 있는 것, 그것도 없으면 현재 브랜치 */
export function defaultBranch(repo: string): string {
  const origin = gitRaw(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (origin.code === 0 && origin.stdout.trim()) return origin.stdout.trim().replace(/^origin\//, '');
  for (const b of ['main', 'master']) if (branchExists(repo, b)) return b;
  const cur = currentBranch(repo);
  if (cur) return cur;
  throw new Error('기본 브랜치를 정할 수 없습니다');
}

export function branchExists(repo: string, branch: string): boolean {
  return gitRaw(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0;
}

/** `git status --porcelain` 줄 목록 */
export function statusLines(cwd: string, options: { untracked?: boolean; paths?: string[] } = {}): string[] {
  const args = ['status', '--porcelain=v1', `--untracked-files=${options.untracked === false ? 'no' : 'all'}`];
  if (options.paths?.length) args.push('--', ...options.paths);
  return git(cwd, ...args)
    .split('\n')
    .filter((l) => l.trim());
}

export function addWorktreeDetached(repo: string, worktree: string, commit: string): void {
  git(repo, 'worktree', 'add', '--detach', worktree, commit);
}

/**
 * worktree를 지운다. Windows의 `git worktree remove --force`(2.45 확인)는 정션(디렉터리 링크)을 따라가
 * worktree 바깥의 파일까지 지운다. 설치 명령이 만든 node_modules 링크가 바깥을 가리킬 수 있으므로
 * Node의 rmSync(링크 자체만 지움)로 지우고 git에는 기록만 정리하게 한다.
 */
export function removeWorktree(repo: string, worktree: string): void {
  rmSync(worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  gitRaw(repo, ['worktree', 'prune']);
}

/** 추적하지 않는 파일과 폴더를 지운다. `git clean -fd`와 같지만 링크를 따라가지 않는다 (removeWorktree 참고) */
export function removeUntracked(cwd: string, paths: readonly string[]): string[] {
  const r = gitRaw(cwd, ['ls-files', '--others', '--exclude-standard', '--directory', '-z', '--', ...paths]);
  if (r.code !== 0) throw new Error(`git ls-files 실패: ${r.stderr.trim()}`);
  const entries = r.stdout.split('\0').filter(Boolean);
  // 끝의 /를 떼야 링크 자체를 지운다 (붙이면 링크가 가리키는 폴더로 풀릴 수 있음)
  for (const e of entries) rmSync(path.join(cwd, e.replace(/\/+$/, '')), { recursive: true, force: true });
  return entries;
}

/**
 * 변경이 있으면 모두 스테이징하고 커밋해 새 HEAD를 돌려준다. 변경이 없으면 null.
 * 커밋 훅은 거치지 않는다: 앱의 기록 커밋, 길드장이 통과하지 못한 채 넘긴 변경을 담을 때 쓴다
 */
export function commitAll(cwd: string, message: string, options: { exclude?: readonly string[] } = {}): string | null {
  const pathspec = ['.', ...(options.exclude ?? []).map((p) => `:(exclude)${p}`)];
  git(cwd, 'add', '-A', '--', ...pathspec);
  if (gitRaw(cwd, ['diff', '--cached', '--quiet']).code === 0) return null;
  git(cwd, 'commit', '-q', '--no-verify', '-m', message);
  return headCommit(cwd);
}

/** 커밋할 때 git이 부르는 훅 가운데 실패하면 커밋을 막는 것 */
export const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg'] as const;

/** 이 작업 사본에서 커밋할 때 돌아갈 훅 (core.hooksPath를 따른다. 상대 경로는 작업 사본 최상위 기준) */
export function commitHooks(cwd: string): string[] {
  const r = gitRaw(cwd, ['rev-parse', '--git-path', 'hooks']);
  if (r.code !== 0) return [];
  const dir = path.resolve(cwd, r.stdout.trim());
  return COMMIT_HOOKS.filter((h) => existsSync(path.join(dir, h)));
}

export type VerifiedCommit =
  /** 커밋함 (변경이 없으면 null) */
  | { commit: string | null }
  /** 커밋 훅이 막음. 변경은 작업 폴더에 그대로 */
  | { hookFailed: { hooks: string[]; exitCode: number | null; timedOut: boolean; output: string; durationMs: number } }
  | { cancelled: true };

/**
 * 변경을 모두 스테이징하고 저장소의 커밋 훅(pre-commit, commit-msg 등)을 거쳐 커밋한다 (2026-12-07 길드장 결정, 결정 47 고침).
 * 훅이 오래 걸릴 수 있어 이벤트 루프를 막지 않고 시간 제한과 취소를 둔다.
 * 훅이 없는데 실패하면(서명 실패 등) GitError
 */
export async function commitAllVerified(
  cwd: string,
  message: string,
  o: { exclude?: readonly string[]; timeoutMs: number; signal?: AbortSignal },
): Promise<VerifiedCommit> {
  const pathspec = ['.', ...(o.exclude ?? []).map((p) => `:(exclude)${p}`)];
  git(cwd, 'add', '-A', '--', ...pathspec);
  if (gitRaw(cwd, ['diff', '--cached', '--quiet']).code === 0) return { commit: null };
  const before = headCommit(cwd);
  const started = Date.now();
  const r = await gitAsync(cwd, ['commit', '-q', '-m', message], { timeoutMs: o.timeoutMs, ...(o.signal ? { signal: o.signal } : {}) });
  if (r.cancelled) return { cancelled: true };
  const head = headCommit(cwd);
  if (r.code === 0 && head !== before) return { commit: head };
  const hooks = commitHooks(cwd);
  const output = [r.stdout, r.stderr].map((s) => s.trim()).filter(Boolean).join('\n');
  if (!hooks.length) throw new GitError(['commit'], { code: r.code, stdout: r.stdout, stderr: r.stderr });
  return { hookFailed: { hooks, exitCode: r.code, timedOut: r.timedOut, output, durationMs: Date.now() - started } };
}

export function isAncestor(cwd: string, ancestor: string, of: string): boolean {
  return gitRaw(cwd, ['merge-base', '--is-ancestor', ancestor, of]).code === 0;
}

/**
 * 브랜치(base..head)가 바꾼 것을 볼 기준 커밋. 중간에 기본 브랜치를 합쳤으면 마지막으로 합친 기본 브랜치 커밋, 아니면 base.
 * base..head를 그대로 보면 합쳐 들어온 남의 변경까지 섞인다. 머지한 뒤에도(기본 브랜치에 들어가 있어도) 같은 답을 준다
 */
export function syncedBase(cwd: string, base: string, head: string): string {
  const merge = gitRaw(cwd, ['rev-list', '--first-parent', '--merges', '-n', '1', `${base}..${head}`]);
  const commit = merge.code === 0 ? merge.stdout.trim() : '';
  if (!commit) return base;
  const second = gitRaw(cwd, ['rev-parse', '-q', '--verify', `${commit}^2`]);
  const point = second.code === 0 ? second.stdout.trim() : '';
  return point && point !== base && isAncestor(cwd, base, point) ? point : base;
}

/** git merge가 충돌로 멈춰 있는지 */
export function mergeInProgress(cwd: string): boolean {
  return gitRaw(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).code === 0;
}

/** 충돌로 합쳐지지 않은 파일 */
export function unmergedPaths(cwd: string): string[] {
  return [...new Set(git(cwd, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean))];
}

/** 충돌 표시(<<<<<<< 또는 >>>>>>> 로 시작하는 줄)가 남은 파일 */
export function filesWithConflictMarkers(cwd: string, files: readonly string[]): string[] {
  return files.filter((f) => {
    const file = path.join(cwd, f);
    return existsSync(file) && /^(<{7}|>{7})( |\r?$)/m.test(readFileSync(file, 'utf8'));
  });
}

/** 두 커밋을 합친 트리 (충돌 파일은 충돌 표시가 든 채로). 작업 트리와 인덱스는 건드리지 않는다 */
export function mergeTree(cwd: string, a: string, b: string): string | null {
  const r = gitRaw(cwd, ['merge-tree', '--write-tree', '--no-messages', a, b]);
  if (r.code !== 0 && r.code !== 1) return null;
  return r.stdout.split('\n')[0]?.trim() || null;
}

/**
 * 합치기를 두 부모(HEAD와 other)를 둔 커밋으로 마무리한다.
 * 에이전트가 커밋해 버렸거나 MERGE_HEAD가 사라져도 같은 결과가 되도록 트리에서 직접 만든다.
 */
export function commitMerge(cwd: string, message: string, other: string, options: { exclude?: readonly string[] } = {}): string {
  const pathspec = ['.', ...(options.exclude ?? []).map((p) => `:(exclude)${p}`)];
  git(cwd, 'add', '-A', '--', ...pathspec);
  const tree = git(cwd, 'write-tree');
  const commit = git(cwd, 'commit-tree', tree, '-p', 'HEAD', '-p', other, '-m', message);
  gitRaw(cwd, ['merge', '--quit']);
  git(cwd, 'reset', '-q', '--soft', commit);
  return commit;
}

/** 커밋의 트리 */
export function treeOf(cwd: string, rev: string): string {
  return git(cwd, 'rev-parse', `${rev}^{tree}`);
}

/**
 * base의 최상위 트리에서 dir 항목만 from의 것으로 바꾼 트리 (from에 없으면 뺀다).
 * 작업 트리와 인덱스는 건드리지 않는다. 앱 기록 폴더(.headquarters)와 코드를 나눠 커밋을 다시 만들 때 쓴다
 */
export function treeWithEntry(cwd: string, base: string, dir: string, from: string): string {
  const entries = (rev: string) => {
    const r = gitRaw(cwd, ['ls-tree', '-z', rev]);
    if (r.code !== 0) throw new GitError(['ls-tree', rev], r);
    return r.stdout.split('\0').filter(Boolean);
  };
  const name = (e: string) => e.slice(e.indexOf('\t') + 1);
  const out = entries(base).filter((e) => name(e) !== dir);
  const replacement = entries(from).find((e) => name(e) === dir);
  if (replacement) out.push(replacement);
  const r = gitRaw(cwd, ['mktree', '-z'], { input: out.map((e) => `${e}\0`).join('') });
  if (r.code !== 0) throw new GitError(['mktree'], r);
  return r.stdout.trim();
}

/** 트리로 커밋을 만든다 (훅 없음, 작성자는 사용자의 git 설정). 브랜치는 움직이지 않는다 */
export function commitTree(cwd: string, tree: string, parent: string, message: string): string {
  return git(cwd, 'commit-tree', tree, '-p', parent, '-m', message);
}

/** 지정한 경로만 커밋 */
export function commitPaths(cwd: string, paths: readonly string[], message: string): string | null {
  git(cwd, 'add', '-A', '--', ...paths);
  if (gitRaw(cwd, ['diff', '--cached', '--quiet', '--', ...paths]).code === 0) return null;
  git(cwd, 'commit', '-q', '--no-verify', '-m', message, '--', ...paths);
  return headCommit(cwd);
}

/**
 * 브랜치에서 사람이 남긴 최근 커밋 제목. 머지 커밋과 앱 커밋(Headquarters-Run 끝 표기, 예전의 "hq: …")은 뺀다.
 * 설계 담당이 저장소의 커밋 형식 관례를 읽는 데 쓴다 (결정 47). 브랜치가 없으면 빈 배열
 */
export function recentHumanSubjects(cwd: string, ref: string, n = 20): string[] {
  const r = gitRaw(cwd, ['log', '--no-merges', '-n', String(n * 3), '--format=%s%x1f%(trailers:key=Headquarters-Run,valueonly)%x1e', ref, '--']);
  if (r.code !== 0) return [];
  const out: string[] = [];
  for (const entry of r.stdout.split('\x1e')) {
    const [subject = '', run = ''] = entry.split('\x1f');
    const s = subject.trim();
    if (s && !run.trim() && !/^hq: /.test(s)) out.push(s);
  }
  return out.slice(0, n);
}

export function commitCount(cwd: string, from: string, to = 'HEAD'): number {
  return Number(git(cwd, 'rev-list', '--count', `${from}..${to}`));
}

/** 검증자에게 줄 diff. `.headquarters/`와 lockfile은 뺀다 (②계획 프롬프트 절). */
export const DIFF_EXCLUDES = ['.headquarters', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', '**/bun.lockb', '**/Cargo.lock', '**/poetry.lock', '**/go.sum'];

export function diffForReview(cwd: string, base: string, maxBytes = 120_000): { diff: string; truncated: boolean; stat: string } {
  const pathspec = ['.', ...DIFF_EXCLUDES.map((p) => `:(exclude,glob)${p}`)];
  const diff = git(cwd, 'diff', '--no-color', `${base}..HEAD`, '--', ...pathspec);
  const stat = git(cwd, 'diff', '--stat', '--no-color', `${base}..HEAD`, '--', ...pathspec);
  const bytes = Buffer.byteLength(diff, 'utf8');
  if (bytes <= maxBytes) return { diff, truncated: false, stat };
  return { diff: Buffer.from(diff, 'utf8').subarray(0, maxBytes).toString('utf8'), truncated: true, stat };
}

/** base 커밋에서 파일 내용 (없으면 null) */
export function showFileAt(cwd: string, commit: string, file: string): string | null {
  const r = gitRaw(cwd, ['show', `${commit}:${file}`]);
  return r.code === 0 ? r.stdout : null;
}
