import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexArgs, codexEnv, codexState, decideCodex, findRollout, findUserSkillFiles, parseCodex, readRollout } from '@hq/adapters';
import type { ProcExit } from '@hq/core';
import { fixture, fixtureLines, replay, request } from './helpers.js';

const cleanExit: ProcExit = { code: 0, signal: null, durationMs: 1, timedOut: false, cancelled: false, stderrTail: '', warnings: [] };
const implement = (o = {}) => request({ role: 'implement', access: 'workspace-write', ...o });

describe('codexEnv (Windows 샌드박스 안의 git과 PowerShell)', () => {
  it('작업 사본만 git safe.directory로 알리고, 사용자의 실행 정책을 넘긴다', () => {
    expect(codexEnv('C:\\hq\\worktrees\\p\\run1', {}, 'RemoteSigned', 'win32')).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'safe.directory',
      GIT_CONFIG_VALUE_0: 'C:/hq/worktrees/p/run1',
      PSExecutionPolicyPreference: 'RemoteSigned',
    });
  });

  it('이미 있는 GIT_CONFIG 설정 뒤에 붙이고, 사용자가 정한 프로세스 정책이나 설정이 없으면 건드리지 않는다', () => {
    const base = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1', GIT_CONFIG_KEY_1: 'c.d', GIT_CONFIG_VALUE_1: '2', PSExecutionPolicyPreference: 'AllSigned' };
    expect(codexEnv('D:\\wt', base, 'RemoteSigned', 'win32')).toEqual({ GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_2: 'safe.directory', GIT_CONFIG_VALUE_2: 'D:/wt' });
    expect(codexEnv('D:\\wt', {}, null, 'win32')).not.toHaveProperty('PSExecutionPolicyPreference');
  });

  it('Windows가 아니면 아무것도 넣지 않는다 (샌드박스가 같은 사용자로 돈다)', () => {
    expect(codexEnv('/w', {}, 'RemoteSigned', 'linux')).toEqual({});
  });
});

describe('codexArgs', () => {
  const ctx = { userSkillFiles: ['C:\\Users\\u\\.agents\\skills\\orca-cli\\SKILL.md'], schemaFile: 'C:\\logs\\codex.schema.json', lastFile: 'C:\\logs\\codex.last.json' };

  it('새 세션: 샌드박스, 네트워크, windows.sandbox, 격리, 스키마, stdin', () => {
    expect(codexArgs(implement(), ctx)).toEqual([
      'exec', '--json', '-C', 'C:\\wt\\run1', '-s', 'workspace-write',
      '-c', 'sandbox_workspace_write.network_access=true',
      '-c', 'windows.sandbox="elevated"',
      '--ignore-user-config', '--disable', 'plugins', '--disable', 'apps',
      '-c', "skills.config=[{path='C:\\Users\\u\\.agents\\skills\\orca-cli\\SKILL.md',enabled=false}]",
      '--output-schema', 'C:\\logs\\codex.schema.json',
      '-o', 'C:\\logs\\codex.last.json', '-',
    ]);
  });

  it('resume에는 샌드박스 설정 세 개를 항상 다시 넘긴다', () => {
    const args = codexArgs(implement({ resumeSessionId: 'T1' }), ctx);
    expect(args.slice(0, 6)).toEqual(['exec', 'resume', 'T1', '--json', '-c', 'sandbox_mode="workspace-write"']);
    expect(args).not.toContain('-C');
    expect(args).toEqual(expect.arrayContaining(['sandbox_workspace_write.network_access=true', 'windows.sandbox="elevated"']));
  });

  it('읽기 전용이면 네트워크 설정 없이 read-only, windows.sandbox는 유지', () => {
    const args = codexArgs(request({ access: 'read-only' }), { userSkillFiles: [], lastFile: 'l' });
    expect(args).toEqual(expect.arrayContaining(['-s', 'read-only', 'windows.sandbox="elevated"']));
    expect(args).not.toContain('sandbox_workspace_write.network_access=true');
    expect(args.join(' ')).not.toContain('skills.config');
    expect(args).not.toContain('--output-schema');
  });

  it('격리 토글: 사용자 설정과 사용자 스킬을 따로 적용한다', () => {
    const userConfig = codexArgs(implement({ isolation: { userSkills: false, userConfig: true } }), ctx);
    expect(userConfig).not.toContain('--ignore-user-config');
    expect(userConfig.join(' ')).toContain('skills.config');
    expect(userConfig).toContain('windows.sandbox="elevated"');
    const userSkills = codexArgs(implement({ isolation: { userSkills: true, userConfig: false } }), ctx);
    expect(userSkills).toContain('--ignore-user-config');
    expect(userSkills.join(' ')).not.toContain('skills.config');
  });

  it('작은따옴표가 든 경로는 basic string으로 넘긴다', () => {
    const args = codexArgs(implement(), { userSkillFiles: ["C:\\it's\\SKILL.md"], lastFile: 'l' });
    expect(args).toContain('skills.config=[{path="C:\\\\it\'s\\\\SKILL.md",enabled=false}]');
  });

  it('모델 지정', () => {
    expect(codexArgs(implement({ model: 'gpt-x' }), ctx)).toEqual(expect.arrayContaining(['-m', 'gpt-x']));
  });
});

