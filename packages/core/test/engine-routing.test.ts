// M3: 라우팅과 재시도 시나리오 (설계 3.2절, 7.1절)
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, type AgentRunRequest, type DesignOutput, type VerifyOutput, type VerifyResult } from '@hq/core';
import type { FakeHandler } from '@hq/core/testing';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, PASS, SAMPLE, summarize, type Harness } from './harness.js';

const BAD_TEST = "import test from 'node:test';\ntest('새로 깨진 테스트', () => { throw new Error('실패'); });\n";
const res = (id: string, verdict: VerifyResult['verdict'], defect: VerifyResult['defect'] = 'none', reason = `${id} 이유`): VerifyResult => ({
  id,
  verdict,
  defect,
  reason,
  evidence: ['src/cart.js'],
});
const verdicts = (...results: VerifyResult[]): { structured: VerifyOutput } => ({ structured: { results, notes: '' } });

/** 구현 응답: 첫 호출은 act1, 이후는 act2 */
function implementSeq(...acts: ((req: AgentRunRequest) => void)[]): FakeHandler {
  return (_req, call) => ({ structured: IMPLEMENTED, act: acts[Math.min(call, acts.length) - 1] ?? implementItemCount });
}

async function toImplement(h: Harness, goal = '수량 세기'): Promise<string> {
  const run = h.engine.createRun('sample', goal);
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  return run.id;
}

/** "고쳐야 할 문제" 절만 */
function retrySection(prompt: string | undefined): string {
  const p = prompt ?? '';
  const start = p.indexOf('## 고쳐야 할 문제');
  return start < 0 ? '' : p.slice(start, p.indexOf('## 명세', start));
}

describe('정해진 검사 실패 → 구현 재시도', () => {
  it('검사가 실패하면 검증 없이 같은 Codex 세션으로 재시도하고, 통과하면 검증으로 간다', async () => {
    const h = harness({
      implement: implementSeq(
        (req) => {
          implementItemCount(req);
          writeFileSync(path.join(req.cwd, 'test', 'bad.test.js'), BAD_TEST);
        },
        (req) => rmSync(path.join(req.cwd, 'test', 'bad.test.js')),
      ),
    });
    const id = await toImplement(h);
    const r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');

    const run = h.store.getRun(id);
    expect(run).toMatchObject({ implAttempt: 2, implRetries: 1, verifyRound: 1, stageInput: {} });
    const [first, second] = h.codex.requests;
    expect(first?.resumeSessionId).toBeUndefined();
    expect(second?.resumeSessionId).toBe('codex-session-1');
    expect(second?.prompt.startsWith('이전 구현이 아직 통과하지 못했습니다')).toBe(true);
    expect(retrySection(second?.prompt)).toContain('정해진 검사 실패');
    expect(retrySection(second?.prompt)).toContain('test: 새로 깨진 테스트');
    expect(h.agy.requests).toHaveLength(1);
    expect(summarize(h.events)).toEqual(
      expect.arrayContaining(['check:test:false', 'end:checks:fail', 'handoff:check_result:checks>codex', 'check:test:true', 'end:checks:pass']),
    );
    // 재시도로 쌓인 구현 커밋은 합격하면 구현 담당이 마지막에 쓴 제목의 커밋 하나로 정리한다 (회차는 넣지 않음)
    const subjects = git(run?.worktreePath as string, 'log', '--format=%s', `${run?.baseCommit}..HEAD`).split('\n').reverse();
    expect(subjects).toEqual(['feat(cart): itemCount 추가']);
  }, 60_000);

  it('기준선에서 이미 실패하던 테스트는 결함으로 보지 않고, 새 실패만 잡는다', async () => {
    const files = { ...SAMPLE, 'test/known.test.js': "import test from 'node:test';\ntest('known bug: 반올림', () => { throw new Error('원래 깨짐'); });\n" };
    const h = harness(
      {
        implement: implementSeq(
          (req) => {
            implementItemCount(req);
            writeFileSync(path.join(req.cwd, 'test', 'bad.test.js'), BAD_TEST);
          },
          (req) => rmSync(path.join(req.cwd, 'test', 'bad.test.js')),
        ),
      },
      {},
      files,
    );
    const id = await toImplement(h);
    const r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');
    // 첫 구현: 새 실패(새로 깨진 테스트)만 넘김. 두 번째: 기준선 실패만 남아 통과로 봄
    expect(h.codex.requests).toHaveLength(2);
    const retry = retrySection(h.codex.requests[1]?.prompt);
    const newList = retry.slice(retry.indexOf('새로 생긴 실패:'), retry.indexOf('출력 끝부분'));
    expect(newList).toContain('test: 새로 깨진 테스트');
    expect(newList).not.toContain('known bug');
    expect(h.codex.requests[0]?.prompt).toContain('작업 전부터 실패하던 항목');
    expect(h.codex.requests[0]?.prompt).toContain('test: known bug: 반올림');
    expect(h.agy.requests[0]?.prompt).toContain('작업 전부터 실패하던 항목만 실패함');
    expect(summarize(h.events)).toEqual(expect.arrayContaining(['baseline:test:false', 'end:baseline:failing']));

    const report = h.store.lastSucceededStage(id, 'verify')?.output;
    expect(report?.checks).toEqual([{ name: 'test', command: 'node --test', exitCode: 1, newFailures: [], baselineFailed: true, knownFailures: ['test: known bug: 반올림'] }]);

    // 같은 base, 같은 검사 설정이면 기준선을 다시 돌리지 않는다
    h.codex.setHandler(() => ({ structured: IMPLEMENTED, act: implementItemCount }));
    h.events.length = 0;
    const id2 = await toImplement(h, '다시');
    await h.engine.advance(id2);
    expect(summarize(h.events)).toEqual(expect.arrayContaining(['start:baseline', 'end:baseline:cached']));
    expect(summarize(h.events)).not.toContain('baseline:test:false');
  }, 90_000);
});

