// M4: E2E 검증 흐름 (설계 7.2절). 개발 서버는 진짜(node), 브라우저는 가짜(FakeE2e).
import { existsSync, readdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireDevServerPort, portInUse, type DesignOutput, type VerifyOutput, type VerifyReport, type VerifyResult } from '@hq/core';
import { FakeE2e, type FakeHandler } from '@hq/core/testing';
import { DESIGN, harness, SAMPLE, summarize, type Harness } from './harness.js';

const E2E_DESIGN: DesignOutput = {
  ...DESIGN,
  criteria: [...DESIGN.criteria, { id: 'AC-3', desc: '쿠폰 제거 버튼을 누르면 총액이 할인 전 값으로 돌아온다', verify: 'e2e', step: 1 }],
};

/** 개발 서버 흉내 (저장소에 커밋됨) */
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

const blockers: http.Server[] = [];
afterEach(async () => {
  for (const s of blockers.splice(0)) await new Promise((r) => s.close(r));
});

/** 판정 프롬프트의 실행 결과 JSON */
function resultsIn(prompt: string): { id: string; pass: boolean; error: string | null; screenshot: string | null }[] {
  const m = /## 실행 결과\s+```json\n([\s\S]*?)\n```/.exec(prompt);
  return m ? JSON.parse(m[1] as string) : [];
}

const TEST_CODE = "await page.click('#remove');\nassert.equal(await page.textContent('#total'), '15,000');";

/** 가짜 검증자: 작성 단계는 테스트를, 판정 단계는 실행 결과대로 판정 */
const verifier: FakeHandler = (req) => {
  if (!req.resumeSessionId && req.prompt.includes('## E2E 테스트 작성 규칙')) {
    return {
      structured: {
        tests: [
          { id: 'AC-3', code: TEST_CODE },
          { id: 'AC-9', code: 'await page.reload();' },
        ],
        review: [
          { id: 'AC-1', observation: 'itemCount 테스트가 있음' },
          { id: 'AC-2', observation: 'total은 그대로' },
        ],
        notes: '',
      },
    };
  }
  const e2e = resultsIn(req.prompt).find((r) => r.id === 'AC-3');
  const ac3: VerifyResult = e2e?.pass
    ? { id: 'AC-3', verdict: 'pass', defect: 'none', reason: '총액이 돌아옴', evidence: [e2e.screenshot ?? ''] }
    : { id: 'AC-3', verdict: 'fail', defect: 'implementation', reason: `쿠폰을 제거해도 총액이 그대로임: ${e2e?.error}`, evidence: [] };
  const out: VerifyOutput = {
    results: [
      { id: 'AC-1', verdict: 'pass', defect: 'none', reason: '테스트 있음', evidence: [] },
      { id: 'AC-2', verdict: 'pass', defect: 'none', reason: '그대로', evidence: [] },
      ac3,
    ],
    notes: '',
  };
  return { structured: out };
};

async function e2eHarness(fake: FakeE2e, port: number, config: Record<string, unknown> = {}): Promise<Harness> {
  return harness(
    { design: () => ({ structured: E2E_DESIGN }), verify: verifier },
    { devServer: { command: `node serve.mjs ${port}`, url: `http://localhost:${port}/` }, ...config },
    { ...SAMPLE, 'serve.mjs': SERVE },
    { e2e: fake },
  );
}

async function approve(h: Harness): Promise<string> {
  const run = h.engine.createRun('sample', '쿠폰 제거');
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  return run.id;
}

