// 머지할 때 기본 브랜치가 앞으로 가 있으면: 먼저 작업 사본에 합치고, 충돌은 구현 담당에게 맡긴다
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, gitRaw, syncedBase, type AgentRunRequest } from '@hq/core';
import { harness, IMPLEMENTED, implementItemCount, summarize, type Harness } from './harness.js';

const SYNC_PROMPT = '기본 브랜치(main)와 합치기';

/** 충돌 표시 블록을 "우리 쪽 + 기본 브랜치 쪽"으로 풀어 둘 다 살린다 */
function keepBoth(text: string): string {
  return text.replace(/^<{7}[^\n]*\n([\s\S]*?)^={7}\r?\n([\s\S]*?)^>{7}[^\n]*\n/gm, (_m, ours: string, theirs: string) => ours + theirs);
}

/** 기본 구현, 합치기 요청이 오면 then이 할 일 */
function implementThen(then: (req: AgentRunRequest) => void) {
  return (req: AgentRunRequest) => ({ structured: IMPLEMENTED, act: req.prompt.includes(SYNC_PROMPT) ? then : implementItemCount });
}

/** 설계 승인 → 최종 결재까지 */
async function toFinal(h: Harness): Promise<string> {
  const run = h.engine.createRun('sample', '장바구니에 itemCount를 추가해 줘');
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  const r = await h.engine.advance(run.id);
  expect(r.status).toBe('awaiting_final_approval');
  return run.id;
}

/** 사용자(또는 먼저 머지된 다른 의뢰)가 main에 커밋함 */
function commitOnMain(h: Harness, files: Record<string, string>, message: string): string {
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(h.t.repo, f)), { recursive: true });
    writeFileSync(path.join(h.t.repo, f), content);
  }
  git(h.t.repo, 'add', '-A');
  git(h.t.repo, 'commit', '-q', '-m', message);
  return git(h.t.repo, 'rev-parse', 'HEAD');
}

const DISCOUNT = '\nexport const DISCOUNT_RATE = 0;\n';

