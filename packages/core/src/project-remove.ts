// 거래처 지우기: 앱이 가진 그 거래처의 기록만 지운다. 저장소 폴더와 브랜치는 건드리지 않는다.
import { existsSync, readdirSync, rmdirSync } from 'node:fs';
import { removeTree } from './attachments.js';
import path from 'node:path';
import { isTerminal } from './engine/machine.js';
import type { AppPaths } from './paths.js';
import { removeRunWorktree } from './prune.js';
import type { Project, Run, Store } from './store.js';

export interface ProjectRemoval {
  project: Project;
  /** 지운 의뢰 수 (예전 비교 실험의 단독 실행 기록 포함) */
  runs: number;
  /** 지운 작업 사본 수 */
  worktrees: number;
  /** 지우지 못하고 남긴 것 (작업 사본, 폴더) */
  warnings: string[];
}

/** 거래처를 지울 수 없게 하는 의뢰: 진행 중, 순서 대기, 결재·길드장 호출을 기다리는 것 */
export function projectRemovalBlockers(store: Store, projectId: string): Run[] {
  return store.listRuns({ projectId, limit: 100_000 }).filter((r) => !isTerminal(r.status));
}

export function removeProject(store: Store, paths: AppPaths, projectId: string): ProjectRemoval {
  const project = store.getProject(projectId);
  if (!project) throw new Error(`없는 프로젝트입니다: ${projectId}`);
  const blockers = projectRemovalBlockers(store, projectId);
  if (blockers.length) {
    const ids = blockers.slice(0, 5).map((r) => r.id).join(', ');
    throw new Error(`끝나지 않은 실행 ${blockers.length}건이 있어 지울 수 없습니다 (${ids}${blockers.length > 5 ? ' …' : ''}). 취소하거나 끝낸 뒤에 지우세요`);
  }
  const runs = store.listRuns({ projectId, limit: 100_000 });
  const warnings: string[] = [];
  let worktrees = 0;
  // 끝났지만 정리하지 못한 작업 사본 (머지 뒤 정리 실패 등)
  for (const run of runs) {
    if (!run.worktreePath || !existsSync(run.worktreePath)) continue;
    const r = removeRunWorktree(project.repoPath, run.worktreePath, paths.worktrees);
    if (r.ok) worktrees++;
    else warnings.push(`작업 사본을 지우지 못함 ${run.worktreePath}: ${r.error}`);
  }
  const runIds = store.deleteProject(projectId);
  for (const id of runIds) {
    const dir = paths.run(id).root;
    try {
      // 의뢰 폴더(프롬프트, 에이전트 기록, 감정 증거)에는 링크가 없다. 지울 때 링크를 따라가지 않는다.
      // 첨부 사본(결정 65)은 읽기 전용이라 removeTree로 (Node 24의 rmSync는 지우지 못함)
      removeTree(dir);
    } catch (e) {
      warnings.push(`실행 폴더를 지우지 못함 ${dir}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // 비어 있는 거래처 작업 사본 폴더
  const wtRoot = path.dirname(paths.worktree(projectId, 'x'));
  try {
    if (existsSync(wtRoot) && readdirSync(wtRoot).length === 0) rmdirSync(wtRoot);
  } catch {
    /* 남아도 됨 */
  }
  return { project, runs: runIds.length, worktrees, warnings };
}
