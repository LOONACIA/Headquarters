// 앱이 대상 저장소에 남기는 커밋 메시지 (결정 47)
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  coAuthorTrailers,
  commitBody,
  commitTitle,
  DEFAULT_COMMIT_GUIDE,
  defaultCommitStyle,
  formatCommitMessage,
  git,
  guideFromHistory,
  mergeBody,
  recentHumanSubjects,
  recordTitle,
  verdictSummary,
  verifyBody,
  type AgentRunRequest,
  type VerifyOutput,
} from '@hq/core';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, PASS } from './harness.js';

const KO = { recordPrefix: 'chore(hq):', language: 'ko' } as const;
const EN = { recordPrefix: 'chore(hq): ', language: 'en' } as const;

describe('커밋 메시지 조립', () => {
  it('기록 커밋 제목: 앞머리 + 단계와 결과, 회차 없음', () => {
    expect(recordTitle(KO, { kind: 'spec', revised: false, criteria: 12 })).toBe('chore(hq): 의뢰서 승인, 기준 12개');
    expect(recordTitle(KO, { kind: 'spec', revised: true, criteria: 3 })).toBe('chore(hq): 의뢰서 다시 승인, 기준 3개');
    expect(recordTitle(KO, { kind: 'verify', pass: 12, fail: 0, blocked: 0 })).toBe('chore(hq): 감정 결과, 12개 모두 합격');
    expect(recordTitle(KO, { kind: 'verify', pass: 10, fail: 1, blocked: 1 })).toBe('chore(hq): 감정 결과, 10개 합격·1개 불합격·1개 판단 못 함');
    expect(recordTitle(KO, { kind: 'sync', branch: 'main' })).toBe('chore(hq): main 합치기');
    expect(recordTitle(EN, { kind: 'spec', revised: true, criteria: 2 })).toBe('chore(hq): approve revised spec (2 criteria)');
    expect(recordTitle(EN, { kind: 'verify', pass: 0, fail: 2, blocked: 0 })).toBe('chore(hq): verification (2 failed)');
    expect(recordTitle(EN, { kind: 'sync', branch: 'develop' })).toBe('chore(hq): merge develop');
    // 다른 관례의 앞머리, 앞머리 없음, 여러 줄로 온 앞머리
    expect(recordTitle({ recordPrefix: '의뢰 기록:', language: 'ko' }, { kind: 'spec', revised: false, criteria: 1 })).toBe('의뢰 기록: 의뢰서 승인, 기준 1개');
    expect(recordTitle({ recordPrefix: '  ', language: 'ko' }, { kind: 'sync', branch: 'main' })).toBe('main 합치기');
    expect(recordTitle({ recordPrefix: 'chore(hq):\n무시', language: 'ko' }, { kind: 'sync', branch: 'main' })).toBe('chore(hq): main 합치기');
  });

  it('판정 요약', () => {
    expect(verdictSummary({ pass: 11, fail: 0, blocked: 1 }, 'ko')).toBe('11개 합격·1개 판단 못 함');
    expect(verdictSummary({ pass: 0, fail: 0, blocked: 2 }, 'ko')).toBe('2개 판단 못 함');
    expect(verdictSummary({ pass: 3, fail: 0, blocked: 0 }, 'en')).toBe('all 3 passed');
    expect(verdictSummary({ pass: 1, fail: 1, blocked: 1 }, 'en')).toBe('1 passed, 1 failed, 1 undecided');
  });

  it('에이전트가 쓴 제목은 한 줄로, 본문의 끝 표기 줄은 지운다', () => {
    expect(commitTitle('\n  feat(cart):   itemCount   추가\n두 번째 줄')).toBe('feat(cart): itemCount 추가');
    expect(commitTitle('가'.repeat(150))).toHaveLength(100);
    expect(commitTitle('   ')).toBe('');
    expect(commitBody('첫 줄  \r\n\r\n\r\n둘째 줄\nCo-authored-by: Codex <noreply@openai.com>\nsigned-off-by: x <x@x>\nHeadquarters-Run: 가짜\n\n')).toBe('첫 줄\n\n둘째 줄');
    expect(commitBody(Array.from({ length: 30 }, (_, i) => `줄 ${i}`).join('\n')).split('\n')).toHaveLength(20);
  });

  it('공동 작성자: 공식 표기가 있는 에이전트만, 한 번씩', () => {
    expect(coAuthorTrailers(['claude-code', 'codex', 'antigravity', 'codex'])).toEqual(['Co-Authored-By: Claude <noreply@anthropic.com>', 'Co-authored-by: Codex <noreply@openai.com>']);
    expect(coAuthorTrailers(['antigravity'])).toEqual([]);
  });

  it('머지 본문: 목표의 첫 줄, 판정 요약, 기록 위치', () => {
    // 실제 의뢰처럼 요약 한 줄 + 목록: 목록은 의뢰서에 있으므로 첫 줄만
    const goal = '\n  운영자 현황판에서   수업마다 출석률을 보여 줘.\n- 이미 시작한 수업에는 출석 7/9 (78%)\n- 시작 전이면 보여 주지 않는다';
    expect(mergeBody({ goal, counts: { pass: 12, fail: 0, blocked: 0 }, runDir: '.headquarters/runs/x', language: 'ko' })).toBe(
      '목표: 운영자 현황판에서 수업마다 출석률을 보여 줘.\n완료 기준 12개 모두 합격\n기록: .headquarters/runs/x/',
    );
    expect(mergeBody({ goal, counts: { pass: 11, fail: 0, blocked: 1 }, runDir: 'r', language: 'ko' })).toContain('완료 기준 12개 중 11개 합격·1개 판단 못 함');
    expect(mergeBody({ goal: 'Add search', counts: { pass: 2, fail: 0, blocked: 0 }, runDir: 'r', language: 'en' })).toBe('Goal: Add search\nAll 2 acceptance criteria passed\nRecord: r/');
    expect(mergeBody({ goal: 'x', counts: null, runDir: 'r', language: 'ko' })).toBe('목표: x\n기록: r/');
  });

  it('감정 본문: 합격하지 못한 기준만 한 줄씩', () => {
    const results = [
      { id: 'AC-1', verdict: 'pass' as const, reason: '좋음' },
      { id: 'AC-7', verdict: 'blocked' as const, reason: "좁은 화면에서\n'요일' 위치를 확인하지 못함" },
      { id: 'AC-8', verdict: 'fail' as const, reason: '가'.repeat(300) },
    ];
    const body = verifyBody(results, 'ko').split('\n');
    expect(body[0]).toBe("AC-7 판단 못 함: 좁은 화면에서 '요일' 위치를 확인하지 못함");
    expect(body[1]?.startsWith('AC-8 불합격: 가')).toBe(true);
    expect(body[1]?.length).toBeLessThan(180);
    expect(verifyBody(results.slice(0, 1), 'ko')).toBe('');
    expect(verifyBody(results.slice(1, 2), 'en')).toMatch(/^AC-7 undecided: /);
  });

  it('메시지: 제목, 본문, 끝 표기를 빈 줄로 나눈다', () => {
    expect(formatCommitMessage({ title: 't', body: ' b \n', trailers: ['A: 1', 'B: 2'] })).toBe('t\n\nb\n\nA: 1\nB: 2\n');
    expect(formatCommitMessage({ title: 't', trailers: ['A: 1'] })).toBe('t\n\nA: 1\n');
    expect(defaultCommitStyle('')).toMatchObject({ title: '의뢰 결과', recordPrefix: 'chore(hq): ', language: 'ko', guide: DEFAULT_COMMIT_GUIDE });
  });

  it('저장소 기록만으로 만든 안내 (단독 실행용)', () => {
    expect(guideFromHistory([])).toBe(DEFAULT_COMMIT_GUIDE);
    expect(guideFromHistory(['docs: 로드맵', 'feat(x): 기능'])).toMatch(/최근 커밋 제목입니다[\s\S]*- docs: 로드맵\n- feat\(x\): 기능$/);
  });
});

