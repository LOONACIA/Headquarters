// 데스크톱 백엔드의 브랜치 이름: 길드 기본 규칙, 거래처 규칙(따르기·따로), 설계 결재의 이름과 고친 이름 확인.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appPaths, git, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents } from '../src/backend/fake-agents.js';
import { HqService } from '../src/backend/service.js';

beforeAll(() => {
  process.env.HQ_FAKE_DELAY_MS = '0';
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function setup() {
  const t = makeTempRepo({ 'README.md': '# 샘플\n' });
  const paths = appPaths(t.hqHome);
  const store = Store.open(paths.db);
  const service = new HqService({ store, paths, adapters: createFakeAgents(), version: '0.0.0-test', fakeAgents: true, concurrency: 1, push: () => {}, engine: { isAlive: (pid: number) => pid === process.pid } });
  cleanups.push(async () => {
    await service.close();
    store.close();
    t.cleanup();
  });
  return { t, store, service };
}

describe('데스크톱 백엔드의 브랜치 이름', { timeout: 60_000 }, () => {
  it('길드 규칙과 거래처 규칙, 설계 결재의 이름과 고친 이름', async () => {
    const { t, service } = setup();
    expect(await service.call('app.branchNaming', {})).toEqual({ prefix: 'ai', value: '', date: false });
    await expect(service.call('app.setBranchNaming', { naming: { prefix: 'custom', value: 'Team X', date: false } })).rejects.toThrow(/소문자/);
    expect(await service.call('app.setBranchNaming', { naming: { prefix: 'custom', value: 'team', date: true } })).toEqual({ prefix: 'custom', value: 'team', date: true });
    expect(await service.call('app.branchNaming', {})).toEqual({ prefix: 'custom', value: 'team', date: true });

    const draft = await service.call('projects.inspect', { path: t.repo });
    const project = await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
    expect(project.config.branch).toBeNull();
    // 거래처에서 따로: 저장할 때 검사
    await expect(service.call('projects.update', { id: project.id, config: { branch: { prefix: 'user', value: '', date: false } } })).rejects.toThrow(/접두사를 적어/);
    expect((await service.call('projects.update', { id: project.id, config: { branch: { prefix: 'none', value: '', date: false } } })).config.branch).toEqual({ prefix: 'none', value: '', date: false });
    // 다시 길드 설정 따르기
    expect((await service.call('projects.update', { id: project.id, config: { branch: null } })).config.branch).toBeNull();

    // 길드 규칙(team + 날짜)으로 만든 이름을 설계 결재에 보여 준다
    const run = await service.call('runs.create', { projectId: project.id, goal: '가짜 파일을 만들어 줘' });
    await service.driver.whenIdle();
    const detail = await service.call('runs.get', { runId: run.id });
    if (detail.gateView?.gate !== 'design') throw new Error('설계 결재가 아님');
    expect(detail.gateView.branch).toMatchObject({ fixed: false, naming: { prefix: 'custom', value: 'team', date: true } });
    expect(detail.gateView.branch.name).toMatch(/^team\/\d{8}-fake-request$/);

    git(t.repo, 'branch', 'fix');
    expect((await service.call('runs.checkBranch', { runId: run.id, branch: 'main' })).problem).toMatch(/기본 브랜치/);
    expect((await service.call('runs.checkBranch', { runId: run.id, branch: 'fix/new-name' })).problem).toMatch(/'fix' 브랜치가 있어/);
    expect((await service.call('runs.checkBranch', { runId: run.id, branch: 'bugfix/new-name' })).problem).toBeNull();
    await expect(service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve', branch: 'main' } })).rejects.toThrow(/브랜치 이름: 기본 브랜치/);
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve', branch: 'bugfix/new-name' } });
    await service.driver.whenIdle();
    const after = await service.call('runs.get', { runId: run.id });
    expect(after.run.branch).toBe('bugfix/new-name');
    expect(after.run.status).toBe('awaiting_final_approval');
  });

  it('AI 추천이 기본: 가짜 설계 담당이 고른 종류(안내 파일 → docs)', async () => {
    const { t, service } = setup();
    const draft = await service.call('projects.inspect', { path: t.repo });
    const project = await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
    const run = await service.call('runs.create', { projectId: project.id, goal: '안내 파일을 만들어 줘' });
    await service.driver.whenIdle();
    const detail = await service.call('runs.get', { runId: run.id });
    if (detail.gateView?.gate !== 'design') throw new Error('설계 결재가 아님');
    expect(detail.gateView.branch.name).toBe('docs/fake-request');
  });
});
