// hq project remove: --yes로 지우기, 터미널이 아니면 --yes 요구, 끝나지 않은 의뢰가 있으면 거절
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPaths, parseProjectConfig, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { projectCommand } from '../src/commands/project.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function fixture(status: 'queued' | 'cancelled') {
  const t = makeTempRepo({ 'README.md': 'test' });
  cleanups.push(t.cleanup);
  vi.stubEnv('HQ_HOME', t.hqHome);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const store = Store.open(appPaths(t.hqHome).db);
  try {
    store.insertProject({ id: 'a', name: 'Alpha', repoPath: t.repo, defaultBranch: 'main', config: parseProjectConfig({}) });
    store.insertRun({ id: 'run-1', projectId: 'a', goal: '의뢰', config: parseProjectConfig({}) });
    if (status === 'cancelled') store.transition('run-1', 'queued', 'cancelled');
  } finally {
    store.close();
  }
  const projects = () => {
    const s = Store.open(appPaths(t.hqHome).db);
    try {
      return s.listProjects().map((p) => p.id);
    } finally {
      s.close();
    }
  };
  return { log, projects };
}

describe('hq project remove', () => {
  it('--yes면 묻지 않고 프로젝트와 의뢰 기록을 지운다', async () => {
    const { log, projects } = fixture('cancelled');
    expect(await projectCommand(['remove', 'a', '--yes'])).toBe(0);
    expect(projects()).toEqual([]);
    expect(log.mock.calls.flat().join('\n')).toMatch(/의뢰 기록 1건.*저장소 폴더와 브랜치는 그대로[\s\S]*지웠습니다: 의뢰 1건/);
  });

  it('터미널이 아니면 --yes를 요구하고 지우지 않는다', async () => {
    const { projects } = fixture('cancelled');
    const tty = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    try {
      await expect(projectCommand(['remove', 'a'])).rejects.toThrow(/--yes/);
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: tty, configurable: true });
    }
    expect(projects()).toEqual(['a']);
  });

  it('끝나지 않은 의뢰가 있거나 없는 프로젝트면 거절한다', async () => {
    const { projects } = fixture('queued');
    await expect(projectCommand(['remove', 'a', '--yes'])).rejects.toThrow(/끝나지 않은 의뢰 1건.*run-1\(queued\)/);
    await expect(projectCommand(['remove', 'nope', '--yes'])).rejects.toThrow(/프로젝트가 없습니다: nope/);
    expect(projects()).toEqual(['a']);
  });
});
