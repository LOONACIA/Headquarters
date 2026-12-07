// 앱 커밋이 저장소의 커밋 훅을 거친다 (2026-12-07 길드장 결정): 훅이 막으면 검사 실패처럼 구현 담당에게 돌린다
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { commitAllVerified, commitHooks, git, headCommit, statusLines, type AgentRunRequest } from '@hq/core';
import { makeTempRepo, type FakeHandler } from '@hq/core/testing';
import { harness, IMPLEMENTED, implementItemCount, summarize, type Harness } from './harness.js';

/** 스테이징한 변경에 FIXME가 있으면 막는 pre-commit 훅 */
const NO_FIXME = '#!/bin/sh\nif git diff --cached | grep -q FIXME; then\n  echo "FIXME가 남은 코드는 커밋할 수 없습니다" >&2\n  exit 1\nfi\nexit 0\n';
/** 제목이 feat(cart): 로 시작하지 않으면 막는 commit-msg 훅 */
const FEAT_ONLY = '#!/bin/sh\nhead -n 1 "$1" | grep -q "^feat(cart): " || { echo "제목은 feat(cart): 로 시작해야 합니다" >&2; exit 1; }\n';

function hook(repo: string, name: string, script: string, dir = path.join(repo, '.git', 'hooks')): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), script, { mode: 0o755 });
}