describe('검증 결과 라우팅', () => {
  it('구현 결함은 재시도하고, 한도를 다 쓰면 사람에게 넘긴다. 사람은 최종 결재로 보낼 수 있다', async () => {
    const h = harness({ verify: () => verdicts(res('AC-1', 'fail', 'implementation', 'itemCount가 음수를 처리하지 않음'), res('AC-2', 'pass')) }, { maxImplRetries: 1 });
    const id = await toImplement(h);
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'escalated', gate: 'escalation' });
    expect(r.reason).toContain('구현 재시도(1회)를 모두 썼습니다');
    expect(h.codex.requests).toHaveLength(2);
    expect(h.codex.requests[1]?.resumeSessionId).toBe('codex-session-1');
    expect(retrySection(h.codex.requests[1]?.prompt)).toContain('AC-1: itemCount가 음수를 처리하지 않음');
    expect(retrySection(h.codex.requests[1]?.prompt)).not.toContain('AC-2');
    expect(h.agy.requests).toHaveLength(2);
    expect(h.store.getRun(id)).toMatchObject({ implAttempt: 2, implRetries: 1, verifyRound: 2, escalation: { from: 'verifying', kind: 'verify' } });
    expect(h.engine.escalationOptions(id)).toEqual(['retry_implement', 'restart_step', 'reverify', 'redesign', 'final', 'cancel']);

    h.engine.submitDecision(id, 'escalation', { action: 'final' });
    const f = await h.engine.advance(id);
    expect(f).toMatchObject({ status: 'awaiting_final_approval', gate: 'final' });
    expect(f.reason).toContain('사람이 최종 결재로 보냄');
    expect(h.store.getRun(id)?.escalation).toBeNull();
    h.engine.submitDecision(id, 'final', { action: 'merge' });
    expect((await h.engine.advance(id)).status).toBe('done');
  }, 90_000);

  it('통과하지 못한 채 최종 결재로 보낸 구현을 고쳐 오게 하면, 검사와 검증을 통과했다고 말하지 않는다', async () => {
    const h = harness({ verify: () => verdicts(res('AC-1', 'fail', 'implementation', 'itemCount가 음수를 처리하지 않음'), res('AC-2', 'pass')) }, { maxImplRetries: 1 });
    const id = await toImplement(h);
    expect(await h.engine.advance(id)).toMatchObject({ gate: 'escalation' });
    h.engine.submitDecision(id, 'escalation', { action: 'final' });
    expect(await h.engine.advance(id)).toMatchObject({ gate: 'final' });
    expect(h.store.getRun(id)?.stageInput.finalUnpassed).toBe(true);

    h.engine.submitDecision(id, 'final', { action: 'rework', feedback: '음수는 0으로 세 주세요' });
    await h.engine.advance(id);
    const rework = retrySection(h.codex.requests[2]?.prompt);
    expect(rework).toContain('## 고쳐야 할 문제: 사람의 수정 요청');
    expect(rework).toContain('정해진 검사나 검증을 통과하지 못한 채 최종 결재로 넘어온 구현입니다');
    expect(rework).not.toContain('통과했지만');
    // 새 검증 결과가 나오면 표시는 지운다 (또 실패해 다시 보내면 그때 다시 단다)
    expect(h.store.getRun(id)?.stageInput.finalUnpassed).toBeUndefined();
  }, 90_000);

  it('스펙 결함이면 설계로 돌아가고, 다시 승인하면 Codex 새 스레드로 구현한다', async () => {
    const h = harness({
      design: (_req, call) => ({ structured: call === 1 ? DESIGN : ({ ...DESIGN, specMarkdown: '# 고친 명세\n' } satisfies DesignOutput) }),
      verify: (_req, call) => (call === 1 ? verdicts(res('AC-1', 'pass'), res('AC-2', 'fail', 'spec', 'AC-1과 모순됨')) : verdicts(res('AC-1', 'pass'), res('AC-2', 'pass'))),
    });
    const id = await toImplement(h);
    let r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'awaiting_design_approval', gate: 'design' });
    expect(h.store.getRun(id)).toMatchObject({ designRound: 2, designReturns: 1 });
    const redesign = h.claude.requests[1]?.prompt ?? '';
    expect(redesign).toContain('검증에서 나온 스펙 결함');
    expect(redesign).toContain('AC-2: AC-1과 모순됨');
    expect(redesign).toContain('이전 명세로 만든 구현이 이미 들어 있습니다');
    expect(redesign).toContain('### 이전 spec');

    h.engine.submitDecision(id, 'design', { action: 'approve' });
    r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');
    const run = h.store.getRun(id);
    expect(run).toMatchObject({ implAttempt: 2, implRetries: 0, designReturns: 1, verifyRound: 2, stageInput: {} });
    const respec = h.codex.requests[1];
    expect(respec?.resumeSessionId).toBeUndefined();
    expect(respec?.prompt).toContain('명세가 바뀌었습니다');
    expect(respec?.prompt).toContain('# 고친 명세');
    // 고친 명세는 앱 데이터의 승인본을 바꾼다. 브랜치에는 구현 커밋 하나뿐
    expect(run?.approvedSpec).toMatchObject({ specMarkdown: '# 고친 명세\n', designRound: 2 });
    const subjects = git(run?.worktreePath as string, 'log', '--format=%s', `${run?.baseCommit}..HEAD`).split('\n').reverse();
    expect(subjects).toEqual(['feat(cart): itemCount 추가']);
    expect(summarize(h.events)).toEqual(expect.arrayContaining(['handoff:report:antigravity>claude-code']));
  }, 90_000);

  it('blocked는 검증만 한 번 더 하고, 이유를 검증자에게 준다', async () => {
    const h = harness({
      verify: (_req, call) => (call === 1 ? verdicts(res('AC-1', 'blocked', 'none', '테스트 파일을 찾지 못함'), res('AC-2', 'pass')) : { structured: PASS }),
    });
    const id = await toImplement(h);
    const r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');
    expect(h.store.getRun(id)).toMatchObject({ implAttempt: 1, implRetries: 0, verifyRound: 2, reverifiedAttempt: 1 });
    expect(h.codex.requests).toHaveLength(1);
    expect(h.agy.requests[0]?.prompt).not.toContain('다시 확인할 기준');
    expect(h.agy.requests[1]?.prompt).toContain('다시 확인할 기준');
    expect(h.agy.requests[1]?.prompt).toContain('AC-1: 테스트 파일을 찾지 못함');
    // 감정서는 회차마다 앱 데이터(DB)에 남는다
    expect(h.store.listStages(id).flatMap((s) => (s.kind === 'verify' && s.status === 'succeeded' ? [s.output?.verdict] : []))).toEqual(['blocked', 'pass']);
  }, 60_000);

  it('재검증 뒤에도 blocked와 fail이 섞여 있으면 구현을 재시도하고, blocked는 넘기지 않는다', async () => {
    const mixed = () => verdicts(res('AC-1', 'blocked', 'none', '판단 불가'), res('AC-2', 'fail', 'implementation', 'total이 바뀜'));
    const h = harness({ verify: (_req, call) => (call <= 2 ? mixed() : { structured: PASS }) });
    const id = await toImplement(h);
    const r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');
    expect(h.store.getRun(id)).toMatchObject({ implAttempt: 2, implRetries: 1, verifyRound: 3 });
    const retry = retrySection(h.codex.requests[1]?.prompt);
    expect(retry).toContain('AC-2: total이 바뀜');
    expect(retry).not.toContain('AC-1');
    // 새 구현 회차에서는 blocked 재검증을 다시 할 수 있다
    expect(h.agy.requests[2]?.prompt).not.toContain('다시 확인할 기준');
  }, 90_000);

  it('재검증 뒤에도 blocked만 남으면 사람에게 넘긴다', async () => {
    const h = harness({ verify: () => verdicts(res('AC-1', 'blocked'), res('AC-2', 'pass')) });
    const id = await toImplement(h);
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'escalated' });
    expect(r.reason).toContain('판단할 수 없는 기준이 남았습니다: AC-1');
    expect(h.agy.requests).toHaveLength(2);
  }, 60_000);

  it('스펙 결함인데 설계 복귀를 다 썼으면 사람에게 넘긴다', async () => {
    const h = harness({ verify: () => verdicts(res('AC-1', 'fail', 'spec'), res('AC-2', 'pass')) });
    const id = await toImplement(h);
    await h.engine.advance(id);
    h.engine.submitDecision(id, 'design', { action: 'approve' });
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'escalated' });
    expect(r.reason).toContain('설계 복귀를 모두 썼습니다');
    expect(h.codex.requests).toHaveLength(2);
  }, 90_000);
});

