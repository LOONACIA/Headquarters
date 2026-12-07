// 단계로 나눈 의뢰 (설계 3.3절): 한 의뢰 안에서 구현·검사·감정을 단계마다 돈다
import { existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, SPLIT_GUIDE, type AgentRunRequest, type DesignOutput, type VerifyOutput } from '@hq/core';
import { FakeE2e, type FakeHandler } from '@hq/core/testing';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, SAMPLE, type Harness } from './harness.js';

const STEP_DESIGN: DesignOutput = {
  ...DESIGN,
  slug: 'cart-bundle',
  specMarkdown: '# 장바구니 묶음\n\n## 단계\n\n1. 개수: itemCount\n2. 비우기: clear\n',
  criteria: [
    { id: 'AC-1', desc: 'itemCount(items)는 qty 합계를 돌려준다', verify: 'test', step: 1 },
    { id: 'AC-2', desc: 'clear()는 빈 배열을 돌려준다', verify: 'test', step: 2 },
  ],
  steps: [
    { name: '개수', goal: 'itemCount를 더한다' },
    { name: '비우기', goal: 'clear를 더한다' },
  ],
  splitReason: '두 기능을 따로 감정하려고 나눴다',
};

/** 단계 2에서 Codex가 하는 일: 다른 파일에 clear와 테스트 */
function implementClear(req: AgentRunRequest): void {
  writeFileSync(path.join(req.cwd, 'src', 'clear.js'), 'export function clear() {\n  return [];\n}\n');
  writeFileSync(
    path.join(req.cwd, 'test', 'clear.test.js'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { clear } from '../src/clear.js';\n\ntest('clear', () => {\n  assert.deepEqual(clear(), []);\n});\n",
  );
}

/** 구현 프롬프트의 "이번에 맡을 것은 단계 k"대로 */
const stepImpl: FakeHandler = (req) => ({
  structured: IMPLEMENTED,
  act: req.prompt.includes('이번에 맡을 것은 단계 2') ? implementClear : implementItemCount,
});

const pass = (ids: string[]): VerifyOutput => ({ results: ids.map((id) => ({ id, verdict: 'pass', defect: 'none', reason: '확인함', evidence: [] })), notes: '' });

/** 감정 프롬프트의 완료 기준 ID */
function judgedIds(prompt: string): string[] {
  const m = /## 완료 기준\n\n([\s\S]*?)\n\n/.exec(prompt);
  return (m?.[1] ?? '').split('\n').map((l) => /^- (AC-\d+)/.exec(l)?.[1] ?? '').filter(Boolean);
}

/** 감정 프롬프트의 변경 사항 절 */
const diffPart = (prompt: string) => prompt.slice(prompt.indexOf('## 변경 사항'));

async function approved(h: Harness, goal = '장바구니 묶음'): Promise<string> {
  const run = h.engine.createRun('sample', goal);
  expect(await h.engine.advance(run.id)).toMatchObject({ gate: 'design' });
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  return run.id;
}

function fileAt(h: Harness, id: string, name: string): Record<string, unknown> {
  const run = h.store.getRun(id);
  return JSON.parse(git(run?.worktreePath as string, 'show', `HEAD:${run?.runDir}/${name}`)) as Record<string, unknown>;
}

describe('단계로 나눈 의뢰', { timeout: 30_000 }, () => {
  it('단계마다 새 세션으로 구현하고, 감정은 그 단계의 기준과 변경만 본다. 마지막 단계가 합격하면 최종 결재로', async () => {
    const h = harness({ design: () => ({ structured: STEP_DESIGN }), implement: stepImpl, verify: () => ({ structured: pass(['AC-1', 'AC-2']) }) });
    const id = await approved(h);

    // 설계 프롬프트: 나누기 기준과 실측은 주고, 한도 숫자는 주지 않는다 (길드장 결정)
    const design = h.claude.requests[0]?.prompt ?? '';
    expect(design).toContain('## 단계로 나누기');
    expect(design).toContain(SPLIT_GUIDE);
    expect(design).toContain('- splitReason:');
    expect(design).not.toMatch(/120\s*KB|45분|20분|diff 한도|시간 제한/);

    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval', gate: 'final' });
    const run = h.store.getRun(id);
    expect(run).toMatchObject({ step: 2, stepCount: 2, implRetries: 0, verifyRound: 2, implAttempt: 2 });
    expect(run?.steps.map((s) => s.passedRound)).toEqual([1, 2]);

    // 구현: 단계마다 새 세션, 의뢰서 전체 + 이번 단계
    expect(h.codex.requests).toHaveLength(2);
    const [i1, i2] = h.codex.requests;
    expect(i1?.prompt).toContain('이번에 맡을 것은 단계 1입니다');
    expect(i1?.prompt).toContain('### 뒤 단계 (지금 하지 않음)');
    expect(i2?.prompt).toContain('이번에 맡을 것은 단계 2입니다. 앞 단계는 이미 작업 폴더에 있습니다.');
    expect(i2?.prompt).toContain('### 앞 단계 (합격함, 깨지 않게)\n\n- AC-1 [test] (단계 1)');
    expect(i2?.prompt).toContain('# 장바구니 묶음');
    expect(i2?.resumeSessionId).toBeUndefined();

    // 감정: 그 단계의 기준만, 그 단계의 변경만 (의뢰서는 전체)
    const [v1, v2] = h.agy.requests;
    expect(judgedIds(v1?.prompt ?? '')).toEqual(['AC-1']);
    expect(judgedIds(v2?.prompt ?? '')).toEqual(['AC-2']);
    expect(v2?.prompt).toContain('이 의뢰는 2단계로 나뉘어 있고, 지금 단계 2까지 구현했습니다.');
    expect(diffPart(v1?.prompt ?? '')).toContain('src/cart.js');
    expect(diffPart(v2?.prompt ?? '')).toContain('src/clear.js');
    expect(diffPart(v2?.prompt ?? '')).not.toContain('src/cart.js');
    expect(diffPart(v2?.prompt ?? '')).toContain('이번 단계: 단계 2 시작..HEAD');

    // 기록: 의뢰서에 단계, 감정 보고서에 step (회차는 의뢰 전체로 이어 셈)
    const acceptance = fileAt(h, id, 'acceptance.json') as { steps: unknown[]; splitReason: string; criteria: { step: number }[] };
    expect(acceptance.steps).toEqual(STEP_DESIGN.steps);
    expect(acceptance.splitReason).toBe('두 기능을 따로 감정하려고 나눴다');
    expect(acceptance.criteria.map((c) => c.step)).toEqual([1, 2]);
    expect(fileAt(h, id, 'report-1.json')).toMatchObject({ round: 1, step: 1 });
    expect(fileAt(h, id, 'report-2.json')).toMatchObject({ round: 2, step: 2 });

    // 최종 결재: 단계마다 마지막 감정서와 전체 diff
    const info = h.engine.finalGateInfo(id);
    expect(info.steps?.map((s) => [s.step, s.name, s.passed, s.round])).toEqual([
      [1, '개수', true, 1],
      [2, '비우기', true, 2],
    ]);
    expect(info.stat).toContain('src/cart.js');
    expect(info.stat).toContain('src/clear.js');

    h.engine.submitDecision(id, 'final', { action: 'merge' });
    expect(await h.engine.advance(id)).toMatchObject({ status: 'done' });
  });

  it('구현 재시도는 단계마다 새로 센다. 단계 안의 재시도는 같은 세션, 다음 단계는 새 세션', async () => {
    const h = harness({
      design: () => ({ structured: STEP_DESIGN }),
      implement: stepImpl,
      verify: (_req, call) => ({
        structured:
          call === 1
            ? { results: [{ id: 'AC-1', verdict: 'fail', defect: 'implementation', reason: '테스트가 부족함', evidence: [] }], notes: '' }
            : pass(['AC-1', 'AC-2']),
      }),
    });
    const id = await approved(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });
    const [i1, retry, i2] = h.codex.requests;
    expect(i1?.resumeSessionId).toBeUndefined();
    expect(retry?.resumeSessionId).toBe('codex-session-1');
    expect(retry?.prompt).toContain('## 고쳐야 할 문제: 검증 결과');
    expect(i2?.resumeSessionId).toBeUndefined();
    expect(i2?.prompt).toContain('이번에 맡을 것은 단계 2입니다');
    // 단계 1에서 재시도 1번, 단계 2는 0부터
    expect(h.store.getRun(id)).toMatchObject({ step: 2, implRetries: 0, verifyRound: 3 });
    expect(h.store.getRun(id)?.steps.map((s) => s.passedRound)).toEqual([2, 3]);
  });

  it('나눈 단계에 기준이 없으면 설계 오류로 다시 시키고, 또 그러면 길드장을 부른다', async () => {
    const bad: DesignOutput = { ...STEP_DESIGN, criteria: STEP_DESIGN.criteria.map((c) => ({ ...c, step: 1 })) };
    const h = harness({ design: () => ({ structured: bad }) });
    const run = h.engine.createRun('sample', '장바구니 묶음');
    const r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'escalated', gate: 'escalation' });
    expect(r.reason).toContain('기준이 없는 단계가 있습니다: 단계 2');
    expect(h.claude.requests).toHaveLength(2);
  });

  it('나누지 않은 의뢰는 이 기능 전과 같다: 의뢰서와 감정 보고서에 단계가 없고 프롬프트에도 단계 절이 없다', async () => {
    const h = harness();
    const id = await approved(h, '상품 개수');
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });
    expect(h.store.getRun(id)).toMatchObject({ step: 1, stepCount: 1 });
    const acceptance = fileAt(h, id, 'acceptance.json') as { criteria: Record<string, unknown>[] };
    expect(acceptance).not.toHaveProperty('steps');
    expect(acceptance).not.toHaveProperty('splitReason');
    expect(acceptance.criteria.every((c) => !('step' in c))).toBe(true);
    expect(fileAt(h, id, 'report-1.json')).not.toHaveProperty('step');
    expect(h.codex.requests[0]?.prompt).not.toContain('## 단계');
    expect(h.agy.requests[0]?.prompt).not.toContain('## 단계');
    expect(judgedIds(h.agy.requests[0]?.prompt ?? '')).toEqual(['AC-1', 'AC-2']);
    expect(h.engine.finalGateInfo(id).steps).toBeUndefined();
  });

  it('설계 복귀: 합격한 단계는 잠그고 실패한 단계부터 새 세션으로 다시 한다', async () => {
    const h = harness({
      design: (_req, call) => ({ structured: call === 1 ? STEP_DESIGN : { ...STEP_DESIGN, criteria: [STEP_DESIGN.criteria[0]!, { id: 'AC-2', desc: 'clear()는 새 빈 배열을 돌려준다', verify: 'test', step: 2 }] } }),
      implement: stepImpl,
      verify: (_req, call) => ({
        structured: call === 2 ? { results: [{ id: 'AC-2', verdict: 'fail', defect: 'spec', reason: '같은 배열인지 새 배열인지 정해지지 않음', evidence: [] }], notes: '' } : pass(['AC-1', 'AC-2']),
      }),
    });
    const id = await approved(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_design_approval', gate: 'design' });
    // 설계 담당에게: 합격한 단계는 잠김
    expect(h.claude.requests[1]?.prompt).toContain('### 합격한 단계 (잠김)');
    expect(h.claude.requests[1]?.prompt).toContain('이미 구현되어 감정에 합격한 단계: 단계 1.');
    // 설계 결재: 합격한 단계 1은 그대로, 단계 2부터
    expect(h.engine.designForGate(id)?.lock).toEqual({ passed: 1, restart: 2 });

    h.engine.submitDecision(id, 'design', { action: 'approve' });
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });
    expect(h.store.getRun(id)).toMatchObject({ step: 2, designReturns: 1, implRetries: 0 });
    const respec = h.codex.requests[2];
    expect(respec?.resumeSessionId).toBeUndefined();
    expect(respec?.prompt).toContain('명세가 바뀌었습니다');
    expect(respec?.prompt).toContain('**이번에는 단계 2만 구현하세요.**');
    // 단계 1은 다시 감정하지 않는다
    expect(h.agy.requests.map((r) => judgedIds(r.prompt))).toEqual([['AC-1'], ['AC-2'], ['AC-2']]);
  });

  it('설계 복귀에서 합격한 단계의 기준이 바뀌면, 결재에서 승인할 때 그 단계부터 다시 한다', async () => {
    const changed: DesignOutput = { ...STEP_DESIGN, criteria: [{ id: 'AC-1', desc: 'itemCount(items)는 qty 합계를 돌려주고 음수는 0으로 본다', verify: 'test', step: 1 }, STEP_DESIGN.criteria[1]!] };
    const h = harness({
      design: (_req, call) => ({ structured: call === 1 ? STEP_DESIGN : changed }),
      implement: stepImpl,
      verify: (_req, call) => ({
        structured: call === 2 ? { results: [{ id: 'AC-2', verdict: 'fail', defect: 'spec', reason: '모순', evidence: [] }], notes: '' } : pass(['AC-1', 'AC-2']),
      }),
    });
    const id = await approved(h);
    expect(await h.engine.advance(id)).toMatchObject({ gate: 'design' });
    expect(h.engine.designForGate(id)?.lock).toEqual({ passed: 1, restart: 1 });
    h.engine.submitDecision(id, 'design', { action: 'approve' });
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });
    expect(h.agy.requests.map((r) => judgedIds(r.prompt))).toEqual([['AC-1'], ['AC-2'], ['AC-1'], ['AC-2']]);
    expect(h.store.getRun(id)?.steps.map((s) => s.passedRound)).toEqual([3, 4]);
  });

  it('처음부터 다시: 지금 단계의 구현만 되감고 앞 단계는 그대로 둔 채 새 세션에 맡긴다', async () => {
    let atRestart: { clear: boolean; subjects: string[] } | undefined;
    const h = harness(
      {
        design: () => ({ structured: STEP_DESIGN }),
        implement: (req, call) => {
          if (call === 3) atRestart = { clear: existsSync(path.join(req.cwd, 'src', 'clear.js')), subjects: git(req.cwd, 'log', '--format=%s', '-n', '3').split('\n') };
          return stepImpl(req, call);
        },
        verify: (_req, call) => ({
          structured: call === 2 ? { results: [{ id: 'AC-2', verdict: 'fail', defect: 'implementation', reason: 'clear가 원본을 비우지 않음', evidence: [] }], notes: '' } : pass(['AC-1', 'AC-2']),
        }),
      },
      { maxImplRetries: 0 },
    );
    const id = await approved(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'escalated' });
    expect(h.store.getRun(id)).toMatchObject({ step: 2 });
    h.engine.submitDecision(id, 'escalation', { action: 'restart_step' });
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });

    const restart = h.codex.requests[2];
    expect(restart?.resumeSessionId).toBeUndefined();
    expect(restart?.prompt).toContain('이번에 맡을 것은 단계 2입니다. 앞선 시도가 검사나 감정을 통과하지 못해 길드장이 이 단계를 처음부터 다시 하기로 했습니다');
    expect(restart?.prompt).toContain('- AC-2: clear가 원본을 비우지 않음');

    // 다시 맡길 때: 단계 2의 구현은 빠지고 단계 1의 커밋은 그대로, 단계 2의 불합격 보고서는 기록 커밋으로 남았다
    expect(atRestart).toEqual({
      clear: false,
      subjects: ['chore(hq): 장바구니 상품 개수 감정 보고서', 'chore(hq): 장바구니 상품 개수 감정 보고서', 'feat(cart): itemCount 추가'],
    });

    const run = h.store.getRun(id);
    const wt = run?.worktreePath as string;
    // 단계마다 구현 커밋 하나와 기록 커밋 하나
    expect(git(wt, 'log', '--format=%s', `${run?.baseCommit}..HEAD`).split('\n').reverse()).toEqual([
      'chore(hq): 장바구니 상품 개수 의뢰서와 완료 기준',
      'feat(cart): itemCount 추가',
      'chore(hq): 장바구니 상품 개수 감정 보고서',
      'feat(cart): itemCount 추가',
      'chore(hq): 장바구니 상품 개수 감정 보고서',
    ]);
    expect(run?.steps.map((s) => [s.passedRound, s.commit])).toEqual([
      [1, git(wt, 'rev-parse', 'HEAD~3')],
      [3, git(wt, 'rev-parse', 'HEAD~1')],
    ]);
    expect(git(wt, 'diff', '--name-status', 'HEAD~2', 'HEAD~1')).toBe('A\tsrc/clear.js\nA\ttest/clear.test.js');
    expect(git(wt, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([`${run?.runDir}/report-2.json`, `${run?.runDir}/report-3.json`]);
    expect(git(wt, 'show', 'HEAD:src/cart.js')).toContain('itemCount');
  });

  it('길드장이 중간 단계에서 최종 결재로 보내면 뒤 단계를 구현하지 않았다고 적는다', async () => {
    const h = harness({
      design: () => ({ structured: STEP_DESIGN }),
      implement: stepImpl,
      verify: () => ({ structured: { results: [{ id: 'AC-1', verdict: 'fail', defect: 'implementation', reason: '부족', evidence: [] }], notes: '' } }),
    }, { maxImplRetries: 0 });
    const id = await approved(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'escalated' });
    h.engine.submitDecision(id, 'escalation', { action: 'final' });
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'awaiting_final_approval' });
    expect(r.reason).toContain('단계 1/2에서 멈춰 뒤 단계는 구현하지 않음');
    const steps = h.engine.finalGateInfo(id).steps;
    expect(steps?.map((s) => [s.step, s.passed, s.round])).toEqual([
      [1, false, 1],
      [2, false, null],
    ]);
  });
});

