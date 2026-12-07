// 거래처 지우기: 끝나지 않은 의뢰가 있으면 거절, 끝나면 앱의 기록만 지운다 (저장소 폴더와 브랜치는 그대로)
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appPaths, git, parseProjectConfig, projectRemovalBlockers, removeProject } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { harness } from './harness.js';

describe('거래처 지우기', { timeout: 60_000 }, () => {
  it('끝나지 않은 의뢰가 있으면 거절하고, 모두 끝나면 기록·남은 작업 사본·의뢰 폴더를 지운다', async () => {
    const h = harness();
    const paths = appPaths(h.t.hqHome);
    // 끝까지 머지한 의뢰
    const done = h.engine.createRun('sample', '장바구니에 전체 수량을 세는 itemCount를 추가해 줘');
    await h.engine.advance(done.id);
    h.engine.submitDecision(done.id, 'design', { action: 'approve' });
    await h.engine.advance(done.id);
    h.engine.submitDecision(done.id, 'final', { action: 'merge' });
    expect((await h.engine.advance(done.id)).status).toBe('done');
    // 최종 결재를 기다리는 의뢰가 있으면 지우지 않는다
    const open = h.engine.createRun('sample', '장바구니에 전체 수량을 세는 itemCount를 추가해 줘');
    await h.engine.advance(open.id);
    h.engine.submitDecision(open.id, 'design', { action: 'approve' });
    await h.engine.advance(open.id);
    const openRun = h.store.getRun(open.id);
    expect(openRun?.status).toBe('awaiting_final_approval');
    expect(projectRemovalBlockers(h.store, 'sample').map((r) => r.id)).toEqual([open.id]);
    expect(() => removeProject(h.store, paths, 'sample')).toThrow(/끝나지 않은 실행 1건/);
    expect(h.store.getProject('sample')).toBeDefined();
    expect(h.store.getRun(done.id)).toBeDefined();

    // 정리하지 못하고 끝난 의뢰처럼: 작업 사본을 남긴 채 실패로
    h.store.transition(open.id, 'awaiting_final_approval', 'failed');
    const wt = openRun?.worktreePath as string;
    const branch = openRun?.branch as string;
    expect(existsSync(wt)).toBe(true);
    expect(existsSync(paths.run(done.id).root)).toBe(true);
    // 다른 거래처의 기록은 남는다
    const other = makeTempRepo({ 'README.md': 'x' });
    h.store.insertProject({ id: 'other', name: 'other', repoPath: other.repo, defaultBranch: 'main', config: parseProjectConfig({}) });
    const keep = h.store.insertRun({ id: 'keep-1', projectId: 'other', goal: '남는 의뢰', config: parseProjectConfig({}) });

    const r = removeProject(h.store, paths, 'sample');
    expect(r).toMatchObject({ runs: 2, worktrees: 1, warnings: [] });
    expect(h.store.getProject('sample')).toBeUndefined();
    for (const id of [done.id, open.id]) {
      expect(h.store.getRun(id)).toBeUndefined();
      expect(h.store.listStages(id)).toEqual([]);
      expect(h.store.listAttempts(id)).toEqual([]);
      expect(h.store.eventsAfter(id)).toEqual([]);
      expect(existsSync(paths.run(id).root)).toBe(false);
    }
    expect(existsSync(wt)).toBe(false);
    // 저장소와 브랜치는 그대로 (머지한 의뢰의 커밋, 실패한 의뢰의 브랜치)
    expect(git(h.t.repo, 'branch', '--list', branch).trim()).not.toBe('');
    expect(git(h.t.repo, 'log', '--merges', '--oneline').trim()).not.toBe('');
    expect(git(h.t.repo, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(h.store.getRun(keep.id)).toBeDefined();
    expect(() => removeProject(h.store, paths, 'sample')).toThrow(/없는 프로젝트/);
    other.cleanup();
  });
});
