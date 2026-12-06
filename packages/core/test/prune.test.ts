import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addWorktreeDetached, git, headCommit, LEASE_STALE_MS, parseProjectConfig,
  planPrune, removeRunWorktree, Store, type Run,
} from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';

const config = parseProjectConfig({});
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function fixture() {
  const store = Store.open(':memory:');
  cleanups.push(() => store.close());
  const repoPath = path.resolve('repos', 'main');
  for (const id of ['p', 'other']) {
    store.insertProject({ id, name: id, repoPath: id === 'p' ? repoPath : repoPath + '-other', defaultBranch: 'main', config });
  }
  const add = (id: string, patch: Partial<Pick<Run, 'status' | 'worktreePath' | 'ownerPid' | 'heartbeatAt'>> = {}, projectId = 'p') => {
    store.insertRun({ id, projectId, goal: id, config });
    return store.updateRun(id, { status: 'done', worktreePath: path.resolve('worktrees', id), ...patch });
  };
  const now = LEASE_STALE_MS * 2;
  const plan = () => planPrune(store.listRunsWithWorktree(), {
    projects: (id) => store.getProject(id),
    exists: (p) => path.basename(p) !== 'missing',
    isAlive: (pid) => pid === 123,
    now,
    leaseStaleMs: LEASE_STALE_MS,
  });
  return { add, plan, repoPath, store, now };
}

describe('planPrune', () => {
  it('includes only terminal runs with existing worktrees and deduplicates paths', () => {
    const { add, plan } = fixture();
    const done = add('done');
    const cancelled = add('cancelled', { status: 'cancelled' });
    const failed = add('failed', { status: 'failed' });
    add('duplicate', { worktreePath: done.worktreePath });
    add('missing');
    add('no-path', { worktreePath: null });
    for (const status of ['implementing', 'awaiting_final_approval', 'escalated', 'paused_usage_limit'] as const) {
      add(status, { status });
    }
    const result = plan();
    expect(result.targets.map(({ run }) => run.id)).toEqual([done.id, cancelled.id, failed.id]);
    expect(result.skipped).toEqual([]);
  });

  it('protects shared paths, repository paths and fresh leases', () => {
    const { add, plan, repoPath, now } = fixture();
    const shared = path.resolve('worktrees', 'Shared');
    add('active', { status: 'implementing', worktreePath: shared });
    const alias = process.platform === 'win32' ? shared.toUpperCase().replaceAll('\\', '/') + '/' : shared + '/';
    add('overlap', { worktreePath: alias });
    add('repo', { worktreePath: repoPath });
    add('parent', { worktreePath: path.dirname(repoPath) });
    add('recent', { ownerPid: 123, heartbeatAt: now - 1 });
    add('old', { ownerPid: 123, heartbeatAt: now - LEASE_STALE_MS });
    add('dead', { ownerPid: 456, heartbeatAt: now - 1 });
    const result = plan();
    expect(result.targets.map(({ run }) => run.id)).toEqual(['old', 'dead']);
    expect(Object.fromEntries(result.skipped.map(({ run, reason }) => [run.id, reason]))).toEqual({
      overlap: '진행 중인 실행 active가 같은 경로를 씁니다',
      repo: '저장소 본체 경로라 건드리지 않습니다',
      parent: '저장소 본체 경로라 건드리지 않습니다',
      recent: '프로세스 pid 123가 아직 정리 중입니다',
    });
  });

  it('queries all recorded paths in creation order and filters by project', () => {
    const { add, store } = fixture();
    const ids = Array.from({ length: 61 }, (_, i) => `run-${i}`);
    for (const [i, id] of ids.entries()) {
      add(id, { status: i === 0 ? 'implementing' : 'done' });
      store.db.prepare('UPDATE runs SET created_at = ? WHERE id = ?').run(new Date(i * 1000).toISOString(), id);
    }
    add('other-run', {}, 'other');
    add('no-path', { worktreePath: null });
    expect(store.listRunsWithWorktree().map((run) => run.id)).toEqual([...ids, 'other-run']);
    expect(store.listRunsWithWorktree({ projectId: 'p' }).map((run) => run.id)).toEqual(ids);
    expect(store.listRunsWithWorktree({ projectId: 'other' }).map((run) => run.id)).toEqual(['other-run']);
  });
});

describe('removeRunWorktree', { timeout: 30_000 }, () => {
  function repoFixture() {
    const t = makeTempRepo({ 'README.md': 'test' });
    cleanups.push(t.cleanup);
    return { ...t, managed: path.join(t.hqHome, 'worktrees') };
  }

  it('removes a registered worktree through git and leaves a locked worktree intact', () => {
    const { repo, managed } = repoFixture();
    const wt = path.join(managed, 'p', 'finished');
    const locked = path.join(managed, 'p', 'locked');
    addWorktreeDetached(repo, wt, headCommit(repo));
    addWorktreeDetached(repo, locked, headCommit(repo));
    git(repo, 'worktree', 'lock', locked);
    expect(removeRunWorktree(repo, wt, managed)).toEqual({ ok: true, method: 'git' });
    expect(existsSync(wt)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('finished');
    const result = removeRunWorktree(repo, locked, managed);
    expect(result).toMatchObject({ ok: false, method: 'none', error: expect.stringMatching(/locked/i) });
    expect(result.error?.length).toBeLessThanOrEqual(300);
    expect(existsSync(path.join(locked, 'README.md'))).toBe(true);
  });

  it('작업 사본 안의 링크(정션)가 가리키는 바깥 파일은 지우지 않는다 (설치 명령이 만든 node_modules 링크 등)', () => {
    const { repo, hqHome, managed } = repoFixture();
    const wt = path.join(managed, 'p', 'linked');
    addWorktreeDetached(repo, wt, headCommit(repo));
    const shared = path.join(hqHome, 'shared-cache');
    mkdirSync(shared, { recursive: true });
    writeFileSync(path.join(shared, 'keep.txt'), 'keep');
    symlinkSync(shared, path.join(wt, 'node_modules'), 'junction');
    expect(removeRunWorktree(repo, wt, managed)).toEqual({ ok: true, method: 'git' });
    expect(existsSync(wt)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('linked');
    expect(existsSync(path.join(shared, 'keep.txt'))).toBe(true);
  });

  it('저장소 본체는 지우지 않는다', () => {
    const { repo, managed } = repoFixture();
    expect(removeRunWorktree(repo, repo, managed)).toMatchObject({ ok: false, method: 'none' });
    expect(existsSync(path.join(repo, 'README.md'))).toBe(true);
  });

  it('only deletes unregistered folders inside the managed root and requires a readable Git list', () => {
    const { repo, hqHome, managed } = repoFixture();
    const inside = path.join(managed, 'p', 'orphan');
    const outside = path.join(hqHome, 'outside');
    for (const folder of [inside, outside]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, 'file'), 'test');
    }
    expect(removeRunWorktree(path.join(repo, 'missing'), inside, managed)).toMatchObject({ ok: false, method: 'none' });
    expect(existsSync(inside)).toBe(true);
    expect(removeRunWorktree(repo, inside, managed)).toEqual({ ok: true, method: 'unregistered' });
    expect(existsSync(inside)).toBe(false);
    expect(removeRunWorktree(repo, outside, managed)).toMatchObject({ ok: false, method: 'none' });
    expect(existsSync(outside)).toBe(true);
  });
});
