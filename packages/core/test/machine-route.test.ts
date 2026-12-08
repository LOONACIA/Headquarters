import { describe, expect, it } from 'vitest';
import {
  agentJsonSchema,
  canTransition,
  DesignOutputSchema,
  ImplementOutputSchema,
  normalizeResults,
  route,
  routeChecksFailure,
  RUN_STATUSES,
  VerifyOutputSchema,
  type Criterion,
  type RouteInput,
  type VerifyResult,
} from '@hq/core';
import { z } from 'zod';

describe('상태 전이', () => {
  it('정상 경로의 전이를 허용한다', () => {
    const path = ['queued', 'designing', 'awaiting_design_approval', 'implementing', 'checking', 'verifying', 'awaiting_final_approval', 'completing', 'done'] as const;
    for (let i = 0; i + 1 < path.length; i++) expect(canTransition(path[i] as never, path[i + 1] as never), `${path[i]} → ${path[i + 1]}`).toBe(true);
  });

  it('끝난 상태에서는 어디로도 가지 않는다', () => {
    for (const from of ['done', 'failed', 'cancelled'] as const) for (const to of RUN_STATUSES) expect(canTransition(from, to)).toBe(false);
  });

  it('끝나지 않은 상태에서는 취소, 실패, 사람에게 넘김이 가능하다', () => {
    for (const from of RUN_STATUSES.filter((s) => !['done', 'failed', 'cancelled'].includes(s))) {
      expect(canTransition(from, 'cancelled')).toBe(true);
      expect(canTransition(from, 'failed')).toBe(true);
      if (from !== 'escalated') expect(canTransition(from, 'escalated')).toBe(true);
    }
  });

  it('건너뛰기와 같은 상태 재진입은 막는다 (blocked 재검증만 예외)', () => {
    expect(canTransition('queued', 'checking')).toBe(false);
    // 설계 없이 바로 구현하거나, 결재·머지 없이 감정에서 끝내지 않는다 (단독 실행은 걷어냄, 설계 결정 49)
    expect(canTransition('queued', 'implementing')).toBe(false);
    expect(canTransition('verifying', 'done')).toBe(false);
    expect(canTransition('designing', 'designing')).toBe(false);
    expect(canTransition('implementing', 'verifying')).toBe(false);
    expect(canTransition('verifying', 'verifying')).toBe(true);
    expect(canTransition('paused_usage_limit', 'paused_usage_limit')).toBe(false);
  });
});

const r = (id: string, verdict: VerifyResult['verdict'], defect: VerifyResult['defect'] = 'none'): VerifyResult => ({ id, verdict, defect, reason: '', evidence: [] });
const base: RouteInput = { checksPassed: true, results: [], reverifiedThisAttempt: false, designReturns: 0, maxDesignReturns: 1, implRetries: 0, maxImplRetries: 3 };

describe('라우팅 (설계 3.2절)', () => {
  const cases: [string, Partial<RouteInput>, string][] = [
    ['모두 통과 → 최종', { results: [r('AC-1', 'pass')] }, 'final'],
    ['blocked → 재검증', { results: [r('AC-1', 'pass'), r('AC-2', 'blocked')] }, 'reverify'],
    ['blocked + fail, 재검증 전 → 재검증 먼저', { results: [r('AC-1', 'fail', 'implementation'), r('AC-2', 'blocked')] }, 'reverify'],
    ['blocked + fail, 재검증 뒤 → 구현 재시도', { results: [r('AC-1', 'fail', 'implementation'), r('AC-2', 'blocked')], reverifiedThisAttempt: true }, 'retry_implement'],
    ['재검증 뒤 blocked만 → 사람에게', { results: [r('AC-1', 'pass'), r('AC-2', 'blocked')], reverifiedThisAttempt: true }, 'escalate'],
    ['spec 결함 → 재설계', { results: [r('AC-1', 'fail', 'spec')] }, 'redesign'],
    ['spec 결함, 설계 복귀 소진 → 사람에게', { results: [r('AC-1', 'fail', 'spec')], designReturns: 1 }, 'escalate'],
    ['spec과 구현 결함 섞임 → 재설계 우선', { results: [r('AC-1', 'fail', 'spec'), r('AC-2', 'fail', 'implementation')] }, 'redesign'],
    ['구현 결함 → 재시도', { results: [r('AC-1', 'fail', 'implementation')], implRetries: 2 }, 'retry_implement'],
    ['구현 결함, 재시도 소진 → 사람에게', { results: [r('AC-1', 'fail', 'implementation')], implRetries: 3 }, 'escalate'],
    ['검사 실패 + 전부 pass → 재시도', { results: [r('AC-1', 'pass')], checksPassed: false }, 'retry_implement'],
  ];
  it.each(cases)('%s', (_name, input, action) => {
    expect(route({ ...base, ...input }).action).toBe(action);
  });

  it('검사 실패는 검증 없이 재시도하고, 소진하면 사람에게', () => {
    expect(routeChecksFailure(0, 3, ['test'])).toEqual({ action: 'retry_implement', failures: ['검사 test'] });
    expect(routeChecksFailure(3, 3, ['test']).action).toBe('escalate');
  });

  it('검증 결과 정규화', () => {
    const criteria: Criterion[] = [
      { id: 'AC-1', desc: '', verify: 'test' },
      { id: 'AC-2', desc: '', verify: 'review' },
      { id: 'AC-3', desc: '', verify: 'review' },
    ];
    const out = normalizeResults(criteria, [r('AC-1', 'pass', 'implementation'), r('AC-2', 'fail', 'none'), r('AC-9', 'pass')]);
    expect(out.map((x) => [x.id, x.verdict, x.defect])).toEqual([
      ['AC-1', 'pass', 'none'],
      ['AC-2', 'fail', 'implementation'],
      ['AC-3', 'blocked', 'none'],
    ]);
  });
});

