// M5: 운영 — 취소, 사용 한도 대기와 재개, 단계 시간 제한, PR 완료 (설계 9절, 11절)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CANCEL_REASON, Engine, git, gitRaw, runBrief, type PrCallOptions, type PrCreateRequest, type PrDriver, type PrView } from '@hq/core';
import { DESIGN, harness, summarize, type Harness } from './harness.js';

const OTHER_PID = 424_242;

/** 다른 hq 프로세스의 엔진 (같은 DB, 다른 pid) */
function otherProcess(h: Harness): Engine {
  return new Engine({ store: h.store, adapters: {}, paths: h.engine.paths, pid: OTHER_PID, isAlive: (pid) => pid === process.pid || pid === OTHER_PID });
}

async function untilCalled(fake: { requests: unknown[] }, n = 1): Promise<void> {
  for (let i = 0; i < 200 && fake.requests.length < n; i++) await new Promise((r) => setTimeout(r, 25));
  expect(fake.requests.length).toBeGreaterThanOrEqual(n);
}

async function toFinalGate(h: Harness): Promise<string> {
  const run = h.engine.createRun('sample', '수량 세기');
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  const r = await h.engine.advance(run.id);
  expect(r.gate).toBe('final');
  return run.id;
}

describe('취소', { timeout: 30_000 }, () => {
  it('진행하는 프로세스가 없으면(게이트) 바로 취소하고 worktree만 정리한다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '수량 세기');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id); // 최종 게이트까지
    const before = h.store.getRun(run.id)!;
    expect(before.status).toBe('awaiting_final_approval');

    expect(otherProcess(h).requestCancel(run.id)).toEqual({ state: 'cancelled' });
    const after = h.store.getRun(run.id)!;
    expect(after.status).toBe('cancelled');
    expect(after.statusReason).toBe(CANCEL_REASON);
    expect(existsSync(before.worktreePath!)).toBe(false);
    expect(git(h.t.repo, 'branch', '--list', before.branch!)).toContain(before.branch!);
    // 다시 불러도 그대로
    expect(otherProcess(h).requestCancel(run.id)).toEqual({ state: 'finished', status: 'cancelled' });
  });

  it('다른 프로세스가 진행 중이면 요청을 남기고, 그 프로세스가 에이전트를 멈춘 뒤 취소한다', async () => {
    const h = harness({ implement: () => ({ hang: true }) });
    const run = h.engine.createRun('sample', '수량 세기');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const advancing = h.engine.advance(run.id);
    await untilCalled(h.codex);

    const r = otherProcess(h).requestCancel(run.id);
    expect(r).toEqual({ state: 'requested', ownerPid: process.pid });
    expect(h.store.getRun(run.id)!.cancelRequestedAt).not.toBeNull();

    const result = await advancing;
    expect(result.status).toBe('cancelled');
    const after = h.store.getRun(run.id)!;
    expect(after.status).toBe('cancelled');
    expect(after.ownerPid).toBeNull();
    expect(existsSync(after.worktreePath!)).toBe(false);
    const stages = h.store.listStages(run.id);
    expect(stages.at(-1)).toMatchObject({ kind: 'implement', status: 'interrupted' });
    expect(h.store.listAttempts(run.id).at(-1)).toMatchObject({ outcome: 'cancelled' });
    expect(summarize(h.events).slice(-2)).toEqual(['end:implement:interrupted', 'status:cancelled']);
  });

  it('같은 프로세스의 엔진이면 바로 멈춘다', async () => {
    const h = harness({ design: () => ({ hang: true }) });
    const run = h.engine.createRun('sample', '수량 세기');
    const advancing = h.engine.advance(run.id);
    await untilCalled(h.claude);
    expect(h.engine.requestCancel(run.id).state).toBe('requested');
    expect((await advancing).status).toBe('cancelled');
  });

  it('진행하던 프로세스가 취소 요청을 처리하지 못하고 죽으면, 다음에 이어 갈 때 취소한다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '수량 세기');
    await h.engine.advance(run.id);
    // 요청만 남은 상태 (예: hq cancel --wait 0 뒤 그 프로세스가 죽음)
    h.store.updateRun(run.id, { cancelRequestedAt: new Date().toISOString() });
    const r = await h.reopen().advance(run.id);
    expect(r.status).toBe('cancelled');
  });

  it('걷어낸 비교 실험의 단독 실행: 끝나지 않은 기록은 이어 갈 때 취소하고, 끝난 기록은 그대로 둔다 (설계 결정 49)', async () => {
    const h = harness();
    const config = h.store.getProject('sample')!.config;
    h.store.insertRun({ id: '20261206-0501', projectId: 'sample', goal: '수량 세기', kind: 'solo', config });
    h.store.insertRun({ id: '20261206-0502', projectId: 'sample', goal: '수량 세기', kind: 'solo', config });
    h.store.updateRun('20261206-0502', { status: 'done', statusReason: '채점 끝' });

    const r = await h.engine.advance('20261206-0501');
    expect(r).toMatchObject({ status: 'cancelled', reason: '단독 실행(비교 실험)은 더 이상 지원하지 않습니다' });
    expect(h.codex.requests).toHaveLength(0);
    expect(h.claude.requests).toHaveLength(0);
    expect(await h.engine.advance('20261206-0502')).toMatchObject({ status: 'done' });
    expect(h.store.getRun('20261206-0502')!.statusReason).toBe('채점 끝');
  });
});

