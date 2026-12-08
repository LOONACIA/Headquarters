import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexArgs, codexEnv, codexState, decideCodex, findRollout, findUserSkillFiles, parseCodex, readRollout } from '@hq/adapters';
import type { ProcExit } from '@hq/core';
import { fixture, replay, request } from './helpers.js';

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
  const profile = ['-c', 'default_permissions="headquarters"', '-c', 'permissions.headquarters.extends=":workspace"', '-c', 'permissions.headquarters.network.enabled=true'];
  const fs = `permissions.headquarters.filesystem={ 'C:\\Users\\u\\.ssh' = "deny", ":workspace_roots" = { ".git" = "read", ".agents" = "read", ".codex" = "read" } }`;
  const ctx = {
    userSkillFiles: ['C:\\Users\\u\\.agents\\skills\\orca-cli\\SKILL.md'],
    schemaFile: 'C:\\logs\\codex.schema.json',
    lastFile: 'C:\\logs\\codex.last.json',
    windowsSandbox: 'mxc' as const,
    denyRead: ['C:\\Users\\u\\.ssh'],
  };

  it('새 세션: 권한 프로필(작업 폴더 쓰기, 네트워크, 비밀 경로 막기), 고른 Windows 샌드박스, 격리, 스키마, stdin', () => {
    expect(codexArgs(implement(), ctx)).toEqual([
      'exec', '--json', '-C', 'C:\\wt\\run1',
      ...profile, '-c', fs,
      '-c', 'windows.sandbox="mxc"',
      '--ignore-user-config', '--disable', 'plugins', '--disable', 'apps',
      '-c', "skills.config=[{path='C:\\Users\\u\\.agents\\skills\\orca-cli\\SKILL.md',enabled=false}]",
      '--output-schema', 'C:\\logs\\codex.schema.json',
      '-o', 'C:\\logs\\codex.last.json', '-',
    ]);
  });

  it('resume에도 권한 프로필과 Windows 샌드박스를 항상 다시 넘긴다 (예전 -s, sandbox_mode는 쓰지 않음)', () => {
    const args = codexArgs(implement({ resumeSessionId: 'T1' }), ctx);
    expect(args.slice(0, 4 + profile.length)).toEqual(['exec', 'resume', 'T1', '--json', ...profile]);
    expect(args).not.toContain('-C');
    expect(args).not.toContain('-s');
    expect(args.join(' ')).not.toContain('sandbox_mode');
    expect(args).toEqual(expect.arrayContaining([fs, 'windows.sandbox="mxc"']));
  });

  it('읽기 전용이면 :read-only 프로필, 네트워크 없음', () => {
    const args = codexArgs(request({ access: 'read-only' }), { userSkillFiles: [], lastFile: 'l', windowsSandbox: 'elevated', denyRead: [] });
    expect(args).toEqual(expect.arrayContaining(['permissions.headquarters.extends=":read-only"', 'windows.sandbox="elevated"']));
    expect(args.join(' ')).not.toContain('network');
    expect(args.join(' ')).not.toContain('skills.config');
    expect(args).not.toContain('--output-schema');
  });

  it('Windows가 아니면 windows.sandbox를 넘기지 않는다', () => {
    expect(codexArgs(implement(), { ...ctx, windowsSandbox: null }).join(' ')).not.toContain('windows.sandbox');
  });

  it('격리 토글: 사용자 설정과 사용자 스킬을 따로 적용한다', () => {
    const userConfig = codexArgs(implement({ isolation: { userSkills: false, userConfig: true } }), ctx);
    expect(userConfig).not.toContain('--ignore-user-config');
    expect(userConfig.join(' ')).toContain('skills.config');
    expect(userConfig).toContain('windows.sandbox="mxc"');
    expect(userConfig).toContain('default_permissions="headquarters"');
    const userSkills = codexArgs(implement({ isolation: { userSkills: true, userConfig: false } }), ctx);
    expect(userSkills).toContain('--ignore-user-config');
    expect(userSkills.join(' ')).not.toContain('skills.config');
  });

  it('작은따옴표가 든 경로는 basic string으로 넘긴다', () => {
    const args = codexArgs(implement(), { ...ctx, userSkillFiles: ["C:\\it's\\SKILL.md"] });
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

  it('이어 간 스레드의 사용량은 스레드 누계라고 표시한다 (같은 일을 다시 시킨 resume의 출력 토큰이 두 배)', () => {
    const fresh = codexState();
    replay('codex/s9b-codex-iso.jsonl', parseCodex, fresh);
    const resumed = codexState({ resumed: true });
    replay('codex/s9b-codex-iso-resume.jsonl', parseCodex, resumed);
    expect(fresh.usage).toMatchObject({ outputTokens: 482 });
    expect(fresh.usage?.sessionTotal).toBeUndefined();
    expect(resumed.usage).toMatchObject({ inputTokens: 67469, cachedInputTokens: 50048, outputTokens: 963, sessionTotal: true });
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

  it('실제 5시간 한도 거부(error 뒤 turn.failed)를 한도로, 문구의 분이 끝날 때를 재개 시각으로', async () => {
    const s = codexState();
    const events = replay('codex/s7-codex-limit.jsonl', parseCodex, s);
    expect(events.filter((e) => e.type === 'limit_reached')).toHaveLength(1);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-codex-'));
    const v = await decideCodex(s, cleanExit, { req: implement(), codexHome: dir, lastFile: path.join(dir, 'none') });
    expect(v.outcome).toBe('limit');
    const at = new Date(s.limit?.resetAt ?? 0);
    expect([at.getHours(), at.getMinutes(), at.getSeconds()]).toEqual([1, 32, 0]);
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

  describe('권한 프로필과 비밀 경로 막기 (2026-12-06 실제 rollout의 모양)', () => {
    const threadId = '01a249c5-0000-7f52-a20c-895631e2c2e5';
    const secret = path.join(os.tmpdir(), 'hq-secret', '.ssh');
    function homeWith(profile: string, denied: string[]): string {
      const home = mkdtempSync(path.join(os.tmpdir(), 'hq-codex-home-'));
      const day = path.join(home, 'sessions', '2026', '12', '06');
      mkdirSync(day, { recursive: true });
      const entries = [
        { path: { type: 'special', value: { kind: 'root' } }, access: 'read' },
        { path: { type: 'path', path: 'C:\\wt\\run1' }, access: 'write' },
        ...denied.map((p) => ({ path: { type: 'path', path: p }, access: 'deny' })),
      ];
      const lines = [
        { type: 'session_meta', payload: { id: threadId, cli_version: '0.172.0' } },
        {
          type: 'turn_context',
          payload: {
            model: 'gpt-6.2-sol',
            sandbox_policy: { type: 'workspace-write', network_access: true },
            active_permission_profile: { id: profile, extends: ':workspace' },
            permission_profile: { type: 'managed', file_system: { type: 'restricted', entries }, network: 'enabled' },
          },
        },
      ];
      writeFileSync(path.join(day, `rollout-2026-12-06T14-13-03-${threadId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));
      return home;
    }
    const done = () => {
      const s = codexState();
      parseCodex({ type: 'thread.started', thread_id: threadId }, s);
      parseCodex({ type: 'turn.completed', usage: {} }, s);
      return s;
    };

    it('rollout에서 프로필 이름과 막힌 경로를 읽는다', () => {
      const home = homeWith('headquarters', [secret]);
      expect(readRollout(findRollout(home, threadId) as string)).toMatchObject({ profile: 'headquarters', denied: [secret], sandbox: 'workspace-write' });
    });

    it('정상: 기록에 고른 Windows 샌드박스를 함께 적는다 (Codex는 이것을 기록하지 않음)', async () => {
      const home = homeWith('headquarters', [secret]);
      const v = await decideCodex(done(), cleanExit, { req: implement(), codexHome: home, lastFile: 'x', windowsSandbox: 'mxc', denyRead: [secret.toUpperCase()] });
      expect(v).toMatchObject({ outcome: 'ok', sandbox: 'workspace-write · mxc' });
    });

    it('다른 프로필이 적용됐으면 (사용자 설정의 sandbox_mode 등) sandbox_mismatch', async () => {
      const home = homeWith(':workspace', [secret]);
      const v = await decideCodex(done(), cleanExit, { req: implement(), codexHome: home, lastFile: 'x', windowsSandbox: 'mxc', denyRead: [secret] });
      expect(v).toMatchObject({ outcome: 'sandbox_mismatch', error: expect.stringContaining(':workspace') });
    });

    it('막으라고 한 경로가 빠졌으면 sandbox_mismatch', async () => {
      const home = homeWith('headquarters', []);
      const v = await decideCodex(done(), cleanExit, { req: implement(), codexHome: home, lastFile: 'x', windowsSandbox: 'elevated', denyRead: [secret] });
      expect(v).toMatchObject({ outcome: 'sandbox_mismatch', error: `비밀 경로 막기가 적용되지 않음: ${secret}` });
    });

    it('프로필이 무시되고 예전 방식(-s, sandbox_mode)으로 돌았으면 막기가 없어 sandbox_mismatch (녹화한 예전 rollout)', async () => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'hq-codex-home-'));
      const day = path.join(home, 'sessions', '2026', '12', '05');
      mkdirSync(day, { recursive: true });
      cpSync(fixture('codex/rollout/s3a-impl.jsonl'), path.join(day, 'rollout-2026-12-05T13-10-28-01a24629-6d0c-7811-aa9f-a6fd2613bd2b.jsonl'));
      const s = codexState();
      replay('codex/s3a-codex-impl.jsonl', parseCodex, s);
      const v = await decideCodex(s, cleanExit, { req: implement({ outputSchema: { type: 'object' } }), codexHome: home, lastFile: path.join(home, 'x'), denyRead: [secret] });
      expect(v).toMatchObject({ outcome: 'sandbox_mismatch', error: expect.stringContaining('비밀 경로 막기가 적용되지 않음') });
      expect(s.warnings).toContain('rollout 파일에서 권한 프로필을 확인하지 못했습니다');
    });

    it('권한 기록이 아예 없는 rollout은 경고만 남긴다', async () => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'hq-codex-home-'));
      const day = path.join(home, 'sessions', '2026', '12', '06');
      mkdirSync(day, { recursive: true });
      writeFileSync(path.join(day, `rollout-x-${threadId}.jsonl`), JSON.stringify({ type: 'turn_context', payload: { model: 'm', sandbox_policy: { type: 'workspace-write' } } }));
      const s = done();
      const v = await decideCodex(s, cleanExit, { req: implement(), codexHome: home, lastFile: 'x', denyRead: [secret] });
      expect(v.outcome).toBe('ok');
      expect(s.warnings).toEqual(expect.arrayContaining(['rollout 파일에서 권한 프로필을 확인하지 못했습니다', 'rollout 파일에서 비밀 경로 막기를 확인하지 못했습니다']));
    });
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

  it('시간 제한으로 끊긴 실행은 turn.completed가 없다', () => {
    const s = codexState();
    replay('codex/m1-codex-timeout.jsonl', parseCodex, s);
    expect(s.turnCompleted).toBe(false);
    expect(s.sessionId).toBeDefined();
  });
});
