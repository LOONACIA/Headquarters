// 브랜치 이름 규칙: [접두사/][날짜-]이름. 접두사는 AI 추천·사용자 이름·직접 입력·없음.
// 순수 함수, 실제 git 저장소에 비춘 검사(규칙, 기본 브랜치, 로컬·원격, 폴더 겹침), 엔진에서 의뢰에 저장한 규칙대로 만드는지 본다.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  branchProblem,
  branchSyntaxProblem,
  cleanAiPrefix,
  composeBranch,
  describeNaming,
  detectUserName,
  git,
  parseProjectConfig,
  prefixFromName,
  prefixProblem,
  repoBranchPrefixes,
  slugFromBranch,
  uniqueBranch,
  type BranchNaming,
} from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { DESIGN, harness } from './harness.js';

const N = (prefix: BranchNaming['prefix'], value = '', date = false): BranchNaming => ({ prefix, value, date });

describe('브랜치 이름 만들기', () => {
  it('접두사 방식과 날짜', () => {
    const parts = { date: '20261206', slug: 'cart-total' };
    expect(composeBranch(N('ai'), { ...parts, aiPrefix: 'fix' })).toBe('fix/cart-total');
    // 설계 담당이 내지 않았거나 규칙에 맞지 않으면 feat
    expect(composeBranch(N('ai'), { ...parts, aiPrefix: null })).toBe('feat/cart-total');
    expect(composeBranch(N('ai'), { ...parts, aiPrefix: 'Bug Fix' })).toBe('feat/cart-total');
    expect(composeBranch(N('user', 'gildong', true), parts)).toBe('gildong/20261206-cart-total');
    expect(composeBranch(N('custom', 'team/gildong'), parts)).toBe('team/gildong/cart-total');
    expect(composeBranch(N('none'), parts)).toBe('cart-total');
    expect(composeBranch(N('none', '', true), parts)).toBe('20261206-cart-total');
    expect(describeNaming(N('user', 'gildong', true))).toBe('사용자 이름 gildong + 날짜 (예: gildong/20261206-cart-total)');
    expect(describeNaming(N('ai'))).toBe('AI 추천 (예: fix/cart-total)');
  });

  it('접두사 규칙', () => {
    expect(prefixProblem('')).toMatch(/적어/);
    expect(prefixProblem('Team')).toMatch(/소문자/);
    expect(prefixProblem('a/b/c/d')).toMatch(/소문자/);
    expect(prefixProblem('a'.repeat(31))).toMatch(/30자/);
    expect(prefixProblem('team/gildong')).toBeNull();
    expect(prefixProblem('release-1.2')).toBeNull();
    expect(cleanAiPrefix(' Fix/ ')).toBe('fix');
    expect(cleanAiPrefix(42)).toBeNull();
    // 저장할 때 검사한다
    expect(() => parseProjectConfig({ branch: { prefix: 'custom', value: '' } })).toThrow(/접두사를 적어/);
    expect(parseProjectConfig({ branch: { prefix: 'none' } }).branch).toEqual(N('none'));
    expect(parseProjectConfig({}).branch).toBeNull();
  });

  it('고친 이름에서 기록 폴더 이름, 사람 이름에서 접두사', () => {
    expect(slugFromBranch('fix/20261206-Coupon_Remove')).toBe('coupon-remove');
    expect(slugFromBranch('cart')).toBe('cart');
    expect(slugFromBranch('fix/쿠폰')).toBeNull();
    expect(prefixFromName('Hong Gildong')).toBe('hong-gildong');
    expect(prefixFromName('J. Doe')).toBe('j-doe');
    expect(prefixFromName('홍길동')).toBeNull();
    expect(prefixFromName('  ')).toBeNull();
  });

  it('화면에서 바로 알려 주는 규칙 검사', () => {
    expect(branchSyntaxProblem('fix/cart')).toBeNull();
    expect(branchSyntaxProblem('fix/cart total')).toMatch(/빈칸/);
    expect(branchSyntaxProblem('fix/a..b')).toMatch(/\.\./);
    expect(branchSyntaxProblem('fix/a.lock')).toMatch(/\.lock/);
    expect(branchSyntaxProblem('fix/쿠폰')).toMatch(/영어/);
    expect(branchSyntaxProblem('fix/')).toMatch(/처음이나 끝/);
    expect(branchSyntaxProblem('')).toMatch(/적어/);
  });
});

