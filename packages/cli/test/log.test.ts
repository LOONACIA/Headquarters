import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPaths, parseProjectConfig, Store, type Run } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { logCommand } from '../src/commands/status.js';
import { formatStored } from '../src/format.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function tempRepo() {
  const t = makeTempRepo({ 'README.md': 'test' });
  cleanups.push(t.cleanup);
  vi.stubEnv('HQ_HOME', t.hqHome);
  return t;
}

function fixture(status: Run['status'] = 'done') {
  const t = tempRepo();
  const store = Store.open(appPaths(t.hqHome).db);
  cleanups.push(() => store.close());
  const config = parseProjectConfig({});
  store.insertProject({ id: 'p', name: 'p', repoPath: t.repo, defaultBranch: 'main', config });
  for (const id of ['target', 'other']) {
    store.insertRun({ id, projectId: 'p', goal: id, config });
    store.updateRun(id, { status });
  }
  const insert = (runId: string, message: string) => store.insertEvent(runId, { type: 'log', level: 'info', message });
  const first = insert('target', 'e1');
  insert('other', 'other-1');
  const second = insert('target', 'e2');
  insert('other', 'other-2');
  const third = insert('target', 'e3');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const output = () => log.mock.calls.map(([line]) => line);
  return { store, insert, events: [first, second, third], output };
}

describe('hq log', () => {
  const header = '실행 target · target\n';

  it('prints the tail before following new events until the run ends', async () => {
    const { store, insert, events, output } = fixture('implementing');
    const initial = [header, ...events.slice(-2).map(formatStored)];
    const following = logCommand(['target', '--tail', '2', '--follow']);
    const initialOutput = output();
    const added = insert('target', 'e4');
    store.updateRun('target', { status: 'done' });

    expect(await following).toBe(0);
    expect(initialOutput).toEqual(initial);
    expect(output()).toEqual([...initial, formatStored(added)]);
  }, 10_000);
});