describe('스키마', () => {
  it('에이전트 출력 스키마는 Codex strict 규칙을 만족한다', () => {
    for (const s of [DesignOutputSchema, ImplementOutputSchema, VerifyOutputSchema]) {
      const json = agentJsonSchema(s);
      expect(json).not.toHaveProperty('$schema');
      expect(json).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });

  it('선택 필드가 있으면 strict 위반으로 거부한다', () => {
    expect(() => agentJsonSchema(z.object({ a: z.string(), b: z.string().optional() }))).toThrow(/required에 없는 속성 b/);
    expect(() => agentJsonSchema(z.object({ list: z.array(z.object({ x: z.number().optional() })) }))).toThrow(/\$\.list\[\]/);
  });

  it('설계 출력의 slug와 기준 ID 형식을 검사한다', () => {
    const ok = { slug: 'item-count', specMarkdown: '#', criteria: [{ id: 'AC-1', desc: 'x', verify: 'test' }], openQuestions: [] };
    expect(DesignOutputSchema.safeParse(ok).success).toBe(true);
    expect(DesignOutputSchema.safeParse({ ...ok, slug: '상품-개수' }).success).toBe(false);
    expect(DesignOutputSchema.safeParse({ ...ok, slug: 'Item_Count' }).success).toBe(false);
    expect(DesignOutputSchema.safeParse({ ...ok, criteria: [{ id: '1', desc: 'x', verify: 'test' }] }).success).toBe(false);
    expect(DesignOutputSchema.safeParse({ ...ok, criteria: [] }).success).toBe(false);
  });

  it('설계의 단계 계획이 틀리면 나누지 않은 의뢰로 바꾸지 않고 거부한다 (빠진 것만 기본값)', () => {
    const ok = { slug: 'item-count', specMarkdown: '#', criteria: [{ id: 'AC-1', desc: 'x', verify: 'test' }], openQuestions: [] };
    // 빠지면 나누지 않은 것: 단계 없음, 기준은 단계 1
    const plain = DesignOutputSchema.parse(ok);
    expect(plain.steps).toEqual([]);
    expect(plain.criteria[0]?.step).toBe(1);
    const steps = [
      { name: '저장', goal: '개수를 저장한다' },
      { name: '화면', goal: '개수를 보인다' },
    ];
    const split = { ...ok, steps, criteria: [{ id: 'AC-1', desc: 'x', verify: 'test', step: 1 }, { id: 'AC-2', desc: 'y', verify: 'review', step: 2 }] };
    expect(DesignOutputSchema.parse(split).criteria.map((c) => c.step)).toEqual([1, 2]);
    // 단계 하나가 틀리거나 기준의 단계 번호가 틀리면 오류 (이전에는 steps가 []로, step이 1로 바뀌어 말없이 나누지 않은 의뢰가 됨)
    expect(DesignOutputSchema.safeParse({ ...split, steps: [steps[0], { name: '', goal: '보인다' }] }).success).toBe(false);
    expect(DesignOutputSchema.safeParse({ ...split, criteria: [split.criteria[0], { ...split.criteria[1], step: 0 }] }).success).toBe(false);
    expect(DesignOutputSchema.safeParse({ ...split, criteria: [split.criteria[0], { ...split.criteria[1], step: '2' }] }).success).toBe(false);
  });
});