// ---------- 앞 단계 E2E 다시 실행 ----------
const SERVE = `import http from 'node:http';
const port = Number(process.argv[2]);
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><body><strong id="total">0</strong></body></html>');
}).listen(port, '127.0.0.1');
`;

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

const E2E_STEPS: DesignOutput = {
  ...STEP_DESIGN,
  criteria: [
    { id: 'AC-1', desc: '첫 화면에 총액이 보인다', verify: 'e2e', step: 1 },
    { id: 'AC-2', desc: 'clear()는 빈 배열을 돌려준다', verify: 'test', step: 2 },
  ],
};

/** 가짜 감정사: 작성 단계는 "테스트할 기준"마다 테스트, 판정은 모두 합격 */
const e2eVerifier: FakeHandler = (req) => {
  if (!req.resumeSessionId && req.prompt.includes('## E2E 테스트 작성 규칙')) {
    const ids = (/테스트할 기준: (.*)/.exec(req.prompt)?.[1] ?? '').split(', ').filter(Boolean);
    return { structured: { tests: ids.map((id) => ({ id, code: `assert.ok(await page.textContent('#total')); // ${id}` })), review: [], notes: '' } };
  }
  return { structured: pass(['AC-1', 'AC-2']) };
};

async function e2eStepHarness(fake: FakeE2e): Promise<Harness> {
  const port = await freePort();
  return harness(
    { design: () => ({ structured: E2E_STEPS }), implement: stepImpl, verify: e2eVerifier },
    { devServer: { command: `node serve.mjs ${port}`, url: `http://localhost:${port}/` } },
    { ...SAMPLE, 'serve.mjs': SERVE },
    { e2e: fake },
  );
}

