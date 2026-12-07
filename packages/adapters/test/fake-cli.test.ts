// 녹화를 다시 내보내는 가짜 CLI로 어댑터 전체 경로(프로세스 실행 → 정규화 → 판정)를 확인한다.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAgyAdapter, createClaudeAdapter, createCodexAdapter } from '@hq/adapters';
import type { AgentEvent, AgentRunHandle } from '@hq/core';
import { FAKE_CLI, fixedSandbox, fixture, request } from './helpers.js';

const tmp = (prefix: string) => mkdtempSync(path.join(os.tmpdir(), `hq-fake-${prefix}-한글-`));
const fake = (rel: string, ...flags: string[]) => ({ command: process.execPath, args: [FAKE_CLI, rel === '-' ? '-' : fixture(rel), ...flags] });
const baseEnv = { ...process.env, ANTHROPIC_API_KEY: 'sk-should-be-removed', ORCA_TEST: '1' };

async function drain(h: AgentRunHandle): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const e of h.events) events.push(e);
  return events;
}

describe('가짜 CLI로 어댑터 실행', () => {
  it('Claude: 이벤트 스트림, 결과, 원본 로그, API 키 제거, 프롬프트는 stdin', async () => {
    const dir = tmp('claude');
    const record = path.join(dir, 'record.json');
    const adapter = createClaudeAdapter({ launch: fake('claude/s2a-claude-design.jsonl', `--fake-record=${record}`, '--fake-chunk=97'), baseEnv });
    const h = adapter.run(request({ cwd: dir, logDir: path.join(dir, 'logs'), prompt: '장바구니 쿠폰', outputSchema: { type: 'object' } }));
    const [events, result] = await Promise.all([drain(h), h.result]);
    expect(events[0]?.type).toBe('started');
    expect(events.filter((e) => e.type === 'tool').length).toBeGreaterThan(5);
    expect(result).toMatchObject({ ok: true, outcome: 'ok', meta: { agent: 'claude-code', model: 'claude-sonnet-5-5', exitCode: 0 } });
    expect(result.structured).toMatchObject({ criteria: expect.any(Array) });
    expect(result.sessionId).toBe((events[0] as { sessionId: string }).sessionId);
    // 원본 로그는 녹화와 바이트 단위로 같다
    expect(readFileSync(result.meta.files.stdout)).toEqual(readFileSync(fixture('claude/s2a-claude-design.jsonl')));
    expect(JSON.parse(readFileSync(result.meta.files.schema as string, 'utf8'))).toEqual({ type: 'object' });
    expect(JSON.parse(readFileSync(result.meta.files.command, 'utf8')).args).toContain('--json-schema');
    const rec = JSON.parse(readFileSync(record, 'utf8'));
    expect(rec.stdin).toBe('장바구니 쿠폰');
    expect(rec.env.ANTHROPIC_API_KEY).toBeNull();
    expect(rec.env.ORCA_TEST).toBeNull();
    // 길드원 표시 (길드원이 hq submit으로 의뢰를 또 붙이지 않게)
    expect(rec.env.HQ_GUILD_AGENT).toBe('design');
    expect(rec.args.slice(-2)).toEqual(['--tools', 'Read,Grep,Glob']);
  });

  it('Codex: rollout으로 모델과 샌드박스 확인, 사용자 스킬 끄기 인자', async () => {
    const dir = tmp('codex');
    const threadId = '01a24629-6d0c-7811-aa9f-a6fd2613bd2b';
    const codexHome = path.join(dir, 'codex-home');
    const day = path.join(codexHome, 'sessions', '2026', '12', '05');
    mkdirSync(day, { recursive: true });
    const secret = path.join(dir, '.ssh');
    // 녹화한 rollout에 이번 프로필 기록(프로필 이름, 막힌 경로)을 더한다 (2026-12-06 실제 rollout과 같은 모양)
    const rollout = readFileSync(fixture('codex/rollout/s3a-impl.jsonl'), 'utf8')
      .split('\n')
      .map((line) => {
        if (!line.includes('"turn_context"')) return line;
        const o = JSON.parse(line);
        o.payload.active_permission_profile = { id: 'headquarters', extends: ':workspace' };
        o.payload.permission_profile.file_system.entries.push({ path: { type: 'path', path: secret }, access: 'deny' });
        return JSON.stringify(o);
      })
      .join('\n');
    writeFileSync(path.join(day, `rollout-2026-12-05T12-00-00-${threadId}.jsonl`), rollout);
    const skills = path.join(dir, 'skills');
    mkdirSync(path.join(skills, 'orca-cli'), { recursive: true });
    cpSync(fixture('README.md'), path.join(skills, 'orca-cli', 'SKILL.md'));
    const record = path.join(dir, 'record.json');
    const adapter = createCodexAdapter({
      launch: fake('codex/s3a-codex-impl.jsonl', `--fake-record=${record}`),
      codexHome,
      userSkillRoots: [skills],
      baseEnv,
      sandbox: fixedSandbox('mxc'),
      secretPaths: () => [secret],
    });
    const h = adapter.run(request({ role: 'implement', access: 'workspace-write', cwd: dir, logDir: path.join(dir, 'logs'), outputSchema: { type: 'object' } }));
    const [events, result] = await Promise.all([drain(h), h.result]);
    expect(result).toMatchObject({ ok: true, sessionId: threadId, meta: { model: 'gpt-6.2-sol', sandbox: 'workspace-write · mxc', cliVersion: '0.172.0' } });
    expect(result.structured).toMatchObject({ summary: expect.any(String) });
    expect(existsSync(result.meta.files.last as string)).toBe(true);
    expect(events.some((e) => e.type === 'file_change')).toBe(true);
    const rec = JSON.parse(readFileSync(record, 'utf8'));
    expect(rec.args.join(' ')).toContain(`skills.config=[{path='${path.join(skills, 'orca-cli', 'SKILL.md')}',enabled=false}]`);
    expect(rec.args.at(-1)).toBe('-');
    expect(rec.args).toEqual(expect.arrayContaining(['default_permissions="headquarters"', 'windows.sandbox="mxc"']));
    expect(rec.args.join(' ')).toContain(`'${secret}' = "deny"`);
    expect(rec.args.join(' ')).toContain('developer_instructions=');
  });

  it('Codex: unelevated를 고르면 비밀 경로 막기를 넘기지 않는다 (넘기면 Codex가 실행을 거부)', async () => {
    const dir = tmp('codex-unelevated');
    const record = path.join(dir, 'record.json');
    const adapter = createCodexAdapter({ launch: fake('codex/s3a-codex-impl.jsonl', `--fake-record=${record}`), codexHome: dir, userSkillRoots: [], sandbox: fixedSandbox('unelevated'), secretPaths: () => [path.join(dir, '.ssh')] });
    await adapter.run(request({ role: 'implement', access: 'workspace-write', cwd: dir, logDir: dir })).result;
    const args: string[] = JSON.parse(readFileSync(record, 'utf8')).args;
    expect(args).toContain('windows.sandbox="unelevated"');
    expect(args.join(' ')).not.toContain('deny');
    expect(args.join(' ')).not.toContain('developer_instructions');
  });

  it('Codex: 쓸 수 있는 샌드박스가 없으면 샌드박스 없이 돌리지 않고 할 일을 알려 준다', () => {
    const dir = tmp('codex-nosandbox');
    const adapter = createCodexAdapter({ launch: fake('codex/s3a-codex-impl.jsonl'), codexHome: dir, userSkillRoots: [], sandbox: fixedSandbox(null) });
    expect(() => adapter.run(request({ role: 'implement', access: 'workspace-write', cwd: dir, logDir: dir }))).toThrow(/codex sandbox setup --elevated/);
  });

  it('Codex: windows.sandbox 누락으로 read-only가 되면 sandbox_mismatch', async () => {
    const dir = tmp('codex-nowin');
    const threadId = '01a24654-7cac-7fa1-b2fd-ca8a3d7aa113';
    const day = path.join(dir, 'home', 'sessions', '2026', '12', '05');
    mkdirSync(day, { recursive: true });
    cpSync(fixture('codex/rollout/s9b-iso-nowin-read-only.jsonl'), path.join(day, `rollout-x-${threadId}.jsonl`));
    const adapter = createCodexAdapter({ launch: fake('codex/s9b-codex-iso-nowin.jsonl'), codexHome: path.join(dir, 'home'), userSkillRoots: [], sandbox: fixedSandbox('elevated'), secretPaths: () => [] });
    const h = adapter.run(request({ role: 'implement', access: 'workspace-write', cwd: dir, logDir: dir, outputSchema: { type: 'object' } }));
    const result = await h.result;
    expect(result).toMatchObject({ ok: false, outcome: 'sandbox_mismatch', meta: { sandbox: 'read-only · elevated' } });
  });

  it('agy: 앱 전용 홈으로 환경 변수를 바꾸고 stdin은 stream-json', async () => {
    const dir = tmp('agy');
    const appHome = path.join(dir, 'agent-home', 'agy');
    const record = path.join(dir, 'record.json');
    const adapter = createAgyAdapter({ launch: fake('agy/s4p-write.jsonl', `--fake-record=${record}`), appHome, baseEnv });
    const h = adapter.run(request({ role: 'verify', model: 'gemini-4-neon-medium', cwd: dir, logDir: dir, prompt: '테스트 작성', outputSchema: { type: 'object' } }));
    const result = await h.result;
    expect(result).toMatchObject({ ok: true, sessionId: '8716f344-8eb9-4e05-addc-bee4e7b7b158', meta: { model: 'gemini-4-neon-medium' } });
    const rec = JSON.parse(readFileSync(record, 'utf8'));
    expect(rec.env.USERPROFILE).toBe(appHome);
    expect(rec.env.HOME).toBe(appHome);
    expect(existsSync(appHome)).toBe(true);
    expect(JSON.parse(rec.stdin)).toEqual({ event: 'user', message: { content: '테스트 작성' } });
  });

  it('agy: 결과 출력 없는 SUCCESS는 실패', async () => {
    const dir = tmp('agy-plan');
    const adapter = createAgyAdapter({ launch: fake('agy/s5-planMode.jsonl'), appHome: path.join(dir, 'home') });
    const result = await adapter.run(request({ role: 'verify', model: 'gemini-4-neon-low', cwd: dir, logDir: dir, outputSchema: { type: 'object' } })).result;
    expect(result).toMatchObject({ ok: false, outcome: 'no_output' });
  });

  it('시간 제한: 출력 뒤 끝나지 않으면 timeout, 이벤트 스트림은 닫힌다', async () => {
    const dir = tmp('timeout');
    const adapter = createClaudeAdapter({ launch: fake('claude/s2b-claude-probe.jsonl', '--fake-hang') });
    const h = adapter.run(request({ cwd: dir, logDir: dir, timeoutMs: 1500 }));
    const [events, result] = await Promise.all([drain(h), h.result]);
    expect(events.length).toBeGreaterThan(0);
    expect(result).toMatchObject({ ok: false, outcome: 'timeout' });
  }, 20_000);

  it('취소: 손자 프로세스까지 종료하고 cancelled', async () => {
    const dir = tmp('cancel');
    const pidFile = path.join(dir, 'gc.pid');
    const adapter = createCodexAdapter({ launch: fake('-', '--fake-hang', `--fake-grandchild=${pidFile}`), codexHome: dir, userSkillRoots: [], sandbox: fixedSandbox('mxc'), secretPaths: () => [] });
    const h = adapter.run(request({ role: 'implement', access: 'workspace-write', cwd: dir, logDir: dir }));
    for (let i = 0; i < 50 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 100));
    await h.cancel();
    const result = await h.result;
    expect(result.outcome).toBe('cancelled');
    const gpid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(gpid, 0)).toThrow();
  }, 20_000);

  it('실행 파일이 없으면 spawn_error', async () => {
    const dir = tmp('spawn');
    const result = await createClaudeAdapter({ launch: { command: 'hq-no-such-claude', args: [] } }).run(request({ cwd: dir, logDir: dir })).result;
    expect(result.outcome).toBe('spawn_error');
  });
});
