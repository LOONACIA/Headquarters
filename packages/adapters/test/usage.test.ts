// 구독 사용량 읽기: 세 에이전트의 출력 해석과, 가짜 CLI로 조회 과정(요청 순서, 홈 폴더, 비용 막기)을 확인한다.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  agyUsageFromJson,
  claudeUsageFromResult,
  codexAppServerRequest,
  codexUsageFromRateLimits,
  parseClaudeReset,
  parseClaudeUsageText,
  readAgyUsage,
  readClaudeUsage,
  readCodexUsage,
  windowLabel,
} from '@hq/adapters';

const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-usage-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function script(name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, body);
  return file;
}

const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo, d, h, mi).getTime();
const NOW = new Date(2026, 11, 6, 15, 0);

const CLAUDE_TEXT = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 18% used · 17m of 5h · resets Dec 6, 6:20pm (Asia/Seoul)',
  'Current week (all models): 46% used · day 7 of 7 · resets Dec 7, 10am (Asia/Seoul)',
  'Current week (Fable): 0% used · resets Dec 7, 10am (Asia/Seoul)',
  '',
  "What's contributing to your usage?",
  '  87%  Check which models your subagents use',
].join('\n');

describe('Claude /usage', () => {
  it('리셋 시각을 이 컴퓨터의 시간대로 읽고, 지난 날짜는 다음 해로 본다', () => {
    expect(parseClaudeReset('Dec 6, 6:20pm (Asia/Seoul)', NOW)).toBe(at(2026, 11, 6, 18, 20));
    expect(parseClaudeReset('Dec 7, 10am (Asia/Seoul)', NOW)).toBe(at(2026, 11, 7, 10));
    expect(parseClaudeReset('Jan 2, 9am', new Date(2026, 11, 30, 12))).toBe(at(2027, 0, 2, 9));
    expect(parseClaudeReset('6:20pm', NOW)).toBe(at(2026, 11, 6, 18, 20));
    expect(parseClaudeReset('10am (Asia/Seoul)', NOW)).toBe(at(2026, 11, 7, 10));
    expect(parseClaudeReset('12am', NOW)).toBe(at(2026, 11, 7, 0));
    expect(parseClaudeReset('12pm', new Date(2026, 11, 6, 9))).toBe(at(2026, 11, 6, 12));
    expect(parseClaudeReset('in 3 hours', NOW)).toBeNull();
  });

  it('세션은 5시간, 전체 모델 주간은 주간, 모델별 주간은 이름을 붙인다', () => {
    expect(parseClaudeUsageText(CLAUDE_TEXT, NOW)).toEqual([
      { label: '5시간', usedPercent: 18, resetsAt: at(2026, 11, 6, 18, 20) },
      { label: '주간', usedPercent: 46, resetsAt: at(2026, 11, 7, 10) },
      { label: '주간 (Fable)', usedPercent: 0, resetsAt: at(2026, 11, 7, 10) },
    ]);
    expect(parseClaudeUsageText('Current session: 0% used', NOW)).toEqual([{ label: '5시간', usedPercent: 0, resetsAt: null }]);
  });

  it('모델을 불렀거나(비용) 오류면 실패로 본다', () => {
    const ok = claudeUsageFromResult(JSON.stringify({ type: 'result', is_error: false, num_turns: 0, total_cost_usd: 0, result: CLAUDE_TEXT }), NOW);
    expect(ok).toMatchObject({ agent: 'claude-code', ok: true, checkedAt: NOW.getTime() });
    expect(ok.windows.map((w) => w.label)).toEqual(['5시간', '주간', '주간 (Fable)']);
    expect(claudeUsageFromResult(JSON.stringify({ num_turns: 1, total_cost_usd: 0.14, result: '...' }), NOW)).toMatchObject({ ok: false, error: expect.stringContaining('모델 호출') });
    expect(claudeUsageFromResult(JSON.stringify({ num_turns: 0, is_error: true, result: '로그인 필요' }), NOW)).toMatchObject({ ok: false, error: '로그인 필요' });
    expect(claudeUsageFromResult(JSON.stringify({ num_turns: 0, result: 'Unknown command' }), NOW)).toMatchObject({ ok: false, error: expect.stringContaining('사용량 줄') });
    expect(claudeUsageFromResult('not json', NOW)).toMatchObject({ ok: false, windows: [] });
  });

  it('격리 옵션으로 묻고, 모델 호출로 넘어가면 그 뒤로는 묻지 않는다', async () => {
    const fake = script(
      'claude.mjs',
      `const [mode, ...args] = process.argv.slice(2);
const want = ['-p', '/usage', '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--no-session-persistence'];
const ok = want.every((a, i) => args[i] === a);
const cost = mode === 'cost';
console.log(JSON.stringify({ type: 'result', is_error: !ok, num_turns: cost ? 1 : 0, total_cost_usd: cost ? 0.14 : 0, result: ok ? ${JSON.stringify(CLAUDE_TEXT)} : 'bad args: ' + args.join(' ') }));`,
    );
    const ok = await readClaudeUsage({ command: process.execPath, args: [fake, 'ok'] }, { now: () => NOW });
    expect(ok).toMatchObject({ ok: true, windows: [{ label: '5시간', usedPercent: 18 }, { label: '주간', usedPercent: 46 }, { label: '주간 (Fable)' }] });
    expect(await readClaudeUsage({ command: process.execPath, args: [fake, 'cost'] }, { now: () => NOW })).toMatchObject({ ok: false, error: expect.stringContaining('모델 호출') });
    // 정상인 CLI로 바꿔도 이 프로세스에서는 다시 묻지 않는다
    expect(await readClaudeUsage({ command: process.execPath, args: [fake, 'ok'] }, { now: () => NOW })).toMatchObject({ ok: false, error: expect.stringContaining('다시 읽지 않습니다') });
  });
});

