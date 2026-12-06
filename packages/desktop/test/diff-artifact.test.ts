// 변경 탭의 diff 뽑기: 실제 git 출력으로 잘림 보완, 권한·복사, 길드장 git 설정과 상관없는 모양
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitRaw } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { diffArtifact } from '../src/backend/diff-artifact.js';
import { completeTruncated, parseDiff, parseListing } from '../src/shared/diff.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function repoWith(change: (write: (file: string, text: string) => void, repo: string) => void) {
  const t = makeTempRepo({ 'README.md': '# 샘플\n', 'src/keep.ts': 'export const keep = 1;\n', 'old.txt': 'bye\n', 'tool.sh': 'echo hi\n' });
  cleanups.push(t.cleanup);
  const base = gitRaw(t.repo, ['rev-parse', 'HEAD']).stdout.trim();
  const write = (file: string, text: string) => {
    const full = path.join(t.repo, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  change(write, t.repo);
  gitRaw(t.repo, ['add', '-A']);
  gitRaw(t.repo, ['commit', '-q', '-m', 'change']);
  const head = gitRaw(t.repo, ['rev-parse', 'HEAD']).stdout.trim();
  return { repo: t.repo, base, head };
}

const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n') + '\n';

describe('parseListing', () => {
  it('--name-status -z와 --numstat -z를 합친다 (이름 바꿈, 바이너리)', () => {
    const ns = ['M', 'src/a.ts', 'R100', 'x/old.ts', 'x/new.ts', 'A', 'img.png', 'D', 'gone.md', ''].join('\0');
    const nm = ['3\t1\tsrc/a.ts', '0\t0\t', 'x/old.ts', 'x/new.ts', '-\t-\timg.png', '0\t4\tgone.md', ''].join('\0');
    expect(parseListing(ns, nm)).toEqual([
      { path: 'src/a.ts', status: 'modified', add: 3, del: 1 },
      { path: 'x/new.ts', from: 'x/old.ts', status: 'renamed', add: 0, del: 0 },
      { path: 'img.png', status: 'added', add: null, del: null },
      { path: 'gone.md', status: 'deleted', add: 0, del: 4 },
    ]);
  });
});

describe('diffArtifact', () => {
  it('작으면 그대로 싣는다', () => {
    const r = repoWith((write) => write('src/a.ts', 'export const a = 1;\n'));
    const a = diffArtifact(r.repo, r.base, r.head);
    expect(a.truncated).toBeUndefined();
    expect(parseDiff(a.text).files.map((f) => [f.path, f.status, f.add])).toEqual([['src/a.ts', 'added', 1]]);
  });

  it('잘리면 전체 목록으로 채운다: 뒤 파일은 내용 생략, 잘린 자리 파일은 앞부분만, 합계는 전체', () => {
    const r = repoWith((write) => {
      write('a-big.lock', lines(300, 'lock'));
      write('b/app.ts', lines(5, 'app'));
      write('c/util.ts', lines(7, 'util'));
    });
    const a = diffArtifact(r.repo, r.base, r.head, 2_000);
    expect(a.truncated).toBe(true);
    expect(a.text.endsWith('\n')).toBe(true);
    const parsed = parseDiff(a.text);
    expect(parsed.files.map((f) => f.path)).toEqual(['a-big.lock']);
    const d = completeTruncated(parsed, a.listing!);
    expect(d.files.map((f) => [f.path, f.add, f.partial ?? false, f.omitted ?? false])).toEqual([
      ['a-big.lock', 300, true, false],
      ['b/app.ts', 5, false, true],
      ['c/util.ts', 7, false, true],
    ]);
    expect(d.add).toBe(312);
    expect(d.truncated).toBe(true);
  });

  it('파일 경계에서 잘리면 앞 파일은 다 실린 것', () => {
    const r = repoWith((write) => {
      write('a.ts', lines(3, 'a'));
      write('b.ts', lines(400, 'b'));
    });
    const full = diffArtifact(r.repo, r.base, r.head).text;
    const at = full.indexOf('diff --git a/b.ts');
    const a = diffArtifact(r.repo, r.base, r.head, at + 5);
    const d = completeTruncated(parseDiff(a.text), a.listing!);
    expect(d.files.map((f) => [f.path, f.partial ?? false, f.omitted ?? false])).toEqual([
      ['a.ts', false, false],
      ['b.ts', false, true],
    ]);
  });

  it('잘린 자리가 파일 머리 줄 안이면 종류·바이너리는 목록을 따르고 내용 생략으로', () => {
    const r = repoWith((write) => {
      write('a.ts', lines(3, 'a'));
      write('b.ts', lines(250, 'b'));
      write('c.bin', 'bin\u0000ary\n');
    });
    const full = diffArtifact(r.repo, r.base, r.head).text;
    // 머리 줄이 시작하는 자리부터 내용(또는 Binary files 줄) 앞까지, 줄 경계마다 잘라 본다
    const sweep = (from: string, to: string) => {
      const out: number[] = [];
      for (let at = full.indexOf(from); at < full.indexOf(to, full.indexOf(from)); at = full.indexOf('\n', at) + 1) out.push(at);
      return out;
    };
    const cutsB = sweep('diff --git a/b.ts', '+b 1');
    expect(cutsB.length).toBeGreaterThanOrEqual(5);
    for (const at of cutsB.slice(1)) {
      const a = diffArtifact(r.repo, r.base, r.head, at);
      const b = completeTruncated(parseDiff(a.text), a.listing!).files.find((f) => f.path === 'b.ts')!;
      expect([at, b.status, b.add, b.omitted ?? false, b.partial ?? false]).toEqual([at, 'added', 250, true, false]);
    }
    for (const at of sweep('diff --git a/c.bin', 'Binary files').slice(1)) {
      const a = diffArtifact(r.repo, r.base, r.head, at);
      const c = completeTruncated(parseDiff(a.text), a.listing!).files.find((f) => f.path === 'c.bin')!;
      expect([at, c.status, c.binary]).toEqual([at, 'added', true]);
    }
  });

  it('git이 읽을 수 있는 것보다 크면 (64MB 넘음) 내용 없이 파일 목록만', { timeout: 120_000 }, () => {
    const r = repoWith((write) => {
      write('dist/bundle.js', lines(700_000, 'x'.repeat(90)));
      write('src/a.ts', lines(2, 'a'));
    });
    const a = diffArtifact(r.repo, r.base, r.head);
    expect([a.truncated, a.text]).toEqual([true, '']);
    const d = completeTruncated(parseDiff(a.text), a.listing!);
    expect(d.files.map((f) => [f.path, f.add, f.omitted ?? false])).toEqual([
      ['dist/bundle.js', 700_000, true],
      ['src/a.ts', 2, true],
    ]);
  });

  it('권한 변경과 복사, 지운 파일', () => {
    const r = repoWith((write, repo) => {
      write('tool.sh', 'echo hi\necho bye\n');
      gitRaw(repo, ['update-index', '--add', '--chmod=+x', 'tool.sh']);
      gitRaw(repo, ['rm', '-q', 'old.txt']);
    });
    const d = parseDiff(diffArtifact(r.repo, r.base, r.head).text);
    const tool = d.files.find((f) => f.path === 'tool.sh')!;
    expect([tool.mode, tool.add]).toEqual(['100644 → 100755', 1]);
    expect(d.files.find((f) => f.path === 'old.txt')).toMatchObject({ status: 'deleted', del: 1 });
    // 복사 머리 (git이 복사로 찾았을 때)
    const copy = parseDiff(['diff --git a/src.txt b/copy.txt', 'similarity index 100%', 'copy from src.txt', 'copy to copy.txt'].join('\n')).files[0]!;
    expect([copy.path, copy.from, copy.status]).toEqual(['copy.txt', 'src.txt', 'copied']);
  });

  it('길드장 git 설정(접두사 없음, 색, 빈 문맥 줄 생략, 복사 찾기)과 상관없이 같은 모양', () => {
    const r = repoWith((write) => {
      write('b/inner.txt', 'x\n');
      write('src/keep.ts', 'export const keep = 1;\n\nexport const more = 2;\n');
      write('src/copy-of-keep.ts', 'export const keep = 1;\n');
    });
    for (const [k, v] of [
      ['diff.noprefix', 'true'],
      ['color.ui', 'always'],
      ['diff.suppressBlankEmpty', 'true'],
      ['diff.renames', 'copies'],
    ] as const)
      gitRaw(r.repo, ['config', k, v]);
    const d = parseDiff(diffArtifact(r.repo, r.base, r.head).text);
    expect(d.files.map((f) => [f.path, f.status]).sort()).toEqual([
      ['b/inner.txt', 'added'],
      ['src/copy-of-keep.ts', 'added'],
      ['src/keep.ts', 'modified'],
    ]);
    const keep = d.files.find((f) => f.path === 'src/keep.ts')!;
    // 빈 줄 뒤의 줄 번호가 밀리지 않는다
    expect(keep.lines.filter((l) => l.kind === 'add').map((l) => [l.text, l.new])).toEqual([
      ['+', 2],
      ['+export const more = 2;', 3],
    ]);
  });
});
