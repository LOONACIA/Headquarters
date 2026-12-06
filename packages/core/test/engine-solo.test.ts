// M6: 비교 실험의 단독 실행 (설계 13절). 같은 base, 목표만 입력, 같은 검사와 검증으로 채점, 머지하지 않음.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { experimentResult, git, type AgentRunRequest, type SoloOutput, type VerifyOutput } from '@hq/core';
import type { FakeHandler } from '@hq/core/testing';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, PASS, summarize, type Harness } from './harness.js';

const GOAL = '장바구니에 전체 수량을 세는 itemCount를 추가해 줘';

const SOLO_DONE: SoloOutput = {
  summary: 'itemCount 추가',
  commitTitle: 'feat(cart): 상품 개수 세기',
  commitBody: '',
  filesChanged: ['src/cart.js', 'test/cart.test.js'],
  testsAdded: ['test/cart.test.js'],
  commandsRun: ['npm.cmd test'],
  concerns: [],
};

/** 설계는 DESIGN, 단독 실행은 itemCount 구현 */
const claude =
  (solo: FakeHandler = () => ({ structured: SOLO_DONE, act: implementItemCount })): FakeHandler =>
  (req, call) =>
    req.role === 'solo' ? solo(req, call) : { structured: DESIGN };

async function untilCalled(fake: { requests: AgentRunRequest[] }, pred: (r: AgentRunRequest) => boolean): Promise<void> {
  for (let i = 0; i < 200 && !fake.requests.some(pred); i++) await new Promise((r) => setTimeout(r, 25));
  expect(fake.requests.some(pred)).toBe(true);
}

/** 파이프라인을 설계 승인 → 최종 결재까지 (merge면 머지까지) */
async function pipeline(h: Harness, final: 'merge' | 'stay' = 'merge'): Promise<string> {
  const run = h.engine.createRun('sample', GOAL);
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  expect((await h.engine.advance(run.id)).gate).toBe('final');
  if (final === 'merge') {
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    expect((await h.engine.advance(run.id)).status).toBe('done');
  }
  return run.id;
}

