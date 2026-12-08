// PR 도우미: gh 호출(가짜 gh 스크립트), GitHub 저장소 이름, 제목과 본문
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GhCli, githubRepoOf, parsePrView, PrError, prBody, prTitle, type PrBodyInput } from '@hq/core';

const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-가짜-gh-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// argv: [log, mode, ...gh 인자]
const FAKE_GH = `
import { appendFileSync } from 'node:fs';
const [log, mode, ...args] = process.argv.slice(2);
appendFileSync(log, JSON.stringify(args) + '\\n');
if (mode === 'fail') { process.stderr.write('HTTP 401: Bad credentials (https://api.github.com/graphql)\\n'); process.exit(1); }
if (args[0] === 'pr' && args[1] === 'list') console.log(mode === 'exists' ? JSON.stringify([{ url: 'https://github.com/o/r/pull/5' }]) : '[]');
if (args[0] === 'pr' && args[1] === 'create') { console.log('Creating pull request for hq/x into main in o/r'); console.log(''); console.log('https://github.com/o/r/pull/9'); }
if (args[0] === 'pr' && args[1] === 'view') console.log(mode === 'exists' ? '{"closedAt":"2026-12-08T01:00:05Z","mergedAt":"2026-12-08T01:00:00Z","state":"MERGED"}' : '{"closedAt":null,"mergedAt":null,"state":"OPEN"}');
`;
const script = path.join(dir, 'fake-gh.mjs');
writeFileSync(script, FAKE_GH);