describe('findUserSkillFiles', () => {
  it('.system과 SKILL.md 없는 폴더는 뺀다', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hq-skills-'));
    for (const d of ['orca-cli', '.system', 'empty']) mkdirSync(path.join(root, d));
    writeFileSync(path.join(root, 'orca-cli', 'SKILL.md'), '');
    writeFileSync(path.join(root, '.system', 'SKILL.md'), '');
    expect(findUserSkillFiles([root, path.join(root, 'missing')])).toEqual([path.join(root, 'orca-cli', 'SKILL.md')]);
  });
});

describe('parseCodex (녹화)', () => {
  it('구현 성공: 스레드, 명령 활동(테스트 구분), 파일 변경, 사용량', () => {
    const s = codexState();
    const events = replay('codex/s3a-codex-impl.jsonl', parseCodex, s);
    expect(events[0]).toEqual({ type: 'started', sessionId: '01a24629-6d0c-7811-aa9f-a6fd2613bd2b' });
    const commands = events.filter((e) => e.type === 'tool' && e.name === 'command' && e.status === 'started');
    expect(commands.length).toBe(4);
    expect(commands.some((e) => e.type === 'tool' && e.activity === 'testing')).toBe(true);
    expect(commands.every((e) => e.type === 'tool' && !e.detail?.includes('powershell.exe'))).toBe(true);
    const changed = events.flatMap((e) => (e.type === 'file_change' ? e.paths : []));
    expect(changed.some((p) => p.endsWith('cart.js'))).toBe(true);
    expect(s.turnCompleted).toBe(true);
    expect(s.usage).toMatchObject({ inputTokens: 144651, cachedInputTokens: 118656, outputTokens: 2630 });
    expect(s.text).toContain('"summary"');
    expect(s.denials).toEqual([]);
  });

  it('windows.sandbox 없이 격리하면 명령이 모두 막힌다 → 권한 거부로 기록', () => {
    const s = codexState();
    replay('codex/s9b-codex-iso-nowin.jsonl', parseCodex, s);
    expect(s.turnCompleted).toBe(true);
    // 이 녹화는 명령 이벤트 없이 최종 응답에만 거부 내용이 있다. 실제 판정은 rollout 샌드박스로 한다.
    expect(s.text).toContain('blocked by policy');
  });

  it('개발 중 기능 경고(error 항목)는 실행을 멈추지 않는다', () => {
    const s = codexState();
    const events = replay('codex/s9-codex-iuc-skiphost.jsonl', parseCodex, s);
    expect(events.some((e) => e.type === 'warning')).toBe(true);
    expect(s.turnCompleted).toBe(true);
  });

  it('명령 출력의 샌드박스 차단을 권한 거부로 본다', () => {
    const s = codexState();
    const events = parseCodex({ type: 'item.completed', item: { id: 'i', type: 'command_execution', command: 'echo x > ..\\a', aggregated_output: 'exec_command failed: CreateProcess rejected: blocked by policy', exit_code: 1, status: 'failed' } }, s);
    expect(events).toContainEqual(expect.objectContaining({ type: 'permission_denied', tool: 'command' }));
  });

  it('turn.failed의 한도 문구 → 한도, 재개 시각', () => {
    const s = codexState();
    parseCodex({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again in 3 hours." } }, s);
    expect(s.limit?.resetAt).toBeGreaterThan(Date.now() + 2.9 * 3_600_000);
  });

  it('일시 오류 이벤트의 한도 문구는 턴이 끝내 실패했을 때만 한도', async () => {
    const ok = codexState();
    parseCodex({ type: 'error', message: 'rate limited, retrying' }, ok);
    parseCodex({ type: 'turn.completed', usage: {} }, ok);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-codex-'));
    const ctx = { req: implement(), codexHome: dir, lastFile: path.join(dir, 'none') };
    expect((await decideCodex(ok, cleanExit, ctx)).outcome).toBe('ok');
    const failed = codexState();
    parseCodex({ type: 'error', message: 'usage limit reached' }, failed);
    expect((await decideCodex(failed, cleanExit, ctx)).outcome).toBe('limit');
    expect(failed.limit).toBeDefined();
  });
});

describe('rollout', () => {
  function codexHomeWith(label: string, threadId: string): string {
    const home = mkdtempSync(path.join(os.tmpdir(), 'hq-codex-home-'));
    const day = path.join(home, 'sessions', '2026', '12', '05');
    mkdirSync(day, { recursive: true });
    cpSync(fixture(`codex/rollout/${label}.jsonl`), path.join(day, `rollout-2026-12-05T13-10-28-${threadId}.jsonl`));
    return home;
  }

  it('turn_context에서 모델과 샌드박스, session_meta에서 CLI 버전', () => {
    const home = codexHomeWith('s9b-iso-workspace-write', '01a24653-d050-7c20-9bd7-38250b8d4ac2');
    const file = findRollout(home, '01a24653-d050-7c20-9bd7-38250b8d4ac2');
    expect(file).toBeDefined();
    expect(readRollout(file as string)).toMatchObject({ model: 'gpt-6.2-sol', sandbox: 'workspace-write', cliVersion: '0.172.0' });
    expect(findRollout(home, 'nope')).toBeUndefined();
  });

  it('요청은 workspace-write인데 read-only로 적용됐으면 sandbox_mismatch', async () => {
    const threadId = '01a24654-7cac-7fa1-b2fd-ca8a3d7aa113';
    const home = codexHomeWith('s9b-iso-nowin-read-only', threadId);
    const s = codexState();
    replay('codex/s9b-codex-iso-nowin.jsonl', parseCodex, s);
    const v = await decideCodex(s, cleanExit, { req: implement({ outputSchema: { type: 'object' } }), codexHome: home, lastFile: path.join(home, 'x') });
    expect(v).toMatchObject({ outcome: 'sandbox_mismatch', sandbox: 'read-only', model: 'gpt-6.2-sol' });
  });

  it('정상: -o 파일이 없으면 마지막 응답 텍스트를 JSON으로 읽는다', async () => {
    const threadId = '01a24629-6d0c-7811-aa9f-a6fd2613bd2b';
    const home = codexHomeWith('s3a-impl', threadId);
    const s = codexState();
    replay('codex/s3a-codex-impl.jsonl', parseCodex, s);
    const v = await decideCodex(s, cleanExit, { req: implement({ outputSchema: { type: 'object' } }), codexHome: home, lastFile: path.join(home, 'x') });
    expect(v.outcome).toBe('ok');
    expect(v.structured).toMatchObject({ summary: expect.any(String) });
    expect(v.sandbox).toBe('workspace-write');
  });

  it('turn.completed 없이 끝나면 agent_error', async () => {
    const v = await decideCodex(codexState(), { ...cleanExit, code: 1, stderrTail: 'boom' }, { req: implement(), codexHome: os.tmpdir(), lastFile: 'x' });
    expect(v).toMatchObject({ outcome: 'agent_error', error: expect.stringContaining('boom') });
  });
});

describe('M1 실제 실행 녹화', () => {
  it('pwsh 전체 경로로 감싼 명령을 모두 벗기고, npm.cmd test는 testing', () => {
    const s = codexState();
    const events = replay('codex/m1-codex-impl.jsonl', parseCodex, s);
    const commands = events.flatMap((e) => (e.type === 'tool' && e.name === 'command' && e.status === 'started' ? [e] : []));
    expect(commands.length).toBeGreaterThan(3);
    expect(commands.every((e) => !e.detail?.includes('pwsh.exe'))).toBe(true);
    expect(commands.find((e) => e.detail === 'npm.cmd test')?.activity).toBe('testing');
    expect(s.turnCompleted).toBe(true);
  });

  it('resume도 같은 rollout에 workspace-write로 기록된다', () => {
    const lines = fixtureLines('codex/rollout/m1-impl-and-resume.jsonl') as { type: string; payload: { sandbox_policy?: { type: string } } }[];
    const sandboxes = lines.filter((l) => l.type === 'turn_context').map((l) => l.payload.sandbox_policy?.type);
    expect(sandboxes).toEqual(['workspace-write', 'workspace-write']);
  });

  it('시간 제한으로 끊긴 실행은 turn.completed가 없다', () => {
    const s = codexState();
    replay('codex/m1-codex-timeout.jsonl', parseCodex, s);
    expect(s.turnCompleted).toBe(false);
    expect(s.sessionId).toBeDefined();
  });
});
