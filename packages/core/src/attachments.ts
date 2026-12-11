// 의뢰에 붙인 참고 자료 (결정 65).
// 붙일 때 앱 데이터의 의뢰 폴더(runs/<id>/attachments)로 복사해 둔다. 원본이 나중에 바뀌어도 의뢰는 붙인 때의 것을 본다.
// 작업 사본 밖에 두어 커밋·빌드·린트에 섞이지 않고, 모든 담당(설계·구현·검증)에게 읽기만 연다(어댑터가 에이전트마다 연다).
// 복사한 파일은 읽기 전용으로 둔다: 구현 담당이 붙인 기준 자료를 편집 도구로 고쳐 검증을 속이지 못하게 (Claude의 Edit·Write가 막힌다).
// 폴더에 새 파일을 만드는 것까지 막지는 않는다(Windows는 폴더의 읽기 전용 속성을 보지 않고, 명령은 원래 무엇이든 한다, 결정 41).
// 읽기 전용 파일은 Node 24의 rmSync가 지우지 못하므로, 첨부가 든 폴더는 removeTree로 지운다.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

/** 한 의뢰에 붙일 수 있는 양. 넘으면 붙이기를 거절한다 (빌드 결과·node_modules를 통째로 붙이는 실수를 막음) */
export const ATTACHMENT_LIMITS = { maxBytes: 500 * 1024 * 1024, maxFiles: 5000 } as const;

export interface AttachmentEntry {
  /** 첨부 폴더 바로 아래 이름 */
  name: string;
  kind: 'file' | 'dir';
  bytes: number;
  files: number;
}

export class AttachmentError extends Error {}

interface Planned {
  source: string;
  name: string;
  kind: 'file' | 'dir';
  bytes: number;
  files: number;
  /** 따라가지 않고 뺀 링크(심볼릭 링크·정션) 수 */
  skippedLinks: number;
}

/**
 * 폴더를 지운다. 읽기 전용 파일(첨부 사본)이 있어 지우지 못하면 쓰기를 풀고 다시 지운다 (Node 24의 rmSync는 EPERM으로 멈춘다).
 * 링크는 따라가지 않는다
 */
export function removeTree(dir: string): void {
  const rm = () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  try {
    rm();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EACCES') throw e;
    const writable = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        const st = lstatSync(p);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) writable(p);
        else chmodSync(p, 0o666);
      }
    };
    writable(dir);
    rm();
  }
}

/** 폴더를 훑는다. 링크(정션 포함)는 따라가지 않고 센다 (밖으로 새거나 끝없이 돌지 않게) */
function walk(dir: string, visit: (file: string, bytes: number) => void): number {
  let skipped = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) skipped++;
    else if (st.isDirectory()) skipped += walk(p, visit);
    else if (st.isFile()) visit(p, st.size);
  }
  return skipped;
}

function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!taken.has(n.toLowerCase())) return n;
  }
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 붙일 자료를 확인한다 (복사 전): 절대 경로인지, 있는지, 첨부 폴더를 품지 않는지, 한도 안인지.
 * 문제가 있으면 무엇이 왜 안 되는지 AttachmentError로 알린다.
 */
