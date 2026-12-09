// 차례 잇기 (설계 결정 62): 앞 실행이 머지된 뒤에 그 위에서 시작한다. 그때까지는 아무것도 쓰지 않고 접수 상태로 기다린다
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADOPT_MIN_AGE_MS, git, markDesktopAlive, runBrief, runsToAdopt, STALL_AFTER_MS, type PrCallOptions, type PrCreateRequest, type PrDriver, type PrView } from '@hq/core';
import { harness, type Harness } from './harness.js';

class FakePr implements PrDriver {
  state: PrView = { state: 'open', at: null };
  async find(_repo: string, _head: string, _gh: string | undefined, _o: PrCallOptions): Promise<string | null> {
    return null;
  }
  async create(_req: PrCreateRequest, _o: PrCallOptions): Promise<string> {
    return 'https://github.com/example/cart/pull/7';
  }
  async view(_repo: string, _url: string, _o: PrCallOptions): Promise<PrView> {
    return this.state;
  }
}

/** 설계 결재까지 가서 승인하고 최종 결재에서 고른 대로 끝낸다 */
async function finish(h: Harness, id: string, action: 'merge' | 'pr'): Promise<void> {
  expect((await h.engine.advance(id)).gate).toBe('design');
  h.engine.submitDecision(id, 'design', { action: 'approve' });
  expect((await h.engine.advance(id)).gate).toBe('final');
  h.engine.submitDecision(id, 'final', { action });
  expect((await h.engine.advance(id)).status).toBe('done');
}

/** 앞 실행을 기다리는 동안: 접수 상태 그대로, 아무 단계도 하지 않고, 소유권도 남기지 않는다 */
async function expectWaiting(h: Harness, id: string, after: string): Promise<void> {
  const requests = h.claude.requests.length;
  expect(await h.engine.advance(id)).toEqual({ runId: id, status: 'queued', after });
  expect(h.store.listStages(id)).toEqual([]);
  expect(h.store.getRun(id)).toMatchObject({ status: 'queued', ownerPid: null, afterRunId: after, worktreePath: null, baseCommit: null });
  expect(h.claude.requests).toHaveLength(requests);
}

