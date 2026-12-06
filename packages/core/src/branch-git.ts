// 브랜치 이름을 저장소에 비춰 보기: git 규칙, 기본 브랜치, 이미 있는 이름(로컬·원격), 폴더 겹침(feat가 있으면 feat/x를 못 만듦).
// 저장소가 쓰는 접두사 관례와 사용자 이름 찾기도 여기 둔다.
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { prefixFromName } from './branch-name.js';
import { gitRaw } from './git.js';

export type BranchProblemKind = 'syntax' | 'default' | 'exists' | 'remote' | 'conflict';
export interface BranchProblem {
  kind: BranchProblemKind;
  message: string;
}

interface RefNames {
  local: string[];
  /** 원격 추적 브랜치 (원격 이름을 뗀 것) */
  remote: string[];
}

function refNames(repo: string): RefNames {
  const out: RefNames = { local: [], remote: [] };
  for (const line of gitRaw(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']).stdout.split('\n')) {
    const ref = line.trim();
    if (ref.startsWith('refs/heads/')) out.local.push(ref.slice('refs/heads/'.length));
    else if (ref.startsWith('refs/remotes/')) {
      // refs/remotes/<원격>/<이름>
      const rest = ref.slice('refs/remotes/'.length);
      const slash = rest.indexOf('/');
      const name = rest.slice(slash + 1);
      if (slash > 0 && name !== 'HEAD') out.remote.push(name);
    }
  }
  return out;
}

/** 브랜치를 만들 수 없거나 겹치는 이유. 문제가 없으면 null. Windows는 ref 이름의 대소문자를 가리지 못하므로 소문자로 비교한다 */
export function branchProblem(repo: string, name: string, o: { defaultBranch?: string; refs?: RefNames } = {}): BranchProblem | null {
  if (gitRaw(repo, ['check-ref-format', '--branch', name]).code !== 0 || /^-|\s/.test(name)) return { kind: 'syntax', message: 'git 브랜치 이름 규칙에 맞지 않습니다' };
  const lower = name.toLowerCase();
  if (o.defaultBranch && lower === o.defaultBranch.toLowerCase()) return { kind: 'default', message: '기본 브랜치와 같은 이름은 쓸 수 없습니다' };
  const refs = o.refs ?? refNames(repo);
  const same = (list: string[]) => list.some((x) => x.toLowerCase() === lower);
  if (same(refs.local)) return { kind: 'exists', message: '이미 있는 브랜치입니다' };
  if (same(refs.remote)) return { kind: 'remote', message: '원격 저장소에 같은 이름의 브랜치가 있습니다' };
  for (const x of [...refs.local, ...refs.remote]) {
    const e = x.toLowerCase();
    if (lower.startsWith(`${e}/`)) return { kind: 'conflict', message: `'${x}' 브랜치가 있어 '${x}/…' 이름을 만들 수 없습니다` };
    if (e.startsWith(`${lower}/`)) return { kind: 'conflict', message: `'${name}/…' 브랜치(${x})가 있어 '${name}' 이름을 만들 수 없습니다` };
  }
  return null;
}

/** 겹치지 않는 이름: base, base-2, base-3 … 끝에 숫자를 붙여도 풀리지 않으면(규칙·폴더 겹침) null */
export function uniqueBranch(repo: string, base: string, o: { defaultBranch?: string } = {}): string | null {
  const refs = refNames(repo);
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    const p = branchProblem(repo, name, { ...o, refs });
    if (!p) return name;
    if (p.kind !== 'exists' && p.kind !== 'remote' && p.kind !== 'default') return null;
  }
  return null;
}

/** 도구가 만드는 브랜치 (관례로 보지 않음) */
const BOT_PREFIXES = new Set(['dependabot', 'renovate', 'snyk', 'release-please', 'copilot', 'codex', 'claude', 'cursor', 'devin', 'gh-readonly-queue']);

/** 저장소에서 쓰는 브랜치 접두사(첫 부분)와 개수. 많이 쓴 것부터. exclude는 앱이 만든 브랜치 */
export function repoBranchPrefixes(repo: string, o: { exclude?: Iterable<string>; limit?: number } = {}): { prefix: string; count: number }[] {
  const skip = new Set([...(o.exclude ?? [])].map((x) => x.toLowerCase()));
  const refs = refNames(repo);
  const names = new Set([...refs.local, ...refs.remote].filter((x) => !skip.has(x.toLowerCase())));
  const counts = new Map<string, number>();
  for (const n of names) {
    const i = n.indexOf('/');
    if (i <= 0) continue;
    const p = n.slice(0, i).toLowerCase();
    if (BOT_PREFIXES.has(p) || !/^[a-z0-9][a-z0-9._-]*$/.test(p)) continue;
    counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return [...counts]
    .map(([prefix, count]) => ({ prefix, count }))
    .sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix))
    .slice(0, o.limit ?? 6);
}

export interface DetectedUserName {
  value: string;
  /** github: gh에 로그인한 계정, git: git 설정의 user.name */
  source: 'github' | 'git';
}

/** 접두사로 쓸 사용자 이름: gh에 로그인한 GitHub 계정(네트워크 없이 gh 설정에서), 없으면 영어로 된 git user.name */
export function detectUserName(repo?: string, o: { gh?: { command: string; args?: string[] } } = {}): DetectedUserName | null {
  const ghCmd = o.gh ?? { command: 'gh' };
  const gh = spawnSync(ghCmd.command, [...(ghCmd.args ?? []), 'config', 'get', 'user', '-h', 'github.com'], { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
  const login = !gh.error && gh.status === 0 ? prefixFromName(gh.stdout.trim()) : null;
  if (login) return { value: login, source: 'github' };
  const r = repo ? gitRaw(repo, ['config', '--get', 'user.name']) : gitRaw(os.homedir(), ['config', '--global', '--get', 'user.name']);
  const name = r.code === 0 ? prefixFromName(r.stdout.trim()) : null;
  return name ? { value: name, source: 'git' } : null;
}
