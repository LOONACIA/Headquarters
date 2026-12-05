// worktree 정리가 링크(정션)를 따라가 바깥 파일을 지우지 않는지 (M7에서 발견: Windows git의 worktree remove가 정션을 따라감)
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addWorktreeDetached, git, gitRaw, removeUntracked, removeWorktree } from '../src/git.js';
import { makeTempRepo, type TempRepo } from '../src/testing/index.js';

const repos: TempRepo[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) r.cleanup();
});

function outside(t: TempRepo) {
  const dir = path.join(t.root, '바깥', 'pkg');
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  writeFileSync(path.join(dir, 'lib', 'index.js'), 'module.exports = 1;\n');
  return dir;
}

describe('링크를 따라가지 않는 정리', () => {
  it('removeWorktree는 worktree 안의 정션만 지우고 가리키던 폴더는 남긴다', () => {
    const t = makeTempRepo({ 'README.md': '# 샘플\n' });
    repos.push(t);
    const target = outside(t);
    const wt = path.join(t.root, 'wt');
    addWorktreeDetached(t.repo, wt, git(t.repo, 'rev-parse', 'HEAD'));
    mkdirSync(path.join(wt, 'node_modules'));
    symlinkSync(target, path.join(wt, 'node_modules', 'pkg'), 'junction');
    expect(existsSync(path.join(wt, 'node_modules', 'pkg', 'lib', 'index.js'))).toBe(true);

    removeWorktree(t.repo, wt);
    expect(existsSync(wt)).toBe(false);
    expect(readFileSync(path.join(target, 'lib', 'index.js'), 'utf8')).toContain('module.exports');
    expect(gitRaw(t.repo, ['worktree', 'list', '--porcelain']).stdout).not.toContain('wt');
  });

  it('removeUntracked는 추적하지 않는 것만 지우고 링크는 따라가지 않는다', () => {
    const t = makeTempRepo({ '.headquarters/runs/a/spec.md': '# spec\n', '.gitignore': 'ignored.txt\n' });
    repos.push(t);
    const target = outside(t);
    const hq = path.join(t.repo, '.headquarters');
    writeFileSync(path.join(hq, 'new.txt'), 'x');
    mkdirSync(path.join(hq, 'runs', 'b'));
    writeFileSync(path.join(hq, 'runs', 'b', 'x.md'), 'x');
    symlinkSync(target, path.join(hq, 'link'), 'junction');
    writeFileSync(path.join(t.repo, 'other.txt'), 'keep');
    writeFileSync(path.join(hq, 'ignored.txt'), 'ignored');

    const removed = removeUntracked(t.repo, ['.headquarters']);
    expect(removed.sort()).toEqual(['.headquarters/link/', '.headquarters/new.txt', '.headquarters/runs/b/']);
    expect(existsSync(path.join(hq, 'runs', 'a', 'spec.md'))).toBe(true);
    expect(existsSync(path.join(hq, 'link'))).toBe(false);
    expect(existsSync(path.join(target, 'lib', 'index.js'))).toBe(true);
    // 범위 밖과 무시 파일은 그대로 (git clean -fd와 같음)
    expect(existsSync(path.join(t.repo, 'other.txt'))).toBe(true);
    expect(existsSync(path.join(hq, 'ignored.txt'))).toBe(true);
  });
});
