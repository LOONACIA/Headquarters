import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agyArgs, agyEnv, agySandboxGrants, agyState, agyStdin, agyWriteSettings, decideAgy, parseAgy, worktreeGitDir } from '@hq/adapters';
import type { ProcExit } from '@hq/core';
import { replay, request } from './helpers.js';

const cleanExit: ProcExit = { code: 0, signal: null, durationMs: 1, timedOut: false, cancelled: false, stderrTail: '', warnings: [] };
const verify = (o = {}) => request({ role: 'verify', model: 'gemini-4-neon-medium', ...o });

describe('agyArgs', () => {
  it('검증: 모델, deny 설정, 스키마, -p 빈 문자열', () => {
    expect(agyArgs(verify({ outputSchema: { type: 'object' } }))).toEqual([
      '--output-format', 'stream-json', '--input-format', 'stream-json',
      '--model', 'gemini-4-neon-medium',
      '--settings', '{"permissions":{"deny":["write_file(*)","command(*)"]}}',
      '--json-schema', '{"type":"object"}',
      '-p', '',
    ]);
  });

  it('작업 폴더 밖 읽기(readDirs)는 읽기만 열고, 읽기 전용의 쓰기·명령 막기는 그대로 둔다 (결정 65)', () => {
    const dirs = ['C:\\hq\\runs\\r1\\attachments', 'C:\\hq\\runs\\r1\\artifacts\\checks-s3'];
    const settings = (args: string[]) => JSON.parse(args[args.indexOf('--settings') + 1]!);
    expect(settings(agyArgs(verify({ readDirs: dirs })))).toEqual({
      permissions: { allow: ['read_file(C:/hq/runs/r1/attachments)', 'read_file(C:/hq/runs/r1/artifacts/checks-s3)'], deny: ['write_file(*)', 'command(*)'] },
    });
    const impl = request({ role: 'implement', access: 'workspace-write', model: 'gemini-4-neon-medium', readDirs: [dirs[0]!] });
    expect(settings(agyArgs(impl, { gitDir: 'L:\\repo\\.git' }))).toEqual({
      toolPermission: 'proceed-in-sandbox',
      permissions: { allow: ['read_file(L:/repo/.git)', 'read_file(C:/hq/runs/r1/attachments)'] },
    });
  });

  it('모델이 없거나 Gemini가 아니면 거부한다', () => {
    expect(() => agyArgs(request({ role: 'verify' }))).toThrow(/모델/);
    expect(() => agyArgs(verify({ model: 'claude-sonnet' }))).toThrow(/Gemini/);
  });

  it('구현: accept-edits, 샌드박스, proceed-in-sandbox, 거래처 .git 읽기 (S11)', () => {
    const impl = request({ role: 'implement', access: 'workspace-write', model: 'gemini-4-neon-medium', cwd: 'C:\\hq\\worktrees\\p\\r1', outputSchema: { type: 'object' } });
    const args = agyArgs(impl, { gitDir: 'L:\\repo\\.git' });
    expect(args.slice(0, 9)).toEqual([
      '--output-format', 'stream-json', '--input-format', 'stream-json',
      '--model', 'gemini-4-neon-medium',
      '--mode', 'accept-edits', '--sandbox',
    ]);
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toEqual({
      toolPermission: 'proceed-in-sandbox',
      permissions: { allow: ['read_file(L:/repo/.git)'] },
    });
    expect(args.slice(-2)).toEqual(['-p', '']);
    // 이어 가기(재시도·충돌 풀기)도 같은 권한을 다시 넘긴다
    const resumed = agyArgs({ ...impl, resumeSessionId: 'conv-9' }, {});
    expect(resumed).toContain('--sandbox');
    expect(resumed.slice(-4)).toEqual(['--conversation', 'conv-9', '-p', '']);
    expect(JSON.parse(resumed[resumed.indexOf('--settings') + 1]!).permissions.allow).toEqual([]);
  });

  it('작업 사본(git worktree)이면 거래처 저장소의 .git을 찾는다', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hq-agy-gitdir-'));
    try {
      const common = path.join(root, '거래처', '.git');
      const own = path.join(common, 'worktrees', 'r1');
      mkdirSync(own, { recursive: true });
      writeFileSync(path.join(own, 'commondir'), '../..\n');
      const wt = path.join(root, 'wt');
      mkdirSync(wt);
      writeFileSync(path.join(wt, '.git'), `gitdir: ${own}\n`);
      expect(worktreeGitDir(wt)).toBe(common);
      // commondir이 없으면 가리키는 폴더 그대로
      rmSync(path.join(own, 'commondir'));
      expect(worktreeGitDir(wt)).toBe(own);
      // 일반 저장소(.git이 폴더)나 git이 아닌 폴더는 열 것이 없다
      expect(worktreeGitDir(path.join(root, '거래처'))).toBeUndefined();
      expect(worktreeGitDir(root)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('구현 샌드박스는 있는 툴체인 폴더만 열고, 연 CARGO_HOME 안의 인증 정보와 bin·설정 쓰기는 막는다 (2026-12-11 실측)', () => {
    const home = 'C:\\Users\\u';
    const has = new Set([`${home}\\.rustup`, 'L:\\Cargo', 'C:\\ProgramData\\Microsoft\\VisualStudio']);
    const grants = agySandboxGrants({ env: { CARGO_HOME: 'L:\\Cargo', ProgramData: 'C:\\ProgramData' }, home, exists: (p) => has.has(p) });
    const impl = request({ role: 'implement', access: 'workspace-write', model: 'gemini-4-neon-medium', cwd: 'C:\\hq\\wt', outputSchema: { type: 'object' } });
    const args = agyArgs(impl, { gitDir: 'L:\\repo\\.git', grants });
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    expect(settings).toEqual({
      toolPermission: 'proceed-in-sandbox',
      permissions: {
        allow: [
          'read_file(L:/repo/.git)',
          'read_file(C:/Users/u/.rustup)',
          'read_file(L:/Cargo)',
          'read_file(C:/ProgramData/Microsoft/VisualStudio)',
          'write_file(L:/Cargo/registry)',
          'write_file(L:/Cargo/git)',
          'read_url(index.crates.io)',
          'read_url(static.crates.io)',
          'read_url(crates.io)',
        ],
        deny: ['read_file(L:/Cargo/credentials)', 'read_file(L:/Cargo/credentials.toml)'],
      },
    });
    // 홈을 앱 전용 홈으로 바꿔도 툴체인은 실제 위치를 본다
    expect(grants.env).toEqual({ RUSTUP_HOME: `${home}\\.rustup`, CARGO_HOME: 'L:\\Cargo', CARGO_HTTP_CHECK_REVOKE: 'false' });
    expect(grants.notes.join(' ')).toContain('$env:CARGO_HTTP_CAINFO=$env:SSL_CERT_FILE;');
    // 툴체인이 없으면 예전과 같다: .git 읽기만
    const none = agySandboxGrants({ env: {}, home, exists: () => false });
    expect(none).toEqual({ read: [], write: [], deny: [], urls: [], env: {}, notes: [] });
    expect(agyWriteSettings('L:\\repo\\.git', none)).toEqual({ toolPermission: 'proceed-in-sandbox', permissions: { allow: ['read_file(L:/repo/.git)'] } });
  });

  it('stdin은 stream-json user 이벤트 한 줄', () => {
    expect(agyStdin('한글 "따옴표"')).toBe('{"event":"user","message":{"content":"한글 \\"따옴표\\""}}\n');
  });

  it('격리하면 앱 전용 홈, 사용자 환경을 켜면 그대로', () => {
    expect(agyEnv(verify(), 'C:\\hq\\agent-home\\agy')).toEqual({ USERPROFILE: 'C:\\hq\\agent-home\\agy', HOME: 'C:\\hq\\agent-home\\agy' });
    expect(agyEnv(verify({ isolation: { userSkills: true, userConfig: false } }), 'x')).toEqual({});
  });
});

describe('parseAgy (녹화)', () => {
  it('E2E 테스트 작성: 대화 ID, 모델, 파일 읽기 활동, 구조화 출력', () => {
    const s = agyState();
    const events = replay('agy/s4p-write.jsonl', parseAgy, s);
    expect(events[0]).toEqual({ type: 'started', sessionId: '8716f344-8eb9-4e05-addc-bee4e7b7b158', model: 'gemini-4-neon-medium' });
    const reads = events.filter((e) => e.type === 'tool' && e.name === 'read_file');
    expect(reads.every((e) => e.type === 'tool' && e.activity === 'reading')).toBe(true);
    expect(reads.some((e) => e.type === 'tool' && e.status === 'failed')).toBe(true); // 없는 파일
    expect(s.denials).toEqual([]); // "file does not exist"는 권한 거부가 아님
    const v = decideAgy(s, true, cleanExit);
    expect(v.outcome).toBe('ok');
    expect(v.structured).toMatchObject({ tests: expect.any(Array) });
  });

  it('deny 규칙 거부 → 권한 거부 두 건', () => {
    const s = agyState();
    const events = replay('agy/s5-denyWriteAndCommand.jsonl', parseAgy, s);
    expect(s.denials.map((d) => d.tool).sort()).toEqual(['run_command', 'write_file']);
    expect(events.filter((e) => e.type === 'permission_denied')).toHaveLength(2);
  });

  it('plan 모드: SUCCESS인데 결과 출력이 없음 → no_output, denied_actions 기록', () => {
    const s = agyState();
    replay('agy/s5-planMode.jsonl', parseAgy, s);
    expect(s.result?.status).toBe('SUCCESS');
    expect(decideAgy(s, true, cleanExit).outcome).toBe('no_output');
    expect(s.denials).toContainEqual(expect.objectContaining({ tool: 'Bash' }));
  });

  it('브라우저 허용 클릭 없이 실패했는데 SUCCESS → no_output (S4)', () => {
    const s = agyState();
    const events = replay('agy/s4b-slash-agy-browser.jsonl', parseAgy, s);
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', name: 'subagent:browser', activity: 'browsing', status: 'started' }));
    expect(decideAgy(s, true, cleanExit).outcome).toBe('no_output');
  });

  it('응답 텍스트는 step별로 모아 DONE에서 메시지 하나로 낸다', () => {
    const s = agyState();
    const events = replay('agy/s4b-slash-agy-browser.jsonl', parseAgy, s);
    const messages = events.filter((e) => e.type === 'message');
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((m) => m.type === 'message' && m.text.length > 0)).toBe(true);
  });

  it('SUCCESS가 아닌 결과의 한도 문구 → 한도', () => {
    const s = agyState();
    parseAgy({ event: 'result', result: { status: 'ERROR', response: 'RESOURCE_EXHAUSTED: quota exceeded' } }, s);
    expect(decideAgy(s, true, cleanExit).outcome).toBe('limit');
    expect(s.limit).toBeDefined();
  });

  it('결과 이벤트가 없으면 agent_error', () => {
    expect(decideAgy(agyState(), true, cleanExit).outcome).toBe('agent_error');
  });
});

describe('구현(쓰기 모드) 녹화 (S11)', () => {
  it('proceed-in-sandbox: 명령은 샌드박스 안에서 돌고 결과를 낸다, 파일 쓰기는 고치는 중', () => {
    const s = agyState();
    const events = replay('agy/s11-sandbox-cmds.jsonl', parseAgy, s);
    expect(s.permissionMode).toBe('proceed-in-sandbox');
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', name: 'write_file', activity: 'editing', status: 'started' }));
    expect(events.some((e) => e.type === 'tool' && e.name === 'run_command')).toBe(true);
    expect(s.denials).toEqual([]);
    expect(decideAgy(s, true, cleanExit, 'workspace-write')).toMatchObject({ outcome: 'ok', structured: { steps: expect.any(Array) } });
  });

  it('구현인데 권한 방식이 다르면 sandbox_mismatch (기본 모드는 파일 도구가 밖에도 씀)', () => {
    const s = agyState();
    replay('agy/s11-default.jsonl', parseAgy, s);
    expect(s.permissionMode).toBe('request-review');
    expect(decideAgy(s, true, cleanExit, 'workspace-write')).toMatchObject({ outcome: 'sandbox_mismatch', error: expect.stringMatching(/request-review/) });
    // 읽기 전용(감정)에는 이 확인을 하지 않는다
    expect(decideAgy(s, true, cleanExit).outcome).toBe('ok');
  });

  it('구현 중 한도에 걸리면 권한 방식을 알 수 없어도 한도 (휴식 뒤 이어 감)', () => {
    const s = agyState();
    parseAgy({ event: 'result', result: { status: 'ERROR', response: 'RESOURCE_EXHAUSTED: quota exceeded' } }, s);
    expect(decideAgy(s, true, cleanExit, 'workspace-write').outcome).toBe('limit');
  });

  it('작업 폴더 밖에 쓰려다 거부되면 실행이 끝난다 → 까닭을 알리는 no_output', () => {
    const s = agyState();
    const events = replay('agy/s11-accept-repo.jsonl', parseAgy, s);
    expect(events).toContainEqual(expect.objectContaining({ type: 'permission_denied', tool: 'write_file' }));
    // 이 녹화는 --mode accept-edits만 주고 찍었다 (파일 도구 거부는 구현 설정과 같음). 권한 방식만 구현 설정으로 맞춘다
    s.permissionMode = 'proceed-in-sandbox';
    const stderrTail = 'jetski: no output produced — a tool required the "write_file" permission that headless mode cannot prompt for, so it was auto-denied.';
    const v = decideAgy(s, true, { ...cleanExit, stderrTail }, 'workspace-write');
    expect(v.outcome).toBe('no_output');
    expect(v.error).toMatch(/작업 폴더 밖 .* 거부되어 agy가 멈췄습니다: .*outside-repo-new\.txt/);
  });
});

describe('M1 실제 실행 녹화', () => {
  it('앱 전용 홈에서 읽기만 하고 판정을 낸다', () => {
    const s = agyState();
    const events = replay('agy/m1-agy-review.jsonl', parseAgy, s);
    expect(events.filter((e) => e.type === 'tool').every((e) => e.type === 'tool' && e.activity === 'reading')).toBe(true);
    expect(decideAgy(s, true, cleanExit)).toMatchObject({ outcome: 'ok', structured: { verdict: 'pass' } });
    expect(s.usage?.inputTokens).toBeGreaterThan(0);
  });
});