describe('Codex 사용 한도', () => {
  it('창 길이로 이름을 붙이고 초 단위 리셋 시각을 ms로', () => {
    expect(windowLabel(300)).toBe('5시간');
    expect(windowLabel(10_080)).toBe('주간');
    expect(windowLabel(1440)).toBe('1일');
    expect(windowLabel(120)).toBe('2시간');
    expect(windowLabel(45)).toBe('45분');
    const u = codexUsageFromRateLimits(
      { rateLimits: { primary: { usedPercent: 19, windowDurationMins: 10_080, resetsAt: 1_796_888_281 }, secondary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1_796_551_987 } } },
      5,
    );
    expect(u).toEqual({
      agent: 'codex',
      ok: true,
      checkedAt: 5,
      windows: [
        { label: '5시간', usedPercent: 1, resetsAt: 1_796_551_987_000 },
        { label: '주간', usedPercent: 19, resetsAt: 1_796_888_281_000 },
      ],
    });
    expect(codexUsageFromRateLimits({}, 5)).toMatchObject({ ok: false, windows: [] });
    expect(codexUsageFromRateLimits({ rateLimits: { primary: null, secondary: null } }, 5)).toMatchObject({ ok: false });
  });

  // 가짜 app-server: initialize에 답하고, initialized 알림을 받은 뒤에만 사용 한도에 답한다. 스스로 끝나지 않는다
  const server = () =>
    script(
      'app-server.mjs',
      `const mode = process.argv[2];
let buf = '', ready = false;
process.stdin.setEncoding('utf8').on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (mode === 'silent') continue;
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    if (m.id === 1 && m.method === 'initialize' && m.params?.clientInfo?.name) out({ id: 1, result: {} });
    else if (m.method === 'initialized') ready = true;
    else if (m.id === 2 && m.method === 'account/rateLimits/read') {
      if (!ready) out({ id: 2, error: { message: 'not initialized' } });
      else if (mode === 'error') out({ id: 2, error: { message: '로그인이 필요합니다' } });
      else { process.stdout.write('잡음 한 줄\\n'); out({ id: 2, result: { rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 100 }, secondary: { usedPercent: 7.5, windowDurationMins: 10080, resetsAt: 200 } } } }); }
    }
  }
});
setInterval(() => {}, 1000);`,
    );

  it('app-server에 초기화 뒤 사용 한도를 묻고, 끝나지 않는 서버는 정리한다', async () => {
    const fake = server();
    const u = await readCodexUsage({ command: process.execPath, args: [fake, 'ok'] }, { now: () => 9 });
    expect(u).toEqual({ agent: 'codex', ok: true, checkedAt: 9, windows: [{ label: '5시간', usedPercent: 42, resetsAt: 100_000 }, { label: '주간', usedPercent: 7.5, resetsAt: 200_000 }] });
    expect(await readCodexUsage({ command: process.execPath, args: [fake, 'error'] }, { now: () => 9 })).toMatchObject({ ok: false, error: '로그인이 필요합니다' });
    expect(await codexAppServerRequest({ command: process.execPath, args: [fake, 'silent'] }, 'account/rateLimits/read', 500)).toEqual({ error: '시간 초과 (1초)' });
    expect(await codexAppServerRequest({ command: path.join(dir, 'no-such-codex.exe'), args: [] }, 'x', 2_000)).toMatchObject({ error: expect.any(String) });
  });
});

describe('agy usage', () => {
  const json = (o: Record<string, unknown> = {}) =>
    JSON.stringify({
      status: 'SUCCESS',
      response: '',
      command: {
        name: 'usage',
        data: {
          groups: [
            { name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 0.1, reset_time: '2026-12-06T12:00:00Z' }] },
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.9798933267593384, reset_time: '2026-12-13T00:10:09Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
              ],
            },
          ],
        },
      },
      ...o,
    });

  it('Gemini 묶음의 남은 비율을 쓴 비율로 바꾸고, 1970년 리셋은 모름으로', () => {
    expect(agyUsageFromJson(json(), 3)).toEqual({
      agent: 'antigravity',
      ok: true,
      checkedAt: 3,
      windows: [
        { label: '5시간', usedPercent: 0, resetsAt: null },
        { label: '주간', usedPercent: 2, resetsAt: Date.parse('2026-12-13T00:10:09Z') },
      ],
    });
    expect(agyUsageFromJson(json({ status: 'ERROR', response: 'not signed in' }), 3)).toMatchObject({ ok: false, error: 'ERROR not signed in' });
    expect(agyUsageFromJson(JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [] } } }), 3)).toMatchObject({ ok: false });
    expect(agyUsageFromJson('oops', 3)).toMatchObject({ ok: false });
  });

  it('실행할 때와 같은 앱 전용 홈으로 묻는다', async () => {
    const home = path.join(dir, 'agy-home');
    const fake = script(
      'agy.mjs',
      `const [expected, ...args] = process.argv.slice(2);
const ok = process.env.USERPROFILE === expected && process.env.HOME === expected && args.join(' ') === 'usage --json';
console.log(ok ? ${JSON.stringify(json())} : JSON.stringify({ status: 'ERROR', response: 'home=' + process.env.USERPROFILE + ' args=' + args.join(' ') }));`,
    );
    const u = await readAgyUsage({ command: process.execPath, args: [fake, home] }, home, { now: () => 4 });
    expect(u).toMatchObject({ ok: true, windows: [{ label: '5시간' }, { label: '주간', usedPercent: 2 }] });
  });
});