describe('차례 잇기', { timeout: 60_000 }, () => {
  it('앞 실행이 로컬 머지로 끝나면 그 머지가 들어간 기본 브랜치에서 시작한다', async () => {
    const h = harness();
    const a = h.engine.createRun('sample', '수량 세기');
    const b = h.engine.createRun('sample', '수량 표시', { after: a.id.slice(0, 8) });
    expect(b.afterRunId).toBe(a.id);
    expect(h.events).toContainEqual({ type: 'run.status', status: 'queued', after: a.id });

    await expectWaiting(h, b.id, a.id);
    await finish(h, a.id, 'merge');
    const merged = git(h.t.repo, 'rev-parse', 'main');
    expect((await h.engine.advance(b.id)).gate).toBe('design');
    expect(h.store.getRun(b.id)).toMatchObject({ baseCommit: merged, afterRunId: a.id });
    expect(git(h.store.getRun(b.id)!.worktreePath!, 'rev-parse', 'HEAD')).toBe(merged);
  });

  it('앞 실행이 PR로 끝나면 PR이 머지된 것을 본 뒤 원격 기본 브랜치에서 시작한다 (사용자의 기본 브랜치는 그대로)', async () => {
    const pr = new FakePr();
    const h = harness({}, {}, undefined, { pr });
    const bare = path.join(h.t.root, 'origin.git');
    git(h.t.root, 'init', '-q', '--bare', '-b', 'main', bare);
    git(h.t.repo, 'remote', 'add', 'origin', bare);
    git(h.t.repo, 'push', '-q', 'origin', 'main');
    const local = git(h.t.repo, 'rev-parse', 'main');

    const a = h.engine.createRun('sample', '수량 세기');
    const b = h.engine.createRun('sample', '수량 표시', { after: a.id });
    await finish(h, a.id, 'pr');
    // PR이 열려 있는 동안은 기다린다
    expect(h.store.getRun(a.id)!.prState).toBe('open');
    await expectWaiting(h, b.id, a.id);
    expect(runBrief(h.store, h.store.getRun(b.id)!).after).toEqual({ id: b.afterRunId, state: 'waiting', on: 'pr' });

    // 의뢰인이 원격에서 PR을 머지함 (앞 실행의 브랜치가 원격 main으로)
    const branch = h.store.getRun(a.id)!.branch!;
    git(h.t.repo, 'push', '-q', 'origin', `${branch}:main`);
    pr.state = { state: 'merged', at: '2026-12-09T05:00:00Z' };
    await h.engine.followPrs({ force: true });
    expect((await h.engine.advance(b.id)).gate).toBe('design');
    expect(h.store.getRun(b.id)!.baseCommit).toBe(git(h.t.repo, 'rev-parse', branch));
    expect(git(h.t.repo, 'rev-parse', 'main')).toBe(local);
  });

  it('앞 실행이 머지되지 않고 끝나면 사람에게 넘기고, 앞 실행 없이 지금 시작하게 할 수 있다', async () => {
    const h = harness();
    const a = h.engine.createRun('sample', '수량 세기');
    const b = h.engine.createRun('sample', '수량 표시', { after: a.id });
    const c = h.engine.createRun('sample', '수량 정렬', { after: a.id });
    await h.engine.cancel(a.id);
    // 머지되지 않고 끝난 실행 뒤에는 새로 붙일 수 없다
    expect(() => h.engine.createRun('sample', '또 하나', { after: a.id })).toThrow(/머지되지 않고 끝났습니다/);

    const r = await h.engine.advance(b.id);
    expect(r).toMatchObject({ status: 'escalated', gate: 'escalation' });
    expect(h.store.getRun(b.id)!.escalation).toEqual({ from: 'queued', kind: 'after' });
    expect(h.engine.escalationOptions(b.id)).toEqual(['start_now', 'cancel']);
    expect(h.store.listStages(b.id)).toEqual([]);

    h.engine.submitDecision(b.id, 'escalation', { action: 'start_now' });
    expect((await h.engine.advance(b.id)).gate).toBe('design');
    expect(h.store.getRun(b.id)).toMatchObject({ afterRunId: null, baseCommit: git(h.t.repo, 'rev-parse', 'main') });

    // 접수 상태에서 기다리지 않고 시작: 앞 실행을 떼고 한 번만
    const d = h.engine.createRun('sample', '수량 합치기', { after: b.id });
    expect(h.engine.startNow(d.id).afterRunId).toBeNull();
    expect(() => h.engine.startNow(d.id)).toThrow();
    expect((await h.engine.advance(d.id)).gate).toBe('design');
    // 같은 앞 실행을 기다리던 다른 실행도 따로 넘어간다
    expect((await h.engine.advance(c.id)).gate).toBe('escalation');
  });

  it('없는 실행·다른 프로젝트의 실행은 앞 실행으로 받지 않는다', () => {
    const h = harness();
    h.store.insertProject({ id: 'other', name: 'other', repoPath: path.join(h.t.root, 'other'), defaultBranch: 'main', config: h.store.getProject('sample')!.config });
    const o = h.engine.createRun('other', '다른 일');
    expect(() => h.engine.createRun('sample', '수량 표시', { after: 'nope' })).toThrow(/찾을 수 없거나/);
    expect(() => h.engine.createRun('sample', '수량 표시', { after: o.id })).toThrow(/같은 프로젝트/);
    expect(h.store.listRuns({ projectId: 'sample' })).toEqual([]);
  });

  it('앞 실행을 기다리는 실행은 열린 앱이 맡을 것도, 멈춘 것도 아니다', () => {
    const h = harness();
    const a = h.engine.createRun('sample', '수량 세기');
    const b = h.engine.createRun('sample', '수량 표시', { after: a.id });
    const later = Date.now() + Math.max(ADOPT_MIN_AGE_MS, STALL_AFTER_MS) + 1_000;
    expect(runsToAdopt(h.store, later).map((r) => r.id)).toEqual([a.id]);
    markDesktopAlive(h.store, process.pid, later, []);
    expect(runBrief(h.store, h.store.getRun(a.id)!, later).stop?.kind).toBe('stalled');
    expect(runBrief(h.store, h.store.getRun(b.id)!, later)).toMatchObject({ stop: null, after: { id: a.id, state: 'waiting', on: 'run' } });
  });
});