describe('사용 한도', { timeout: 30_000 }, () => {
  it('재개 시각까지 기다렸다가 같은 단계부터 이어 간다 (재시도 횟수 차감 없음)', async () => {
    const h = harness({
      design: (_req, call) => (call === 1 ? { outcome: 'limit', limit: { resetAt: Date.now() + 1_200, detail: '5시간 한도에 닿음' } } : { structured: DESIGN }),
    });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    const r1 = await h.engine.advance(run.id);
    expect(r1.status).toBe('paused_usage_limit');
    const paused = h.store.getRun(run.id)!;
    expect(paused.pausedFrom).toBe('designing');
    expect(paused.pausedUntil).toBeGreaterThan(Date.now());

    // 재개 시각 전에는 advance해도 그대로
    expect((await h.engine.advance(run.id)).status).toBe('paused_usage_limit');
    expect(await h.engine.waitForResume(run.id, { marginMs: 0, pollMs: 50 })).toBe('ready');
    // 재개 시각 전에는 돌아오지 않는다
    expect(Date.now()).toBeGreaterThanOrEqual(paused.pausedUntil!);
    const r2 = await h.engine.advance(run.id);
    expect(r2.gate).toBe('design');
    expect(h.claude.requests).toHaveLength(2);
    const types = h.events.map((e) => e.type);
    expect(types).toContain('limit.paused');
    expect(types).toContain('limit.resumed');
    expect(h.store.countStageErrors(run.id, 'design', 1)).toBe(0);
  });

  it('이미 지난 재개 시각은 모르는 것으로 보고 사람이 재개하게 한다', async () => {
    const h = harness({ design: () => ({ outcome: 'limit', limit: { resetAt: Date.now() - 60_000, detail: '한도' } }) });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)!.pausedUntil).toBeNull();
    expect(await h.engine.waitForResume(run.id)).toBe('manual');
  });

  it('기다리는 동안 취소하면 changed, 신호를 받으면 aborted', async () => {
    const h = harness({ design: () => ({ outcome: 'limit', limit: { resetAt: Date.now() + 60_000, detail: '한도' } }) });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: [] }); // 넘기지 않고 쉬는 경우
    const run = h.engine.createRun('sample', '수량 세기');
    await h.engine.advance(run.id);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    expect(await h.engine.waitForResume(run.id, { signal: ac.signal, pollMs: 20 })).toBe('aborted');

    const waiting = h.engine.waitForResume(run.id, { pollMs: 20 });
    expect(otherProcess(h).requestCancel(run.id)).toEqual({ state: 'cancelled' });
    expect(await waiting).toBe('changed');
  });
});