describe('E2E 검증', () => {
  it('개발 서버를 띄워 테스트를 쓰게 하고, 실행 결과로 같은 대화에서 판정한 뒤 서버를 끈다', async () => {
    const port = await freePort();
    const fake = new FakeE2e();
    const h = await e2eHarness(fake, port);
    const id = await approve(h);
    const r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');

    // 설계 프롬프트: e2e 테스트 시간 제한 (기다려야 하는 시나리오는 test 기준으로)
    expect(h.claude.requests[0]?.prompt).toContain('E2E 테스트 하나는 30초 안에 끝나야 하고');
    // 구현 프롬프트: 화면 확인 안내
    expect(h.codex.requests[0]?.prompt).toContain('## 화면 확인 (e2e 기준: AC-3)');
    expect(h.codex.requests[0]?.prompt).toContain(`node serve.mjs ${port}`);

    // 검증 2단계: 작성(새 대화) → 판정(같은 대화)
    expect(h.agy.requests).toHaveLength(2);
    const [write, judge] = h.agy.requests;
    expect(write?.prompt).toContain('<strong id="total">0</strong>');
    expect(write?.prompt).toContain(`http://localhost:${port}/`);
    expect(write?.resumeSessionId).toBeUndefined();
    expect(judge?.resumeSessionId).toBe('antigravity-session-1');
    expect(judge?.prompt).toContain('기준 ID가 아니어서 실행하지 않은 테스트: AC-9');
    expect(judge?.prompt).not.toContain('## 명세');

    // 앱이 실행한 것은 e2e 기준 테스트뿐
    expect(fake.runs).toHaveLength(1);
    expect(fake.runs[0]?.tests).toEqual([{ id: 'AC-3', code: TEST_CODE }]);
    expect(fake.snapshots).toEqual([`http://localhost:${port}/`]);
    expect(await portInUse(`http://localhost:${port}/`)).toBe(false);

    const runDir = h.engine.paths.run(id);
    expect(fake.runs[0]?.shotsDir).toBe(runDir.e2e(1));
    for (const f of ['dom.html', 'tests.json', 'results.json', 'AC-3.png']) expect(existsSync(path.join(runDir.e2e(1), f)), f).toBe(true);
    // 한 단계에서 두 번 부른 프롬프트가 따로 남는다
    const prompts = readdirSync(runDir.prompts).filter((f) => f.startsWith('verify-r1-'));
    expect(prompts.some((f) => f.endsWith('-write.md'))).toBe(true);
    expect(prompts.some((f) => f.endsWith('-judge.md'))).toBe(true);

    const report = h.store.lastSucceededStage(id, 'verify')?.output as VerifyReport;
    expect(report.e2e).toMatchObject({ url: `http://localhost:${port}/`, missing: [], ignored: ['AC-9'] });
    expect(report.e2e?.tests).toEqual([{ id: 'AC-3', pass: true, error: null, durationMs: 5, screenshot: 'e2e/round-1/AC-3.png', consoleErrors: 0 }]);
    expect(report.results.map((x: VerifyResult) => x.verdict)).toEqual(['pass', 'pass', 'pass']);

    const ev = summarize(h.events);
    expect(ev).toEqual(expect.arrayContaining(['handoff:e2e_tests:antigravity>checks', 'handoff:e2e_tests:checks>antigravity']));
    const dev = h.events.filter((e) => e.type === 'devserver').map((e) => (e.type === 'devserver' ? e.state : ''));
    expect(dev).toEqual(['starting', 'ready', 'stopped']);
    expect(h.events.some((e) => e.type === 'e2e.result' && e.id === 'AC-3' && e.pass)).toBe(true);
  }, 60_000);

  it('E2E가 실패하면 구현을 재시도하고, 다음 회차에 개발 서버를 다시 띄워 통과한다', async () => {
    const port = await freePort();
    // 둘째 회차는 통과하지만 콘솔 오류 4개 (감정서에는 앞의 3개 글만, 600자로 줄여서).
    // 경로 가림은 자르기 전에: 600자 자리가 홈 폴더 경로 한가운데라도 사용자 이름 일부가 남지 않는다
    const home = os.homedir();
    const withHome = `${'x'.repeat(600 - 1 - (home.length - 2))} ${path.join(home, 'app', 'a.js')}`;
    const noisy = ['Failed to load resource: 404 (http://localhost/favicon.ico)', withHome, 'y'.repeat(700), '넷째'];
    const fake = new FakeE2e((_t, call) => (call === 1 ? { pass: false, error: "AssertionError: '13,500' !== '15,000'" } : { pass: true, consoleErrors: noisy }));
    const h = await e2eHarness(fake, port);
    const id = await approve(h);
    const r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');
    expect(h.store.getRun(id)).toMatchObject({ implAttempt: 2, implRetries: 1, verifyRound: 2 });
    const retry = h.codex.requests[1]?.prompt ?? '';
    expect(retry).toContain("AC-3: 쿠폰을 제거해도 총액이 그대로임: AssertionError: '13,500' !== '15,000'");
    expect(fake.runs.map((x) => path.basename(x.shotsDir))).toEqual(['round-1', 'round-2']);
    const dev = h.events.filter((e) => e.type === 'devserver').map((e) => (e.type === 'devserver' ? e.state : ''));
    expect(dev).toEqual(['starting', 'ready', 'stopped', 'starting', 'ready', 'stopped']);
    const tests = (n: number) => {
      const st = h.store.listStages(id).find((s) => s.kind === 'verify' && s.status === 'succeeded' && s.round === n);
      const t = (st?.output as VerifyReport | undefined)?.e2e?.tests[0];
      if (!t) throw new Error(`감정서 ${n}회차에 E2E 결과가 없음`);
      return t;
    };
    expect(tests(1)).toMatchObject({ consoleErrors: 0 });
    expect(tests(1).consoleErrorTexts).toBeUndefined();
    const second = tests(2);
    expect(second.consoleErrors).toBe(4);
    expect(second.consoleErrorTexts).toHaveLength(3);
    expect(second.consoleErrorTexts?.[0]).toBe(noisy[0]);
    expect(second.consoleErrorTexts?.[1]).not.toContain(home.slice(0, -2));
    expect(second.consoleErrorTexts?.[1]).toContain('~');
    expect(second.consoleErrorTexts?.[2]).toBe(`${'y'.repeat(600)}…`);
  }, 90_000);

  it('포트를 다른 프로그램이 쓰고 있으면 인프라 오류로 한 번 더 해 보고 사람에게 넘기며, 비운 뒤 같은 단계를 다시 할 수 있다', async () => {
    const port = await freePort();
    const other = http.createServer((_q, s) => s.end('남의 서버'));
    blockers.push(other);
    await new Promise<void>((r) => other.listen(port, '127.0.0.1', r));
    const fake = new FakeE2e();
    const h = await e2eHarness(fake, port);
    const id = await approve(h);
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'escalated' });
    expect(r.reason).toContain('검증 작업이 2번 실패했습니다: 개발 서버: 다른 프로그램이 이미');
    expect(h.agy.requests).toHaveLength(0);
    expect(h.engine.escalationOptions(id)).toEqual(['retry_stage', 'redesign', 'cancel']);

    await new Promise((res) => other.close(res));
    blockers.length = 0;
    h.engine.submitDecision(id, 'escalation', { action: 'retry_stage' });
    expect((await h.engine.advance(id)).status).toBe('awaiting_final_approval');
  }, 60_000);

  it('같은 주소의 개발 서버를 다른 의뢰가 쓰는 중이면 차례를 기다렸다가 감정하고, 기다리다 중단하면 그 단계를 이어 간다', async () => {
    const port = await freePort();
    const url = `http://localhost:${port}/`;
    const h = await e2eHarness(new FakeE2e(), port);
    const id = await approve(h);
    const states = () => h.events.flatMap((e) => (e.type === 'devserver' ? [e.state] : []));
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
      expect(ok()).toBe(true);
    };

    // 다른 의뢰가 쓰는 중: 기다림 → 앱을 닫음(중단)
    let hold = await acquireDevServerPort(url);
    const ac = new AbortController();
    const first = h.engine.advance(id, { signal: ac.signal });
    await until(() => states().includes('waiting'));
    expect(h.store.getRun(id)?.status).toBe('verifying');
    expect(h.agy.requests).toHaveLength(0);
    ac.abort();
    expect(await first).toMatchObject({ interrupted: true });
    hold();

    // 다시 열었을 때도 쓰는 중이면 기다렸다가, 끝나면 이어서 감정
    hold = await acquireDevServerPort(url);
    const second = h.engine.advance(id);
    await until(() => states().filter((s) => s === 'waiting').length === 2);
    hold();
    expect((await second).status).toBe('awaiting_final_approval');
    expect(states()).toEqual(['waiting', 'waiting', 'starting', 'ready', 'stopped']);
  }, 60_000);

  it('같은 거래처의 의뢰 둘이 함께 감정해도 개발 서버가 부딪히지 않는다', async () => {
    const port = await freePort();
    const h = await e2eHarness(new FakeE2e(), port);
    const a = await approve(h);
    const b = await approve(h);
    const [ra, rb] = await Promise.all([h.engine.advance(a), h.engine.advance(b)]);
    expect([ra.status, rb.status]).toEqual(['awaiting_final_approval', 'awaiting_final_approval']);
  }, 90_000);

  it('작성 단계에서 세션 ID를 못 받으면 판정은 맥락을 다시 넣어 새로 묻는다', async () => {
    const port = await freePort();
    const fake = new FakeE2e();
    const h = await e2eHarness(fake, port);
    h.agy.setHandler(async (req, call) => {
      const base = await verifier(req, call);
      return call === 1 ? { ...base, sessionId: '' } : base;
    });
    const id = await approve(h);
    expect((await h.engine.advance(id)).status).toBe('awaiting_final_approval');
    const judge = h.agy.requests[1];
    expect(judge?.resumeSessionId).toBeUndefined();
    expect(judge?.prompt).toContain('## 명세');
    expect(judge?.prompt).toContain('## 검증자가 쓴 E2E 테스트');
    expect(judge?.prompt).toContain(TEST_CODE.split('\n')[0]);
  }, 60_000);
});