// 파이프라인과 단독 실행을 모두 돌리므로 전체 테스트와 함께 돌 때 기본 5초를 넘을 수 있다
describe('단독 실행', { timeout: 30_000 }, () => {
  it('같은 base에서 목표만 받아 구현하고, 같은 검증으로 채점한 뒤 끝난다 (머지 안 함)', async () => {
    const h = harness({ design: claude() });
    const pid = await pipeline(h);
    const p = h.store.getRun(pid)!;
    const mainBefore = git(h.t.repo, 'rev-parse', 'main');
    h.events.length = 0;

    const solo = h.engine.createSoloRun(pid);
    expect(solo).toMatchObject({ kind: 'solo', specFrom: pid, soloAgent: 'claude-code', baseCommit: p.baseCommit, status: 'queued', goal: GOAL });
    const r = await h.engine.advance(solo.id);
    expect(r.status).toBe('done');
    expect(summarize(h.events)).toEqual([
      'status:queued',
      'start:prepare',
      'end:prepare:ok',
      'status:implementing',
      'start:baseline',
      'end:baseline:cached',
      'start:implement',
      'end:implement:ok',
      'handoff:build:claude-code>checks',
      'status:checking',
      'start:checks',
      'check:test:true',
      'end:checks:pass',
      'handoff:check_result:checks>antigravity',
      'status:verifying',
      'start:verify',
      'end:verify:pass',
      'verify:2/0/0',
      'handoff:report:antigravity>guild-master',
      'status:done',
    ]);
    expect(h.events).toContainEqual({ type: 'stage.started', stage: 'implement', round: 1, role: 'solo', agent: 'claude-code' });

    // 단독 실행 에이전트: 쓰기 권한, 목표만 (spec과 완료 기준은 주지 않음), 설계+구현 시간
    const req = h.claude.requests.find((x) => x.role === 'solo')!;
    expect(req).toMatchObject({ access: 'workspace-write', timeoutMs: (900 + 2700) * 1000 });
    expect(req.prompt).toContain(GOAL);
    expect(req.prompt).toContain('node --test');
    expect(req.prompt).not.toContain('상품 개수');
    expect(req.prompt).not.toContain('AC-1');
    // 검증은 승인된 기준으로
    const verifyReq = h.agy.requests.at(-1)!;
    expect(verifyReq.cwd).toBe(req.cwd);
    expect(verifyReq.prompt).toContain('itemCount(items)는 qty 합계를 돌려준다');

    // 저장소: 단독 실행 브랜치는 base에서 갈라지고 남는다. main은 그대로, worktree는 정리
    const done = h.store.getRun(solo.id)!;
    // 비교할 파이프라인 브랜치 이름에 -solo
    expect(done.branch).toBe(`${p.branch}-solo`);
    expect(done.branch).toBe('feat/item-count-solo');
    expect(done.statusReason).toBe('채점 끝: 기준 2/2 통과 (fail 0, blocked 0)');
    expect(git(h.t.repo, 'log', '--format=%s', `${p.baseCommit}..${done.branch}`).split('\n')).toEqual(['chore(hq): 장바구니 상품 개수 감정 보고서', SOLO_DONE.commitTitle]);
    // 커밋 형식은 저장소 기록으로만 안내한다 (설계 담당의 안내에는 명세에 맞춘 예시가 있어 주지 않음). 공동 작성자는 단독 실행 에이전트
    expect(req.prompt).toContain('## 커밋 형식');
    expect(req.prompt).toContain('사람이 남긴 최근 커밋 제목입니다');
    expect(req.prompt).not.toContain(DESIGN.commit?.guide);
    expect(git(h.t.repo, 'log', '-1', '--format=%(trailers)', `${done.branch}~1`)).toBe(`Headquarters-Run: ${solo.id}\nCo-Authored-By: Claude <noreply@anthropic.com>`);
    const files = git(h.t.repo, 'ls-tree', '-r', '--name-only', done.branch!).split('\n');
    expect(files).toContain(`${done.runDir}/report-1.json`);
    expect(files.filter((f) => f.endsWith('spec.md') || f.endsWith('acceptance.json'))).toEqual([]);
    expect(git(h.t.repo, 'rev-parse', 'main')).toBe(mainBefore);
    expect(existsSync(done.worktreePath!)).toBe(false);
    const report = JSON.parse(git(h.t.repo, 'show', `${done.branch}:${done.runDir}/report-1.json`)) as Record<string, unknown>;
    expect(report).toMatchObject({ kind: 'solo', agent: 'claude-code', specFrom: pid, verdict: 'pass', next: 'done' });

    // 비교 지표
    const x = experimentResult(h.store, solo.id);
    expect(x).toMatchObject({ soloAgent: 'claude-code', sameSpec: true, sameVerifier: true, sameIsolation: true, notes: [] });
    expect(x.pipeline?.criteria).toEqual({ total: 2, pass: 2, fail: 0, blocked: 0 });
    expect(x.solo).toMatchObject({ criteria: { total: 2, pass: 2, fail: 0, blocked: 0 }, passRate: 1, checksPassed: true, implAttempts: 1, decisions: 0, escalations: 0, specRound: 1 });
    expect(x.pipeline).toMatchObject({ decisions: 2, escalations: 0, implAttempts: 1, specRound: 1 });
    expect(x.solo.agents.map((a) => a.agent).sort()).toEqual(['antigravity', 'claude-code']);
    expect(x.pipeline?.agents.map((a) => a.agent).sort()).toEqual(['antigravity', 'claude-code', 'codex']);
    expect(x.solo.agents.find((a) => a.agent === 'claude-code')?.roles).toEqual(['solo']);
    expect(x.solo.verifier).toMatchObject({ agent: 'antigravity', models: ['antigravity-fake-model'] });
    expect(x.solo.activeMs).toBeGreaterThan(0);
  });

  it('검사가 실패해도 재시도하지 않고 채점한다 (Codex로 단독 실행)', async () => {
    const codexHandler: FakeHandler = (req) =>
      req.role === 'solo'
        ? {
            structured: SOLO_DONE,
            act: (r) => {
              mkdirSync(path.join(r.cwd, 'test'), { recursive: true });
              writeFileSync(path.join(r.cwd, 'test', 'broken.test.js'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('broken', () => assert.equal(1, 2));\n");
            },
          }
        : { structured: IMPLEMENTED, act: implementItemCount };
    const FAIL: VerifyOutput = {
      results: [
        { id: 'AC-1', verdict: 'fail', defect: 'implementation', reason: 'itemCount가 없음', evidence: [] },
        { id: 'AC-2', verdict: 'pass', defect: 'none', reason: '', evidence: [] },
      ],
      notes: '',
    };
    const h = harness({ implement: codexHandler });
    const pid = await pipeline(h, 'stay');
    h.agy.setHandler(() => ({ structured: FAIL }));
    const solo = h.engine.createSoloRun(pid, { agent: 'codex' });
    const r = await h.engine.advance(solo.id);
    expect(r.status).toBe('done');
    const done = h.store.getRun(solo.id)!;
    expect(done).toMatchObject({ implAttempt: 1, implRetries: 0, verifyRound: 1, statusReason: '채점 끝: 기준 1/2 통과 (fail 1, blocked 0)' });
    expect(h.codex.requests.filter((x) => x.role === 'solo')).toHaveLength(1);
    expect(h.codex.requests.at(-1)).toMatchObject({ role: 'solo', access: 'workspace-write' });
    const x = experimentResult(h.store, solo.id);
    expect(x.solo).toMatchObject({ checksPassed: false, passRate: 0.5 });
    // 파이프라인은 최종 결재에서 멈춰 있음
    expect(x.notes).toContain('파이프라인 실행이 아직 끝나지 않았습니다');
  });

  it('판단하지 못한 기준(blocked)은 한 번 다시 검증한다', async () => {
    const h = harness({ design: claude() });
    const pid = await pipeline(h);
    const BLOCKED: VerifyOutput = { results: [PASS.results[0]!, { id: 'AC-2', verdict: 'blocked', defect: 'none', reason: 'total 파일을 찾지 못함', evidence: [] }], notes: '' };
    let n = 0;
    h.agy.setHandler(() => ({ structured: n++ === 0 ? BLOCKED : PASS }));
    const solo = h.engine.createSoloRun(pid);
    h.events.length = 0;
    expect((await h.engine.advance(solo.id)).status).toBe('done');
    expect(summarize(h.events).filter((e) => e.startsWith('verify:'))).toEqual(['verify:1/0/1', 'verify:2/0/0']);
    expect(h.store.getRun(solo.id)).toMatchObject({ verifyRound: 2, statusReason: '채점 끝: 기준 2/2 통과 (fail 0, blocked 0)' });
    expect(h.agy.requests.at(-1)!.prompt).toContain('total 파일을 찾지 못함');
  });

  it('단계 오류가 두 번이면 사람에게: 같은 단계 다시 또는 취소만', async () => {
    let fail = true;
    const h = harness({ design: claude(() => (fail ? { outcome: 'agent_error', error: '연결 끊김' } : { structured: SOLO_DONE, act: implementItemCount })) });
    const pid = await pipeline(h);
    const solo = h.engine.createSoloRun(pid);
    const r = await h.engine.advance(solo.id);
    expect(r).toMatchObject({ status: 'escalated', gate: 'escalation' });
    expect(h.engine.escalationOptions(solo.id)).toEqual(['retry_stage', 'cancel']);
    fail = false;
    h.engine.submitDecision(solo.id, 'escalation', { action: 'retry_stage' });
    expect((await h.engine.advance(solo.id)).status).toBe('done');
    expect(experimentResult(h.store, solo.id).solo).toMatchObject({ escalations: 1, decisions: 1 });
  });

  it('중단되면 같은 세션으로 이어 간다', async () => {
    let hang = true;
    const h = harness({ design: claude(() => (hang ? { hang: true } : { structured: SOLO_DONE, act: implementItemCount })) });
    const pid = await pipeline(h);
    const solo = h.engine.createSoloRun(pid);
    const ac = new AbortController();
    const pending = h.engine.advance(solo.id, { signal: ac.signal });
    await untilCalled(h.claude, (x) => x.role === 'solo');
    ac.abort();
    expect((await pending).interrupted).toBe(true);
    const first = h.store.getRun(solo.id)!.implSessionId;
    expect(first).toMatch(/^claude-code-session-\d+$/);
    hang = false;
    expect((await h.engine.advance(solo.id)).status).toBe('done');
    const again = h.claude.requests.filter((x) => x.role === 'solo').at(-1)!;
    expect(again.resumeSessionId).toBe(first);
    expect(again.prompt).toMatch(/^이전 작업이 중단되었습니다/);
    expect(h.store.getRun(solo.id)!.implAttempt).toBe(1);
  });

  it('설계가 승인된 파이프라인 실행에서만, 쓰기 가능한 에이전트로만 만든다', async () => {
    const h = harness({ design: claude() });
    const run = h.engine.createRun('sample', GOAL);
    await h.engine.advance(run.id);
    expect(() => h.engine.createSoloRun(run.id)).toThrow(/설계가 승인되지 않은/);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    expect(() => h.engine.createSoloRun(run.id, { agent: 'antigravity' })).toThrow(/단독 실행 에이전트는/);
    const solo = h.engine.createSoloRun(run.id);
    expect(() => h.engine.createSoloRun(solo.id)).toThrow(/파이프라인 실행이 아닙니다/);
  });
});
