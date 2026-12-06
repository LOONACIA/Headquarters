// 변경 탭: `git diff --stat --patch` 출력을 파일별로 나눈다. 화면은 이걸로 파일 목록과 파일마다 접는 칸을 그린다.

export type DiffLineKind = 'hunk' | 'add' | 'del' | 'ctx' | 'note';

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  /** 바뀌기 전 줄 번호 (지운 줄·그대로인 줄) */
  old?: number;
  /** 바뀐 뒤 줄 번호 (더한 줄·그대로인 줄) */
  new?: number;
}

export type DiffFileStatus = 'added' | 'deleted' | 'modified' | 'renamed';

export interface DiffFile {
  path: string;
  /** 이름이 바뀌었으면 옛 경로 */
  from?: string;
  status: DiffFileStatus;
  binary: boolean;
  add: number;
  del: number;
  lines: DiffLine[];
}

export interface ParsedDiff {
  files: DiffFile[];
  add: number;
  del: number;
}

/** git이 따옴표로 감싼 경로("a/\355\225\234.md")를 푼다. 8진수 바이트는 UTF-8로 읽는다. */
export function unquotePath(raw: string): string {
  const s = raw.trim();
  if (!(s.startsWith('"') && s.endsWith('"') && s.length >= 2)) return s;
  const bytes: number[] = [];
  const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', a: '\x07', b: '\b', f: '\f', v: '\v' };
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== '\\') {
      for (const b of new TextEncoder().encode(c)) bytes.push(b);
      continue;
    }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
      continue;
    }
    const next = body[i + 1];
    if (next !== undefined) {
      for (const b of new TextEncoder().encode(simple[next] ?? next)) bytes.push(b);
      i += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** `--- a/x`, `+++ b/x` 줄의 경로. /dev/null이면 null */
function sidePath(rest: string, prefix: 'a/' | 'b/'): string | null {
  const p = unquotePath(rest.replace(/\t.*$/, ''));
  if (p === '/dev/null') return null;
  return p.startsWith(prefix) ? p.slice(2) : p;
}

/** `diff --git a/x b/x`에서 경로를 짐작한다 (이름에 공백이 있어도 양쪽이 같으면 정확하다) */
function headerPath(rest: string): string {
  const q = /^"(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)"$/.exec(rest) ?? /^.* "((?:[^"\\]|\\.)*)"$/.exec(rest);
  if (q) return sidePath(`"${q[1]}"`, 'b/') ?? '';
  const mid = rest.length >> 1;
  if (rest.startsWith('a/') && rest[mid] === ' ' && rest.slice(mid + 1) === `b/${rest.slice(2, mid)}`) return rest.slice(2, mid);
  const at = rest.lastIndexOf(' b/');
  return at >= 0 ? rest.slice(at + 3) : rest;
}

export function parseDiff(text: string): ParsedDiff {
  const files: DiffFile[] = [];
  let f: DiffFile | null = null;
  let inHunk = false;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      f = { path: headerPath(line.slice(11)), status: 'modified', binary: false, add: 0, del: 0, lines: [] };
      files.push(f);
      inHunk = false;
      continue;
    }
    if (!f) continue; // 맨 앞의 --stat 부분
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNo = m ? Number(m[1]) : 0;
      newNo = m ? Number(m[2]) : 0;
      inHunk = true;
      f.lines.push({ kind: 'hunk', text: line });
      continue;
    }
    if (inHunk) {
      const c = line[0];
      if (c === '+') {
        f.lines.push({ kind: 'add', text: line, new: newNo++ });
        f.add++;
      } else if (c === '-') {
        f.lines.push({ kind: 'del', text: line, old: oldNo++ });
        f.del++;
      } else if (c === ' ') {
        f.lines.push({ kind: 'ctx', text: line, old: oldNo++, new: newNo++ });
      } else if (c === '\\') {
        f.lines.push({ kind: 'note', text: line });
      } else if (line === '') {
        // 출력 끝의 빈 줄
      } else {
        inHunk = false;
      }
      continue;
    }
    // 머리 줄들
    if (line.startsWith('new file mode')) f.status = 'added';
    else if (line.startsWith('deleted file mode')) f.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      f.from = unquotePath(line.slice(12));
      f.status = 'renamed';
    } else if (line.startsWith('rename to ')) f.path = unquotePath(line.slice(10));
    else if (line.startsWith('copy from ')) f.from = unquotePath(line.slice(10));
    else if (line.startsWith('copy to ')) f.path = unquotePath(line.slice(8));
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') f.binary = true;
    else if (line.startsWith('--- ')) {
      const p = sidePath(line.slice(4), 'a/');
      if (p && f.status === 'deleted') f.path = p;
    } else if (line.startsWith('+++ ')) {
      const p = sidePath(line.slice(4), 'b/');
      if (p) f.path = p;
    }
  }
  return { files, add: files.reduce((n, x) => n + x.add, 0), del: files.reduce((n, x) => n + x.del, 0) };
}

const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum)$|\.min\.(js|css)$|\.map$|\.snap$/;

/** 처음에 접어 둘 파일: 지운 파일, 잠금·생성 파일, 아주 긴 변경 */
export function startsFolded(f: DiffFile): boolean {
  return f.status === 'deleted' || GENERATED.test(f.path) || f.add + f.del > 400;
}
