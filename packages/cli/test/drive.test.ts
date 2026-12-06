// hq run/resume의 진행 루프: 사용 한도 자동 재개, 게이트에서 기다리는 중의 취소 (②계획 M5)
import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPaths, Engine, parseProjectConfig, Store, type DesignOutput, type ImplementOutput, type VerifyOutput } from '@hq/core';
import { FakeAdapter, makeTempRepo, type FakeHandler } from '@hq/core/testing';
import { drive } from '../src/commands/run.js';

const DESIGN: DesignOutput = {
  slug: 'hello',
  specMarkdown: '# 인사\n\nhello.txt를 만든다.\n',
  criteria: [{ id: 'AC-1', desc: 'hello.txt가 있다', verify: 'review' }],
  openQuestions: [],
};
const IMPLEMENTED: ImplementOutput = { summary: 'hello.txt', filesChanged: ['hello.txt'], testsAdded: [], commandsRun: [], criteria: [{ id: 'AC-1', status: 'done', note: '' }], concerns: [] };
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
  it('사용 한도에 걸리면 재개 시각까지 기다렸다가 끝까지 이어 간다', async () => {
    const s = setup((_req, call) => (call === 1 ? { outcome: 'limit', limit: { resetAt: Date.now() + 1_000, detail: '5시간 한도' } } : { structured: DESIGN }));
    const run = s.engine.createRun('p', '인사 파일');
    const code = await drive(s, s.engine, run.id, { autoApproveDesign: true, autoFinal: 'merge' }, false, { resumeMarginMs: 0 });
    expect(code).toBe(0);
    expect(s.store.getRun(run.id)!.status).toBe('done');
    expect(s.claude.requests).toHaveLength(2);
    const out = s.lines.join('\n');
    expect(out).toContain('⏸ claude-code 사용 한도');
    expect(out).toMatch(/사용 한도로 멈췄습니다\. .+에 자동으로 이어 갑니다/);
    expect(out).toContain('▶ 사용 한도 해제, 재개');
    // 1초를 기다린 뒤 진짜 git으로 머지까지 간다. 다른 일로 바쁠 때 기본 5초를 넘긴 적이 있다
  }, 20_000);

  it('재개 시각을 모르면 기다리지 않고 멈춘다', async () => {
    const s = setup(() => ({ outcome: 'limit', limit: { detail: '한도' } }));
    const run = s.engine.createRun('p', '인사 파일');
    expect(await drive(s, s.engine, run.id, {}, false)).toBe(3);
    expect(s.lines.join('\n')).toContain('재개 시각을 몰라 자동으로 이어 가지 않습니다');
  });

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
