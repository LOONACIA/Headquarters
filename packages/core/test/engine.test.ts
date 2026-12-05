import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appPaths,
  Engine,
  git,
  LeaseError,
  parseProjectConfig,
  Store,
  type AgentRunRequest,
  type DesignOutput,
  type HqEvent,
  type ImplementOutput,
  type ProjectConfig,
  type VerifyOutput,
} from '@hq/core';
import { FakeAdapter, makeTempRepo, type FakeHandler, type TempRepo } from '@hq/core/testing';

const SAMPLE: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'cart', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2),
  'src/cart.js': 'export function total(items) {\n  return items.reduce((s, i) => s + i.price * i.qty, 0);\n}\n',
  'test/cart.test.js':
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\n\ntest('total', () => {\n  assert.equal(total([{ price: 2, qty: 3 }]), 6);\n});\n",
  'AGENTS.md': '# 지침\n\n테스트는 node --test로 실행합니다.\n',
};

const DESIGN: DesignOutput = {
  slug: 'item-count',
  specMarkdown: '# 상품 개수\n\n## 목표\n\n장바구니의 전체 수량을 돌려주는 `itemCount`를 추가한다.\n',
  criteria: [
    { id: 'AC-1', desc: 'itemCount(items)는 qty 합계를 돌려준다', verify: 'test' },
    { id: 'AC-2', desc: '기존 total 동작은 바뀌지 않는다', verify: 'review' },
  ],
  openQuestions: [],
};

const IMPLEMENTED: ImplementOutput = {
  summary: 'itemCount 추가',
  filesChanged: ['src/cart.js', 'test/cart.test.js'],
  testsAdded: ['test/cart.test.js'],
  commandsRun: ['npm.cmd test'],
  criteria: [
    { id: 'AC-1', status: 'done', note: '' },
    { id: 'AC-2', status: 'done', note: '' },
  ],
  concerns: [],
};

const PASS: VerifyOutput = {
  results: [
    { id: 'AC-1', verdict: 'pass', defect: 'none', reason: '테스트가 있음', evidence: ['test/cart.test.js'] },
    { id: 'AC-2', verdict: 'pass', defect: 'none', reason: 'total은 그대로', evidence: ['src/cart.js'] },
  ],
  notes: '',
};

/** Codex가 하는 일: itemCount와 테스트 추가 */
function implementItemCount(req: AgentRunRequest): void {
  const cart = path.join(req.cwd, 'src', 'cart.js');
  writeFileSync(cart, `${readFileSync(cart, 'utf8')}\nexport function itemCount(items) {\n  return items.reduce((s, i) => s + i.qty, 0);\n}\n`);
  const t = path.join(req.cwd, 'test', 'cart.test.js');
  writeFileSync(
    t,
    readFileSync(t, 'utf8').replace("import { total } from '../src/cart.js';", "import { itemCount, total } from '../src/cart.js';") +
      "\ntest('itemCount', () => {\n  assert.equal(itemCount([{ price: 1, qty: 2 }, { price: 5, qty: 3 }]), 5);\n});\n",
  );
}

interface Harness {
  t: TempRepo;
  store: Store;
  engine: Engine;
  claude: FakeAdapter;
  codex: FakeAdapter;
  agy: FakeAdapter;
  events: HqEvent[];
  reopen(): Engine;
}

const open: Harness[] = [];

