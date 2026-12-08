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
  mergeBody,
  recentHumanSubjects,
  syncTitle,
  type AgentRunRequest,
  type VerifyOutput,
} from '@hq/core';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, PASS } from './harness.js';

const KO = { recordPrefix: 'chore(hq):', language: 'ko' } as const;
const EN = { recordPrefix: 'chore(hq): ', language: 'en' } as const;

describe('커밋 메시지 조립', () => {
  it('기본 브랜치 합치기 제목: 앞머리 + 합친 브랜치', () => {
    expect(syncTitle(KO, 'main')).toBe('chore(hq): main 합치기');
    expect(syncTitle(EN, 'main')).toBe('chore(hq): merge main');
    // 다른 관례의 앞머리, 앞머리 없음, 여러 줄로 온 앞머리
    expect(syncTitle({ recordPrefix: '의뢰 작업:', language: 'ko' }, 'develop')).toBe('의뢰 작업: develop 합치기');
    expect(syncTitle({ ...KO, recordPrefix: '  ' }, 'main')).toBe('main 합치기');
    expect(syncTitle({ ...KO, recordPrefix: 'chore(hq):\n무시' }, 'main')).toBe('chore(hq): main 합치기');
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

  it('머지 본문: 목표의 첫 줄, 바뀐 것(구현 커밋 제목), 승인한 완료 기준. 판정은 없음', () => {
    // 실제 의뢰처럼 요약 한 줄 + 목록: 목록은 의뢰서에 있으므로 첫 줄만
    const goal = '\n  운영자 현황판에서   수업마다 출석률을 보여 줘.\n- 이미 시작한 수업에는 출석 7/9 (78%)\n- 시작 전이면 보여 주지 않는다';
    // 같은 제목이 두 번(재시도)이면 한 번만
    const changes = ['feat(admin): 수업 카드에 출석률 표시', 'fix(admin): 출석률 반올림', 'feat(admin): 수업 카드에 출석률 표시'];
    // 기준 설명은 줄을 이어 한 줄로
    const criteria = [
      { id: 'AC-1', desc: '시작한 수업 카드에 출석 수와 비율을\n표시한다' },
      { id: 'AC-2', desc: '시작 전 수업에는 보이지 않는다' },
    ];
    expect(mergeBody({ goal, changes, criteria, language: 'ko' })).toBe(
      '목표: 운영자 현황판에서 수업마다 출석률을 보여 줘.\n\n- feat(admin): 수업 카드에 출석률 표시\n- fix(admin): 출석률 반올림\n\n완료 기준:\n- AC-1: 시작한 수업 카드에 출석 수와 비율을 표시한다\n- AC-2: 시작 전 수업에는 보이지 않는다',
    );
    expect(mergeBody({ goal: 'Add search', changes: ['feat: add search'], criteria: [{ id: 'AC-1', desc: 'Search box filters the list' }], language: 'en' })).toBe(
      'Goal: Add search\n\n- feat: add search\n\nAcceptance criteria:\n- AC-1: Search box filters the list',
    );
    expect(mergeBody({ goal: 'x', changes: [], criteria: [], language: 'ko' })).toBe('목표: x');
    // 기준이 많으면 20개까지 적고 나머지는 개수만
    const many = Array.from({ length: 23 }, (_, i) => ({ id: `AC-${i + 1}`, desc: `기준 ${i + 1}` }));
    expect(mergeBody({ goal: 'x', changes: [], criteria: many, language: 'ko' }).split('\n').slice(-2)).toEqual(['- AC-20: 기준 20', '- 외 3개']);
  });

  it('메시지: 제목, 본문, 끝 표기를 빈 줄로 나눈다', () => {
    expect(formatCommitMessage({ title: 't', body: ' b \n', trailers: ['A: 1', 'B: 2'] })).toBe('t\n\nb\n\nA: 1\nB: 2\n');
    expect(formatCommitMessage({ title: 't', trailers: ['A: 1'] })).toBe('t\n\nA: 1\n');
    expect(defaultCommitStyle('')).toMatchObject({ title: '작업 결과', recordPrefix: 'chore(hq): ', language: 'ko', guide: DEFAULT_COMMIT_GUIDE });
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
    const cur = h.store.getRun(run.id);
    const wt = cur?.worktreePath as string;
    const codex = 'Co-authored-by: Codex <noreply@openai.com>';
    expect(git(wt, 'log', '-1', '--format=%B', 'HEAD')).toBe(`상품 개수\n\n${path.join('<작업 사본>', 'src', 'cart.js')}를 바꿨습니다\n\nHeadquarters-Run: ${run.id}\n${codex}`);
    // 의뢰서와 감정 보고서는 커밋하지 않으므로 브랜치에는 구현 커밋 하나뿐
    expect(git(wt, 'rev-list', '--count', `${cur?.baseCommit}..HEAD`)).toBe('1');
  });

  it('영어 관례면 머지 본문도 영어로. 판정은 적지 않고 바뀐 것과 완료 기준을 적는다. 저장소에는 코드 커밋만 남는다', async () => {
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
    // 불합격 뒤 재시도로 쌓인 구현 커밋은 합격할 때 하나로 정리한다. 의뢰서·감정 보고서 커밋은 없다
    expect(subjects).toEqual(['feat(cart): add item count', IMPLEMENTED.commitTitle]);
    expect(git(h.t.repo, 'ls-tree', '--name-only', 'main')).not.toContain('.headquarters');
    const body = git(h.t.repo, 'log', '-1', '--format=%b', 'main').split('\n\n');
    expect(body[0]).toBe('Goal: Add itemCount to the cart');
    expect(body[1]).toBe(`- ${IMPLEMENTED.commitTitle}`);
    expect(body[2]).toBe(`Acceptance criteria:\n- AC-1: ${DESIGN.criteria[0]?.desc}\n- AC-2: ${DESIGN.criteria[1]?.desc}`);
  });
});
