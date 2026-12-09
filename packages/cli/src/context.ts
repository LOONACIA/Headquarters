// CLI 공통: 저장소·엔진 열기, 실행과 프로젝트 찾기, 편집기.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CODEX_SANDBOX_SETTING_KEY, codexSandboxSelector, createAdapters, type WindowsSandboxSelector } from '@hq/adapters';
import { appPaths, Engine, git, gitRaw, hiddenOnlyAppCapture, isGitRepo, NewerSchemaError, repoRoot, Store, type AppPaths, type Project, type Run } from '@hq/core';

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 2,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });

/**
 * 다른 프로그램이 써 준 글 파일(의뢰, 결정, 설정)을 읽는다. UTF-8이 아니면 거절한다: PowerShell 5.1의 Set-Content는 CP949로,
 * Out-File과 >는 UTF-16으로 써서, 그대로 읽으면 한글이 깨진 채 기록·에이전트에게 간다. BOM은 뗀다
 */
export function readTextFile(file: string, what: string): string {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (e) {
    throw new CliError(`${what}을 읽지 못했습니다: ${file}\n  ${(e as Error).message}`);
  }
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    throw new CliError(`${what}이 UTF-8이 아닙니다: ${file}\n  UTF-8로 저장해 주세요 (PowerShell: Set-Content -Encoding utf8 또는 Out-File -Encoding utf8)`);
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export interface Context {
  store: Store;
  paths: AppPaths;
}

export function openContext(): Context {
  const paths = appPaths();
  try {
    return { store: Store.open(paths.db), paths };
  } catch (e) {
    throw openFailure(e, paths.db) ?? e;
  }
}

/**
 * 앱 데이터(DB)를 열지 못한 까닭. 에이전트의 샌드박스(Codex, Antigravity의 터미널 샌드박스)는 작업 폴더 밖 쓰기를 막아
 * 읽기 명령까지 여기서 실패한다 (SQLite가 WAL 공유 메모리 파일을 만들어야 함). 스킬이 샌드박스 밖 실행을 요청하게 까닭을 적는다
 */
function openFailure(e: unknown, db: string): CliError | null {
  // 새로 빌드한 hq·앱이 DB 판을 올림 (설계 결정 63): 이 hq는 옛 빌드다
  if (e instanceof NewerSchemaError) return new CliError(`${e.message}\n  앱 데이터: ${db}`);
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !/^(SQLITE_(CANTOPEN|READONLY|PERM|AUTH|IOERR)|EPERM|EACCES)/.test(code)) return null;
  const message = e instanceof Error ? e.message : String(e);
  return new CliError(
    `앱 데이터를 열 수 없습니다: ${db} (${code}: ${message})\n에이전트의 샌드박스 안에서 불렀다면 hq를 샌드박스 밖에서 실행하세요. hq는 읽기 명령도 앱 데이터 폴더에 씁니다.`,
  );
}

/** 길드 설정의 Codex 샌드박스를 따르는 고르기. 저장소를 열지 않은 명령은 앱 데이터에 DB가 있을 때만 읽는다 */
export function cliSandboxSelector(ctx?: Context): WindowsSandboxSelector {
  return codexSandboxSelector({
    setting: () => {
      if (ctx) return ctx.store.getSetting(CODEX_SANDBOX_SETTING_KEY);
      const db = appPaths().db;
      if (!existsSync(db)) return undefined;
      const store = Store.open(db);
      try {
        return store.getSetting(CODEX_SANDBOX_SETTING_KEY);
      } finally {
        store.close();
      }
    },
  });
}

export function cliAdapters(ctx?: Context, sandbox = cliSandboxSelector(ctx)) {
  return createAdapters({ codex: { sandbox }, ...(ctx ? { agy: { appHome: ctx.paths.agentHome('agy') } } : {}) });
}

