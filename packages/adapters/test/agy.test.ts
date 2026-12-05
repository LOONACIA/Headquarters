import { describe, expect, it } from 'vitest';
import { agyArgs, agyEnv, agyState, agyStdin, decideAgy, parseAgy } from '@hq/adapters';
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

  it('판정은 같은 대화를 이어 간다', () => {
    expect(agyArgs(verify({ resumeSessionId: 'conv-1' })).slice(-4)).toEqual(['--conversation', 'conv-1', '-p', '']);
  });

  it('모델이 없거나 Gemini가 아니면 거부한다', () => {
    expect(() => agyArgs(request({ role: 'verify' }))).toThrow(/모델/);
    expect(() => agyArgs(verify({ model: 'claude-sonnet' }))).toThrow(/Gemini/);
  });

  it('쓰기 모드는 거부한다', () => {
    expect(() => agyArgs(verify({ access: 'workspace-write' }))).toThrow(/읽기 전용/);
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

describe('M1 실제 실행 녹화', () => {
  it('앱 전용 홈에서 읽기만 하고 판정을 낸다', () => {
    const s = agyState();
    const events = replay('agy/m1-agy-review.jsonl', parseAgy, s);
    expect(events.filter((e) => e.type === 'tool').every((e) => e.type === 'tool' && e.activity === 'reading')).toBe(true);
    expect(decideAgy(s, true, cleanExit)).toMatchObject({ outcome: 'ok', structured: { verdict: 'pass' } });
    expect(s.usage?.inputTokens).toBeGreaterThan(0);
  });
});