export function planAttachments(sources: readonly string[], dest: string, limits: { maxBytes: number; maxFiles: number } = ATTACHMENT_LIMITS): Planned[] {
  const taken = new Set<string>();
  const planned: Planned[] = [];
  // 모든 자료를 합쳐 센다. 넘는 순간 거절한다: node_modules 같은 큰 폴더를 끝까지 세느라 엔진을 오래 멈추지 않게
  let totalBytes = 0;
  let totalFiles = 0;
  const count = (bytes: number) => {
    totalBytes += bytes;
    totalFiles++;
    if (totalFiles > limits.maxFiles) throw new AttachmentError(`첨부 파일이 너무 많습니다: ${limits.maxFiles}개를 넘습니다. 필요한 것만 골라 붙이세요`);
    if (totalBytes > limits.maxBytes) throw new AttachmentError(`첨부가 너무 큽니다: ${fmtBytes(limits.maxBytes)}를 넘습니다. 필요한 것만 골라 붙이세요`);
  };
  for (const raw of sources) {
    const source = raw.trim();
    if (!source) continue;
    if (!path.isAbsolute(source)) throw new AttachmentError(`첨부 경로는 절대 경로여야 합니다: ${source}`);
    if (!existsSync(source)) throw new AttachmentError(`첨부할 파일이나 폴더가 없습니다: ${source}`);
    const resolved = path.resolve(source);
    const base = path.basename(resolved);
    if (!base) throw new AttachmentError(`드라이브 전체는 첨부할 수 없습니다: ${source}`);
    const rel = path.relative(resolved, path.resolve(dest));
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new AttachmentError(`앱 데이터 폴더를 품은 폴더는 첨부할 수 없습니다: ${source}`);
    const name = uniqueName(base, taken);
    taken.add(name.toLowerCase());
    try {
      const st = statSync(resolved);
      if (st.isDirectory()) {
        let bytes = 0;
        let files = 0;
        const skippedLinks = walk(resolved, (_f, b) => {
          count(b);
          bytes += b;
          files++;
        });
        planned.push({ source: resolved, name, kind: 'dir', bytes, files, skippedLinks });
      } else {
        count(st.size);
        planned.push({ source: resolved, name, kind: 'file', bytes: st.size, files: 1, skippedLinks: 0 });
      }
    } catch (e) {
      // 읽을 수 없는 하위 폴더 등: 무엇을 못 읽었는지 알린다 (잘못된 인자와 같은 갈래)
      if (e instanceof AttachmentError) throw e;
      throw new AttachmentError(`첨부할 자료를 읽지 못했습니다: ${source} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return planned;
}

/**
 * 자료를 dest(의뢰의 첨부 폴더)로 복사하고 파일을 읽기 전용으로 둔다. dest는 아직 없어야 한다.
 * 복사하다 실패하면 dest를 지우고 던진다 (반쯤 붙은 의뢰를 남기지 않게).
 */
export function copyAttachments(
  sources: readonly string[],
  dest: string,
  limits: { maxBytes: number; maxFiles: number } = ATTACHMENT_LIMITS,
): { entries: AttachmentEntry[]; skippedLinks: number } {
  const planned = planAttachments(sources, dest, limits);
  if (!planned.length) return { entries: [], skippedLinks: 0 };
  if (existsSync(dest)) throw new AttachmentError(`첨부 폴더가 이미 있습니다: ${dest}`);
  const copyFile = (from: string, to: string) => {
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(from, to);
    chmodSync(to, 0o444);
  };
  try {
    mkdirSync(dest, { recursive: true });
    for (const p of planned) {
      const target = path.join(dest, p.name);
      if (p.kind === 'file') copyFile(p.source, target);
      else {
        mkdirSync(target, { recursive: true });
        walk(p.source, (file) => copyFile(file, path.join(target, path.relative(p.source, file))));
      }
    }
  } catch (e) {
    removeTree(dest);
    throw e instanceof AttachmentError ? e : new AttachmentError(`첨부를 복사하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
  }
  return {
    entries: planned.map(({ name, kind, bytes, files }) => ({ name, kind, bytes, files })),
    skippedLinks: planned.reduce((s, p) => s + p.skippedLinks, 0),
  };
}

/** 첨부 폴더 바로 아래 항목 (없으면 빈 목록) */
export function listAttachments(dir: string): AttachmentEntry[] {
  if (!existsSync(dir)) return [];
  const out: AttachmentEntry[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      let bytes = 0;
      let files = 0;
      walk(p, (_f, b) => {
        bytes += b;
        files++;
      });
      out.push({ name: e.name, kind: 'dir', bytes, files });
    } else if (e.isFile()) out.push({ name: e.name, kind: 'file', bytes: statSync(p).size, files: 1 });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** 프롬프트에 보일 파일 목록의 최대 줄 수 (폴더 속 파일까지) */
const MAX_LISTED = 60;

/**
 * 에이전트 프롬프트 끝에 붙일 첨부 안내. 모든 담당에게 같은 글이 간다.
 * 폴더 안 파일은 MAX_LISTED줄까지 상대 경로로 보여, 명령을 못 쓰는 담당(agy 읽기 전용)도 무엇이 있는지 알게 한다.
 */
export function attachmentsSection(dir: string, entries: readonly AttachmentEntry[]): string {
  const lines: string[] = [];
  let listed = 0;
  let more = 0;
  for (const e of entries) {
    if (e.kind === 'file') {
      if (listed++ < MAX_LISTED) lines.push(`- \`${e.name}\` (${fmtBytes(e.bytes)})`);
      else more++;
      continue;
    }
    if (listed++ < MAX_LISTED) lines.push(`- \`${e.name}/\` (폴더, 파일 ${e.files}개, ${fmtBytes(e.bytes)})`);
    else more++;
    const root = path.join(dir, e.name);
    walk(root, (file, bytes) => {
      if (listed++ < MAX_LISTED) lines.push(`  - \`${e.name}/${path.relative(root, file).replaceAll('\\', '/')}\` (${fmtBytes(bytes)})`);
      else more++;
    });
  }
  if (more) lines.push(`- … 외 ${more}개`);
  return `## 첨부 자료

의뢰인이 붙인 참고 자료입니다. 작업 폴더 밖의 이 폴더에 있습니다: \`${dir}\`
설계·구현·검증 담당 모두 이 폴더를 읽을 수 있습니다. 자료를 고치지 마세요(파일은 읽기 전용입니다). 저장소에 넣어야 하는 자료는 작업 폴더로 복사해서 쓰세요.
설계 문서와 보고에서 자료를 가리킬 때는 이 폴더의 절대 경로로 적으세요. 작업 폴더 기준 상대 경로로는 가리킬 수 없습니다.

${lines.join('\n')}
`;
}
