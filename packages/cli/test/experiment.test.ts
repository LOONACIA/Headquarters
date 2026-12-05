// hq experiment report: 비교 표와 CSV (②계획 M6)
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPaths, Engine, experimentResult, parseProjectConfig, Store, type DesignOutput, type ImplementOutput, type SoloOutput, type VerifyOutput } from '@hq/core';
import { FakeAdapter, makeTempRepo } from '@hq/core/testing';
import { duration, printComparison, toCsv } from '../src/commands/experiment.js';

const DESIGN: DesignOutput = {
  slug: 'hello',
  specMarkdown: '# 인사\n\nhello.txt를 만든다.\n',
  criteria: [
    { id: 'AC-1', desc: 'hello.txt가 있다', verify: 'review' },
    { id: 'AC-2', desc: '내용은 "hello, 세계"', verify: 'review' },
  ],
  openQuestions: [],
};
const IMPLEMENTED: ImplementOutput = { summary: 'hello.txt', filesChanged: ['hello.txt'], testsAdded: [], commandsRun: [], criteria: [], concerns: [] };
const SOLO: SoloOutput = { summary: 'hello.txt', filesChanged: ['hello.txt'], testsAdded: [], commandsRun: [], concerns: [] };
const verdicts = (second: 'pass' | 'fail'): VerifyOutput => ({
  results: [
    { id: 'AC-1', verdict: 'pass', defect: 'none', reason: '', evidence: [] },
    { id: 'AC-2', verdict: second, defect: second === 'fail' ? 'implementation' : 'none', reason: '', evidence: [] },
  ],
  notes: '',
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const c of cleanups.splice(0)) c();
});

async function experiment() {
  const t = makeTempRepo({ 'README.md': '# 샘플\n' });
  const store = Store.open(path.join(t.hqHome, 'hq.db'));
  cleanups.push(() => {
    store.close();
    t.cleanup();
  });
  store.insertProject({ id: 'p', name: 'p', repoPath: t.repo, defaultBranch: 'main', config: parseProjectConfig({}) });
  const write = (text: string) => (req: { cwd: string }) => writeFileSync(path.join(req.cwd, 'hello.txt'), text);
  const adapters = {
    'claude-code': new FakeAdapter('claude-code', (req) => (req.role === 'solo' ? { structured: SOLO, act: write('hello\n') } : { structured: DESIGN })),
    codex: new FakeAdapter('codex', () => ({ structured: IMPLEMENTED, act: write('hello, 세계\n') })),
    antigravity: new FakeAdapter('antigravity', (req) => ({ structured: verdicts(req.prompt.includes('세계\n') || req.prompt.includes('+hello, 세계') ? 'pass' : 'fail') })),
  };
  const engine = new Engine({ store, adapters, paths: appPaths(t.hqHome), isAlive: (pid) => pid === process.pid });
  const run = engine.createRun('p', '인사 파일을 만들어 줘, "쉼표"도');
  await engine.advance(run.id);
  engine.submitDecision(run.id, 'design', { action: 'approve' });
  await engine.advance(run.id);
  engine.submitDecision(run.id, 'final', { action: 'merge' });
  await engine.advance(run.id);
  const solo = engine.createSoloRun(run.id);
  await engine.advance(solo.id);
  return { store, pipelineId: run.id, soloId: solo.id };
}

describe('hq experiment report', { timeout: 30_000 }, () => {
  it('두 쪽을 나란히 보여 주고 CSV로 옮긴다', async () => {
    const { store, pipelineId, soloId } = await experiment();
    const x = experimentResult(store, soloId);
    expect(x.pipeline?.criteria?.pass).toBe(2);
    expect(x.solo.criteria).toEqual({ total: 2, pass: 1, fail: 1, blocked: 0 });

    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
    printComparison(x);
    const out = lines.join('\n');
    expect(out).toContain(`파이프라인 ${pipelineId} ↔ 단독 ${soloId} (claude-code)`);
    expect(out).toMatch(/기준 통과\s+2\/2 \(100%\)\s+1\/2 \(50%\)/);
    expect(out).toMatch(/사람 결정 \(길드장 호출\)\s+2 \(0\)\s+0 \(0\)/);
    expect(out).toContain('검증 antigravity (antigravity-fake-model) 같음 ✓');

    const csv = toCsv([x]).trimEnd().split('\r\n');
    expect(csv).toHaveLength(3);
    const header = csv[0]!.split(',');
    const solo = csv[2]!;
    expect(header.slice(0, 3)).toEqual(['experiment', 'side', 'run_id']);
    // 쉼표와 따옴표가 든 목표는 따옴표로 감싼다
    expect(solo).toContain('"인사 파일을 만들어 줘, ""쉼표""도"');
    const cells = solo.replace(/"[^"]*(?:""[^"]*)*"/g, 'GOAL').split(',');
    expect(cells.length).toBe(header.length);
    expect(cells[header.indexOf('side')]).toBe('solo');
    expect(cells[header.indexOf('pass_rate')]).toBe('0.500');
    expect(cells[header.indexOf('same_verifier')]).toBe('true');
    expect(cells[header.indexOf('codex_calls')]).toBe('');
  });

  it('시간 표시', () => {
    expect(duration(45_000)).toBe('45초');
    expect(duration(750_000)).toBe('12분 30초');
    expect(duration(3_900_000)).toBe('1시간 5분');
  });
});
