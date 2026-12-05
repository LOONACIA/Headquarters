import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPaths, parseProjectConfig, Store, type Project } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { projectCommand, projectListItem } from '../src/commands/project.js';

const configured = parseProjectConfig({
  checks: [{ name: 'build', command: 'npm run build' }, { name: 'test', command: 'npm test' }],
  devServer: { command: 'npm run dev', url: 'http://localhost:5199/' },
  setupCommand: 'npm ci',
  completion: 'pr',
});
const defaults = parseProjectConfig({});
const configuredSummary = { checks: ['build', 'test'], hasDevServer: true, completion: 'pr' };
const defaultSummary = { checks: [], hasDevServer: false, completion: 'merge' };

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
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  return { ...t, log };
}

function insertProjects(t: ReturnType<typeof fixture>) {
  const a = { id: 'a', name: 'Alpha', repoPath: t.repo, defaultBranch: 'main' };
  const b = { id: 'b', name: 'Beta', repoPath: path.join(t.repo, 'beta'), defaultBranch: 'trunk' };
  const store = Store.open(appPaths(t.hqHome).db);
  try {
    store.insertProject({ ...b, config: defaults });
    store.insertProject({ ...a, config: configured });
  } finally {
    store.close();
  }
  return { a, b };
}

describe('projectListItem', () => {
  const fields = { id: 'a', name: 'Alpha', repoPath: '/repo', defaultBranch: 'main' };

  it.each([
    { config: configured, summary: configuredSummary },
    { config: defaults, summary: defaultSummary },
  ])('returns only the public fields in order for $summary.completion', ({ config, summary }) => {
    const project: Project = { ...fields, config, createdAt: 'created', updatedAt: 'updated' };
    const item = projectListItem(project);
    expect(item).toEqual({ ...fields, config: summary });
    expect(Object.keys(item)).toEqual(['id', 'name', 'repoPath', 'defaultBranch', 'config']);
    expect(Object.keys(item.config)).toEqual(['checks', 'hasDevServer', 'completion']);
  });
});

describe('hq project list', () => {
  it('prints exactly [] for an empty JSON list', async () => {
    const { log } = fixture();
    expect(await projectCommand(['list', '--json'])).toBe(0);
    expect(log.mock.calls).toEqual([['[]']]);
  });

  it('prints one JSON array with project summaries sorted by id', async () => {
    const t = fixture();
    const { a, b } = insertProjects(t);
    expect(await projectCommand(['list', '--json'])).toBe(0);
    expect(t.log).toHaveBeenCalledTimes(1);
    const expected = [{ ...a, config: configuredSummary }, { ...b, config: defaultSummary }];
    expect(JSON.parse(t.log.mock.calls[0]![0])).toEqual(expected);
    expect(t.log).toHaveBeenCalledWith(JSON.stringify(expected, null, 2));
  });

  it('prints the existing empty-state message by default', async () => {
    const { log } = fixture();
    expect(await projectCommand(['list'])).toBe(0);
    expect(log.mock.calls).toEqual([['등록된 프로젝트가 없습니다. 대상 저장소에서 hq project add를 실행하세요.']]);
  });

  it('prints the existing text summary for each project by default', async () => {
    const t = fixture();
    const { a, b } = insertProjects(t);
    expect(await projectCommand(['list'])).toBe(0);
    expect(t.log.mock.calls).toEqual([
      [`${'a'.padEnd(16)} ${a.repoPath}  (기본 브랜치 main, 검사 2개)`],
      [`${'b'.padEnd(16)} ${b.repoPath}  (기본 브랜치 trunk, 검사 0개)`],
    ]);
  });
});