export function openEngine(ctx: Context): Engine {
  // HQ_HIDDEN=1이면 감정의 앱 창 찍기를 숨은 데스크톱에서만 한다 (에이전트가 hq run을 돌릴 때 길드장 화면에 앱 창이 뜨지 않게. 데스크톱 앱 백엔드와 같은 기준)
  const hidden = process.env.HQ_HIDDEN === '1';
  return new Engine({ store: ctx.store, paths: ctx.paths, adapters: cliAdapters(ctx), ...(hidden ? { appWindow: hiddenOnlyAppCapture } : {}) });
}

/** 인자가 없으면 끝나지 않은 가장 최근 실행, 그것도 없으면 가장 최근 실행 */
export function resolveRun(store: Store, idOrPrefix: string | undefined): Run {
  if (idOrPrefix) {
    const id = store.resolveRunId(idOrPrefix);
    if (!id) throw new CliError(`실행을 찾을 수 없거나 여러 개입니다: ${idOrPrefix}`);
    return store.getRun(id) as Run;
  }
  const runs = store.listRuns({ limit: 50 });
  const active = runs.find((r) => !['done', 'failed', 'cancelled'].includes(r.status));
  const run = active ?? runs[0];
  if (!run) throw new CliError('실행이 없습니다. hq run "<목표>"로 시작하세요');
  return run;
}

/** --project 값 또는 현재 폴더가 속한 저장소로 프로젝트를 찾는다 */
/** strict: 현재 폴더의 저장소가 아니면 거래처가 하나뿐이어도 고르지 않는다 (다른 에이전트가 엉뚱한 거래처에 붙이지 않게) */
export function resolveProject(store: Store, id: string | undefined, cwd = process.cwd(), o: { strict?: boolean } = {}): Project {
  if (id) {
    const p = store.getProject(id);
    if (!p) throw new CliError(`프로젝트가 없습니다: ${id} (hq project list)`);
    return p;
  }
  if (isGitRepo(cwd)) {
    const p = store.findProjectByRepo(normalizeRepoPath(repoRoot(cwd)));
    if (p) return p;
    // 연결된 작업 사본(git worktree) 안이면 원래 저장소로 찾는다 (Claude Code·Orca의 worktree 세션에서도)
    const main = mainRepoRoot(cwd);
    const q = main && store.findProjectByRepo(normalizeRepoPath(main));
    if (q) return q;
  }
  const all = store.listProjects();
  if (o.strict) throw new CliError(`현재 폴더(${cwd})의 저장소가 HQ 거래처로 등록되어 있지 않습니다. 앱의 "거래처 등록"이나 hq project add --config-file로 등록하거나 --project로 지정하세요 (hq project list)`);
  if (all.length === 1 && all[0]) return all[0];
  throw new CliError(
    all.length === 0
      ? '등록된 프로젝트가 없습니다. 대상 저장소에서 hq project add를 실행하세요'
      : `현재 폴더가 등록된 프로젝트가 아닙니다. --project로 지정하세요: ${all.map((p) => p.id).join(', ')}`,
  );
}

/** 연결된 작업 사본이면 원래 저장소 폴더 (공유 .git 폴더의 부모). 아니거나 알 수 없으면 null */
export function mainRepoRoot(cwd: string): string | null {
  const r = gitRaw(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (r.code !== 0) return null;
  const common = r.stdout.trim();
  return path.basename(common) === '.git' ? path.resolve(path.dirname(common)) : null;
}

export function normalizeRepoPath(p: string): string {
  return path.resolve(p);
}

/** 사용자의 git 편집기(GIT_EDITOR, core.editor, VISUAL, EDITOR 순)로 파일을 연다. 닫힐 때까지 기다린다 */
export function openEditor(file: string, cwd = process.cwd()): void {
  const editor = (gitRaw(cwd, ['var', 'GIT_EDITOR']).stdout.trim() || (process.platform === 'win32' ? 'notepad' : 'vi')).trim();
  const r = spawnSync(`${editor} "${file}"`, { stdio: 'inherit', shell: true, windowsHide: false });
  if (r.status !== 0) throw new CliError(`편집기가 오류로 끝났습니다 (${editor}, 종료 코드 ${r.status})`);
}

export function shortCommit(cwd: string, rev: string): string {
  return git(cwd, 'rev-parse', '--short', rev);
}
