import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { appPaths, parseProjectConfig, Store, type Run } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { logCommand, parseTail } from '../src/commands/status.js';
import { CliError } from '../src/context.js';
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

describe('parseTail', () => {
  it.each([['1', 1], ['3', 3], ['05', 5]])('parses %j as %i', (raw, n) => {
    expect(parseTail(raw)).toBe(n);
  });

  it.each(['', '0', '-1', '+3', '1.5', '1e3', 'abc', ' 3', '9007199254740992'])('rejects %j', (raw) => {
    expect(() => parseTail(raw)).toThrow(expect.objectContaining({
      constructor: CliError,
      exitCode: 2,
      message: `--tail에는 양의 정수를 적으세요 (받은 값: ${raw})`,
    }));
  });
});

describe('hq log', () => {
  const header = '실행 target · target\n';

  it('prints the header and the last two events for the selected run in order', async () => {
    const { events, output } = fixture();
    expect(await logCommand(['target', '--tail', '2'])).toBe(0);
    expect(output()).toEqual([header, ...events.slice(-2).map(formatStored)]);
  });

  it.each(['3', '4'])('prints all events for the selected run with --tail %s', async (n) => {
    const { events, output } = fixture();
    expect(await logCommand(['target', '--tail', n])).toBe(0);
    expect(output()).toEqual([header, ...events.map(formatStored)]);
  });

  it('prints exactly two JSON lines using the existing event format', async () => {
    const { events, output } = fixture();
    expect(await logCommand(['target', '--tail', '2', '--json'])).toBe(0);
    expect(output().map((line) => JSON.parse(line))).toEqual(
      events.slice(-2).map(({ id, ts, event }) => ({ id, ts, ...event })),
    );
  });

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

  it.each([
    ['--tail', '0'], ['--tail=-1'], ['--tail', '-1'], ['--tail', 'abc'], ['--tail', '1.5'], ['--tail'],
  ].map((args) => ({ args })))('rejects $args before opening the database', async ({ args }) => {
    const { hqHome } = tempRepo();
    const open = vi.spyOn(Store, 'open');
    expect(existsSync(appPaths(hqHome).db)).toBe(false);
    await expect(logCommand(args)).rejects.toMatchObject({
      constructor: CliError,
      exitCode: 2,
      message: expect.stringMatching(/^--tail에는 양의 정수를 적으세요/),
    });
    expect(open).not.toHaveBeenCalled();
  });
});