describe('저장소의 커밋 관례 읽기', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('사람이 남긴 커밋만: 머지 커밋, 앱 커밋(끝 표기), 예전 hq: 커밋은 뺀다', () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'hq-commit-한글 '));
    dirs.push(repo);
    const commit = (m: string) => git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', m);
    git(repo, 'init', '-q', '-b', 'main');
    commit('초기 뼈대');
    commit('docs: 로드맵 2단계');
    commit('hq: implement attempt 1 (run 20261206-aaaa)');
    commit('chore(hq): 감정 결과, 2개 모두 합격\n\nHeadquarters-Run: 20261206-bbbb');
    git(repo, 'switch', '-q', '-c', 'side');
    commit('feat(x): 옆 브랜치 기능');
    git(repo, 'switch', '-q', 'main');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', '-m', 'Merge branch side', 'side');
    expect(recentHumanSubjects(repo, 'main')).toEqual(['feat(x): 옆 브랜치 기능', 'docs: 로드맵 2단계', '초기 뼈대']);
    expect(recentHumanSubjects(repo, 'main', 1)).toEqual(['feat(x): 옆 브랜치 기능']);
    expect(recentHumanSubjects(repo, 'refs/heads/없음')).toEqual([]);
  });
});

describe('엔진의 커밋 메시지', { timeout: 60_000 }, () => {
  it('설계 담당에게 최근 커밋 제목과 형식 규칙을, 구현 담당에게 형식 안내를 준다. 앱 커밋은 관례에서 뺀다', async () => {
    const h = harness();
    git(h.t.repo, 'commit', '-q', '--allow-empty', '-m', 'docs: 로드맵 정리');
    const first = h.engine.createRun('sample', '장바구니에 itemCount를 추가해 줘');
    await h.engine.advance(first.id);
    const design = h.claude.requests[0]?.prompt ?? '';
    expect(design).toContain('## 이 저장소의 최근 커밋 제목 (main, 사람이 남긴 것)\n\n- docs: 로드맵 정리\n- initial\n');
    expect(design).toContain('- commit: 이 의뢰가 저장소에 남길 커밋의 형식. 위 최근 커밋 제목의 관례');
    h.engine.submitDecision(first.id, 'design', { action: 'approve' });
    await h.engine.advance(first.id);
    const impl = h.codex.requests[0]?.prompt ?? '';
    expect(impl).toContain(`## 커밋 형식\n\n커밋은 앱이 합니다.`);
    expect(impl).toContain(DESIGN.commit?.guide);
    expect(impl).toContain('- commitTitle: ');
    h.engine.submitDecision(first.id, 'final', { action: 'merge' });
    expect((await h.engine.advance(first.id)).status).toBe('done');

    // 다음 의뢰: 앞 의뢰가 남긴 앱 커밋(머지 포함)은 관례가 아니다
    const second = h.engine.createRun('sample', '두 번째 의뢰');
    await h.engine.advance(second.id);
    expect(h.claude.requests[1]?.prompt).toContain('사람이 남긴 것)\n\n- docs: 로드맵 정리\n- initial\n\n');
  });

  it('공동 작성자를 끄면 의뢰 번호만 남는다', async () => {
    const h = harness({}, { commitCoAuthors: false });
    const run = h.engine.createRun('sample', '장바구니에 itemCount를 추가해 줘');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    expect((await h.engine.advance(run.id)).status).toBe('done');
    const trailers = git(h.t.repo, 'log', '--format=%(trailers)%x00', 'main^1..main')
      .split('\0')
      .map((t) => t.trim())
      .filter(Boolean);
    expect(trailers).toEqual(Array(4).fill(`Headquarters-Run: ${run.id}`));
  });

  it('형식이 없는 설계(예전 의뢰)는 기본 형식으로, 비어 있는 구현 제목은 의뢰 제목으로. 에이전트가 넣은 끝 표기는 지우고 경로는 가린다', async () => {
    const h = harness({
      design: () => ({ structured: { ...DESIGN, commit: null } }),
      implement: (req: AgentRunRequest) => ({
        structured: { ...IMPLEMENTED, commitTitle: ' ', commitBody: `${path.join(req.cwd, 'src', 'cart.js')}를 바꿨습니다\n\nCo-authored-by: Codex <noreply@openai.com>` },
        act: implementItemCount,
      }),
    });
    const run = h.engine.createRun('sample', '장바구니에 itemCount를 추가해 줘');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    expect((await h.engine.advance(run.id)).status).toBe('awaiting_final_approval');
    const wt = h.store.getRun(run.id)?.worktreePath as string;
    const codex = 'Co-authored-by: Codex <noreply@openai.com>';
    expect(git(wt, 'log', '-1', '--format=%B', 'HEAD~1')).toBe(`상품 개수\n\n${path.join('<작업 사본>', 'src', 'cart.js')}를 바꿨습니다\n\nHeadquarters-Run: ${run.id}\n${codex}`);
    expect(git(wt, 'log', '-1', '--format=%s', 'HEAD~2')).toBe('chore(hq): 의뢰서 승인, 기준 2개');
  });

  it('영어 관례면 기록 커밋도 영어로, 감정 커밋 본문에는 합격하지 못한 기준만', async () => {
    const FAIL: VerifyOutput = {
      results: [
        { id: 'AC-1', verdict: 'fail', defect: 'implementation', reason: 'itemCount가 0을 돌려줌', evidence: [] },
        { id: 'AC-2', verdict: 'pass', defect: 'none', reason: '바뀌지 않음', evidence: [] },
      ],
      notes: '',
    };
    let verifies = 0;
    const h = harness({
      design: () => ({ structured: { ...DESIGN, commit: { title: 'feat(cart): add item count', recordPrefix: 'chore(hq):', language: 'en', guide: 'Conventional commits in English.' } } }),
      verify: () => ({ structured: ++verifies === 1 ? FAIL : PASS }),
    });
    const run = h.engine.createRun('sample', 'Add itemCount to the cart');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    expect((await h.engine.advance(run.id)).status).toBe('awaiting_final_approval');
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    expect((await h.engine.advance(run.id)).status).toBe('done');
    const subjects = git(h.t.repo, 'log', '--topo-order', '--format=%s', 'main^1..main').split('\n');
    // 재시도에서 바뀐 파일이 없으면 구현 커밋은 생기지 않는다
    expect(subjects).toEqual(['feat(cart): add item count', 'chore(hq): verification (all 2 passed)', 'chore(hq): verification (1 passed, 1 failed)', IMPLEMENTED.commitTitle, 'chore(hq): approve spec (2 criteria)']);
    expect(git(h.t.repo, 'log', '-1', '--format=%b', 'main^2~1')).toBe(`AC-1 failed: itemCount가 0을 돌려줌\n\nHeadquarters-Run: ${run.id}`);
    expect(git(h.t.repo, 'log', '-1', '--format=%b', 'main')).toMatch(/^Goal: Add itemCount to the cart\nAll 2 acceptance criteria passed\nRecord: \.headquarters\/runs\/\d{8}-item-count\/\n\n/);
  });
});
