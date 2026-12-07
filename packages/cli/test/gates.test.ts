import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appPaths, Engine, parseProjectConfig, Store, type DesignOutput, type ImplementOutput, type Run, type VerifyOutput } from '@hq/core';
import { FakeAdapter, makeTempRepo, type TempRepo } from '@hq/core/testing';
import { handleGate, type GateIO } from '../src/gates.js';

const DESIGN: DesignOutput = {
  slug: 'item-count',
  specMarkdown: '# 상품 개수\n\n본문입니다.\n',
  criteria: [{ id: 'AC-1', desc: 'qty 합계', verify: 'test' }],
  openQuestions: [{ id: 'Q1', question: '음수 qty는?', proposal: '0으로 본다' }],
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

async function atDesignGate(): Promise<{ engine: Engine; store: Store; run: Run; t: TempRepo }> {
  const t = makeTempRepo({ 'a.txt': 'a\n' });
  const store = Store.open(path.join(t.hqHome, 'hq.db'));
  cleanups.push(() => {
    store.close();
    t.cleanup();
  });
  store.insertProject({ id: 'p', name: 'p', repoPath: t.repo, defaultBranch: 'main', config: parseProjectConfig({}) });
  const engine = new Engine({
    store,
    paths: appPaths(t.hqHome),
    adapters: { 'claude-code': new FakeAdapter('claude-code', () => ({ structured: DESIGN })) },
    isAlive: (pid) => pid === process.pid,
  });
  const created = engine.createRun('p', '수량 세기');
  await engine.advance(created.id);
  return { engine, store, run: store.getRun(created.id) as Run, t };
}

/** 프롬프트(줄바꿈 없는 출력)가 나올 때마다 다음 입력 줄을 넣는다 */
function scripted(lines: string[]): { io: GateIO; text: () => string } {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  const queue = [...lines];
  output.on('data', (d: Buffer) => {
    const s = d.toString('utf8');
    text += s;
    if (!s.endsWith('\n')) {
      setImmediate(() => {
        const next = queue.shift();
        if (next === undefined) input.end();
        else input.write(`${next}\n`);
      });
    }
  });
  return { io: { input, output, interactive: true }, text: () => text };
}

describe('터미널 설계 결재', () => {
  it('spec을 보고 브랜치 이름을 고친 뒤 승인한다', async () => {
    const { engine, store, run } = await atDesignGate();
    const s = scripted(['v', 'b', 'Bad Name', 'b', 'main', 'b', 'fix/count-items', 'a']);
    expect(await handleGate(engine, run, 'design', {}, s.io)).toBe('submitted');
    expect(s.text()).toContain('Q1  음수 qty는?');
    expect(s.text()).toContain('본문입니다.');
    // 기본 규칙(AI 추천, 날짜 없음)으로 만든 이름을 보여 준다
    expect(s.text()).toContain('브랜치: feat/item-count  · 규칙: AI 추천 (예: fix/cart-total)');
    expect(s.text()).toContain('쓸 수 없는 이름입니다: 브랜치 이름에 빈칸을 쓸 수 없습니다');
    expect(s.text()).toContain('쓸 수 없는 이름입니다: 기본 브랜치와 같은 이름은 쓸 수 없습니다');
    expect(s.text()).toContain('브랜치: fix/count-items (고침)');
    expect(store.pendingDecision(run.id, 'design', 1)?.decision).toEqual({ action: 'approve', branch: 'fix/count-items' });
  });

  it('열린 질문에 답하면 수정 요청으로 저장한다', async () => {
    const { engine, store, run } = await atDesignGate();
    const s = scripted(['r', '오류를 던진다', '테스트를 더 자세히']);
    expect(await handleGate(engine, run, 'design', {}, s.io)).toBe('submitted');
    expect(store.pendingDecision(run.id, 'design', 1)?.decision).toEqual({ action: 'revise', answers: { Q1: '오류를 던진다' }, feedback: '테스트를 더 자세히' });
  });

  it('답변이 모두 비면 다시 묻고, q면 나중에', async () => {
    const { engine, store, run } = await atDesignGate();
    const s = scripted(['r', '', '', 'q']);
    expect(await handleGate(engine, run, 'design', {}, s.io)).toBe('later');
    expect(s.text()).toContain('답변과 수정 요청이 없습니다');
    expect(store.pendingDecision(run.id, 'design', 1)).toBeUndefined();
  });

  it('취소는 한 번 더 확인한다', async () => {
    const { engine, store, run } = await atDesignGate();
    const s = scripted(['c', 'n', 'c', 'y']);
    expect(await handleGate(engine, run, 'design', {}, s.io)).toBe('submitted');
    expect(store.pendingDecision(run.id, 'design', 1)?.decision).toEqual({ action: 'cancel' });
  });

  it('입력이 끝나면(Ctrl+C 등) 나중에로 본다', async () => {
    const { engine, run } = await atDesignGate();
    expect(await handleGate(engine, run, 'design', {}, scripted([]).io)).toBe('later');
  });

  it('터미널이 아니면 묻지 않고 멈추고, 개발용 자동 승인은 바로 저장한다', async () => {
    const { engine, store, run } = await atDesignGate();
    const s = scripted([]);
    expect(await handleGate(engine, run, 'design', {}, { ...s.io, interactive: false })).toBe('later');
    expect(await handleGate(engine, run, 'design', { autoApproveDesign: true }, { ...s.io, interactive: false })).toBe('submitted');
    expect(store.pendingDecision(run.id, 'design', 1)?.decision).toEqual({ action: 'approve' });
  });
});

async function atEscalation(): Promise<{ engine: Engine; store: Store; run: Run }> {
  const t = makeTempRepo({ 'a.txt': 'a\n' });
  const store = Store.open(path.join(t.hqHome, 'hq.db'));
  cleanups.push(() => {
    store.close();
    t.cleanup();
  });
  store.insertProject({ id: 'p', name: 'p', repoPath: t.repo, defaultBranch: 'main', config: parseProjectConfig({ maxImplRetries: 0 }) });
  const verdict: VerifyOutput = {
    results: [{ id: 'AC-1', verdict: 'fail', defect: 'implementation', reason: '합계가 틀림', evidence: [] }],
    notes: '',
  };
  const engine = new Engine({
    store,
    paths: appPaths(t.hqHome),
    adapters: {
      'claude-code': new FakeAdapter('claude-code', () => ({ structured: DESIGN })),
      codex: new FakeAdapter('codex', () => ({
        structured: { summary: '', filesChanged: [], testsAdded: [], commandsRun: [], criteria: [], concerns: [] } satisfies ImplementOutput,
        act: (req) => writeFileSync(path.join(req.cwd, 'b.txt'), 'b\n'),
      })),
      antigravity: new FakeAdapter('antigravity', () => ({ structured: verdict })),
    },
    isAlive: (pid) => pid === process.pid,
  });
  const created = engine.createRun('p', '수량 세기');
  await engine.advance(created.id);
  engine.submitDecision(created.id, 'design', { action: 'approve' });
  const r = await engine.advance(created.id);
  expect(r.status).toBe('escalated');
  return { engine, store, run: store.getRun(created.id) as Run };
}

describe('터미널 길드장 호출', { timeout: 30_000 }, () => {
  it('고를 수 있는 행동만 보여 주고, 재설계는 메모를 받는다', async () => {
    const { engine, store, run } = await atEscalation();
    const s = scripted(['x', 's', 'd', '음수는 0으로']);
    expect(await handleGate(engine, run, 'escalation', {}, s.io)).toBe('submitted');
    const text = s.text();
    expect(text).toContain('이유: 검증을 통과하지 못함');
    expect(text).toContain('✗ AC-1');
    expect(text).toContain('[i] 구현 재시도  [r] 처음부터 다시 (메모)  [v] 재검증  [d] 재설계 (메모)  [f] 최종 결재로  [c] 취소  [q] 나중에');
    expect(text).not.toContain('[s]');
    expect(text).toContain('i, r, v, d, f, c, q 중에서 고르세요');
    expect(store.pendingDecision(run.id, 'escalation', run.implAttempt)?.decision).toEqual({ action: 'redesign', feedback: '음수는 0으로' });
  });

  it('처음부터 다시는 구현 담당에게 줄 메모를 받는다', async () => {
    const { engine, store, run } = await atEscalation();
    const s = scripted(['r', '합계는 정수로만']);
    expect(await handleGate(engine, run, 'escalation', {}, s.io)).toBe('submitted');
    expect(s.text()).toContain('구현 담당에게 줄 메모');
    expect(store.pendingDecision(run.id, 'escalation', run.implAttempt)?.decision).toEqual({ action: 'restart_step', feedback: '합계는 정수로만' });
  });

  it('구현 재시도는 메모 없이 바로 저장하고, 취소는 한 번 더 확인한다', async () => {
    const { engine, store, run } = await atEscalation();
    expect(await handleGate(engine, run, 'escalation', {}, scripted(['i']).io)).toBe('submitted');
    expect(store.pendingDecision(run.id, 'escalation', run.implAttempt)?.decision).toEqual({ action: 'retry_implement' });

    const other = await atEscalation();
    const s = scripted(['c', 'n', 'q']);
    expect(await handleGate(other.engine, other.run, 'escalation', {}, s.io)).toBe('later');
    expect(other.store.pendingDecision(other.run.id, 'escalation', other.run.implAttempt)).toBeUndefined();
  });
});
