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
  recordTitle,
  requestName,
  type AgentRunRequest,
  type ProjectConfig,
  type VerifyOutput,
} from '@hq/core';
import { DESIGN, harness, IMPLEMENTED, implementItemCount, PASS } from './harness.js';

const KO = { title: 'feat(admin): 현황판 수업별 출석률 표시', recordPrefix: 'chore(hq):', language: 'ko' } as const;
const EN = { title: 'feat(cart): add item count', recordPrefix: 'chore(hq): ', language: 'en' } as const;

describe('커밋 메시지 조립', () => {
  it('기록 커밋 제목: 앞머리 + 의뢰 이름 + 담긴 것. 승인·판정·회차는 없음', () => {
    expect(recordTitle(KO, { kind: 'spec', revised: false })).toBe('chore(hq): 현황판 수업별 출석률 표시 의뢰서와 완료 기준');
    expect(recordTitle(KO, { kind: 'spec', revised: true })).toBe('chore(hq): 현황판 수업별 출석률 표시 의뢰서와 완료 기준 수정');
    expect(recordTitle(KO, { kind: 'verify' })).toBe('chore(hq): 현황판 수업별 출석률 표시 감정 보고서');
    expect(recordTitle(KO, { kind: 'sync', branch: 'main' })).toBe('chore(hq): main 합치기');
    expect(recordTitle(EN, { kind: 'spec', revised: false })).toBe('chore(hq): spec and acceptance criteria (add item count)');
    expect(recordTitle(EN, { kind: 'spec', revised: true })).toBe('chore(hq): revised spec and acceptance criteria (add item count)');
    expect(recordTitle(EN, { kind: 'verify' })).toBe('chore(hq): verification report (add item count)');
    expect(recordTitle(EN, { kind: 'sync', branch: 'develop' })).toBe('chore(hq): merge develop');
    // 다른 관례의 앞머리와 제목, 앞머리 없음, 여러 줄로 온 앞머리
    expect(recordTitle({ title: '공개 페이지: 모바일 대응', recordPrefix: '의뢰 기록:', language: 'ko' }, { kind: 'verify' })).toBe('의뢰 기록: 공개 페이지: 모바일 대응 감정 보고서');
    expect(recordTitle({ ...KO, recordPrefix: '  ' }, { kind: 'sync', branch: 'main' })).toBe('main 합치기');
    expect(recordTitle({ ...KO, recordPrefix: 'chore(hq):\n무시' }, { kind: 'sync', branch: 'main' })).toBe('chore(hq): main 합치기');
  });

  it('의뢰 이름: 머지 제목에서 type(scope):를 떼고, 길면 자른다', () => {
    expect(requestName('feat(admin): 현황판 수업별 출석률 표시')).toBe('현황판 수업별 출석률 표시');
    expect(requestName('fix!: 깨진 링크')).toBe('깨진 링크');
    expect(requestName('docs: ')).toBe('docs:');
    expect(requestName('가'.repeat(80))).toHaveLength(60);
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

  it('머지 본문: 목표의 첫 줄, 바뀐 것(구현 커밋 제목), 기록 위치. 판정은 없음', () => {
    // 실제 의뢰처럼 요약 한 줄 + 목록: 목록은 의뢰서에 있으므로 첫 줄만
    const goal = '\n  운영자 현황판에서   수업마다 출석률을 보여 줘.\n- 이미 시작한 수업에는 출석 7/9 (78%)\n- 시작 전이면 보여 주지 않는다';
    // 같은 제목이 두 번(재시도)이면 한 번만
    const changes = ['feat(admin): 수업 카드에 출석률 표시', 'fix(admin): 출석률 반올림', 'feat(admin): 수업 카드에 출석률 표시'];
    expect(mergeBody({ goal, changes, runDir: '.headquarters/runs/x', language: 'ko' })).toBe(
      '목표: 운영자 현황판에서 수업마다 출석률을 보여 줘.\n\n- feat(admin): 수업 카드에 출석률 표시\n- fix(admin): 출석률 반올림\n\n기록: .headquarters/runs/x/',
    );
    expect(mergeBody({ goal: 'Add search', changes: ['feat: add search'], runDir: 'r', language: 'en' })).toBe('Goal: Add search\n\n- feat: add search\n\nRecord: r/');
    expect(mergeBody({ goal: 'x', changes: [], runDir: 'r', language: 'ko' })).toBe('목표: x\n\n기록: r/');
  });

  it('메시지: 제목, 본문, 끝 표기를 빈 줄로 나눈다', () => {
    expect(formatCommitMessage({ title: 't', body: ' b \n', trailers: ['A: 1', 'B: 2'] })).toBe('t\n\nb\n\nA: 1\nB: 2\n');
    expect(formatCommitMessage({ title: 't', trailers: ['A: 1'] })).toBe('t\n\nA: 1\n');
    expect(defaultCommitStyle('')).toMatchObject({ title: '의뢰 결과', recordPrefix: 'chore(hq): ', language: 'ko', guide: DEFAULT_COMMIT_GUIDE });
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

  it('예전 설정에 공동 작성자를 끈 값이 남아 있어도 붙인다 (2026-12-07 설정에서 뺌)', async () => {
    const h = harness({}, { commitCoAuthors: false } as unknown as Partial<ProjectConfig>);
    expect('commitCoAuthors' in h.store.getProject('sample')!.config).toBe(false);
    const run = h.engine.createRun('sample', '장바구니에 itemCount를 추가해 줘');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    expect((await h.engine.advance(run.id)).status).toBe('done');
    const trailers = git(h.t.repo, 'log', '--format=%(trailers)', 'main^1..main');
    expect(trailers).toContain('Co-authored-by: Codex <noreply@openai.com>');
    expect(trailers).toContain('Co-Authored-By: Claude <noreply@anthropic.com>');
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
    expect(git(wt, 'log', '-1', '--format=%s', 'HEAD~2')).toBe('chore(hq): 상품 개수 의뢰서와 완료 기준');
  });

  it('영어 관례면 기록 커밋도 영어로. 감정 커밋에는 판정을 적지 않고, 머지 본문에는 바뀐 것을 적는다', async () => {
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
    // 합격하면 구현 커밋 하나와 기록 커밋 하나로 정리한다. 불합격 감정 보고서도 기록 커밋에 함께 담긴다
    const report = 'chore(hq): verification report (add item count)';
    expect(subjects).toEqual(['feat(cart): add item count', report, IMPLEMENTED.commitTitle, 'chore(hq): spec and acceptance criteria (add item count)']);
    // 감정 커밋에는 판정 없이 담긴 것만
    expect(git(h.t.repo, 'log', '-1', '--format=%B', 'main^2')).toBe(`${report}\n\nHeadquarters-Run: ${run.id}`);
    expect(git(h.t.repo, 'show', '--name-only', '--format=', 'main^2').split('\n').map((f) => path.basename(f)).sort()).toEqual(['report-1.json', 'report-2.json']);
    const body = git(h.t.repo, 'log', '-1', '--format=%b', 'main').split('\n\n');
    expect(body[0]).toBe('Goal: Add itemCount to the cart');
    expect(body[1]).toBe(`- ${IMPLEMENTED.commitTitle}`);
    expect(body[2]).toMatch(/^Record: \.headquarters\/runs\/\d{8}-item-count\/$/);
  });
});
