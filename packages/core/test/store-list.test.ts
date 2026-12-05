import { parseProjectConfig, Store, type RunStatus } from '@hq/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('Store.listRuns', () => {
  let store: Store;

  beforeEach(() => {
    store = Store.open(':memory:');
    const config = parseProjectConfig({ checks: [] });
    for (const id of ['first', 'second']) {
      store.insertProject({ id, name: id, repoPath: id, defaultBranch: 'main', config });
    }

    const runs = [
      ['done-old', 'first', 'done'],
      ['cancelled', 'first', 'cancelled'],
      ['done-new', 'second', 'done'],
      ['queued-old', 'first', 'queued'],
      ['queued-middle', 'second', 'queued'],
      ['queued-new', 'first', 'queued'],
    ] as const satisfies readonly (readonly [string, string, RunStatus])[];
    const setCreatedAt = store.db.prepare('UPDATE runs SET created_at = ? WHERE id = ?');
    for (const [index, [id, projectId, status]] of runs.entries()) {
      store.insertRun({ id, projectId, goal: id, config });
      store.updateRun(id, { status });
      setCreatedAt.run(new Date(index * 1000).toISOString(), id);
    }
  });

  afterEach(() => store.close());

  it('matches any requested status and can also filter by project', () => {
    const statuses = ['done', 'cancelled'] as const;
    expect(store.listRuns({ statuses }).map((run) => run.id)).toEqual(['done-new', 'cancelled', 'done-old']);
    expect(store.listRuns({ projectId: 'first', statuses }).map((run) => run.id)).toEqual(['cancelled', 'done-old']);
  });

  it('limits results after filtering by status', () => {
    expect(store.listRuns({ statuses: ['done'], limit: 2 }).map((run) => run.id)).toEqual(['done-new', 'done-old']);
  });

  it('returns all runs newest first when statuses are omitted or empty', () => {
    const expected = ['queued-new', 'queued-middle', 'queued-old', 'done-new', 'cancelled', 'done-old'];
    expect(store.listRuns().map((run) => run.id)).toEqual(expected);
    expect(store.listRuns({ statuses: [] }).map((run) => run.id)).toEqual(expected);
  });
});