describe('단계 시간 제한', { timeout: 30_000 }, () => {
  it('구현이 시간 제한을 넘기면 단계 오류로 1회 다시 하고, 또 넘기면 사람에게 넘긴다', async () => {
    const h = harness({ implement: () => ({ hang: true }) }, { timeouts: { implementSec: 1 } as never });
    const run = h.engine.createRun('sample', '수량 세기');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const r = await h.engine.advance(run.id);
    expect(r.gate).toBe('escalation');
    const after = h.store.getRun(run.id)!;
    expect(after.escalation).toMatchObject({ kind: 'stage_error', from: 'implementing' });
    expect(after.statusReason).toContain('시간 초과');
    expect(after.implRetries).toBe(0);
    expect(h.codex.requests).toHaveLength(2);
    // 두 번째는 첫 세션을 이어 간다
    expect(h.codex.requests[1]!.resumeSessionId).toBe('codex-session-1');
    expect(h.store.listAttempts(run.id).filter((a) => a.role === 'implement').map((a) => a.outcome)).toEqual(['timeout', 'timeout']);
  });
});

describe('준비', { timeout: 30_000 }, () => {
  it('준비(작업 사본 만들기)가 두 번 실패하면 접수 상태로 남기지 않고 길드장을 부르고, 고친 뒤 같은 단계를 다시 시키면 이어 간다', async () => {
    const h = harness();
    h.store.updateProject('sample', { defaultBranch: 'trunk' }); // 기본 브랜치 이름이 바뀐 것처럼
    const { id } = h.engine.createRun('sample', '의뢰');
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'escalated', gate: 'escalation' });
    const run = h.store.getRun(id)!;
    expect(run.escalation).toMatchObject({ kind: 'stage_error', from: 'queued' });
    expect(run.statusReason).toMatch(/^준비 작업이 2번 실패했습니다: .*trunk/);
    expect(run.worktreePath).toBeNull();
    expect(h.engine.escalationOptions(id)).toEqual(['retry_stage', 'cancel']);
    expect(h.store.listStages(id).filter((s) => s.kind === 'prepare').map((s) => s.status)).toEqual(['failed', 'failed']);
    // 밖에서 붙인 쪽(hq wait)에도 길드장 호출로 보인다
    expect(runBrief(h.store, run)).toMatchObject({ gate: 'escalation', stop: { kind: 'gate' }, reason: run.statusReason });

    h.store.updateProject('sample', { defaultBranch: 'main' });
    h.engine.submitDecision(id, 'escalation', { action: 'retry_stage' });
    expect((await h.engine.advance(id)).gate).toBe('design');
    expect(h.store.getRun(id)!.worktreePath).toBeTruthy();
  });
});

// ---------- PR 완료 ----------
class FakePr implements PrDriver {
  finds: string[] = [];
  creates: (PrCreateRequest & { body: string })[] = [];
  existing: string | null = null;
  failCreate = 0;
  async find(_repo: string, head: string, _gh: string | undefined, _o: PrCallOptions): Promise<string | null> {
    this.finds.push(head);
    return this.existing;
  }
  async create(req: PrCreateRequest, _o: PrCallOptions): Promise<string> {
    if (this.failCreate > 0) {
      this.failCreate--;
      throw new Error('gh pr create 실패 (종료 코드 1): HTTP 502');
    }
    this.creates.push({ ...req, body: readFileSync(req.bodyFile, 'utf8') });
    return 'https://github.com/example/cart/pull/7';
  }
  views: string[] = [];
  state: PrView = { state: 'open', at: null };
  async view(_repo: string, url: string, _o: PrCallOptions): Promise<PrView> {
    this.views.push(url);
    return this.state;
  }
}

