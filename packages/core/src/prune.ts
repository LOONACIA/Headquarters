import { existsSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { isTerminal } from './engine/machine.js';
import { gitRaw } from './git.js';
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

export function removeRunWorktree(repoPath: string, worktreePath: string, managedRoot: string): PruneRemoval {
  try {
    const removed = gitRaw(repoPath, ['worktree', 'remove', '--force', path.resolve(worktreePath)]);
    if (removed.code === 0 && !existsSync(worktreePath)) return { ok: true, method: 'git' };

    const listed = gitRaw(repoPath, ['worktree', 'list', '--porcelain', '-z']);
    if (listed.code !== 0) return removalFailure(listed.stderr || 'git worktree 목록을 읽을 수 없습니다');
    const registered = listed.stdout.split('\0').some((field) =>
      field.startsWith('worktree ') && samePath(field.slice('worktree '.length), worktreePath));
    if (registered) return removalFailure(removed.stderr || 'git worktree에 경로가 아직 등록되어 있습니다');
    const outside = 'git worktree에 등록되지 않았고 앱 worktree 폴더 밖이라 지우지 않습니다';
    if (!isInside(managedRoot, worktreePath)) return removalFailure(outside);
    if (existsSync(worktreePath) && !isInside(realpathSync(managedRoot), realpathSync(worktreePath))) {
      return removalFailure(outside);
    }

    rmSync(worktreePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    gitRaw(repoPath, ['worktree', 'prune']);
    if (!existsSync(worktreePath)) return { ok: true, method: 'unregistered' };
    return removalFailure(removed.stderr || 'worktree 폴더가 남아 있습니다');
  } catch (error) {
    return removalFailure(error instanceof Error ? error.message : String(error));
  }
}
