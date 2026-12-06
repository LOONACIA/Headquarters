// hq usage의 출력 형식: 길드원마다 창 하나씩 줄로, 80% 이상이면 주의 표시, 읽지 못하면 이유.
import { describe, expect, it } from 'vitest';
import { formatUsage } from '../src/commands/usage.js';

describe('hq usage', () => {
  it('길드원마다 창을 줄로 보여 주고, 80% 이상이면 !, 읽지 못하면 ✗', () => {
    const reset = new Date(2026, 11, 7, 10).getTime();
    const text = formatUsage(
      [
        { agent: 'claude-code', ok: true, checkedAt: 0, windows: [{ label: '5시간', usedPercent: 18, resetsAt: reset }, { label: '주간', usedPercent: 46, resetsAt: null }] },
        { agent: 'codex', ok: false, checkedAt: 0, windows: [{ label: '주간', usedPercent: 86.4, resetsAt: null }], error: 'app-server 없음' },
        { agent: 'antigravity', ok: false, checkedAt: 0, windows: [], error: '로그인 필요' },
      ],
      { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' },
    );
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/^ {2}✓ Claude Code {2}5시간 +18% {2}.+에 다시 채워짐$/);
    expect(lines[1]).toMatch(/^ {4} {11} {2}주간 +46% {2}리셋 시각 모름$/);
    expect(lines[2]).toMatch(/^ {2}! Codex +주간 +86%/);
    expect(lines[3]).toContain('(다시 읽지 못함: app-server 없음)');
    expect(lines[4]).toMatch(/^ {2}✗ Antigravity {2}읽지 못함: 로그인 필요$/);
  });
});