function harness(
  handlers: { design?: FakeHandler; implement?: FakeHandler; verify?: FakeHandler } = {},
  config: Partial<ProjectConfig> = {},
): Harness {
  const t = makeTempRepo(SAMPLE);
  const dbFile = path.join(t.hqHome, 'hq.db');
  let store = Store.open(dbFile);
  const paths = appPaths(t.hqHome);
  const claude = new FakeAdapter('claude-code', handlers.design ?? ((req) => ({ structured: DESIGN, events: [{ type: 'activity', activity: 'reading', detail: `Read ${path.join(req.cwd, 'src', 'cart.js')}` }] })));
  const codex = new FakeAdapter(
    'codex',
    handlers.implement ??
      (() => ({
        structured: IMPLEMENTED,
        act: implementItemCount,
        events: [
          { type: 'tool', name: 'command', status: 'started', activity: 'testing', detail: 'npm.cmd test' },
          { type: 'tool', name: 'file_change', status: 'started', activity: 'editing', detail: 'src/cart.js' },
          { type: 'file_change', paths: ['src/cart.js'] },
          { type: 'message', text: '구현을 마쳤습니다.' },
          { type: 'message', text: '{"summary":"itemCount 추가"}' },
        ],
      })),
  );
  const agy = new FakeAdapter('antigravity', handlers.verify ?? (() => ({ structured: PASS })));
  const adapters = { 'claude-code': claude, codex, antigravity: agy };
  store.insertProject({
    id: 'sample',
    name: 'sample',
    repoPath: t.repo,
    defaultBranch: 'main',
    config: parseProjectConfig({ checks: [{ name: 'test', command: 'node --test' }], ...config }),
  });
  const events: HqEvent[] = [];
  const make = () => {
    const engine = new Engine({ store, adapters, paths, isAlive: (pid) => pid === process.pid });
    engine.onEvent((e) => events.push(e.event));
    return engine;
  };
  const h: Harness = {
    t,
    store,
    engine: make(),
    claude,
    codex,
    agy,
    events,
    reopen: () => {
      store.close();
      store = Store.open(dbFile);
      h.store = store;
      h.engine = make();
      return h.engine;
    },
  };
  open.push(h);
  return h;
}

afterEach(() => {
  for (const h of open.splice(0)) {
    h.store.close();
    h.t.cleanup();
  }
});

function summarize(events: HqEvent[]): string[] {
  return events.flatMap((e) => {
    switch (e.type) {
      case 'run.status':
        return [`status:${e.status}`];
      case 'stage.started':
        return [`start:${e.stage}`];
      case 'stage.ended':
        return [`end:${e.stage}:${e.outcome}`];
      case 'gate.waiting':
        return [`gate:${e.gate}`];
      case 'gate.decided':
        return [`decided:${e.gate}:${e.action}`];
      case 'artifact.handoff':
        return [`handoff:${e.artifact}:${e.from}>${e.to}`];
      case 'check.result':
        return [`check:${e.name}:${e.passed}`];
      case 'verify.result':
        return [`verify:${e.pass}/${e.fail}/${e.blocked}`];
      default:
        return [];
    }
  });
}

