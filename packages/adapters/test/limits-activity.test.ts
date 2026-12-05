import { describe, expect, it } from 'vitest';
import { commandActivity, detectLimitText, parseResetTime, unwrapShellCommand } from '@hq/adapters';

describe('parseResetTime', () => {
  const now = new Date(2026, 11, 5, 14, 0, 0); // 2026-12-05 14:00 (로컬)

  it('상대 시간', () => {
    expect(parseResetTime('Try again in 2 hours 5 minutes.', now)).toBe(now.getTime() + 2 * 3_600_000 + 5 * 60_000);
    expect(parseResetTime('retry in 30s', now)).toBe(now.getTime() + 30_000);
    expect(parseResetTime('resets in 1 day and 3 hours', now)).toBe(now.getTime() + 27 * 3_600_000);
  });

  it('시각만: 오늘, 지났으면 내일', () => {
    expect(parseResetTime('Try again at 3:05 PM.', now)).toBe(new Date(2026, 11, 5, 15, 5).getTime());
    expect(parseResetTime('resets 9am', now)).toBe(new Date(2026, 11, 6, 9, 0).getTime());
    expect(parseResetTime('resets at 13:30', now)).toBe(new Date(2026, 11, 6, 13, 30).getTime());
  });

  it('날짜가 있는 시각', () => {
    expect(parseResetTime('Try again at Dec 6th, 2026 3:05 PM.', now)).toBe(new Date(2026, 11, 6, 15, 5).getTime());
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

describe('활동 분류', () => {
  it('테스트 명령은 testing, 나머지는 running', () => {
    expect(commandActivity('npm test')).toBe('testing');
    expect(commandActivity('npm run test -- --watch=false')).toBe('testing');
    expect(commandActivity('node --test test/')).toBe('testing');
    expect(commandActivity('npx vitest run')).toBe('testing');
    expect(commandActivity('pytest -q')).toBe('testing');
    expect(commandActivity('git status')).toBe('running');
    expect(commandActivity('npm install')).toBe('running');
  });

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
