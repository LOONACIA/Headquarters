import { describe, expect, it } from 'vitest';
import { detectLimitText, parseResetTime, unwrapShellCommand } from '@hq/adapters';

describe('parseResetTime', () => {
  const now = new Date(2026, 11, 5, 14, 0, 0); // 2026-12-05 14:00 (로컬)

  it('상대 시간', () => {
    expect(parseResetTime('Try again in 2 hours 5 minutes.', now)).toBe(now.getTime() + 2 * 3_600_000 + 5 * 60_000);
    expect(parseResetTime('retry in 30s', now)).toBe(now.getTime() + 30_000);
    expect(parseResetTime('resets in 1 day and 3 hours', now)).toBe(now.getTime() + 27 * 3_600_000);
  });

  it('시각만: 오늘, 지났으면 내일 (그 분이 끝날 때)', () => {
    expect(parseResetTime('Try again at 3:05 PM.', now)).toBe(new Date(2026, 11, 5, 15, 6).getTime());
    expect(parseResetTime('resets 9am', now)).toBe(new Date(2026, 11, 6, 9, 1).getTime());
    expect(parseResetTime('resets at 13:30', now)).toBe(new Date(2026, 11, 6, 13, 31).getTime());
  });

  it('날짜가 있는 시각', () => {
    expect(parseResetTime('Try again at Dec 6th, 2026 3:05 PM.', now)).toBe(new Date(2026, 11, 6, 15, 6).getTime());
    expect(parseResetTime('resets at 2026-12-06T15:05:30', now)).toBe(new Date(2026, 11, 6, 15, 5, 30).getTime());
  });

  it('리셋 전에 받은 Codex 문구에서 고른 재개 시각은 실제 리셋부터 1분 안이다', () => {
    // 2026-12-09 실제 5시간 한도: 리셋 01:31:40, 문구 "try again at 1:31 AM" (초를 버림).
    // 리셋 날이 아니면 날짜를 붙인다 (codex-cli 0.174.0의 형식 문자열 "%b %-d<접미사>, %Y %-I:%M %p").
    const reset = new Date(2026, 11, 9, 1, 31, 40).getTime();
    const message = (shown: string) => `You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${shown}.`;
    for (const before of [5 * 3_600_000, 3_600_000, 60_000, 35_000, 1_000]) {
      const received = new Date(reset - before);
      const shown = received.getDate() === 9 ? '1:31 AM' : 'Dec 9th, 2026 1:31 AM';
      const at = parseResetTime(message(shown), received);
      expect(at).toBeGreaterThanOrEqual(reset);
      expect(at).toBeLessThanOrEqual(reset + 60_000);
    }
  });

  it('읽을 수 없으면 undefined', () => {
    expect(parseResetTime('usage limit reached', now)).toBeUndefined();
    expect(parseResetTime('try again later', now)).toBeUndefined();
  });
});

describe('detectLimitText', () => {
  it('한도 문구', () => {
    expect(detectLimitText("You've hit your usage limit.")).toMatchObject({ detail: expect.any(String) });
    expect(detectLimitText('429 Too Many Requests')).not.toBeNull();
    expect(detectLimitText('RESOURCE_EXHAUSTED')).not.toBeNull();
  });

  it('한도가 아닌 오류', () => {
    expect(detectLimitText('stream disconnected before completion')).toBeNull();
    expect(detectLimitText('file does not exist')).toBeNull();
  });
});

describe('명령 감싸기 벗기기', () => {
  it('Codex의 PowerShell 감싸기를 벗긴다', () => {
    expect(unwrapShellCommand(`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npm test'`)).toBe('npm test');
    expect(unwrapShellCommand('git status')).toBe('git status');
    // 실제 녹화: pwsh 전체 경로, 안쪽에 따옴표가 섞여 끝 따옴표가 다름
    const pwsh = String.raw`"C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\Microsoft.PowerShell_8wekyb3d8bbwe\\pwsh.exe"`;
    expect(unwrapShellCommand(`${pwsh} -Command 'npm.cmd test'`)).toBe('npm.cmd test');
    expect(unwrapShellCommand(`${pwsh} -Command 'git diff --check; git diff --stat"`)).toBe('git diff --check; git diff --stat"');
    // 셸이 아닌 실행 파일의 -c는 건드리지 않는다
    expect(unwrapShellCommand('node -c app.js')).toBe('node -c app.js');
  });
});
