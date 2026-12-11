import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { claudeArgs, claudeState, decideClaude, parseClaude } from '@hq/adapters';
import type { ProcExit } from '@hq/core';
import { countTypes, replay, request } from './helpers.js';

const cleanExit: ProcExit = { code: 0, signal: null, durationMs: 1, timedOut: false, cancelled: false, stderrTail: '', warnings: [] };

describe('claudeArgs', () => {
  it('설계 단계: 격리 기본값, 스키마, --tools는 맨 끝', () => {
    const schema = { type: 'object' };
    expect(claudeArgs(request({ outputSchema: schema }))).toEqual([
      '-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none',
      '--strict-mcp-config', '--setting-sources', 'project,local',
      '--json-schema', '{"type":"object"}',
      '--tools', 'Read,Grep,Glob',
    ]);
  });

  it('사용자 스킬을 켜면 user 설정 소스를 더한다', () => {
    const args = claudeArgs(request({ isolation: { userSkills: true, userConfig: false } }));
    expect(args).toContain('--strict-mcp-config');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('user,project,local');
  });

  it('사용자 설정을 켜면 --strict-mcp-config를 뺀다', () => {
    const args = claudeArgs(request({ isolation: { userSkills: false, userConfig: true } }));
    expect(args).not.toContain('--strict-mcp-config');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('user,project,local');
  });

  it('모델과 이어 가기', () => {
    const args = claudeArgs(request({ model: 'opus', resumeSessionId: 'abc' }));
    expect(args).toEqual(expect.arrayContaining(['--model', 'opus', '--resume', 'abc']));
    expect(args.slice(-2)).toEqual(['--tools', 'Read,Grep,Glob']);
  });

  it('쓰기 모드(Claude가 구현을 맡을 때): 편집 자동 승인, 명령 전체 허용, 바깥으로 나가는 도구는 뺌 (S10)', () => {
    const args = claudeArgs(request({ role: 'implement', access: 'workspace-write' }));
    expect(args.slice(-8)).toEqual(['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,PowerShell', '--add-dir', os.tmpdir(), '--tools', 'Read,Grep,Glob,Edit,Write,Bash,PowerShell']);
    expect(args).toContain('--strict-mcp-config');
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('작업 폴더 밖 읽기는 읽기 전용에만 --add-dir로 열고, 쓰기 모드에서는 임시 폴더만 연다 (증거 폴더 편집이 자동 승인되지 않게)', () => {
    const dirs = ['C:\\hq\\runs\\r1\\artifacts\\checks-s3', 'C:\\hq\\runs\\r1\\e2e\\round-1'];
    expect(claudeArgs(request({ role: 'verify', readDirs: dirs })).slice(-5)).toEqual(['--add-dir', ...dirs, '--tools', 'Read,Grep,Glob']);
    const write = claudeArgs(request({ role: 'implement', access: 'workspace-write', readDirs: dirs }));
    expect(write.filter((_, i) => write[i - 1] === '--add-dir')).toEqual([os.tmpdir()]);
    for (const d of dirs) expect(write).not.toContain(d);
  });
});

describe('parseClaude (녹화)', () => {
  it('설계 성공: 세션, 모델, 도구 활동, 구조화 출력, 사용량', () => {
    const s = claudeState();
    const events = replay('claude/s2a-claude-design.jsonl', parseClaude, s);
    expect(events[0]).toMatchObject({ type: 'started', model: 'claude-sonnet-5-5' });
    expect(s.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.apiKeySource).toBe('none');
    expect(s.warnings).toEqual([]);
    const tools = events.filter((e) => e.type === 'tool');
    expect(tools.filter((e) => e.status === 'started').map((e) => e.name)).toEqual(['Glob', 'Read', 'Read', 'Read', 'Read', 'StructuredOutput']);
    expect(tools.find((e) => e.name === 'Read')).toMatchObject({ activity: 'reading' });
    expect(tools.find((e) => e.name === 'StructuredOutput')).toMatchObject({ activity: 'reporting' });
    expect(tools.filter((e) => e.status === 'completed')).toHaveLength(6);
    expect(s.limit).toBeUndefined();
    expect(s.usage?.outputTokens).toBeGreaterThan(0);
    expect(s.usage?.inputTokens).toBeGreaterThan(s.usage?.cachedInputTokens ?? 0);

    const v = decideClaude(s, true, cleanExit);
    expect(v.outcome).toBe('ok');
    expect(v.structured).toMatchObject({ specMarkdown: expect.any(String), criteria: expect.any(Array) });
  });

  it('스키마 없는 실행에서 쓰기 도구가 없어 실패를 보고한 경우', () => {
    const s = claudeState();
    const events = replay('claude/s2b-claude-probe.jsonl', parseClaude, s);
    expect(countTypes(events).message).toBeGreaterThan(0);
    expect(decideClaude(s, false, cleanExit).outcome).toBe('ok');
    expect(s.text).toContain('PROBE.txt');
  });

  it('구조화 출력을 요청했는데 없으면 no_output', () => {
    const s = claudeState();
    replay('claude/s2b-claude-probe.jsonl', parseClaude, s);
    expect(decideClaude(s, true, cleanExit).outcome).toBe('no_output');
  });

  it('결과 이벤트 없이 끝나면 agent_error와 stderr', () => {
    const v = decideClaude(claudeState(), true, { ...cleanExit, code: 1, stderrTail: 'Error: not logged in' });
    expect(v).toMatchObject({ outcome: 'agent_error', error: expect.stringContaining('not logged in') });
  });

  it('실제 5시간 한도 거부에서 리셋 시각을 밀리초로 한 번만 내보낸다', () => {
    const s = claudeState();
    const events = replay('claude/s7-claude-limit.jsonl', parseClaude, s);
    expect(events.filter((e) => e.type === 'limit_reached')).toEqual([
      { type: 'limit_reached', resetAt: 1796731800_000, detail: 'Claude 사용 한도 (five_hour: rejected)' },
    ]);
    expect(s.limit?.resetAt).toBe(1796731800_000);
  });

  it('경고와 알 수 없는 상태는 사용 한도 거부로 처리하지 않는다', () => {
    expect(parseClaude({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning' } }, claudeState())).toEqual([]);
    expect(parseClaude({ type: 'rate_limit_event', rate_limit_info: { status: 'unknown' } }, claudeState())).toEqual([]);
  });

  it('오류 결과의 한도 문구도 한도로 본다', () => {
    const s = claudeState();
    parseClaude({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your usage limit · resets in 2 hours" }, s);
    expect(s.limit?.resetAt).toBeGreaterThan(Date.now());
  });

  it('permission_denials를 기록한다', () => {
    const s = claudeState();
    const events = parseClaude({ type: 'result', subtype: 'success', is_error: false, permission_denials: [{ tool_name: 'Write', tool_use_id: 't', tool_input: { file_path: 'x' } }] }, s);
    expect(events).toContainEqual({ type: 'permission_denied', tool: 'Write', detail: '{"file_path":"x"}' });
    expect(s.denials).toHaveLength(1);
  });

  it('구독이 아닌 인증이면 경고한다', () => {
    const s = claudeState();
    parseClaude({ type: 'system', subtype: 'init', session_id: 's', model: 'm', apiKeySource: 'ANTHROPIC_API_KEY' }, s);
    expect(s.warnings[0]).toMatch(/구독이 아닌/);
  });
});