function gh(mode: 'empty' | 'exists' | 'fail'): { cli: GhCli; calls: () => string[][] } {
  const log = path.join(dir, `${mode}-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(log, '');
  return {
    cli: new GhCli({ command: process.execPath, args: [script, log, mode] }),
    calls: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[]),
  };
}

const call = { timeoutMs: 20_000 };

describe('GhCli', () => {
  it('열린 PR이 없으면 null, 있으면 주소', async () => {
    const a = gh('empty');
    expect(await a.cli.find(dir, 'hq/20261206-x', 'o/r', call)).toBeNull();
    expect(a.calls()[0]).toEqual(['pr', 'list', '--head', 'hq/20261206-x', '--state', 'open', '--json', 'url', '--limit', '1', '--repo', 'o/r']);
    expect(await gh('exists').cli.find(dir, 'hq/20261206-x', undefined, call)).toBe('https://github.com/o/r/pull/5');
  });

  it('PR을 만들고 마지막 줄의 주소를 돌려준다', async () => {
    const a = gh('empty');
    const url = await a.cli.create({ repo: dir, base: 'main', head: 'hq/20261206-x', title: '상품 개수', bodyFile: path.join(dir, 'body.md') }, call);
    expect(url).toBe('https://github.com/o/r/pull/9');
    expect(a.calls()[0]).toEqual(['pr', 'create', '--base', 'main', '--head', 'hq/20261206-x', '--title', '상품 개수', '--body-file', path.join(dir, 'body.md')]);
  });

  it('gh가 실패하면 stderr를 담은 PrError', async () => {
    await expect(gh('fail').cli.find(dir, 'b', undefined, call)).rejects.toThrow(PrError);
    await expect(gh('fail').cli.create({ repo: dir, base: 'main', head: 'b', title: 't', bodyFile: 'x' }, call)).rejects.toThrow(/HTTP 401: Bad credentials/);
  });

  it('PR 상태: 주소로 gh pr view를 부르고 상태와 머지 시각을 읽는다', async () => {
    const a = gh('exists');
    expect(await a.cli.view(dir, 'https://github.com/o/r/pull/5', call)).toEqual({ state: 'merged', at: '2026-12-08T01:00:00Z' });
    expect(a.calls()[0]).toEqual(['pr', 'view', 'https://github.com/o/r/pull/5', '--json', 'state,mergedAt,closedAt']);
    expect(await gh('empty').cli.view(dir, 'https://github.com/o/r/pull/9', call)).toEqual({ state: 'open', at: null });
    await expect(gh('fail').cli.view(dir, 'https://github.com/o/r/pull/9', call)).rejects.toThrow(/HTTP 401/);
  });

  it('gh가 없으면 설치를 확인하라는 PrError', async () => {
    const missing = new GhCli({ command: path.join(dir, 'no-such-gh.exe'), args: [] });
    await expect(missing.find(dir, 'b', undefined, call)).rejects.toThrow(/gh를 실행할 수 없습니다/);
  });
});

describe('githubRepoOf', () => {
  it.each([
    ['https://github.com/owner/repo.git', 'owner/repo'],
    ['https://github.com/owner/repo', 'owner/repo'],
    ['git@github.com:owner/repo.git', 'owner/repo'],
    ['ssh://git@github.com/owner/my.repo.git', 'owner/my.repo'],
    ['https://gitlab.com/owner/repo.git', undefined],
    ['C:\\temp\\origin.git', undefined],
  ])('%s → %s', (url, expected) => {
    expect(githubRepoOf(url)).toBe(expected);
  });
});

describe('PR 제목과 본문', () => {
  it('제목은 spec의 첫 제목, 없으면 목표의 첫 줄, 길면 자른다', () => {
    expect(prTitle('앞말\n# 쿠폰 제거 버튼\n\n본문', '목표')).toBe('쿠폰 제거 버튼');
    expect(prTitle(null, '\n장바구니에 쿠폰 제거\n자세히')).toBe('장바구니에 쿠폰 제거');
    expect(prTitle(null, 'x'.repeat(100))).toHaveLength(72);
  });

  // 리뷰어가 보는 검증 상태: 기준 설명의 |가 표를 밀지 않고, 판정 없는 기준과 원래 있던 실패가 통과처럼 보이지 않는다.
  // 의뢰서는 저장소에 없으므로 본문에 접어 넣고, GitHub 본문 한도(65,536자)를 넘지 않게 자른다
  it('본문의 판정 표와 검사 줄, 접어 넣은 의뢰서', () => {
    const input: PrBodyInput = {
      goal: '쿠폰 제거',
      runId: '20261206-ab12',
      specMarkdown: '# 쿠폰 제거\n\n장바구니에서 쿠폰을 뗄 수 있다.\n',
      criteria: [
        { id: 'AC-1', desc: '제거하면 | 할인 0' },
        { id: 'AC-2', desc: '판정 없음' },
      ],
      results: [{ id: 'AC-1', verdict: 'pass', defect: 'none', reason: '', evidence: [] }],
      verifyRound: 2,
      implRetries: 1,
      checks: [{ name: 'test', passed: true }, { name: 'lint', passed: true, knownFailure: true }, { name: 'build', passed: false }],
    };
    const body = prBody(input);
    expect(body).toContain('| AC-1 | ✓ pass | 제거하면 \\| 할인 0 |');
    expect(body).toContain('| AC-2 | - | 판정 없음 |');
    // 원래 있던 실패는 그냥 통과(✓)와 구별되게 덧붙인 말이 있다 (문구는 보지 않음)
    expect(body).toMatch(/test ✓, lint ✓ \(.+\), build ✗/);
    expect(body).toMatch(/<details>\n<summary>.+<\/summary>\n\n# 쿠폰 제거\n\n장바구니에서 쿠폰을 뗄 수 있다.\n\n<\/details>/);
    expect(body).not.toContain('.headquarters');
    expect(prBody({ ...input, specMarkdown: '가'.repeat(100_000) }).length).toBeLessThan(65_536);
  });
});

describe('parsePrView', () => {
  it('머지된 PR은 닫힌 시각도 있지만 머지로 읽고, 머지 시각을 쓴다', () => {
    expect(parsePrView('{"state":"MERGED","mergedAt":"2026-12-08T02:00:00Z","closedAt":"2026-12-08T02:00:01Z"}')).toEqual({ state: 'merged', at: '2026-12-08T02:00:00Z' });
    expect(parsePrView('{"state":"CLOSED","mergedAt":null,"closedAt":"2026-12-08T03:00:00Z"}')).toEqual({ state: 'closed', at: '2026-12-08T03:00:00Z' });
    // 시각이 없을 때 0001-01-01을 주는 판도 있다
    expect(parsePrView('{"state":"OPEN","mergedAt":"0001-01-01T00:00:00Z","closedAt":"0001-01-01T00:00:00Z"}')).toEqual({ state: 'open', at: null });
  });

  it('모르는 상태나 JSON이 아닌 출력은 PrError (상태를 잘못 적지 않게)', () => {
    expect(() => parsePrView('{"state":"DRAFT"}')).toThrow(PrError);
    expect(() => parsePrView('{}')).toThrow(PrError);
    expect(() => parsePrView('could not resolve to a PullRequest')).toThrow(PrError);
  });
});