describe('머지할 때 기본 브랜치 합치기', () => {
  it('충돌이 없으면 합친 코드로 검사만 다시 하고, 통과하면 그대로 머지한다', async () => {
    const h = harness();
    const id = await toFinal(h);
    const target = commitOnMain(h, { 'NOTES.md': '메모\n' }, '메모');
    expect(h.engine.finalGateInfo(id)).toMatchObject({ behind: 1, conflicts: [], synced: null });

    h.engine.submitDecision(id, 'final', { action: 'merge' });
    const r = await h.engine.advance(id);
    expect(r.status).toBe('done');
    const tail = summarize(h.events).slice(summarize(h.events).indexOf('decided:final:merge'));
    expect(tail).toEqual([
      'decided:final:merge',
      'status:completing',
      'start:complete',
      'end:complete:synced',
      'status:checking',
      'start:checks',
      'check:test:true',
      'end:checks:pass',
      'status:completing',
      'start:complete',
      'end:complete:merged',
      'status:done',
    ]);
    // 감정은 다시 하지 않았다 (구현 담당도 부르지 않음)
    expect(h.agy.requests).toHaveLength(1);
    expect(h.codex.requests).toHaveLength(1);
    // main: 메모와 itemCount가 함께 있고, 브랜치 끝은 main을 합친 커밋
    const repo = h.t.repo;
    expect(existsSync(path.join(repo, 'NOTES.md'))).toBe(true);
    expect(readFileSync(path.join(repo, 'src', 'cart.js'), 'utf8')).toContain('itemCount');
    const branchHead = git(repo, 'rev-parse', 'main^2');
    expect(git(repo, 'log', '-1', '--format=%B', branchHead)).toBe(`chore(hq): main 합치기\n\nHeadquarters-Run: ${id}`);
    expect(git(repo, 'rev-list', '--parents', '-n', '1', branchHead).split(' ')[2]).toBe(target);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    // 이 의뢰가 바꾼 것을 볼 기준은 합친 main 커밋 (머지한 뒤에도). 처음 base부터 보면 메모가 섞인다
    const done = h.store.getRun(id);
    expect(syncedBase(repo, done?.baseCommit as string, done?.lastAppCommit as string)).toBe(target);
    expect(git(repo, 'diff', '--name-only', target, done?.lastAppCommit as string)).not.toContain('NOTES.md');
  }, 60_000);

  it('충돌하면 구현 담당이 두 쪽을 살려 해결하고, 검사와 감정을 다시 거쳐 최종 결재로 돌아온다', async () => {
    const h = harness({
      implement: implementThen((req) => {
        const cart = path.join(req.cwd, 'src', 'cart.js');
        writeFileSync(cart, keepBoth(readFileSync(cart, 'utf8')));
      }),
    });
    const id = await toFinal(h);
    const cart = readFileSync(path.join(h.t.repo, 'src', 'cart.js'), 'utf8');
    // 같은 자리(파일 끝)에 다른 함수를 더한 커밋, 그리고 먼저 머지된 다른 의뢰의 기록
    commitOnMain(h, { 'src/cart.js': cart + DISCOUNT, '.headquarters/runs/other/report-1.json': '{"round":1}\n' }, '할인 추가');
    expect(h.engine.finalGateInfo(id)).toMatchObject({ behind: 1, conflicts: ['src/cart.js'] });

    h.engine.submitDecision(id, 'final', { action: 'merge' });
    let r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'awaiting_final_approval', gate: 'final' });
    const run = h.store.getRun(id);
    expect(run?.implRetries).toBe(0); // 구현 재시도 수에 넣지 않음
    expect(run?.verifyRound).toBe(2);
    const tail = summarize(h.events).slice(summarize(h.events).indexOf('decided:final:merge'));
    expect(tail.slice(0, 8)).toEqual(['decided:final:merge', 'status:completing', 'start:complete', 'end:complete:sync-conflict', 'status:implementing', 'start:implement', 'end:implement:ok', 'handoff:build:codex>checks']);
    expect(tail).toContain('end:verify:pass');
    // 구현 담당에게 준 것: 같은 세션, 충돌 파일과 들어온 커밋
    const sync = h.codex.requests[1];
    expect(sync?.resumeSessionId).toBe(h.store.getRun(id)?.implSessionId);
    expect(sync?.prompt).toContain(SYNC_PROMPT);
    expect(sync?.prompt).toContain('- src/cart.js');
    expect(sync?.prompt).toContain('할인 추가');
    // 이번 커밋이 합치기 커밋으로 그대로 남는다고 알린다 (처음 구현에는 하나로 합친다고)
    expect(h.codex.requests[0]?.prompt).toContain('그동안 쌓인 커밋을 구현 커밋 하나로 합치고');
    expect(sync?.prompt).toContain('기본 브랜치를 합친 뒤라서, 앱이 커밋을 하나로 합치지 않고 이번 커밋을 그대로 남깁니다');
    expect(sync?.prompt).not.toContain('그동안 쌓인 커밋을 구현 커밋 하나로 합치고');
    // 다른 의뢰의 기록은 보호 파일 위반이 아니다
    expect(h.events.filter((e) => e.type === 'integrity.violation')).toEqual([]);

    // 최종 결재: 합친 것과 해결한 파일, 변경은 기본 브랜치에 더해지는 것만
    const info = h.engine.finalGateInfo(id);
    expect(info).toMatchObject({ behind: 0, conflicts: [], synced: { behind: 1, conflicts: ['src/cart.js'] } });
    expect(info.stat).not.toContain('runs/other');
    expect(info.stat).toContain('src/cart.js');

    h.engine.submitDecision(id, 'final', { action: 'merge' });
    r = await h.engine.advance(id);
    expect(r.status).toBe('done');
    const merged = readFileSync(path.join(h.t.repo, 'src', 'cart.js'), 'utf8');
    expect(merged).toContain('itemCount');
    expect(merged).toContain('DISCOUNT_RATE');
    expect(merged).not.toMatch(/^(<{7}|>{7})/m);
    expect(existsSync(path.join(h.t.repo, '.headquarters', 'runs', 'other', 'report-1.json'))).toBe(true);
    expect(gitRaw(h.t.repo, ['diff', '--check', 'HEAD~1', 'HEAD']).stdout).not.toContain('conflict marker');
    // 충돌을 푼 합치기 커밋: 구현 담당이 쓴 제목과 공동 작성자, 두 부모 (회차·"sync" 표시 없음)
    expect(git(h.t.repo, 'log', '--merges', '-1', '--format=%s%n%(trailers:key=Co-authored-by,valueonly)', 'main^2')).toBe(`${IMPLEMENTED.commitTitle}\nCodex <noreply@openai.com>`);
  }, 60_000);

  it('합친 코드가 검사에 실패하면 구현 담당이 고치고 감정을 거쳐 최종 결재로 돌아온다', async () => {
    const exportsTest = (names: string[]) =>
      `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport * as cart from '../src/cart.js';\n\ntest('exports', () => {\n  assert.deepEqual(Object.keys(cart).sort(), ${JSON.stringify(names)});\n});\n`;
    const h = harness({
      implement: implementThen((req) => writeFileSync(path.join(req.cwd, 'test', 'exports.test.js'), exportsTest(['itemCount', 'total']))),
    });
    const id = await toFinal(h);
    // main에 들어온 테스트가 이 의뢰가 더한 itemCount를 모른다: 충돌은 없지만 합치면 실패
    commitOnMain(h, { 'test/exports.test.js': exportsTest(['total']) }, '내보내기 테스트');
    h.engine.submitDecision(id, 'final', { action: 'merge' });
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'awaiting_final_approval' });
    const tail = summarize(h.events).slice(summarize(h.events).indexOf('decided:final:merge'));
    expect(tail.slice(0, 10)).toEqual([
      'decided:final:merge',
      'status:completing',
      'start:complete',
      'end:complete:synced',
      'status:checking',
      'start:checks',
      'check:test:false',
      'end:checks:fail',
      'status:implementing',
      'start:implement',
    ]);
    expect(h.codex.requests[1]?.prompt).toContain('합친 코드에서 정해진 검사가 실패했습니다');
    // 앱이 이미 합치기 커밋을 만들었으니 이번 커밋도 정리되지 않고 남는다
    expect(h.codex.requests[1]?.prompt).toContain('앱이 커밋을 하나로 합치지 않고 이번 커밋을 그대로 남깁니다');
    expect(h.store.getRun(id)?.implRetries).toBe(0);
    expect(h.engine.finalGateInfo(id).synced).toMatchObject({ behind: 1, conflicts: [] });
    h.engine.submitDecision(id, 'final', { action: 'merge' });
    expect((await h.engine.advance(id)).status).toBe('done');
  }, 60_000);

  it('구현 담당이 합치기를 취소해 버리면 다시 합쳐서 한 번 더 맡긴다', async () => {
    let aborted = false;
    const h = harness({
      implement: implementThen((req) => {
        if (!aborted) {
          aborted = true;
          gitRaw(req.cwd, ['merge', '--abort']);
          return;
        }
        const cart = path.join(req.cwd, 'src', 'cart.js');
        writeFileSync(cart, keepBoth(readFileSync(cart, 'utf8')));
      }),
    });
    const id = await toFinal(h);
    commitOnMain(h, { 'src/cart.js': readFileSync(path.join(h.t.repo, 'src', 'cart.js'), 'utf8') + DISCOUNT }, '할인 추가');
    h.engine.submitDecision(id, 'final', { action: 'merge' });
    const r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'awaiting_final_approval' });
    expect(summarize(h.events)).toContain('end:implement:error');
    expect(h.codex.requests).toHaveLength(3);
    expect(h.engine.finalGateInfo(id).synced).toMatchObject({ conflicts: ['src/cart.js'] });
  }, 60_000);

  it('사람이 호출에서 최종 결재로 보내면 합치던 것을 되돌린다', async () => {
    // 두 번 다 충돌 표시를 남겨 두면 길드장 호출
    const h = harness({ implement: implementThen(() => undefined) });
    const id = await toFinal(h);
    commitOnMain(h, { 'src/cart.js': readFileSync(path.join(h.t.repo, 'src', 'cart.js'), 'utf8') + DISCOUNT }, '할인 추가');
    h.engine.submitDecision(id, 'final', { action: 'merge' });
    let r = await h.engine.advance(id);
    expect(r).toMatchObject({ status: 'escalated', gate: 'escalation' });
    expect(r.reason).toContain('충돌 표시가 남아 있습니다: src/cart.js');
    expect(h.engine.escalationOptions(id)).toEqual(['retry_stage', 'final', 'cancel']);
    h.engine.submitDecision(id, 'escalation', { action: 'final' });
    r = await h.engine.advance(id);
    expect(r.status).toBe('awaiting_final_approval');
    const wt = h.store.getRun(id)?.worktreePath as string;
    expect(gitRaw(wt, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).code).not.toBe(0);
    expect(git(wt, 'status', '--porcelain')).toBe('');
    expect(h.engine.finalGateInfo(id)).toMatchObject({ behind: 1, conflicts: ['src/cart.js'], synced: null });
    // 머지 단계에서 넘어왔으니 감정까지 통과한 구현 그대로다 (고쳐 오게 하면 통과했다고 알림)
    expect(h.store.getRun(id)?.stageInput.finalUnpassed).toBeUndefined();
  }, 60_000);
});