describe('엔진 정상 경로', () => {
  it('설계 → 결재 → 구현 → 검사 → 검증 → 결재 → 머지', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '장바구니에 전체 수량을 세는 itemCount를 추가해 줘');

    let r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'awaiting_design_approval', gate: 'design' });
    expect(h.engine.designForGate(run.id)?.design.slug).toBe('item-count');

    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'awaiting_final_approval', gate: 'final' });
    const info = h.engine.finalGateInfo(run.id);
    expect(info.commits).toBe(3); // spec, 구현, report
    expect(info.risky).toEqual([]);

    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    r = await h.engine.advance(run.id);
    expect(r.status).toBe('done');

    expect(summarize(h.events)).toEqual([
      'status:queued',
      'start:prepare',
      'end:prepare:ok',
      'status:designing',
      'start:design',
      'end:design:ok',
      'handoff:spec:claude-code>guild-master',
      'status:awaiting_design_approval',
      'gate:design',
      'decided:design:approve',
      'status:implementing',
      'handoff:spec:guild-master>codex',
      'start:implement',
      'end:implement:ok',
      'handoff:build:codex>checks',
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
      'status:awaiting_final_approval',
      'gate:final',
      'decided:final:merge',
      'status:completing',
      'start:complete',
      'end:complete:merged',
      'status:done',
    ]);
    // 화면용 활동·말풍선 이벤트
    expect(h.events).toContainEqual({ type: 'agent.activity', agent: 'claude-code', activity: 'reading', detail: `Read ${path.join('src', 'cart.js')}` });
    expect(h.events).toContainEqual({ type: 'agent.activity', agent: 'codex', activity: 'testing', detail: 'npm.cmd test' });
    expect(h.events).toContainEqual({ type: 'agent.message', agent: 'codex', text: '구현을 마쳤습니다.' });
    // 마지막 구조화 출력은 말풍선이 아니라 보고 활동, file_change 도구 시작은 file_change 이벤트와 겹치므로 한 번만
    expect(h.events).toContainEqual({ type: 'agent.activity', agent: 'codex', activity: 'reporting', detail: '결과 보고' });
    expect(h.events.filter((e) => e.type === 'agent.message' && e.text.startsWith('{'))).toEqual([]);
    expect(h.events.filter((e) => e.type === 'agent.activity' && e.activity === 'editing')).toHaveLength(1);

    // 저장소: --no-ff 머지, 앱 커밋, run 폴더
    const repo = h.t.repo;
    const done = h.store.getRun(run.id);
    expect(done?.branch).toMatch(/^hq\/\d{8}-item-count$/);
    const log = git(repo, 'log', '--topo-order', '--format=%s', 'main');
    expect(log.split('\n')).toEqual([
      `hq: merge item-count (run ${run.id})`,
      `hq: verify round 1 (run ${run.id})`,
      `hq: implement attempt 1 (run ${run.id})`,
      `hq: spec approved (run ${run.id})`,
      'initial',
    ]);
    expect(git(repo, 'rev-list', '--parents', '-n', '1', 'main').split(' ')).toHaveLength(3);
    const runDir = path.join(repo, done?.runDir as string);
    expect(readFileSync(path.join(runDir, 'spec.md'), 'utf8')).toContain('itemCount');
    expect(JSON.parse(readFileSync(path.join(runDir, 'acceptance.json'), 'utf8')).criteria).toHaveLength(2);
    const report = JSON.parse(readFileSync(path.join(runDir, 'report-1.json'), 'utf8'));
    expect(report).toMatchObject({ round: 1, attempt: 1, verdict: 'pass', integrity: { protectedFilesModified: false, verifierModifiedFiles: false } });
    expect(readFileSync(path.join(repo, 'src', 'cart.js'), 'utf8')).toContain('itemCount');
    // 정리: worktree 삭제, 머지한 브랜치 삭제
    expect(existsSync(done?.worktreePath as string)).toBe(false);
    expect(git(repo, 'branch', '--list', 'hq/*')).toBe('');

    // 에이전트 요청: 역할별 권한과 출력 스키마, 프롬프트에 지침 포함
    const [design] = h.claude.requests;
    expect(design).toMatchObject({ role: 'design', access: 'read-only' });
    expect(design?.prompt).toContain('테스트는 node --test로 실행합니다.');
    const [impl] = h.codex.requests;
    expect(impl).toMatchObject({ role: 'implement', access: 'workspace-write' });
    expect(impl?.resumeSessionId).toBeUndefined();
    expect(impl?.prompt).toContain('npm.cmd');
    expect(impl?.prompt).toContain(`${done?.runDir}/spec.md`);
    const [verify] = h.agy.requests;
    expect(verify).toMatchObject({ role: 'verify', access: 'read-only', model: 'gemini-4-neon-medium' });
    expect(verify?.prompt).toContain('itemCount');
    expect(verify?.prompt).not.toContain('.headquarters/runs');

    // 기록: 단계와 에이전트 실행
    expect(h.store.listAttempts(run.id).map((a) => [a.agent, a.outcome])).toEqual([
      ['claude-code', 'ok'],
      ['codex', 'ok'],
      ['antigravity', 'ok'],
    ]);
    expect(done?.implSessionId).toBe('codex-session-1');
  }, 60_000);

  it('열린 질문에 답하면 다시 설계하고, 승인하면 제안안을 기록한다', async () => {
    const withQuestion: DesignOutput = { ...DESIGN, openQuestions: [{ id: 'Q1', question: '음수 qty는?', proposal: '0으로 본다' }] };
    const h = harness({
      design: (_req, call) => ({ structured: call === 1 ? withQuestion : { ...withQuestion, openQuestions: [{ id: 'Q2', question: '빈 배열은?', proposal: '0' }] } }),
    });
    const run = h.engine.createRun('sample', 'itemCount 추가');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'revise', answers: { Q1: '오류를 던진다' }, feedback: '' });
    const r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'awaiting_design_approval', gate: 'design' });
    expect(h.store.getRun(run.id)?.designRound).toBe(2);
    expect(h.claude.requests[1]?.prompt).toContain('- Q1: 오류를 던진다');
    expect(h.claude.requests[1]?.prompt).toContain('이전 spec');

    h.engine.submitDecision(run.id, 'design', { action: 'approve', slug: 'count-items' });
    await h.engine.advance(run.id);
    const done = h.store.getRun(run.id);
    expect(done?.branch).toMatch(/-count-items$/);
    const acceptance = JSON.parse(git(done?.worktreePath as string, 'show', `HEAD:${done?.runDir}/acceptance.json`));
    expect(acceptance.openQuestions).toEqual([{ id: 'Q2', question: '빈 배열은?', proposal: '0', decision: '0' }]);
    expect(acceptance.designRound).toBe(2);
  }, 60_000);

  it('설계 결재에서 취소하면 worktree를 정리한다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', 'x');
    await h.engine.advance(run.id);
    const wt = h.store.getRun(run.id)?.worktreePath as string;
    expect(existsSync(wt)).toBe(true);
    h.engine.submitDecision(run.id, 'design', { action: 'cancel' });
    expect((await h.engine.advance(run.id)).status).toBe('cancelled');
    expect(existsSync(wt)).toBe(false);
    expect(() => h.engine.submitDecision(run.id, 'design', { action: 'approve' })).toThrow();
  }, 60_000);
});

