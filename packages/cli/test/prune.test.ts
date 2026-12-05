import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addWorktreeDetached, appPaths, git, headCommit, parseProjectConfig, STATUS_LABEL, Store, type Run } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import * as gitHelpers from '../../core/src/git.js';
import { pruneCommand } from '../src/commands/prune.js';
import { CliError } from '../src/context.js';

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
    const { repo, add, store, log, output } = fixture();
    const finished = add('finished', 'cancelled');
    const active = add('active', 'implementing');
    add('protected-repo', 'done', 'p', repo);
    git(repo, 'branch', 'finished-branch');
    git(repo, 'worktree', 'add', finished, 'finished-branch');
    addWorktreeDetached(repo, active, headCommit(repo));
    const before = store.listRunsWithWorktree();
    const gitCalls = vi.spyOn(gitHelpers, 'gitRaw');
    expect(await pruneCommand([])).toBe(0);
    expect(output()).toMatch(new RegExp(`finished\\s+p\\s+${STATUS_LABEL.cancelled}\\s+`));
    expect(output()).toContain(finished);
    expect(output()).not.toContain(active);
    expect(output()).toContain('건너뜀 1개:');
    expect(output()).toContain('저장소 본체 경로라 건드리지 않습니다');
    expect(output()).toContain('실제로 지우려면: hq prune --yes');
    expect(gitCalls).not.toHaveBeenCalled();
    expect([finished, active].every(existsSync)).toBe(true);

    log.mockClear();
    expect(await pruneCommand(['--yes'])).toBe(0);
    expect(output()).toContain(`제거함: finished  ${finished}`);
    expect(output()).toContain('1개 제거, 0개 실패. 브랜치는 남겨 두었습니다.');
    expect(existsSync(finished)).toBe(false);
    expect(existsSync(active)).toBe(true);
    const registered = git(repo, 'worktree', 'list', '--porcelain');
    expect(registered).toContain(active.replaceAll('\\', '/'));
    expect(registered).not.toContain(finished.replaceAll('\\', '/'));
    expect(git(repo, 'branch', '--list', 'finished-branch')).toContain('finished-branch');
    expect(store.listRunsWithWorktree()).toEqual(before);
    expect(store.eventsAfter('finished', 0)).toEqual([]);

    log.mockClear();
    expect(await pruneCommand([])).toBe(0);
    expect(output()).toContain('정리할 worktree가 없습니다.');
  });

  it('filters by project while protecting paths used by another project', async () => {
    const { add, output } = fixture();
    const selected = add('selected', 'done');
    const other = add('other-finished', 'done', 'other');
    const shared = add('shared', 'done');
    add('other-active', 'implementing', 'other', shared);
    for (const p of [selected, other, shared]) mkdirSync(p, { recursive: true });
    expect(await pruneCommand(['--project', 'p'])).toBe(0);
    expect(output()).toContain('hq prune --yes --project p');
    expect(output()).toContain('진행 중인 실행 other-active가 같은 경로를 씁니다');
    expect(output()).not.toContain(other);
    expect(await pruneCommand(['--project', 'p', '-y'])).toBe(0);
    expect(existsSync(selected)).toBe(false);
    expect([other, shared].every(existsSync)).toBe(true);
  });

  it('checks the current status before removal and reports failures with exit code 1', async () => {
    const { hqHome, add, store, output } = fixture();
    const changed = add('changed', 'done');
    const outside = add('outside', 'failed', 'p', path.join(hqHome, 'outside'));
    for (const p of [changed, outside]) mkdirSync(p, { recursive: true });
    const current = store.getRun('changed')!;
    const getRun = Store.prototype.getRun;
    const reread = vi.spyOn(Store.prototype, 'getRun').mockImplementation(function (this: Store, id) {
      return id === 'changed' ? { ...current, status: 'implementing' } : getRun.call(this, id);
    });
    expect(await pruneCommand(['--yes'])).toBe(1);
    expect(reread).toHaveBeenCalledWith('changed');
    expect([changed, outside].every(existsSync)).toBe(true);
    expect(output()).toContain(`실패: outside  ${outside}`);
    expect(output()).toContain('0개 제거, 1개 실패.');
  });

  it('rejects an unknown project with a CliError carrying exit code 2', async () => {
    fixture();
    await expect(pruneCommand(['--project', 'nope'])).rejects.toBeInstanceOf(CliError);
    await expect(pruneCommand(['--project', 'nope'])).rejects.toMatchObject({ exitCode: 2 });
  });
});
