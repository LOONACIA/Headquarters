import { existsSync, mkdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addWorktreeDetached, appPaths, git, headCommit, parseProjectConfig, Store, type Run } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import * as gitHelpers from '../../core/src/git.js';
import { pruneCommand } from '../src/commands/prune.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function fixture() {
  const t = makeTempRepo({ 'README.md': 'test' });
  cleanups.push(t.cleanup);
  vi.stubEnv('HQ_HOME', t.hqHome);
  const paths = appPaths(t.hqHome);
  const store = Store.open(paths.db);
  cleanups.push(() => store.close());
  const config = parseProjectConfig({});
  for (const id of ['p', 'other']) {
    store.insertProject({ id, name: id, repoPath: id === 'p' ? t.repo : t.repo + '-other', defaultBranch: 'main', config });
  }
  const add = (id: string, status: Run['status'], projectId = 'p', worktreePath = paths.worktree(projectId, id)) => {
    store.insertRun({ id, projectId, goal: id, config });
    store.updateRun(id, { status, worktreePath });
    return worktreePath;
  };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const output = () => log.mock.calls.map((args) => args.join(' ')).join('\n');
  return { ...t, paths, store, add, log, output };
}

describe('hq prune', { timeout: 30_000 }, () => {
  it('previews results without Git calls and only removes terminal worktrees on confirmation', async () => {
    const { repo, add, store, output } = fixture();
    const finished = add('finished', 'cancelled');
    const active = add('active', 'implementing');
    add('protected-repo', 'done', 'p', repo);
    git(repo, 'branch', 'finished-branch');
    git(repo, 'worktree', 'add', finished, 'finished-branch');
    addWorktreeDetached(repo, active, headCommit(repo));
    const before = store.listRunsWithWorktree();
    const gitCalls = vi.spyOn(gitHelpers, 'gitRaw');
    expect(await pruneCommand([])).toBe(0);
    expect(output()).toContain(finished);
    expect(output()).not.toContain(active);
    expect(gitCalls).not.toHaveBeenCalled();
    expect([finished, active].every(existsSync)).toBe(true);

    expect(await pruneCommand(['--yes'])).toBe(0);
    expect(existsSync(finished)).toBe(false);
    expect(existsSync(active)).toBe(true);
    const registered = git(repo, 'worktree', 'list', '--porcelain');
    expect(registered).toContain(active.replaceAll('\\', '/'));
    expect(registered).not.toContain(finished.replaceAll('\\', '/'));
    expect(git(repo, 'branch', '--list', 'finished-branch')).toContain('finished-branch');
    expect(store.listRunsWithWorktree()).toEqual(before);
    expect(store.eventsAfter('finished', 0)).toEqual([]);
  });

  it('filters by project while protecting paths used by another project', async () => {
    const { add, output } = fixture();
    const selected = add('selected', 'done');
    const other = add('other-finished', 'done', 'other');
    const shared = add('shared', 'done');
    add('other-active', 'implementing', 'other', shared);
    for (const p of [selected, other, shared]) mkdirSync(p, { recursive: true });
    expect(await pruneCommand(['--project', 'p'])).toBe(0);
    expect(output()).not.toContain(other);
    expect(await pruneCommand(['--project', 'p', '-y'])).toBe(0);
    expect(existsSync(selected)).toBe(false);
    expect([other, shared].every(existsSync)).toBe(true);
  });
});
