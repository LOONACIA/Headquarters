import { PassThrough } from 'node:stream';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appPaths, Engine, parseProjectConfig, Store, type DesignOutput, type Run } from '@hq/core';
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
  it('spec을 보고 slug를 고친 뒤 승인한다', async () => {
    const { engine, store, run } = await atDesignGate();
    const s = scripted(['v', 's', 'Bad Slug', 's', 'count-items', 'a']);
    expect(await handleGate(engine, run, 'design', {}, s.io)).toBe('submitted');
    expect(s.text()).toContain('Q1  음수 qty는?');
    expect(s.text()).toContain('본문입니다.');
    expect(s.text()).toContain('형식이 맞지 않습니다');
    expect(store.pendingDecision(run.id, 'design', 1)?.decision).toEqual({ action: 'approve', slug: 'count-items' });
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