describe('중단과 재개', () => {
  it('구현 중에 중단하면 같은 Codex 세션을 이어서 완료한다', async () => {
    const h = harness({ implement: () => ({ hang: true, sessionId: 'codex-thread-a' }) });
    const run = h.engine.createRun('sample', 'itemCount 추가');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });

    const ac = new AbortController();
    h.engine.onEvent((e) => {
      if (e.event.type === 'agent.activity' && e.event.agent === 'codex') setTimeout(() => ac.abort(), 50);
    });
    const r = await h.engine.advance(run.id, { signal: ac.signal });
    expect(r).toMatchObject({ status: 'implementing', interrupted: true });
    expect(h.store.getRun(run.id)?.implSessionId).toBe('codex-thread-a');
    expect(h.store.getRun(run.id)?.ownerPid).toBeNull();

    // 새 프로세스(새 Store·Engine)에서 이어 가기
    h.codex.setHandler(() => ({ structured: IMPLEMENTED, act: implementItemCount }));
    const engine = h.reopen();
    const r2 = await engine.advance(run.id);
    expect(r2).toMatchObject({ status: 'awaiting_final_approval' });
    const resumed = h.codex.requests[1];
    expect(resumed?.resumeSessionId).toBe('codex-thread-a');
    expect(resumed?.prompt.startsWith('이전 작업이 중단되었습니다')).toBe(true);
    expect(h.store.getRun(run.id)?.implAttempt).toBe(1);
    expect(h.store.listStages(run.id).filter((s) => s.kind === 'implement').map((s) => s.status)).toEqual(['interrupted', 'succeeded']);
  }, 60_000);

  it('죽은 프로세스가 남긴 단계를 중단 처리하고 다시 실행한다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', 'x');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    // 다른 프로세스가 구현 도중 죽은 상황을 만든다
    const dead = 999_999;
    h.store.updateRun(run.id, { status: 'implementing', ownerPid: dead, heartbeatAt: Date.now() });
    const stage = h.store.startStage(run.id, 'implement', 1);
    h.store.startAttempt({ stageId: stage.id, runId: run.id, agent: 'codex', role: 'implement', isolation: {}, logDir: 'x', promptFile: 'x', resumedSession: false });
    h.store.updateRun(run.id, { implAttempt: 1 });
    const engine = h.reopen();
    const rec = engine.recover(run.id);
    expect(rec.interruptedStages).toBe(1);
    expect(h.store.openAttempts(run.id)).toEqual([]);
    expect(h.store.getStage(stage.id)?.status).toBe('interrupted');
  }, 60_000);

  it('살아 있는 다른 프로세스가 진행 중이면 임대를 얻지 못한다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', 'x');
    h.store.updateRun(run.id, { ownerPid: 4242, heartbeatAt: Date.now() });
    const other = new Engine({ store: h.store, adapters: {}, paths: appPaths(h.t.hqHome), isAlive: () => true });
    await expect(other.advance(run.id)).rejects.toBeInstanceOf(LeaseError);
    // heartbeat가 오래되면 넘겨받는다
    h.store.updateRun(run.id, { heartbeatAt: Date.now() - 60_000 });
    const r = await h.engine.advance(run.id);
    expect(r.status).toBe('awaiting_design_approval');
  }, 60_000);
});