describe('저장소에 비춰 보기', () => {
  function repo() {
    const t = makeTempRepo({ 'README.md': '# 샘플\n' });
    for (const b of ['feat', 'team/x', 'feature/a', 'feature/b', 'bugfix/c', 'dependabot/npm/x', 'hq/20261201-old']) git(t.repo, 'branch', b);
    // 원격에만 있는 브랜치 (fetch로 받은 것처럼)
    git(t.repo, 'update-ref', 'refs/remotes/origin/fix/remote-only', 'HEAD');
    return t;
  }

  it('규칙, 기본 브랜치, 이미 있음(대소문자 무시), 원격, 폴더 겹침', () => {
    const t = repo();
    const p = (name: string) => branchProblem(t.repo, name, { defaultBranch: 'main' })?.kind ?? null;
    expect(p('fix/new')).toBeNull();
    expect(p('bad..name')).toBe('syntax');
    expect(p('-x')).toBe('syntax');
    expect(p('main')).toBe('default');
    expect(p('Feature/A')).toBe('exists');
    expect(p('fix/remote-only')).toBe('remote');
    // feat가 있으면 feat/… 를 만들 수 없고, team/x가 있으면 team을 만들 수 없다
    expect(p('feat/x')).toBe('conflict');
    expect(p('team')).toBe('conflict');
    expect(branchProblem(t.repo, 'feat/x')?.message).toMatch(/'feat' 브랜치가 있어/);
    t.cleanup();
  });

  it('겹치면 -2, 폴더 겹침은 숫자로 풀리지 않음', () => {
    const t = repo();
    expect(uniqueBranch(t.repo, 'feature/a')).toBe('feature/a-2');
    expect(uniqueBranch(t.repo, 'fix/remote-only')).toBe('fix/remote-only-2');
    expect(uniqueBranch(t.repo, 'main', { defaultBranch: 'main' })).toBe('main-2');
    expect(uniqueBranch(t.repo, 'feat/x')).toBeNull();
    t.cleanup();
  });

  it('사용자 이름 찾기: gh 로그인, 없으면 영어로 된 git user.name', () => {
    const t = repo();
    const dir = path.join(t.root, 'fake-gh');
    mkdirSync(dir, { recursive: true });
    const script = (name: string, body: string) => {
      const f = path.join(dir, name);
      writeFileSync(f, body);
      return { command: process.execPath, args: [f] };
    };
    const login = script('login.cjs', "process.stdout.write('Gil-Dong\\n')");
    const none = script('none.cjs', 'process.exit(1)');
    expect(detectUserName(t.repo, { gh: login })).toEqual({ value: 'gil-dong', source: 'github' });
    git(t.repo, 'config', 'user.name', 'Hong Gildong');
    expect(detectUserName(t.repo, { gh: none })).toEqual({ value: 'hong-gildong', source: 'git' });
    expect(detectUserName(t.repo, { gh: { command: 'hq-no-such-gh' } })).toEqual({ value: 'hong-gildong', source: 'git' });
    git(t.repo, 'config', 'user.name', '홍길동');
    expect(detectUserName(t.repo, { gh: none })).toBeNull();
    t.cleanup();
  });

  it('저장소가 쓰는 접두사: 많이 쓴 것부터, 도구가 만든 것과 앱이 만든 브랜치는 빼고', () => {
    const t = repo();
    expect(repoBranchPrefixes(t.repo, { exclude: ['hq/20261201-old'] })).toEqual([
      { prefix: 'feature', count: 2 },
      { prefix: 'bugfix', count: 1 },
      { prefix: 'fix', count: 1 },
      { prefix: 'team', count: 1 },
    ]);
    expect(repoBranchPrefixes(t.repo, { exclude: ['feature/a', 'hq/20261201-old'], limit: 1 })).toEqual([{ prefix: 'bugfix', count: 1 }]);
    t.cleanup();
  });
});

