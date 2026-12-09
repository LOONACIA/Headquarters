// 사용 한도로 다른 에이전트에게 넘기기 (설계 11절): 넘겨받을 에이전트 고르기와 엔진의 상태 전이
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { git, handoverCandidates, parseLimitMarks, returnRoles, stillLimited, surelyReleased, UNKNOWN_LIMIT_MS, type AgentRunRequest, type DesignOutput, type HandoverRole, type SubscriptionUsage, type VerifyOutput } from '@hq/core';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, PASS, type Harness } from './harness.js';

describe('넘겨받을 에이전트 고르기', () => {
  it('어떤 배정이든: 지금 담당과 막힌 에이전트는 받지 않고, 이 의뢰에서 구현한 에이전트는 감정을, 감정사는 구현을 받지 않는다', () => {
    const agents = ['a', 'b', 'c'];
    const subsets = agents.reduce<string[][]>((acc, x) => [...acc, ...acc.map((s) => [...s, x])], [[]]);
    const roles: HandoverRole[] = ['design', 'implement', 'verify'];
    for (const design of agents)
      for (const implement of agents)
        for (const verify of agents)
          for (const role of roles)
            for (const limited of subsets)
              for (const coders of subsets) {
                const assigned = { design, implement, verify };
                const got = handoverCandidates({ role, roles: assigned, agents, limited, coders });
                expect(new Set(got).size).toBe(got.length);
                for (const a of got) {
                  expect(agents).toContain(a);
                  expect(a).not.toBe(assigned[role]);
                  expect(limited).not.toContain(a);
                  if (role === 'verify') expect([implement, ...coders]).not.toContain(a);
                  if (role === 'implement') expect(a).not.toBe(verify);
                }
              }
  });

  it('기본 배치: 설계는 구현 담당이 먼저(감정사는 뒤로), 구현과 감정은 Claude만 받을 수 있다', () => {
    const roles = { design: 'claude-code', implement: 'codex', verify: 'antigravity' };
    const agents = ['claude-code', 'antigravity', 'codex'];
    expect(handoverCandidates({ role: 'design', roles, agents, limited: ['claude-code'], coders: [] })).toEqual(['codex', 'antigravity']);
    expect(handoverCandidates({ role: 'implement', roles, agents, limited: ['codex'], coders: ['codex'] })).toEqual(['claude-code']);
    expect(handoverCandidates({ role: 'verify', roles, agents, limited: ['antigravity'], coders: ['codex'] })).toEqual(['claude-code']);
  });

  it('단계 경계에서 돌려줄 배정 (결정 64): 풀렸다고 확실한 원래 담당에게만 돌려주고, 구현과 감정을 나누며 구현한 에이전트에게 감정을 돌려주지 않는다', () => {
    const agents = ['a', 'b', 'c'];
    const subsets = agents.reduce<string[][]>((acc, x) => [...acc, ...acc.map((s) => [...s, x])], [[]]);
    const maybe = [undefined, ...agents];
    for (const implement of agents)
      for (const verify of agents)
        for (const oi of maybe)
          for (const ov of maybe)
            for (const released of subsets)
              for (const coders of subsets) {
                const roles = { design: 'a', implement, verify };
                const original = { ...(oi ? { implement: oi } : {}), ...(ov ? { verify: ov } : {}) };
                const got = returnRoles({ roles, original, released, coders });
                for (const role of ['implement', 'verify'] as const) {
                  const to = got[role];
                  if (to === undefined) continue;
                  expect(to).toBe(original[role]);
                  expect(to).not.toBe(roles[role]);
                  expect(released).toContain(to);
                }
                if (!Object.keys(got).length) continue;
                const after = { ...roles, ...got };
                if (after.implement === after.verify) {
                  // 같은 에이전트가 둘 다 맡는 것은 길드장이 처음부터 그렇게 맡겼을 때만
                  expect(oi ?? implement).toBe(after.implement);
                  expect(ov ?? verify).toBe(after.verify);
                } else if (got.verify) expect(coders).not.toContain(got.verify);
              }
    // 기본 배치에서 Codex가 넘긴 구현: 한도가 풀렸다고 확실하면 돌려주고, 아니면 그대로
    const roles = { design: 'claude-code', implement: 'claude-code', verify: 'antigravity' };
    const coders = ['codex', 'claude-code'];
    expect(returnRoles({ roles, original: { implement: 'codex' }, released: ['codex'], coders })).toEqual({ implement: 'codex' });
    expect(returnRoles({ roles, original: { implement: 'codex' }, released: [], coders })).toEqual({});
    // 감정사(Antigravity)가 한도로 감정을 넘긴 뒤 구현을 넘겨받았으면, 다음 단계에서 구현만 돌려주고 감정은 돌려주지 않는다 (자기 코드를 감정하게 됨)
    expect(
      returnRoles({ roles: { design: 'claude-code', implement: 'antigravity', verify: 'claude-code' }, original: { implement: 'codex', verify: 'antigravity' }, released: ['codex', 'antigravity'], coders: ['codex', 'antigravity'] }),
    ).toEqual({ implement: 'codex' });
  });

  it('2026-12-09 전 형식의 막힘 기록도 읽는다: 시각을 아는 것은 그 시각까지, 모르는 것은 이미 풀린 것으로', () => {
    const now = Date.now();
    const until = now + 2 * UNKNOWN_LIMIT_MS;
    const marks = parseLimitMarks({ codex: until, antigravity: null, 'claude-code': { until: null, at: now } });
    expect(marks).toEqual({ codex: { until, at: 0 }, antigravity: { until: null, at: 0 }, 'claude-code': { until: null, at: now } });
    expect(stillLimited(marks, now).sort()).toEqual(['claude-code', 'codex']);
    expect(stillLimited(marks, now + UNKNOWN_LIMIT_MS)).toEqual(['codex']);
    // 돌려주기는 풀린 시각을 알고 그 시각이 지난 것만: 시각을 모르는 것은 아무리 지나도 아니다
    expect(surelyReleased(marks, now)).toEqual([]);
    expect(surelyReleased(marks, until)).toEqual(['codex']);
    expect(surelyReleased(marks, now + 100 * UNKNOWN_LIMIT_MS)).toEqual(['codex']);
  });
});