describe('commitAllVerified', () => {
  it('훅이 없으면 그대로 커밋한다', async () => {
    const t = makeTempRepo({ 'a.txt': 'a\n' });
    try {
      expect(commitHooks(t.repo)).toEqual([]);
      writeFileSync(path.join(t.repo, 'a.txt'), 'b\n');
      const r = await commitAllVerified(t.repo, 'feat(cart): 바꿈', { timeoutMs: 30_000 });
      expect(r).toEqual({ commit: headCommit(t.repo) });
      expect(await commitAllVerified(t.repo, 'x', { timeoutMs: 30_000 })).toEqual({ commit: null });
    } finally {
      t.cleanup();
    }
  });

  it('pre-commit 훅이 막으면 커밋하지 않고 훅 출력을 돌려준다. 변경은 작업 폴더에 남는다', async () => {
    const t = makeTempRepo({ 'a.txt': 'a\n' });
    try {
      hook(t.repo, 'pre-commit', NO_FIXME);
      const before = headCommit(t.repo);
      writeFileSync(path.join(t.repo, 'a.txt'), 'a\n// FIXME\n');
      const r = await commitAllVerified(t.repo, 'feat(cart): 바꿈', { timeoutMs: 30_000 });
      expect(r).toMatchObject({ hookFailed: { hooks: ['pre-commit'], exitCode: 1, timedOut: false } });
      expect('hookFailed' in r && r.hookFailed.output).toContain('FIXME가 남은 코드는 커밋할 수 없습니다');
      expect(headCommit(t.repo)).toBe(before);
      expect(statusLines(t.repo)).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });

  it('commit-msg 훅도 거치고, core.hooksPath(작업 사본 기준 상대 경로)를 따른다', async () => {
    const t = makeTempRepo({ 'a.txt': 'a\n' });
    try {
      git(t.repo, 'config', 'core.hooksPath', '.husky/_');
      hook(t.repo, 'commit-msg', FEAT_ONLY, path.join(t.repo, '.husky', '_'));
      expect(commitHooks(t.repo)).toEqual(['commit-msg']);
      writeFileSync(path.join(t.repo, 'a.txt'), 'b\n');
      const bad = await commitAllVerified(t.repo, '바꿈', { exclude: ['.husky'], timeoutMs: 30_000 });
      expect(bad).toMatchObject({ hookFailed: { hooks: ['commit-msg'] } });
      expect('hookFailed' in bad && bad.hookFailed.output).toContain('feat(cart): 로 시작해야 합니다');
      const good = await commitAllVerified(t.repo, 'feat(cart): 바꿈', { exclude: ['.husky'], timeoutMs: 30_000 });
      expect(good).toEqual({ commit: headCommit(t.repo) });
    } finally {
      t.cleanup();
    }
  });

  it('훅이 시간 안에 끝나지 않으면 시간 초과로 돌려준다', async () => {
    const t = makeTempRepo({ 'a.txt': 'a\n' });
    try {
      hook(t.repo, 'pre-commit', '#!/bin/sh\nsleep 20\n');
      const before = headCommit(t.repo);
      writeFileSync(path.join(t.repo, 'a.txt'), 'b\n');
      const r = await commitAllVerified(t.repo, 'feat(cart): 바꿈', { timeoutMs: 1_000 });
      expect(r).toMatchObject({ hookFailed: { timedOut: true } });
      expect(headCommit(t.repo)).toBe(before);
    } finally {
      t.cleanup();
    }
  }, 30_000);
});

/** 구현 응답: 첫 호출은 act1, 이후는 act2 */
function implementSeq(...acts: ((req: AgentRunRequest) => void)[]): FakeHandler {
  return (_req, call) => ({ structured: IMPLEMENTED, act: acts[Math.min(call, acts.length) - 1] ?? implementItemCount });
}

const withFixme = (req: AgentRunRequest) => {
  implementItemCount(req);
  const f = path.join(req.cwd, 'src', 'cart.js');
  writeFileSync(f, `${readFileSync(f, 'utf8')}// FIXME 음수 처리\n`);
};
const withoutFixme = (req: AgentRunRequest) => {
  const f = path.join(req.cwd, 'src', 'cart.js');
  writeFileSync(f, readFileSync(f, 'utf8').replace('// FIXME 음수 처리\n', ''));
};

async function toImplement(h: Harness): Promise<string> {
  const run = h.engine.createRun('sample', '수량 세기');
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  return run.id;
}

function retrySection(prompt: string | undefined): string {
  const p = prompt ?? '';
  const start = p.indexOf('## 고쳐야 할 문제');
  return start < 0 ? '' : p.slice(start, p.indexOf('## 명세', start));
}

describe('엔진: 구현 커밋과 커밋 훅', { timeout: 60_000 }, () => {
  it('훅이 막으면 커밋하지 않고 검사 실패로 같은 세션에 돌려준다. 고치면 한 번만 커밋한다', async () => {
    const h = harness({ implement: implementSeq(withFixme, withoutFixme) });
    hook(h.t.repo, 'pre-commit', NO_FIXME);
    const id = await toImplement(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });

    const [first, retry] = h.codex.requests;
    expect(first?.prompt).toContain('앱이 커밋할 때 이 저장소의 커밋 훅(pre-commit)이 돌아갑니다');
    expect(retry?.resumeSessionId).toBe('codex-session-1');
    const section = retrySection(retry?.prompt);
    expect(section).toContain('### 커밋 훅 (`git commit (pre-commit)`, 종료 코드 1)');
    expect(section).toContain('저장소의 커밋 훅이 막은 것입니다');
    expect(section).toContain('FIXME가 남은 코드는 커밋할 수 없습니다');
    expect(summarize(h.events)).toEqual(expect.arrayContaining(['check:커밋 훅:false', 'end:checks:fail', 'check:test:true', 'end:checks:pass']));
    expect(h.agy.requests).toHaveLength(1);

    const run = h.store.getRun(id);
    expect(run).toMatchObject({ implAttempt: 2, implRetries: 1 });
    const wt = run?.worktreePath as string;
    const subjects = git(wt, 'log', '--format=%s').split('\n');
    expect(subjects.filter((s) => s === 'feat(cart): itemCount 추가')).toHaveLength(1);
    expect(git(wt, 'show', 'HEAD~1:src/cart.js')).not.toContain('FIXME');
    // 훅 출력 전문은 검사 로그로
    const log = path.join(h.t.hqHome, 'runs', id, 'checks', 'a1-commit-hook.log');
    expect(existsSync(log) && readFileSync(log, 'utf8')).toContain('FIXME가 남은 코드는');
  });

  it('재시도를 다 써도 훅이 막으면 길드장을 부르고, 최종 결재로 보내면 훅 없이 커밋해 머지에 빠지지 않는다', async () => {
    const h = harness({ implement: implementSeq(withFixme) }, { maxImplRetries: 0 });
    hook(h.t.repo, 'pre-commit', NO_FIXME);
    const id = await toImplement(h);
    expect(await h.engine.advance(id)).toMatchObject({ status: 'escalated' });
    const gate = h.engine.escalationForGate(id);
    expect(gate.kind).toBe('checks');
    expect(gate.checks.map((c) => c.name)).toEqual(['커밋 훅']);
    expect(gate.options).toContain('restart_step');

    h.engine.submitDecision(id, 'escalation', { action: 'final' });
    expect(await h.engine.advance(id)).toMatchObject({ status: 'awaiting_final_approval' });
    const wt = h.store.getRun(id)?.worktreePath as string;
    expect(git(wt, 'log', '-1', '--format=%s')).toBe('feat(cart): itemCount 추가');
    expect(git(wt, 'show', 'HEAD:src/cart.js')).toContain('FIXME');
    expect(statusLines(wt)).toEqual([]);

    h.engine.submitDecision(id, 'final', { action: 'merge' });
    expect(await h.engine.advance(id)).toMatchObject({ status: 'done' });
    expect(readFileSync(path.join(h.t.repo, 'src', 'cart.js'), 'utf8')).toContain('itemCount');
  });
});
