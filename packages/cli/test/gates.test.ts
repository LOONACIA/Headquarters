// 터미널 결재: 입력이 끝나거나 터미널이 아니면 묻지 않고 멈춘다 (에이전트가 hq를 부를 때 멈춰 서지 않게)
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appPaths, Engine, parseProjectConfig, Store, type DesignOutput, type Run } from '@hq/core';
import { FakeAdapter, makeTempRepo } from '@hq/core/testing';
import { handleGate, type GateIO } from '../src/gates.js';

const DESIGN: DesignOutput = {
  slug: 'item-count',
  branchPrefix: null,
  specMarkdown: '# 상품 개수\n\n본문입니다.\n',
  criteria: [{ id: 'AC-1', desc: 'qty 합계', verify: 'test', step: 1 }],
  steps: [],
  splitReason: '',
  openQuestions: [{ id: 'Q1', question: '음수 qty는?', proposal: '0으로 본다' }],
  commit: null,
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

async function atDesignGate(): Promise<{ engine: Engine; store: Store; run: Run }> {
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
  return { engine, store, run: store.getRun(created.id) as Run };
}

/** 질문(줄바꿈 없는 출력)이 나오면 답하지 않고 입력을 닫는 터미널 */
function closedInput(): GateIO {
  const input = new PassThrough();
  const output = new PassThrough();
  output.on('data', (d: Buffer) => {
    if (!d.toString('utf8').endsWith('\n')) setImmediate(() => input.end());
  });
  return { input, output, interactive: true };
}

describe('터미널 설계 결재', () => {
  it('입력이 끝나면(Ctrl+C 등) 나중에로 본다', async () => {
    const { engine, run } = await atDesignGate();
    expect(await handleGate(engine, run, 'design', {}, closedInput())).toBe('later');
  });

  it('터미널이 아니면 묻지 않고 멈추고, 개발용 자동 승인은 바로 저장한다', async () => {
    const { engine, store, run } = await atDesignGate();
    const io = { ...closedInput(), interactive: false };
    expect(await handleGate(engine, run, 'design', {}, io)).toBe('later');
    expect(await handleGate(engine, run, 'design', { autoApproveDesign: true }, io)).toBe('submitted');
    expect(store.pendingDecision(run.id, 'design', 1)?.decision).toEqual({ action: 'approve' });
  });
});