describe('사람에게 넘긴 실행에서 고르는 행동', () => {
  it('앞 오류는 같은 일을 다시 할 때만 넘긴다: "같은 작업 다시"는 받고, 설계 복귀 뒤의 구현은 받지 않는다', async () => {
    const failing: FakeHandler = (_req, call) => (call <= 2 ? { outcome: 'agent_error', error: `망치가 부러짐 ${call}` } : { structured: IMPLEMENTED, act: implementItemCount });
    // 같은 작업 다시: 자동 재시도(둘째)와 사람이 시킨 재시도(셋째)는 바로 앞 오류를 받는다. 첫 시도는 받지 않는다
    const a = harness({ implement: failing });
    const ida = await toImplement(a);
    expect((await a.engine.advance(ida)).status).toBe('escalated');
    a.engine.submitDecision(ida, 'escalation', { action: 'retry_stage' });
    await a.engine.advance(ida);
    expect(a.codex.requests.map((r) => r.prompt.match(/망치가 부러짐 \d/)?.[0] ?? null)).toEqual([null, '망치가 부러짐 1', '망치가 부러짐 2']);
    // 설계 복귀: 구현은 실패한 회차 번호를 다시 쓰지만, 바뀐 명세로 하는 일이라 앞 오류와 상관없다
    const b = harness({ implement: failing });
    const idb = await toImplement(b);
    expect((await b.engine.advance(idb)).status).toBe('escalated');
    b.engine.submitDecision(idb, 'escalation', { action: 'redesign' });
    expect((await b.engine.advance(idb)).status).toBe('awaiting_design_approval');
    b.engine.submitDecision(idb, 'design', { action: 'approve' });
    await b.engine.advance(idb);
    expect(b.codex.requests).toHaveLength(3);
    expect(b.codex.requests[2]?.prompt).not.toContain('망치가 부러짐');
  }, 60_000);

  it('재설계: 길드장 메모가 설계자에게 수정 요청으로 간다', async () => {
    const h = harness({ verify: () => verdicts(res('AC-1', 'fail', 'implementation'), res('AC-2', 'pass')) }, { maxImplRetries: 0 });
    const id = await toImplement(h);
    expect((await h.engine.advance(id)).status).toBe('escalated');
    h.engine.submitDecision(id, 'escalation', { action: 'redesign', feedback: '음수 qty는 0으로 다룬다' });
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'awaiting_design_approval' });
    const prompt = h.claude.requests[1]?.prompt ?? '';
    expect(prompt).toContain('### 사람의 수정 요청');
    expect(prompt).toContain('음수 qty는 0으로 다룬다');
    expect(h.store.getRun(id)).toMatchObject({ designReturns: 1, designRound: 2 });
  }, 60_000);

  it('구현 재시도: 한도를 넘어도 사람이 시키면 한 번 더 하고 마지막 실패 항목을 넘긴다', async () => {
    const h = harness(
      { verify: (_req, call) => (call === 1 ? verdicts(res('AC-1', 'fail', 'implementation', '빠진 함수'), res('AC-2', 'pass')) : { structured: PASS }) },
      { maxImplRetries: 0 },
    );
    const id = await toImplement(h);
    expect((await h.engine.advance(id)).status).toBe('escalated');
    h.engine.submitDecision(id, 'escalation', { action: 'retry_implement' });
    const r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');
    expect(retrySection(h.codex.requests[1]?.prompt)).toContain('AC-1: 빠진 함수');
    expect(h.store.getRun(id)).toMatchObject({ implRetries: 1, implAttempt: 2 });
  }, 60_000);

  it('처음부터 다시: 브랜치를 구현 시작점으로 되감은 뒤, 새 세션에 막힌 곳과 메모를 준다', async () => {
    let atRestart: { head: string; junk: boolean; code: boolean } | undefined;
    const h = harness(
      {
        implement: (_req, call) =>
          call === 1
            ? {
                structured: { ...IMPLEMENTED, commitTitle: 'feat(cart): 첫 시도' },
                act: (req) => {
                  implementItemCount(req);
                  writeFileSync(path.join(req.cwd, 'src', 'junk.js'), 'export const junk = 1;\n');
                },
              }
            : {
                structured: IMPLEMENTED,
                act: (req) => {
                  atRestart = {
                    head: git(req.cwd, 'rev-parse', 'HEAD'),
                    junk: existsSync(path.join(req.cwd, 'src', 'junk.js')),
                    code: readFileSync(path.join(req.cwd, 'src', 'cart.js'), 'utf8').includes('itemCount'),
                  };
                  implementItemCount(req);
                },
              },
        verify: (_req, call) => (call === 1 ? verdicts(res('AC-1', 'fail', 'implementation', '음수 qty를 그대로 더함'), res('AC-2', 'pass')) : { structured: PASS }),
      },
      { maxImplRetries: 0 },
    );
    const id = await toImplement(h);
    expect((await h.engine.advance(id)).status).toBe('escalated');
    expect(h.engine.escalationOptions(id)).toContain('restart_step');
    h.engine.submitDecision(id, 'escalation', { action: 'restart_step', feedback: '음수 qty는 0으로 다룬다' });
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });

    const restart = h.codex.requests[1];
    expect(restart?.resumeSessionId).toBeUndefined();
    expect(restart?.prompt).toContain('사람이 처음부터 다시 하기로 했습니다');
    const p = restart?.prompt ?? '';
    const blocked = p.slice(p.indexOf('## 앞선 시도가 막힌 곳'), p.indexOf('## 명세'));
    expect(blocked).toContain('> 음수 qty는 0으로 다룬다');
    expect(blocked).toContain('- AC-1: 음수 qty를 그대로 더함');
    expect(blocked).not.toContain('AC-2');

    // 다시 맡길 때: 첫 시도 커밋은 브랜치에서 빠지고 코드는 구현 시작점(설계를 승인할 때의 base) 상태
    const run = h.store.getRun(id);
    expect(atRestart).toEqual({ head: run?.baseCommit, junk: false, code: false });

    expect(run).toMatchObject({ implRetries: 0, implAttempt: 2 });
    const wt = run?.worktreePath as string;
    expect(existsSync(path.join(wt, 'src', 'junk.js'))).toBe(false);
    // 합격하면 단계를 구현 커밋 하나로 정리한다. 불합격 감정서는 앱 데이터에 남는다
    const subjects = git(wt, 'log', '--format=%s', `${run?.baseCommit}..HEAD`).split('\n').reverse();
    expect(subjects).toEqual(['feat(cart): itemCount 추가']);
    expect(run?.steps[0]?.commit).toBe(git(wt, 'rev-parse', 'HEAD'));
    expect(h.store.listStages(id).filter((s) => s.kind === 'verify' && s.status === 'succeeded')).toHaveLength(2);
    expect(git(wt, 'status', '--porcelain')).toBe('');

    h.engine.submitDecision(id, 'final', { action: 'merge' });
    expect((await h.engine.advance(id)).status).toBe('done');
    const merge = git(h.t.repo, 'log', '-1', '--format=%B');
    expect(merge).toContain('- feat(cart): itemCount 추가');
    expect(merge).not.toContain('첫 시도');
  }, 90_000);

  it('단계 오류로 넘긴 실행은 같은 단계를 다시 시킬 수 있고, 자동 재시도도 다시 1회 생긴다', async () => {
    const h = harness({ design: (_req, call) => (call === 4 ? { structured: DESIGN } : { outcome: 'agent_error', error: `오류 ${call}` }) });
    const run = h.engine.createRun('sample', 'x');
    const r = await h.engine.advance(run.id);
    expect(r).toMatchObject({ status: 'escalated' });
    expect(h.engine.escalationOptions(run.id)).toEqual(['retry_stage', 'cancel']);
    h.engine.submitDecision(run.id, 'escalation', { action: 'retry_stage' });
    const r2 = await h.engine.advance(run.id);
    expect(r2).toMatchObject({ status: 'awaiting_design_approval' });
    expect(h.claude.requests).toHaveLength(4);
  }, 60_000);
});