/** 로컬 bare 저장소를 origin으로 */
function addOrigin(h: Harness, push = true): string {
  const bare = path.join(h.t.root, 'origin.git');
  git(h.t.root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(h.t.repo, 'remote', 'add', 'origin', bare);
  if (push) git(h.t.repo, 'push', '-q', 'origin', 'main');
  return bare;
}

describe('PR 완료', { timeout: 30_000 }, () => {
  it('브랜치를 push하고 PR을 만든 뒤, worktree는 정리하고 브랜치는 남긴다', async () => {
    const pr = new FakePr();
    const h = harness({}, {}, undefined, { pr });
    const bare = addOrigin(h);
    const id = await toFinalGate(h);
    expect(h.engine.finalGateInfo(id)).toMatchObject({ completion: 'merge', remote: bare });
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    const r = await h.engine.advance(id);
    expect(r.status).toBe('done');
    const run = h.store.getRun(id)!;
    expect(run.prUrl).toBe('https://github.com/example/cart/pull/7');
    expect(run.statusReason).toContain('PR을 만들었습니다');
    // 원격에 브랜치가 있고 내용이 같다
    expect(git(bare, 'rev-parse', `refs/heads/${run.branch}`)).toBe(git(h.t.repo, 'rev-parse', run.branch!));
    // 사용자의 main은 그대로, 브랜치는 남고 worktree는 정리
    expect(git(h.t.repo, 'rev-list', '--count', 'main')).toBe('1');
    expect(git(h.t.repo, 'branch', '--list', run.branch!)).toContain(run.branch!);
    expect(existsSync(run.worktreePath!)).toBe(false);
    expect(pr.creates).toHaveLength(1);
    const c = pr.creates[0]!;
    expect(c).toMatchObject({ base: 'main', head: run.branch, title: 'feat(cart): 장바구니 상품 개수' });
    expect(c.githubRepo).toBeUndefined(); // 로컬 bare는 GitHub가 아님
    expect(c.body).toContain('| AC-1 | ✓ pass | itemCount(items)는 qty 합계를 돌려준다 |');
    // 의뢰서는 저장소에 없으므로 본문에 접어 넣는다
    expect(c.body).toContain(`\n${DESIGN.specMarkdown.trim()}\n`);
    expect(c.body).not.toContain('.headquarters');
    expect(c.body).toContain('검사: test ✓');
    expect(h.events.some((e) => e.type === 'pr.created' && e.url === run.prUrl)).toBe(true);
  });

  it('프로젝트 기본이 pr이어도 최종 결재에서 머지를 고를 수 있다', async () => {
    const pr = new FakePr();
    const h = harness({}, { completion: 'pr' }, undefined, { pr });
    addOrigin(h);
    const id = await toFinalGate(h);
    expect(h.engine.finalGateInfo(id).completion).toBe('pr');
    h.engine.submitDecision(id, 'final', { action: 'merge' });
    expect((await h.engine.advance(id)).status).toBe('done');
    expect(pr.finds).toHaveLength(0);
    expect(git(h.t.repo, 'log', '-1', '--format=%s', 'main')).toBe('feat(cart): 장바구니 상품 개수');
  });

  it('PR 본문에서도 이 컴퓨터의 경로(앱 데이터·홈)를 가린다', async () => {
    const pr = new FakePr();
    const h = harness({}, {}, undefined, { pr });
    addOrigin(h);
    const run = h.engine.createRun('sample', `수량 세기 (로그: ${path.join(h.t.hqHome, 'logs')})`);
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'final', { action: 'pr' });
    expect((await h.engine.advance(run.id)).status).toBe('done');
    const body = pr.creates[0]!.body;
    expect(body).toContain(`수량 세기 (로그: ${path.join('<앱 데이터>', 'logs')})`);
    expect(body.toLowerCase()).not.toContain(h.t.hqHome.toLowerCase());
  });

  it('원격이 없으면 최종 결재에 머문다', async () => {
    const h = harness({}, {}, undefined, { pr: new FakePr() });
    const id = await toFinalGate(h);
    expect(h.engine.finalGateInfo(id).remote).toBeNull();
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    const r = await h.engine.advance(id);
    expect(r.gate).toBe('final');
    expect(r.reason).toContain('원격 저장소(origin)가 없어');
  });

  it('작업을 시작한 커밋이 원격에 없으면 PR을 만들지 않고, push한 뒤 다시 고르면 만든다', async () => {
    const pr = new FakePr();
    const h = harness({}, {}, undefined, { pr });
    addOrigin(h);
    writeFileSync(path.join(h.t.repo, 'NOTE.md'), 'push하지 않은 커밋\n');
    git(h.t.repo, 'add', '-A');
    git(h.t.repo, 'commit', '-q', '-m', 'local only');
    const id = await toFinalGate(h);
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    const r = await h.engine.advance(id);
    expect(r.gate).toBe('final');
    expect(r.reason).toContain('origin/main에 없습니다. 기본 브랜치(main)를 먼저 push하세요');
    expect(pr.creates).toHaveLength(0);

    git(h.t.repo, 'push', '-q', 'origin', 'main');
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    expect((await h.engine.advance(id)).status).toBe('done');
    expect(pr.creates).toHaveLength(1);
  });

  it('이미 열린 PR이 있으면 새로 만들지 않고 그 PR을 쓴다', async () => {
    const pr = new FakePr();
    pr.existing = 'https://github.com/example/cart/pull/3';
    const h = harness({}, {}, undefined, { pr });
    addOrigin(h);
    const id = await toFinalGate(h);
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    await h.engine.advance(id);
    expect(h.store.getRun(id)!.prUrl).toBe('https://github.com/example/cart/pull/3');
    expect(pr.creates).toHaveLength(0);
  });

  it('PR 만들기가 두 번 실패하면 사람에게 넘기고, 최종 결재로 돌아가 머지를 고를 수 있다', async () => {
    const pr = new FakePr();
    pr.failCreate = 2;
    const h = harness({}, {}, undefined, { pr });
    addOrigin(h);
    const id = await toFinalGate(h);
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    const r = await h.engine.advance(id);
    expect(r.gate).toBe('escalation');
    expect(h.store.getRun(id)!.escalation).toMatchObject({ kind: 'merge', from: 'completing' });
    expect(h.engine.escalationOptions(id)).toEqual(['retry_stage', 'final', 'cancel']);
    expect(h.store.getRun(id)!.statusReason).toContain('HTTP 502');

    h.engine.submitDecision(id, 'escalation', { action: 'final' });
    expect((await h.engine.advance(id)).gate).toBe('final');
    h.engine.submitDecision(id, 'final', { action: 'merge' });
    expect((await h.engine.advance(id)).status).toBe('done');
    expect(h.store.getRun(id)!.prUrl).toBeNull();
  });

  it('사람에게 넘긴 뒤 같은 단계를 다시 시키면 PR을 만든다', async () => {
    const pr = new FakePr();
    pr.failCreate = 2;
    const h = harness({}, {}, undefined, { pr });
    addOrigin(h);
    const id = await toFinalGate(h);
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    await h.engine.advance(id);
    h.engine.submitDecision(id, 'escalation', { action: 'retry_stage' });
    expect((await h.engine.advance(id)).status).toBe('done');
    expect(h.store.getRun(id)!.prUrl).toContain('/pull/7');
    expect(gitRaw(h.t.repo, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main']).code).toBe(0);
  });
});

describe('PR 따라가기', { timeout: 30_000 }, () => {
  /** PR로 끝낸 실행 */
  async function prRun(pr: FakePr): Promise<{ h: Harness; id: string }> {
    const h = harness({}, {}, undefined, { pr });
    addOrigin(h);
    const id = await toFinalGate(h);
    h.engine.submitDecision(id, 'final', { action: 'pr' });
    expect((await h.engine.advance(id)).status).toBe('done');
    return { h, id };
  }

  it('만든 PR은 열림으로 적고, 머지되면 한 번만 알린 뒤 더 보지 않는다. 실행의 updated_at은 그대로', async () => {
    const pr = new FakePr();
    const { h, id } = await prRun(pr);
    const done = h.store.getRun(id)!;
    expect(done).toMatchObject({ prState: 'open', prStateAt: null });
    expect(done.prCheckedAt).not.toBeNull();
    // 방금 만들어 확인한 PR은 간격이 지나기 전에 다시 보지 않는다
    expect(await h.engine.followPrs()).toEqual([]);
    expect(pr.views).toHaveLength(0);

    pr.state = { state: 'merged', at: '2026-12-08T02:00:00Z' };
    expect(await h.engine.followPrs({ force: true })).toEqual([{ runId: id, state: 'merged', changed: true }]);
    const merged = h.store.getRun(id)!;
    expect(merged).toMatchObject({ status: 'done', prState: 'merged', prStateAt: '2026-12-08T02:00:00Z', updatedAt: done.updatedAt });
    expect(h.events.filter((e) => e.type === 'pr.state')).toEqual([{ type: 'pr.state', url: done.prUrl, state: 'merged', at: '2026-12-08T02:00:00Z' }]);
    // 머지된 PR은 사람이 불러도 다시 묻지 않는다
    expect(await h.engine.followPrs({ force: true })).toEqual([]);
    expect(pr.views).toHaveLength(1);
  });

  /** 이 기능 전의 실행처럼 상태와 확인 시각을 지운다 */
  const forget = (h: Harness, id: string) =>
    (h.store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): unknown } } }).db.prepare('UPDATE runs SET pr_state = NULL, pr_checked_at = NULL WHERE id = ?').run(id);

  it('상태를 모르던 PR(이 기능 전에 만든 것)이 열려 있으면 적기만 하고 알리지 않는다. gh가 실패하면 상태는 두고 까닭을 적은 뒤 간격까지 다시 부르지 않는다', async () => {
    const pr = new FakePr();
    const { h, id } = await prRun(pr);
    forget(h, id);
    expect(await h.engine.followPrs()).toEqual([{ runId: id, state: 'open', changed: true }]);
    expect(h.store.getRun(id)!.prState).toBe('open');
    expect(h.events.some((e) => e.type === 'pr.state')).toBe(false);

    const view = pr.view.bind(pr);
    pr.view = async (...a) => {
      await view(...a);
      throw new Error('gh pr view 실패 (종료 코드 1): HTTP 401');
    };
    forget(h, id);
    const calls = pr.views.length;
    const [r] = await h.engine.followPrs();
    expect(r).toMatchObject({ runId: id, changed: false, error: expect.stringContaining('HTTP 401') });
    expect(h.store.getRun(id)).toMatchObject({ prState: null, prCheckError: expect.stringContaining('HTTP 401') });
    // 실패한 시도도 간격에 넣는다: 1분마다 도는 주기 확인이 실패하는 gh를 매번 부르지 않게
    expect(await h.engine.followPrs()).toEqual([]);
    expect(pr.views.length).toBe(calls + 1);

    pr.view = view;
    expect(await h.engine.followPrs({ force: true })).toEqual([{ runId: id, state: 'open', changed: true }]);
    expect(h.store.getRun(id)!.prCheckError).toBeNull();
  });

  it('두 확인이 겹치면 늦게 읽은 열림이 먼저 적힌 머지를 되돌리지 않고, 먼저 적힌 열림 위에는 새로 읽은 머지를 적는다 (알림은 한 번)', async () => {
    const pr = new FakePr();
    const { h, id } = await prRun(pr);
    const at = '2026-12-08T02:00:00Z';
    const other = (state: 'open' | 'merged') => h.store.setPrState(id, { checkedAt: new Date().toISOString(), expected: null, state, ...(state === 'merged' ? { stateAt: at } : {}) });
    // 이쪽은 열림을 읽는 사이에 다른 확인이 머지를 적었다
    forget(h, id);
    pr.view = async () => (other('merged'), { state: 'open', at: null });
    expect(await h.engine.followPrs({ force: true })).toEqual([{ runId: id, state: 'merged', changed: false }]);
    expect(h.store.getRun(id)).toMatchObject({ prState: 'merged', prStateAt: at });

    // 이쪽은 머지를 읽는 사이에 다른 확인이 (머지 전에 읽은) 열림을 적었다
    forget(h, id);
    pr.view = async () => (other('open'), { state: 'merged', at });
    expect(await h.engine.followPrs({ force: true })).toEqual([{ runId: id, state: 'merged', changed: true }]);
    expect(h.store.getRun(id)).toMatchObject({ prState: 'merged', prStateAt: at });
    expect(h.events.filter((e) => e.type === 'pr.state')).toEqual([{ type: 'pr.state', url: h.store.getRun(id)!.prUrl, state: 'merged', at }]);

    // 열림으로 적힌 것을 다시 읽는 사이에 다른 확인이 머지를 적었다: 돌려주는 것은 적힌 머지
    forget(h, id);
    h.store.setPrState(id, { checkedAt: new Date().toISOString(), expected: null, state: 'open' });
    pr.view = async () => (h.store.setPrState(id, { checkedAt: new Date().toISOString(), expected: 'open', state: 'merged', stateAt: at }), { state: 'open', at: null });
    expect(await h.engine.followPrs({ force: true })).toEqual([{ runId: id, state: 'merged', changed: false }]);

    // 이쪽 gh가 실패하는 사이에 다른 확인이 머지를 적었다: 더 보지 않는 PR에 "읽지 못함"을 남기지 않는다
    forget(h, id);
    pr.view = async () => {
      other('merged');
      throw new Error('gh pr view 실패: 시간 초과 (30초)');
    };
    expect(await h.engine.followPrs({ force: true })).toMatchObject([{ runId: id, changed: false, error: expect.stringContaining('시간 초과') }]);
    expect(h.store.getRun(id)).toMatchObject({ prState: 'merged', prCheckError: null });
  });
});
