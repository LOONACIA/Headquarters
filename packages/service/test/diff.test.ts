// 변경 탭: git diff 출력을 파일별로 나누기
import { describe, expect, it } from 'vitest';
import { parseDiff, startsFolded, unquotePath } from '../src/protocol/diff.js';

const SAMPLE = [
  ' src/a.ts      | 3 ++-',
  ' docs/new.md   | 2 ++',
  ' 2 files changed, 4 insertions(+), 1 deletion(-)',
  '',
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,3 +10,4 @@ export function f() {',
  '   const x = 1;',
  '-  return x;',
  '+  // --- 구분선',
  '+  return x + 1;',
  '   }',
  'diff --git a/docs/new.md b/docs/new.md',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/docs/new.md',
  '@@ -0,0 +1,2 @@',
  '+# 제목',
  '+--- 이것도 더한 줄',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('parseDiff', () => {
  it('파일마다 경로, 상태, 더한 줄·지운 줄 수', () => {
    const d = parseDiff(SAMPLE);
    expect(d.files.map((f) => [f.path, f.status, f.add, f.del])).toEqual([
      ['src/a.ts', 'modified', 2, 1],
      ['docs/new.md', 'added', 2, 0],
    ]);
    expect([d.add, d.del]).toEqual([4, 1]);
  });

  it('줄 번호는 hunk 머리에서 이어 센다', () => {
    const [a] = parseDiff(SAMPLE).files;
    expect(a!.lines.map((l) => [l.kind, l.old ?? null, l.new ?? null])).toEqual([
      ['hunk', null, null],
      ['ctx', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['add', null, 12],
      ['ctx', 12, 13],
    ]);
  });

  it('hunk 안에서 ---·+++로 시작하는 내용 줄을 파일 머리로 읽지 않는다', () => {
    const [a, b] = parseDiff(SAMPLE).files;
    expect(a!.lines[3]!.text).toBe('+  // --- 구분선');
    expect(b!.lines.filter((l) => l.kind === 'add').map((l) => l.text)).toEqual(['+# 제목', '+--- 이것도 더한 줄']);
    expect(b!.lines.at(-1)!.kind).toBe('note');
  });

  it('지운 파일, 이름 바꾼 파일, 바이너리, 공백이 든 경로', () => {
    const d = parseDiff(
      [
        'diff --git a/old.txt b/old.txt',
        'deleted file mode 100644',
        '--- a/old.txt',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-bye',
        'diff --git a/x/before.ts b/x/after.ts',
        'similarity index 100%',
        'rename from x/before.ts',
        'rename to x/after.ts',
        'diff --git a/img/logo.png b/img/logo.png',
        'new file mode 100644',
        'Binary files /dev/null and b/img/logo.png differ',
        'diff --git a/my file.md b/my file.md',
        'old mode 100644',
        'new mode 100755',
      ].join('\n'),
    );
    expect(d.files.map((f) => [f.path, f.status, f.binary, f.from ?? null])).toEqual([
      ['old.txt', 'deleted', false, null],
      ['x/after.ts', 'renamed', false, 'x/before.ts'],
      ['img/logo.png', 'added', true, null],
      ['my file.md', 'modified', false, null],
    ]);
  });

  it('따옴표로 감싼 한글 경로를 푼다', () => {
    expect(unquotePath('"a/\\355\\225\\234\\352\\270\\200.md"')).toBe('a/한글.md');
    expect(unquotePath('"a/tab\\there"')).toBe('a/tab\there');
    expect(unquotePath('plain/path.ts')).toBe('plain/path.ts');
    const d = parseDiff(['diff --git "a/\\355\\225\\234.md" "b/\\355\\225\\234.md"', 'new file mode 100644', '--- /dev/null', '+++ "b/\\355\\225\\234.md"', '@@ -0,0 +1 @@', '+x'].join('\n'));
    expect(d.files[0]!.path).toBe('한.md');
  });

  it('CRLF 출력도 읽는다', () => {
    const d = parseDiff(SAMPLE.replace(/\n/g, '\r\n'));
    expect(d.files.map((f) => [f.path, f.add, f.del])).toEqual([
      ['src/a.ts', 2, 1],
      ['docs/new.md', 2, 0],
    ]);
  });

  it('diff 머리가 없으면 파일 0개 (오류 글 등)', () => {
    expect(parseDiff('fatal: bad revision').files).toEqual([]);
  });
});

describe('startsFolded', () => {
  const file = (path: string, add = 1, del = 0, status: 'modified' | 'deleted' = 'modified') => ({ path, status, binary: false, add, del, lines: [] });
  it('잠금 파일, 지운 파일, 아주 긴 변경은 접어 둔다', () => {
    expect(startsFolded(file('package-lock.json'))).toBe(true);
    expect(startsFolded(file('web/pnpm-lock.yaml'))).toBe(true);
    expect(startsFolded(file('old.ts', 0, 30, 'deleted'))).toBe(true);
    expect(startsFolded(file('big.ts', 380, 30))).toBe(true);
  });
  it('보통 파일은 펼쳐 둔다', () => {
    expect(startsFolded(file('src/a.ts', 120, 40))).toBe(false);
    expect(startsFolded(file('lock.ts'))).toBe(false);
  });
});