describe('엔진의 브랜치 이름', { timeout: 60_000 }, () => {
  it('의뢰를 붙일 때의 길드 설정을 저장하고, 결재 뒤에 바꿔도 그대로 쓴다', async () => {
    const h = harness();
    expect(h.engine.guildBranchNaming()).toEqual(N('ai'));
    h.engine.setGuildBranchNaming(N('custom', 'hq', true));
    expect(() => h.engine.setGuildBranchNaming(N('user', ''))).toThrow(/접두사를 적어/);
    const run = h.engine.createRun('sample', 'itemCount 추가');
    expect(run.config.branch).toEqual(N('custom', 'hq', true));
    await h.engine.advance(run.id);
    const gate = h.engine.designForGate(run.id);
    expect(gate?.branch).toMatchObject({ fixed: false, naming: N('custom', 'hq', true) });
    expect(gate?.branch.name).toMatch(/^hq\/\d{8}-item-count$/);
    h.engine.setGuildBranchNaming(N('none'));
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    expect(h.store.getRun(run.id)?.branch).toBe(gate?.branch.name);
    // 만든 뒤에는 바꿀 수 없다
    expect(h.engine.checkBranch(run.id, 'other')).toMatch(/이미 만든/);
    // 다음 의뢰는 바뀐 길드 설정
    expect(h.engine.createRun('sample', '다음 의뢰').config.branch).toEqual(N('none'));
  });

  it('거래처 설정이 길드 설정보다 먼저, 같은 이름이면 브랜치와 기록 폴더 모두 -2', async () => {
    const h = harness({}, { branch: N('user', 'gildong') });
    h.engine.setGuildBranchNaming(N('none'));
    const a = h.engine.createRun('sample', '첫 의뢰');
    const b = h.engine.createRun('sample', '둘째 의뢰');
    for (const r of [a, b]) {
      await h.engine.advance(r.id);
      h.engine.submitDecision(r.id, 'design', { action: 'approve' });
      await h.engine.advance(r.id);
    }
    const [ra, rb] = [h.store.getRun(a.id), h.store.getRun(b.id)];
    expect([ra?.branch, rb?.branch]).toEqual(['gildong/item-count', 'gildong/item-count-2']);
    expect(rb?.runDir).toBe(`${ra?.runDir}-2`);
  });

  it('AI 추천: 저장소의 접두사 관례를 설계 담당에게 알리고, 고른 접두사를 쓴다. 접두사 이름의 브랜치가 있으면 이름에 넣는다', async () => {
    const h = harness({ design: () => ({ structured: { ...DESIGN, branchPrefix: 'bugfix' } }) });
    for (const b of ['feature/a', 'feature/b', 'bugfix/c']) git(h.t.repo, 'branch', b);
    const run = h.engine.createRun('sample', 'itemCount 추가');
    await h.engine.advance(run.id);
    const prompt = h.claude.requests[0]?.prompt ?? '';
    expect(prompt).toContain('- branchPrefix: 브랜치 이름 앞에 붙일 작업 종류. 이 저장소의 브랜치는 이런 접두사를 씁니다: feature(2개), bugfix(1개).');
    expect(h.engine.designForGate(run.id)?.branch.name).toBe('bugfix/item-count');
    // bugfix라는 브랜치가 생기면 bugfix/… 를 만들 수 없다 → bugfix-item-count
    git(h.t.repo, 'branch', '-D', 'bugfix/c');
    git(h.t.repo, 'branch', 'bugfix');
    expect(h.engine.designForGate(run.id)?.branch.name).toBe('bugfix-item-count');
  });

  it('결재에서 고친 전체 이름: 쓸 수 없으면 결재를 받지 않고, 쓸 수 있으면 그 이름과 맞는 기록 폴더', async () => {
    const h = harness();
    git(h.t.repo, 'branch', 'team');
    const run = h.engine.createRun('sample', 'itemCount 추가');
    await h.engine.advance(run.id);
    expect(() => h.engine.submitDecision(run.id, 'design', { action: 'approve', branch: 'main' })).toThrow(/브랜치 이름: 기본 브랜치/);
    expect(() => h.engine.submitDecision(run.id, 'design', { action: 'approve', branch: 'team/gildong/coupon' })).toThrow(/'team' 브랜치가 있어/);
    expect(() => h.engine.submitDecision(run.id, 'design', { action: 'approve', branch: 'bad name' })).toThrow(/규칙/);
    expect(h.engine.checkBranch(run.id, 'crew/gildong/20261206-Coupon')).toBeNull();
    h.engine.submitDecision(run.id, 'design', { action: 'approve', branch: 'crew/gildong/20261206-Coupon' });
    await h.engine.advance(run.id);
    const done = h.store.getRun(run.id);
    expect(done?.branch).toBe('crew/gildong/20261206-Coupon');
    expect(done?.slug).toBe('coupon');
    expect(done?.runDir).toMatch(/^\.headquarters\/runs\/\d{8}-coupon$/);
  });

  it('이 기능 전에 만든 의뢰(규칙이 저장되지 않음)는 예전처럼 hq/<날짜>-<이름>', async () => {
    const h = harness();
    const run = h.store.insertRun({ id: '20261201-0aaa', projectId: 'sample', goal: 'itemCount 추가', config: parseProjectConfig({ checks: [{ name: 'test', command: 'node --test' }] }) });
    expect(run.config.branch).toBeNull();
    await h.engine.advance(run.id);
    expect(h.engine.designForGate(run.id)?.branch.name).toMatch(/^hq\/\d{8}-item-count$/);
  });
});
