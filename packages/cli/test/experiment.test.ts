// hq experiment report: 비교 표와 CSV (②계획 M6)
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPaths, Engine, experimentResult, parseProjectConfig, Store, type DesignOutput, type ImplementOutput, type SoloOutput, type VerifyOutput } from '@hq/core';
import { FakeAdapter, makeTempRepo } from '@hq/core/testing';
import { duration, experimentCommand, printComparison, toCsv, toMarkdown } from '../src/commands/experiment.js';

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
  vi.unstubAllEnvs();
  for (const c of cleanups.splice(0)) c();
});

async function experiment() {
  const t = makeTempRepo({ 'README.md': '# 샘플\n' });
  const store = Store.open(appPaths(t.hqHome).db);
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
  return { store, pipelineId: run.id, soloId: solo.id, hqHome: t.hqHome };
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

  it('단일 실험의 비교 표 10행과 메모를 마크다운으로 표시한다', async () => {
    const { store, pipelineId, soloId } = await experiment();
    const x = experimentResult(store, soloId);
    const md = toMarkdown([{ ...x, notes: ['첫 메모', '둘째 메모'] }]);
    const lines = md.split('\n');
    expect(lines[0]).toBe('# 비교 실험 보고 (1건)');
    expect(lines).toContain('## 비교: 파이프라인 ' + pipelineId + ' ↔ 단독 ' + soloId + ' (claude-code)');
    expect(lines).toContain('- 의뢰: ' + x.goal.split('\n')[0]);
    expect(md).toContain('- 채점: 승인된 완료 기준');
    expect(md).not.toContain('## 합계');
    expect(md).not.toContain('에이전트별');
    const table = lines.filter((line) => line.startsWith('|'));
    expect(table).toHaveLength(12);
    expect(table[0]).toBe('| 항목 | 파이프라인 | 단독 (claude-code) |');
    expect(table[1]).toBe('| --- | --- | --- |');
    expect(table).toContain('| 기준 통과 | 2/2 (100%) | 1/2 (50%) |');
    expect(md.endsWith('\n\n> ※ 첫 메모\n> ※ 둘째 메모\n')).toBe(true);
  });

  it('여러 실험의 합계 표를 비교 표 앞에 둔다', async () => {
    const { store, soloId } = await experiment();
    const x = experimentResult(store, soloId);
    const md = toMarkdown([x, x]);
    expect(md).toMatch(/^# 비교 실험 보고 \(2건\)\n\n## 합계 2건\n\n/);
    expect(md.match(/^## 비교:/gm)).toHaveLength(2);
    expect(md).toContain('| 평균 기준 통과율 | 100% (2건) | 50% (2건) |');
    expect(md).toContain('| 모든 기준 통과 | 2건 | 0건 |');
  });

  it('마크다운의 파이프와 역슬래시를 이스케이프하고 메모의 줄바꿈을 공백으로 바꾼다', async () => {
    const { store, soloId } = await experiment();
    const x = experimentResult(store, soloId);
    const md = toMarkdown([{ ...x, soloAgent: 'a|b\nc', goal: 'a | b\r\nc', notes: ['x|y\r\nz\\w'] }]);
    expect(md).toContain('| 항목 | 파이프라인 | 단독 (a\\|b c) |');
    expect(md).toContain('- 의뢰: a \\| b\n');
    expect(md).toContain('> ※ x\\|y z\\\\w\n');
    expect(md).not.toContain('\r');
  });

  it('결과가 없으면 빈 보고서 안내를 표시한다', () => {
    expect(toMarkdown([])).toBe('# 비교 실험 보고 (0건)\n\n단독 실행이 없습니다.\n');
  });

  it('마크다운만 저장하고 저장 메시지를 출력한다', async () => {
    const { store, soloId, hqHome } = await experiment();
    vi.stubEnv('HQ_HOME', hqHome);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const mdPath = path.join(hqHome, 'r.md');
    expect(await experimentCommand(['report', soloId, '--markdown', mdPath])).toBe(0);
    const md = readFileSync(mdPath, 'utf8');
    expect(md.startsWith('\uFEFF')).toBe(false);
    expect(md).toBe(toMarkdown([experimentResult(store, soloId)]));
    expect(log).toHaveBeenCalledWith('마크다운 저장: ' + mdPath + ' (1건)\n');
  });

  it('CSV와 마크다운을 함께 저장하고 JSON 출력에는 저장 메시지를 넣지 않는다', async () => {
    const { store, soloId, hqHome } = await experiment();
    vi.stubEnv('HQ_HOME', hqHome);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const csvPath = path.join(hqHome, 'r.csv');
    const mdPath = path.join(hqHome, 'r.md');
    expect(await experimentCommand(['report', soloId, '--csv', csvPath, '--markdown', mdPath, '--json'])).toBe(0);
    const x = experimentResult(store, soloId);
    expect(readFileSync(csvPath, 'utf8')).toBe('\uFEFF' + toCsv([x]));
    expect(readFileSync(mdPath, 'utf8')).toBe(toMarkdown([x]));
    expect(log.mock.calls).toEqual([[JSON.stringify([x], null, 2)]]);
  });

  it('시간 표시', () => {
    expect(duration(45_000)).toBe('45초');
    expect(duration(750_000)).toBe('12분 30초');
    expect(duration(3_900_000)).toBe('1시간 5분');
  });
});
