import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { isTerminal, LEASE_STALE_MS, planPrune, removeRunWorktree, STATUS_LABEL } from '@hq/core';
import { CliError, openContext } from '../context.js';
import { displayWidth, padDisplay } from './doctor.js';

export const PRUNE_HELP = `사용법: hq prune [--project <ID>] [--yes]

끝난 실행(완료, 취소, 실패) 가운데 worktree 폴더가 남아 있는 것을 git worktree에서 제거합니다.
기본은 지울 목록만 보여 줍니다. 진행 중인 실행의 worktree는 건드리지 않습니다. 브랜치는 남깁니다.

옵션:
  -y, --yes        실제로 제거합니다
  --project <ID>   이 프로젝트의 실행만`;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function pruneCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { yes: { type: 'boolean', short: 'y' }, project: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(PRUNE_HELP);
    return 0;
  }
  const { store, paths } = openContext();
  try {
    const projectId = values.project;
    if (projectId !== undefined && !store.getProject(projectId)) {
      throw new CliError(`프로젝트가 없습니다: ${projectId} (hq project list)`);
    }
    const allRuns = store.listRunsWithWorktree();
    // 프로젝트를 제한해도 다른 프로젝트의 진행 중인 경로는 보호한다.
    const runs = projectId === undefined ? allRuns : allRuns.filter((run) => run.projectId === projectId || !isTerminal(run.status));
    const { targets, skipped } = planPrune(runs, {
      projects: (id) => store.getProject(id),
      exists: existsSync,
      isAlive,
      now: Date.now(),
      leaseStaleMs: LEASE_STALE_MS,
    });
    console.log(targets.length ? `정리할 worktree ${targets.length}개:` : '정리할 worktree가 없습니다.');
    const projectWidth = Math.max(10, ...targets.map(({ run }) => displayWidth(run.projectId)));
    const statusWidth = Math.max(...targets.map(({ run }) => displayWidth(STATUS_LABEL[run.status])));
    for (const { run, worktreePath } of targets) {
      console.log(`  ${run.id}  ${padDisplay(run.projectId, projectWidth)}  ${padDisplay(STATUS_LABEL[run.status], statusWidth)}  ${worktreePath}`);
    }
    if (skipped.length) {
      console.log(`건너뜀 ${skipped.length}개:`);
      for (const { run, worktreePath, reason } of skipped) {
        console.log(`  ${run.id}  ${worktreePath} — ${reason}`);
      }
    }
    if (!targets.length) return 0;
    if (!values.yes) {
      console.log(`실제로 지우려면: hq prune --yes${projectId === undefined ? '' : ` --project ${projectId}`}`);
      return 0;
    }

    let removed = 0;
    let failed = 0;
    for (const { run, repoPath, worktreePath } of targets) {
      const current = store.getRun(run.id);
      if (!current || !isTerminal(current.status)) continue;
      const result = removeRunWorktree(repoPath, worktreePath, paths.worktrees);
      if (result.ok) {
        removed++;
        console.log(`제거함: ${run.id}  ${worktreePath}`);
      } else {
        failed++;
        console.log(`실패: ${run.id}  ${worktreePath} — ${result.error}`);
      }
    }
    console.log(`${removed}개 제거, ${failed}개 실패. 브랜치는 남겨 두었습니다.`);
    return failed ? 1 : 0;
  } finally {
    store.close();
  }
}