describe('단계로 나눈 의뢰: 앞 단계 E2E', { timeout: 30_000 }, () => {
  it('앞 단계에서 합격한 E2E를 앱이 다시 돌린다. 모두 통과하고 이번 단계에 e2e 기준이 없으면 한 번에 판정한다', async () => {
    const fake = new FakeE2e();
    const h = await e2eStepHarness(fake);
    const id = await approved(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });

    // 실행: 단계 1의 테스트(작성) → 단계 2에서 그 테스트를 다시 (앞 단계 E2E용 폴더에)
    expect(fake.runs).toHaveLength(2);
    expect(fake.runs[1]?.tests).toEqual(fake.runs[0]?.tests);
    expect(fake.runs[1]?.tests.map((t) => t.id)).toEqual(['AC-1']);
    expect(fake.runs[1]?.shotsDir).toBe(path.join(h.engine.paths.run(id).e2e(2), 'prior'));
    // 감정: 단계 1은 작성·판정 2번, 단계 2는 한 번에 (개발 서버는 띄웠다 끔)
    expect(h.agy.requests).toHaveLength(3);
    expect(judgedIds(h.agy.requests[2]?.prompt ?? '')).toEqual(['AC-2']);
    expect(h.agy.requests[2]?.prompt).not.toContain('## 앞 단계 기준의 E2E 다시 실행');
    const report = fileAt(h, id, 'report-2.json') as { e2e: { prior: unknown[]; tests: unknown[] } };
    expect(report.e2e.tests).toEqual([]);
    expect(report.e2e.prior).toEqual([{ id: 'AC-1', pass: true, error: null, screenshot: 'e2e/round-2/prior/AC-1.png' }]);
  });

  it('앞 단계 E2E가 다시 실패하면 그 기준을 이번 감정에 더해 테스트를 새로 쓰고 판정한다', async () => {
    // 2번째 실행(단계 2의 다시 실행)만 실패
    const fake = new FakeE2e((_t, call) => (call === 2 ? { pass: false, error: 'TimeoutError: #total을 찾지 못함' } : { pass: true }));
    const h = await e2eStepHarness(fake);
    const id = await approved(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });

    expect(fake.runs.map((r) => r.tests.map((t) => t.id))).toEqual([['AC-1'], ['AC-1'], ['AC-1']]);
    const write = h.agy.requests[2]?.prompt ?? '';
    expect(write).toContain('## E2E 테스트 작성 규칙');
    expect(write).toContain('## 앞 단계 기준의 E2E 다시 실행 (실패)');
    expect(write).toContain('- AC-1 (단계 1): TimeoutError: #total을 찾지 못함');
    expect(judgedIds(write)).toEqual(['AC-2', 'AC-1']);
    const report = fileAt(h, id, 'report-2.json') as { step: number; results: { id: string }[]; e2e: { prior: { pass: boolean }[] } };
    expect(report.step).toBe(2);
    expect(report.results.map((r) => r.id)).toEqual(['AC-2', 'AC-1']);
    expect(report.e2e.prior.map((p) => p.pass)).toEqual([false]);
  });
});
