// hq run/resume의 진행 루프: 게이트에서 기다리는 중의 취소 (②계획 M5). 사용 한도 재개는 코어 drive.test.ts가 본다
import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPaths, Engine, parseProjectConfig, Store, type DesignOutput, type ImplementOutput, type VerifyOutput } from '@hq/core';
import { FakeAdapter, makeTempRepo, type FakeHandler } from '@hq/core/testing';
import { drive } from '../src/commands/run.js';

const DESIGN: DesignOutput = {
  slug: 'hello',
  branchPrefix: null,
  specMarkdown: '# 인사\n\nhello.txt를 만든다.\n',
  criteria: [{ id: 'AC-1', desc: 'hello.txt가 있다', verify: 'review', step: 1 }],
  steps: [],
  splitReason: '',
  openQuestions: [],
  commit: null,
};
const IMPLEMENTED: ImplementOutput = { summary: 'hello.txt', commitTitle: '', commitBody: '', filesChanged: ['hello.txt'], testsAdded: [], commandsRun: [], criteria: [{ id: 'AC-1', status: 'done', note: '' }], concerns: [] };
const PASS: VerifyOutput = { results: [{ id: 'AC-1', verdict: 'pass', defect: 'none', reason: '있음', evidence: ['hello.txt'] }], notes: '' };

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const c of cleanups.splice(0)) c();
});

function setup(design: FakeHandler) {
  const t = makeTempRepo({ 'README.md': '# 샘플\n' });
  const store = Store.open(path.join(t.hqHome, 'hq.db'));
  cleanups.push(() => {
    store.close();
    t.cleanup();
  });
  store.insertProject({ id: 'p', name: 'p', repoPath: t.repo, defaultBranch: 'main', config: parseProjectConfig({}) });
  const paths = appPaths(t.hqHome);
  const claude = new FakeAdapter('claude-code', design);
  const adapters = {
    'claude-code': claude,
    codex: new FakeAdapter('codex', () => ({ structured: IMPLEMENTED, act: (req) => writeFileSync(path.join(req.cwd, 'hello.txt'), 'hello\n') })),
    antigravity: new FakeAdapter('antigravity', () => ({ structured: PASS })),
  };
  const engine = new Engine({ store, adapters, paths, isAlive: (pid) => pid === process.pid });
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  return { t, store, paths, engine, claude, lines };
}

describe('drive', () => {
  it('게이트에서 답을 기다리는 동안 다른 터미널에서 취소하면 묻기를 그만두고 끝낸다', async () => {
    const s = setup(() => ({ structured: DESIGN }));
    const run = s.engine.createRun('p', '인사 파일');
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const driving = drive(s, s.engine, run.id, {}, false, { gateIO: { input, output, interactive: true } });
    for (let i = 0; i < 100 && s.store.getRun(run.id)!.status !== 'awaiting_design_approval'; i++) await new Promise((r) => setTimeout(r, 20));
    const other = new Engine({ store: s.store, adapters: {}, paths: s.paths, pid: 31_337, isAlive: (pid) => pid === process.pid || pid === 31_337 });
    expect(other.requestCancel(run.id)).toEqual({ state: 'cancelled' });
    expect(await driving).toBe(1);
    expect(s.store.getRun(run.id)!.status).toBe('cancelled');
    const out = s.lines.join('\n');
    expect(out).toContain('다른 곳에서 실행 상태가 바뀌었습니다');
    expect(out).toContain('취소');
    input.end();
  });
});
