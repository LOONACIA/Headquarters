import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isTerminal } from './engine/machine.js';
import { gitRaw, removeWorktree } from './git.js';
import type { Run } from './store.js';

export interface PruneTarget { run: Run; repoPath: string; worktreePath: string }
export interface PruneSkip { run: Run; worktreePath: string; reason: string }
export interface PrunePlan { targets: PruneTarget[]; skipped: PruneSkip[] }

function comparablePath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(a: string, b: string): boolean {
  return comparablePath(a) === comparablePath(b);
}

function isInside(root: string, p: string): boolean {
  const rel = path.relative(comparablePath(root), comparablePath(p));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function planPrune(
  runs: readonly Run[],
  deps: {
    projects: (id: string) => { repoPath: string } | undefined;
    exists: (p: string) => boolean;
    isAlive: (pid: number) => boolean;
    now: number;
    leaseStaleMs: number;
  },
): PrunePlan {
  const targets: PruneTarget[] = [];
  const skipped: PruneSkip[] = [];
  const activeRuns = runs.filter((run) => !isTerminal(run.status));
  const targetPaths = new Set<string>();
  for (const run of runs) {
    const { worktreePath } = run;
    if (!isTerminal(run.status) || !worktreePath || !deps.exists(worktreePath)) continue;

    const active = activeRuns.find((r) => r.worktreePath && samePath(r.worktreePath, worktreePath));
    const project = active ? undefined : deps.projects(run.projectId);
    let reason: string;
    if (active) {
      reason = `진행 중인 실행 ${active.id}가 같은 경로를 씁니다`;
    } else if (!project) {
      reason = `프로젝트 ${run.projectId}를 찾을 수 없습니다`;
    } else if (samePath(worktreePath, project.repoPath) || isInside(worktreePath, project.repoPath)) {
      reason = '저장소 본체 경로라 건드리지 않습니다';
    } else if (run.ownerPid && run.heartbeatAt != null && deps.now - run.heartbeatAt < deps.leaseStaleMs && deps.isAlive(run.ownerPid)) {
      reason = `프로세스 pid ${run.ownerPid}가 아직 정리 중입니다`;
    } else {
      const key = comparablePath(worktreePath);
      if (!targetPaths.has(key)) {
        targets.push({ run, repoPath: project.repoPath, worktreePath });
        targetPaths.add(key);
      }
      continue;
    }
    skipped.push({ run, worktreePath, reason });
  }
  return { targets, skipped };
}

export interface PruneRemoval { ok: boolean; method: 'git' | 'unregistered' | 'none'; error?: string }

function removalFailure(message: string): PruneRemoval {
  return { ok: false, method: 'none', error: message.replace(/\s+/g, ' ').trim().slice(0, 300) };
}

/** `git worktree list --porcelain -z`의 항목: 경로와 잠김 여부 (locked 줄의 이유) */
function worktreeEntries(out: string): { path: string; locked?: string }[] {
  const entries: { path: string; locked?: string }[] = [];
  let cur: { path: string; locked?: string } | undefined;
  for (const field of out.split('\0')) {
    if (field.startsWith('worktree ')) entries.push((cur = { path: field.slice('worktree '.length) }));
    else if (cur && (field === 'locked' || field.startsWith('locked '))) cur.locked = field.slice('locked'.length).trim();
  }
  return entries;
}

/**
 * 끝난 실행의 worktree를 지운다.
 * `git worktree remove --force`는 쓰지 않는다. Windows에서 정션(설치 명령이 만든 node_modules 링크 등)을 따라가
 * worktree 바깥의 파일까지 지운다 (git.ts removeWorktree). 링크 자체만 지우는 removeWorktree로 지우고,
 * git이 하던 거부(저장소 본체, 잠긴 worktree)는 여기서 직접 한다.
 */
export function removeRunWorktree(repoPath: string, worktreePath: string, managedRoot: string): PruneRemoval {
  try {
    if (samePath(worktreePath, repoPath) || isInside(worktreePath, repoPath)) return removalFailure('저장소 본체 경로라 지우지 않습니다');
    const listed = gitRaw(repoPath, ['worktree', 'list', '--porcelain', '-z']);
    if (listed.code !== 0) return removalFailure(listed.stderr || 'git worktree 목록을 읽을 수 없습니다');
    const entry = worktreeEntries(listed.stdout).find((e) => samePath(e.path, worktreePath));
    if (entry?.locked !== undefined) return removalFailure(`worktree가 잠겨 있어 지우지 않습니다 (locked${entry.locked ? `: ${entry.locked}` : ''})`);
    if (!entry) {
      const outside = 'git worktree에 등록되지 않았고 앱 worktree 폴더 밖이라 지우지 않습니다';
      if (!isInside(managedRoot, worktreePath)) return removalFailure(outside);
      if (existsSync(worktreePath) && !isInside(realpathSync(managedRoot), realpathSync(worktreePath))) return removalFailure(outside);
    }
    removeWorktree(repoPath, worktreePath);
    if (existsSync(worktreePath)) return removalFailure('worktree 폴더가 남아 있습니다');
    return { ok: true, method: entry ? 'git' : 'unregistered' };
  } catch (error) {
    return removalFailure(error instanceof Error ? error.message : String(error));
  }
}
