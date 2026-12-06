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

export type DiffFileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';

export interface DiffFile {
  path: string;
  /** 이름이 바뀌었으면 옛 경로 */
  from?: string;
  status: DiffFileStatus;
  binary: boolean;
  add: number;
  del: number;
  lines: DiffLine[];
  /** 권한이 바뀌었으면 "100644 → 100755" */
  mode?: string;
  /** diff가 잘려 내용을 하나도 싣지 못함 (목록에서만 앎) */
  omitted?: boolean;
  /** diff가 이 파일 중간에서 잘림 */
  partial?: boolean;
}

/** 잘린 diff를 채우는 전체 목록 (`--name-status -z`와 `--numstat -z`). 바이너리는 줄 수가 null */
export interface ListedFile {
  path: string;
  from?: string;
  status: DiffFileStatus;
  add: number | null;
  del: number | null;
}

export interface ParsedDiff {
  files: DiffFile[];
  add: number;
  del: number;
  /** 앞부분만 실은 diff */
  truncated?: boolean;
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
    else if (line.startsWith('copy from ')) {
      f.from = unquotePath(line.slice(10));
      f.status = 'copied';
    } else if (line.startsWith('old mode ')) f.mode = line.slice(9);
    else if (line.startsWith('new mode ')) f.mode = `${f.mode ?? '?'} → ${line.slice(9)}`;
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

/** `git diff --name-status -z`와 `git diff --numstat -z` (같은 이름 바꿈 찾기로 뽑아 순서가 같다) */
export function parseListing(nameStatus: string, numstat: string): ListedFile[] {
  const ns = nameStatus.split('\0');
  const files: ListedFile[] = [];
  for (let i = 0; i < ns.length; ) {
    const code = ns[i++];
    if (!code) continue;
    const c = code[0];
    if (c === 'R' || c === 'C') {
      const from = ns[i++] ?? '';
      const to = ns[i++] ?? '';
      files.push({ path: to, from, status: c === 'R' ? 'renamed' : 'copied', add: null, del: null });
    } else {
      files.push({ path: ns[i++] ?? '', status: c === 'A' ? 'added' : c === 'D' ? 'deleted' : 'modified', add: null, del: null });
    }
  }
  const nm = numstat.split('\0');
  const counts = new Map<string, [number | null, number | null]>();
  for (let i = 0; i < nm.length; ) {
    const t = nm[i++];
    if (!t) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(t);
    if (!m) continue;
    // 이름 바꿈·복사는 경로 칸이 비고 다음 두 칸이 옛 경로와 새 경로
    const p = m[3] ? m[3] : (i++, nm[i++] ?? '');
    counts.set(p, [m[1] === '-' ? null : Number(m[1]), m[2] === '-' ? null : Number(m[2])]);
  }
  for (const f of files) {
    const c = counts.get(f.path);
    if (c) [f.add, f.del] = c;
  }
  return files;
}

/** 잘린 diff: 파일 목록과 줄 수는 전체 목록을 따르고, 내용이 빠진 파일은 omitted, 잘린 자리의 파일은 partial로 둔다 */
export function completeTruncated(d: ParsedDiff, listed: ListedFile[]): ParsedDiff {
  const byPath = new Map(d.files.map((f) => [f.path, f]));
  const last = d.files.at(-1);
  const files = listed.map((l): DiffFile => {
    const f = byPath.get(l.path);
    const counts = { add: l.add ?? 0, del: l.del ?? 0 };
    const listedOnly = { ...(l.from ? { from: l.from } : {}), status: l.status, binary: l.add === null };
    if (!f) return { path: l.path, ...listedOnly, ...counts, lines: [], omitted: true };
    if (f !== last) return { ...f, ...counts };
    // 잘린 자리의 파일: 머리 줄 중간에서 잘렸을 수 있어 종류·옛 이름·바이너리는 목록을 따른다
    const cut: DiffFile = { ...f, ...listedOnly, ...counts };
    const shown = f.add + f.del;
    // 더한 줄·지운 줄을 하나도 싣지 못함: 내용 생략
    if (shown === 0 && counts.add + counts.del > 0) return { ...cut, lines: [], omitted: true };
    // 실린 줄 수가 전체보다 적다 (파일 경계에서 잘렸으면 다 실린 것)
    return l.add !== null && shown < counts.add + counts.del ? { ...cut, partial: true } : cut;
  });
  return { files, add: files.reduce((n, x) => n + x.add, 0), del: files.reduce((n, x) => n + x.del, 0), truncated: true };
}

const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|composer\.lock|Gemfile\.lock|go\.sum)$|\.min\.(js|css)$|\.map$|\.snap$/;

/** 처음에 접어 둘 파일: 지운 파일, 잠금·생성 파일, 아주 긴 변경 */
export function startsFolded(f: DiffFile): boolean {
  return f.status === 'deleted' || f.omitted === true || GENERATED.test(f.path) || f.add + f.del > 400;
}
