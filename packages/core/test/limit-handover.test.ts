// 사용 한도로 다른 에이전트에게 넘기기 (설계 11절): 넘겨받을 에이전트 고르기와 엔진의 상태 전이
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, handoverCandidates, type AgentRunRequest, type HandoverRole, type SubscriptionUsage } from '@hq/core';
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
    expect(git(wt, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)', 'HEAD~1')).toBe('Codex <noreply@openai.com>\nClaude <noreply@anthropic.com>');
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