/** 어떤 직무든 맡는 가짜 응답: 설계는 의뢰서, 구현은 itemCount, 감정은 합격 */
const anyRole = (req: AgentRunRequest) =>
  req.role === 'design' ? { structured: DESIGN } : req.role === 'implement' ? { structured: IMPLEMENTED, act: implementItemCount } : { structured: PASS };

/** 구독 사용량: 가장 높은 창이 percent */
const usage = (percent: number) => (): Promise<SubscriptionUsage> =>
  Promise.resolve({
    agent: 'claude-code',
    ok: true,
    checkedAt: Date.now(),
    windows: [
      { label: '5시간', usedPercent: 10, resetsAt: null },
      { label: '주간', usedPercent: percent, resetsAt: null },
    ],
  });

const limit = (resetInMs: number, detail = '5시간 한도') => ({ outcome: 'limit' as const, limit: { resetAt: Date.now() + resetInMs, detail } });

async function toImplement(h: Harness): Promise<string> {
  const run = h.engine.createRun('sample', '수량 세기');
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  return run.id;
}

const handovers = (h: Harness) => h.events.filter((e) => e.type === 'limit.handover');

describe('사용 한도 넘기기', { timeout: 60_000 }, () => {
  it('구현 담당이 한도에 걸리면 쉬지 않고 다른 에이전트가 같은 회차를 새 세션으로 이어받는다. 하다 만 변경은 남고, 구현 커밋에는 둘 다 적힌다', async () => {
    const h = harness({
      design: anyRole,
      // Codex는 파일 하나를 쓰다가 한도에 걸린다
      implement: () => ({ ...limit(3_600_000), act: (req) => writeFileSync(path.join(req.cwd, 'src', 'partial.js'), 'export const partial = 1;\n') }),
    });
    h.claude.readUsage = usage(30);
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('awaiting_final_approval');

    const run = h.store.getRun(runId)!;
    expect(run.config.roles).toEqual({ design: 'claude-code', implement: 'claude-code', verify: 'antigravity' });
    expect(run.implAttempt).toBe(1);
    expect(run.implRetries).toBe(0);
    expect(handovers(h)).toEqual([{ type: 'limit.handover', role: 'implement', from: 'codex', to: 'claude-code', resetAt: expect.any(Number) }]);
    expect(h.events.map((e) => e.type)).not.toContain('limit.paused');
    const taken = h.claude.requests.filter((r) => r.role === 'implement');
    expect(taken).toHaveLength(1);
    expect(taken[0]?.resumeSessionId).toBeUndefined();
    expect(taken[0]?.prompt).toContain('사용 한도에 걸려');
    expect(h.agy.requests.length).toBeGreaterThan(0);
    const wt = run.worktreePath as string;
    expect(existsSync(path.join(wt, 'src', 'partial.js'))).toBe(true);
    expect(git(wt, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)', 'HEAD')).toBe('Codex <noreply@openai.com>\nClaude <noreply@anthropic.com>');
  });

  it('감정사가 한도에 걸려도 구현한 에이전트에게는 넘기지 않고, 길드장이 직접 쓰는 에이전트는 사용률 80% 아래일 때만 넘겨받는다', async () => {
    const h = harness({ design: anyRole, verify: () => limit(1_200, '주간 한도') });
    h.claude.readUsage = usage(85);
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('paused_usage_limit');
    expect(h.store.getRun(runId)!.config.roles.verify).toBe('antigravity');
    expect(handovers(h)).toEqual([]);

    // 쉬는 사이 길드장이 Claude를 덜 썼다: 다시 감정하다 또 걸리면 이번에는 Claude가 이어받는다
    h.claude.readUsage = usage(79);
    expect(await h.engine.waitForResume(runId, { marginMs: 0, pollMs: 50 })).toBe('ready');
    expect((await h.engine.advance(runId)).status).toBe('awaiting_final_approval');
    expect(h.store.getRun(runId)!.config.roles.verify).toBe('claude-code');
    expect(handovers(h)).toEqual([{ type: 'limit.handover', role: 'verify', from: 'antigravity', to: 'claude-code', resetAt: expect.any(Number) }]);
    expect(h.codex.requests.filter((r) => r.role === 'verify')).toEqual([]);
  });

  it('쉬는 동안 길드장 몫 에이전트의 사용량 창이 재개 시각보다 먼저 리셋되면, 그때 다시 넘겨 이어 간다', async () => {
    const h = harness({ design: anyRole, verify: () => limit(3_600_000) });
    // Claude의 5시간 창: 처음 읽은 때부터 1.5초 뒤에 리셋된다
    let resetsAt = 0;
    h.claude.readUsage = () => {
      const now = Date.now();
      resetsAt ||= now + 1_500;
      const before = now < resetsAt;
      return Promise.resolve({
        agent: 'claude-code',
        ok: true,
        checkedAt: now,
        windows: [
          { label: '5시간', usedPercent: before ? 99 : 4, resetsAt: before ? resetsAt : resetsAt + 18_000_000 },
          { label: '주간', usedPercent: 14, resetsAt: null },
        ],
      });
    };
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('paused_usage_limit');
    const pausedUntil = h.store.getRun(runId)!.pausedUntil!;
    expect(handovers(h)).toEqual([]);

    // 재개 시각(1시간 뒤)이 아니라 Claude의 창이 리셋되는 때 깨어난다
    expect(await h.engine.waitForResume(runId, { marginMs: 0, pollMs: 50, signal: AbortSignal.timeout(15_000) })).toBe('ready');
    expect((await h.engine.advance(runId)).status).toBe('awaiting_final_approval');
    const run = h.store.getRun(runId)!;
    expect(run.config.roles.verify).toBe('claude-code');
    expect(run.limitedAgents).toEqual({ antigravity: { until: pausedUntil, at: expect.any(Number) } });
    expect(handovers(h)).toEqual([{ type: 'limit.handover', role: 'verify', from: 'antigravity', to: 'claude-code', resetAt: pausedUntil }]);
    // 화면의 여관과 장부의 휴식 시간이 끝난다
    expect(h.events.map((e) => e.type).filter((t) => t.startsWith('limit.'))).toEqual(['limit.paused', 'limit.handover', 'limit.resumed']);
  });

  it('다시 넘겨 보는 사이 사람이 고른 에이전트로 재개하면, 사람이 고른 것만 남고 그대로 이어 간다', async () => {
    const h = harness({ design: anyRole, verify: () => limit(3_600_000) });
    // 첫 읽기는 99%(곧 리셋), 다시 넘겨 볼 때의 읽기는 사람이 재개할 때까지 붙잡아 둔다
    let reads = 0;
    let release = (): void => undefined;
    const held = new Promise<void>((r) => (release = r));
    h.claude.readUsage = async () => {
      const now = Date.now();
      if (++reads === 1) return { agent: 'claude-code', ok: true, checkedAt: now, windows: [{ label: '5시간', usedPercent: 99, resetsAt: now + 300 }] };
      await held;
      return { agent: 'claude-code', ok: true, checkedAt: now, windows: [{ label: '5시간', usedPercent: 4, resetsAt: now + 18_000_000 }] };
    };
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('paused_usage_limit');
    expect(await h.engine.waitForResume(runId, { marginMs: 0, pollMs: 20, signal: AbortSignal.timeout(15_000) })).toBe('ready');
    const retrying = h.engine.advance(runId);
    await vi.waitFor(() => expect(reads).toBe(2));
    expect((await h.engine.resumeWith(runId, 'claude-code')).status).toBe('verifying');
    release();
    expect((await retrying).status).toBe('awaiting_final_approval');
    expect(handovers(h)).toEqual([{ type: 'limit.handover', role: 'verify', from: 'antigravity', to: 'claude-code', resetAt: expect.any(Number), cause: 'chosen' }]);
  });

  it('엔진을 다시 켜면 쉬는 의뢰의 첫 진행에서 넘기기를 다시 해 본다', async () => {
    const h = harness({ design: anyRole, verify: () => limit(3_600_000) });
    h.claude.readUsage = usage(85); // 리셋 시각을 몰라 다시 해 볼 때를 정하지 못함
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('paused_usage_limit');

    h.claude.readUsage = usage(30);
    h.reopen();
    expect((await h.engine.advance(runId)).status).toBe('awaiting_final_approval');
    expect(h.store.getRun(runId)!.config.roles.verify).toBe('claude-code');
  });

  it('구현을 넘겨받은 에이전트도 감정은 받지 않는다: 받을 에이전트가 없으면 쉰다', async () => {
    const h = harness({ design: anyRole, implement: () => limit(3_600_000), verify: () => limit(3_600_000, '주간 한도') });
    h.claude.readUsage = usage(30);
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('paused_usage_limit');
    const run = h.store.getRun(runId)!;
    expect(run.pausedFrom).toBe('verifying');
    expect(run.config.roles).toEqual({ design: 'claude-code', implement: 'claude-code', verify: 'antigravity' });
    expect(handovers(h).map((e) => e.role)).toEqual(['implement']);
    expect(h.events.filter((e) => e.type === 'limit.paused')).toEqual([{ type: 'limit.paused', agent: 'antigravity', resetAt: expect.any(Number) }]);
  });
});

/** 2단계로 나눈 의뢰서 (단계 1: AC-1, 단계 2: AC-2) */
const STEP_DESIGN: DesignOutput = {
  ...DESIGN,
  slug: 'cart-bundle',
  specMarkdown: '# 장바구니 묶음\n\n## 단계\n\n1. 개수: itemCount\n2. 비우기: clear\n',
  criteria: [
    { id: 'AC-1', desc: 'itemCount(items)는 qty 합계를 돌려준다', verify: 'test', step: 1 },
    { id: 'AC-2', desc: 'clear()는 빈 배열을 돌려준다', verify: 'test', step: 2 },
  ],
  steps: [
    { name: '개수', goal: 'itemCount를 더한다' },
    { name: '비우기', goal: 'clear를 더한다' },
  ],
  splitReason: '두 기능을 따로 감정하려고 나눴다',
};
const PASS_ALL: VerifyOutput = { results: ['AC-1', 'AC-2'].map((id) => ({ id, verdict: 'pass', defect: 'none', reason: '확인함', evidence: [] })), notes: '' };
const isStep2 = (req: AgentRunRequest) => req.prompt.includes('이번에 맡을 것은 단계 2');
/** 구현 프롬프트의 단계대로: 단계 1은 itemCount, 단계 2는 다른 파일에 clear */
const stepWork = { structured: IMPLEMENTED, act: (req: AgentRunRequest) => (isStep2(req) ? writeFileSync(path.join(req.cwd, 'src', 'clear.js'), 'export function clear() {\n  return [];\n}\n') : implementItemCount(req)) };
/** 어떤 직무든 맡는 단계 의뢰 응답 */
const stepRole = (req: AgentRunRequest) => (req.role === 'design' ? { structured: STEP_DESIGN } : req.role === 'implement' ? stepWork : { structured: PASS_ALL });

describe('사용 한도 넘기기: 사람이 고르기, 단계 경계에서 돌려주기 (결정 64)', { timeout: 90_000 }, () => {
  it.each([
    { name: '한도가 풀렸으면 원래 담당에게 돌려준다', resetInMs: 300, returned: true },
    { name: '아직 막혔으면 넘겨받은 에이전트가 계속 맡는다', resetInMs: 3_600_000, returned: false },
  ])('단계로 나눈 의뢰에서 넘긴 구현은 다음 단계를 열 때: $name', async ({ resetInMs, returned }) => {
    let calls = 0;
    const h = harness({ design: stepRole, implement: () => (++calls === 1 ? limit(resetInMs) : stepWork), verify: () => ({ structured: PASS_ALL }) });
    h.claude.readUsage = usage(30);
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('awaiting_final_approval');
    expect(h.store.getRun(runId)).toMatchObject({ step: 2, stepCount: 2 });

    const first = { type: 'limit.handover', role: 'implement', from: 'codex', to: 'claude-code', resetAt: expect.any(Number) };
    const claudeImpl = h.claude.requests.filter((r) => r.role === 'implement');
    if (returned) {
      expect(h.store.getRun(runId)!.config.roles.implement).toBe('codex');
      expect(handovers(h)).toEqual([first, { type: 'limit.handover', role: 'implement', from: 'claude-code', to: 'codex', cause: 'returned' }]);
      // 단계 2는 원래 담당이 새 세션으로
      expect(h.codex.requests).toHaveLength(2);
      expect(isStep2(h.codex.requests[1]!)).toBe(true);
      expect(h.codex.requests[1]?.resumeSessionId).toBeUndefined();
      expect(claudeImpl.map(isStep2)).toEqual([false]);
    } else {
      expect(h.store.getRun(runId)!.config.roles.implement).toBe('claude-code');
      expect(handovers(h)).toEqual([first]);
      expect(h.codex.requests).toHaveLength(1);
      expect(claudeImpl.map(isStep2)).toEqual([false, true]);
    }
  });

  it('넘길 에이전트가 없어 쉬는 의뢰를 사람이 고른 에이전트로 지금 재개한다. 규칙에 어긋나는 에이전트는 고를 수 없고, 다음 단계에서 풀렸는지 모르는 원래 담당에게 돌려주지 않는다', async () => {
    let calls = 0;
    // 언제 풀리는지 모르는 한도: 사람이 재개해야 한다
    const h = harness({ design: stepRole, implement: () => (++calls === 1 ? { outcome: 'limit' as const, limit: { detail: '주간 한도' } } : stepWork), verify: () => ({ structured: PASS_ALL }) });
    h.engine.setLimitHandover({ enabled: false, ownerAgents: ['claude-code'] });
    const runId = await toImplement(h);
    expect((await h.engine.advance(runId)).status).toBe('paused_usage_limit');
    expect(h.store.getRun(runId)!.pausedUntil).toBeNull();

    // 구현은 감정 담당(Antigravity)이 맡을 수 없다. 사람이 직접 쓰는 에이전트는 사용률을 보지 않고 고를 수 있다
    expect(await h.engine.resumeChoices(runId)).toEqual({ role: 'implement', from: 'codex', choices: [{ agent: 'claude-code', owner: true }] });
    await expect(h.engine.resumeWith(runId, 'antigravity')).rejects.toThrow('맡길 수 없습니다');
    expect((await h.engine.resumeWith(runId, 'claude-code')).status).toBe('implementing');
    // 단계 1이 한 시간 넘게 걸린 것처럼: 시각을 모르는 Codex의 한도를 넘길 때는 풀린 것으로 보지만, 돌려줄 때는 모르는 채로 둔다
    const run = h.store.getRun(runId)!;
    h.store.updateRun(runId, { limitedAgents: Object.fromEntries(Object.entries(run.limitedAgents).map(([a, m]) => [a, { ...m, at: m.at - 2 * UNKNOWN_LIMIT_MS }])) });
    expect((await h.engine.advance(runId)).status).toBe('awaiting_final_approval');

    expect(h.store.getRun(runId)!.config.roles.implement).toBe('claude-code');
    expect(handovers(h)).toEqual([{ type: 'limit.handover', role: 'implement', from: 'codex', to: 'claude-code', cause: 'chosen' }]);
    const taken = h.claude.requests.filter((r) => r.role === 'implement');
    expect(taken.map(isStep2)).toEqual([false, true]);
    expect(taken[0]?.prompt).toContain('사용 한도에 걸려');
    expect(h.codex.requests).toHaveLength(1);
  });
});