describe('무결성과 실패 처리', () => {
  it('구현 에이전트가 spec을 고치고 커밋하면 되돌리고 기록한다', async () => {
    const h = harness({
      implement: () => ({
        structured: IMPLEMENTED,
        act: (req) => {
          implementItemCount(req);
          const spec = git(req.cwd, 'ls-files', '.headquarters').split('\n').find((f) => f.endsWith('spec.md')) as string;
          writeFileSync(path.join(req.cwd, spec), '망가뜨림\n');
          git(req.cwd, 'add', '-A');
          git(req.cwd, 'commit', '-q', '-m', 'agent commit');
        },
      }),
    });
    const run = h.engine.createRun('sample', 'x');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const r = await h.engine.advance(run.id);
    expect(r.status).toBe('awaiting_final_approval');
    const kinds = h.events.flatMap((e) => (e.type === 'integrity.violation' ? [e.kind] : []));
    expect(kinds).toEqual(['agent_commit', 'protected_files']);
    const cur = h.store.getRun(run.id);
    const wt = cur?.worktreePath as string;
    expect(git(wt, 'log', '--format=%s', '-1', 'HEAD~1')).toBe(`hq: implement attempt 1 (run ${run.id})`);
    expect(git(wt, 'show', `HEAD:${cur?.runDir}/spec.md`)).toContain('itemCount');
    expect(git(wt, 'show', 'HEAD:src/cart.js')).toContain('itemCount');
    const report = JSON.parse(git(wt, 'show', `HEAD:${cur?.runDir}/report-1.json`));
    expect(report.integrity.protectedFilesModified).toBe(true);
  }, 60_000);

  it('검증자가 남긴 파일은 증거 폴더로 옮기고 추적 파일은 되돌린다', async () => {
    const h = harness({
      verify: () => ({
        structured: PASS,
        act: (req) => {
          writeFileSync(path.join(req.cwd, 'notes.txt'), '검증 메모');
          writeFileSync(path.join(req.cwd, 'src', 'cart.js'), '// 검증자가 망침\n');
        },
      }),
    });
    const run = h.engine.createRun('sample', 'x');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    const cur = h.store.getRun(run.id);
    const wt = cur?.worktreePath as string;
    expect(readFileSync(path.join(wt, 'src', 'cart.js'), 'utf8')).toContain('itemCount');
    expect(existsSync(path.join(wt, 'notes.txt'))).toBe(false);
    expect(readFileSync(path.join(appPaths(h.t.hqHome).run(run.id).evidence(1), 'notes.txt'), 'utf8')).toBe('검증 메모');
    expect(JSON.parse(git(wt, 'show', `HEAD:${cur?.runDir}/report-1.json`)).integrity.verifierModifiedFiles).toBe(true);
  }, 60_000);

  it('검사가 실패하면 사람에게 넘기고, 취소할 수 있다 (M2)', async () => {
    const h = harness({ implement: () => ({ structured: IMPLEMENTED, act: (req) => writeFileSync(path.join(req.cwd, 'test', 'bad.test.js'), "import test from 'node:test';\ntest('x', () => { throw new Error('실패'); });\n") }) });
    const run = h.engine.createRun('sample', 'x');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'escalated', gate: 'escalation' });
    expect(r.reason).toContain('test(종료 코드 1)');
    expect(h.agy.requests).toHaveLength(0);
    h.engine.submitDecision(run.id, 'escalation', { action: 'cancel' });
    expect((await h.engine.advance(run.id)).status).toBe('cancelled');
    // 실패·취소한 실행은 브랜치를 남긴다
    expect(git(h.t.repo, 'branch', '--list', 'hq/*')).not.toBe('');
  }, 60_000);

  it('에이전트 오류는 1회 자동 재시도하고, 다시 실패하면 사람에게 넘긴다', async () => {
    const h = harness({ design: (_r, call) => (call === 1 ? { outcome: 'agent_error', error: '일시 오류' } : { structured: { slug: 'Bad Slug' } }) });
    const run = h.engine.createRun('sample', 'x');
    const r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'escalated' });
    expect(r.reason).toContain('스키마');
    expect(h.claude.requests).toHaveLength(2);
  }, 60_000);

  it('저장소가 깨끗하지 않으면 머지하지 않고 최종 결재에 머문다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', 'x');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    writeFileSync(path.join(h.t.repo, 'src', 'cart.js'), '// 사용자가 작업 중\n');
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    let r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'awaiting_final_approval', gate: 'final' });
    expect(r.reason).toContain('커밋하지 않은 변경');
    git(h.t.repo, 'checkout', '--', 'src/cart.js');
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    r = await h.engine.advance(run.id);
    expect(r.status).toBe('done');
  }, 60_000);
});
