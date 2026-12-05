// hq project add|list|show|edit: 프로젝트 등록과 설정 (설계 7.1절). Claude 제안은 M5.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { defaultBranch, formatZodError, isGitRepo, ProjectConfigSchema, repoRoot, type Project, type ProjectConfig, type Store } from '@hq/core';
import { CliError, normalizeRepoPath, openContext, openEditor } from '../context.js';

export const PROJECT_HELP = `사용법:
  hq project add [저장소 폴더] [옵션]   프로젝트 등록 (기본: 현재 폴더)
  hq project list                       등록된 프로젝트
  hq project show [ID]                  설정 보기 (기본: 현재 폴더의 프로젝트)
  hq project edit [ID]                  설정을 편집기로 고치기 (저장할 때 검사)

add 옵션:
  --id <ID>                 프로젝트 ID (기본: 폴더 이름에서 만듦)
  --setup <명령>            worktree를 만든 뒤 먼저 실행할 설치 명령 (예: "npm ci")
  --check <이름>=<명령>     정해진 검사 (여러 번 쓸 수 있음, 예: --check test="npm test")
  --dev-server <명령>       E2E용 개발 서버 명령 (예: "npm run dev -- --port 5199 --strictPort")
  --dev-url <주소>          개발 서버 주소 (예: http://localhost:5199/). --dev-server와 함께
  --completion <값>         merge | pr (기본: merge)
  --default-branch <이름>   기본 브랜치 (기본: 자동 감지)`;

export async function projectCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (!sub || sub === '-h' || sub === '--help') {
    console.log(PROJECT_HELP);
    return sub ? 0 : 2;
  }
  const ctx = openContext();
  try {
    switch (sub) {
      case 'add':
        return add(ctx.store, rest);
      case 'list':
        return list(ctx.store);
      case 'show':
        return show(ctx.store, rest[0]);
      case 'edit':
        return edit(ctx.store, ctx.paths.root, rest[0]);
      default:
        throw new CliError(`알 수 없는 하위 명령: project ${sub}\n\n${PROJECT_HELP}`);
    }
  } finally {
    ctx.store.close();
  }
}

export function projectIdFrom(repo: string, taken: (id: string) => boolean): string {
  const base =
    path
      .basename(repo)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'project';
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}-${n}`;
  return id;
}

function add(store: Store, argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      id: { type: 'string' },
      setup: { type: 'string' },
      check: { type: 'string', multiple: true },
      completion: { type: 'string' },
      'default-branch': { type: 'string' },
      'dev-server': { type: 'string' },
      'dev-url': { type: 'string' },
    },
  });
  if (!values['dev-server'] !== !values['dev-url']) throw new CliError('--dev-server와 --dev-url은 함께 지정하세요');
  const dir = path.resolve(positionals[0] ?? process.cwd());
  if (!isGitRepo(dir)) throw new CliError(`git 저장소가 아닙니다: ${dir}`);
  const repo = normalizeRepoPath(repoRoot(dir));
  const existing = store.findProjectByRepo(repo);
  if (existing) throw new CliError(`이미 등록된 저장소입니다: ${existing.id} (hq project edit ${existing.id})`);
  const checks = (values.check ?? []).map((c) => {
    const i = c.indexOf('=');
    if (i <= 0) throw new CliError(`--check는 <이름>=<명령> 형식: ${c}`);
    return { name: c.slice(0, i).trim(), command: c.slice(i + 1).trim() };
  });
  const config = parseConfig({
    setupCommand: values.setup ?? null,
    checks,
    ...(values['dev-server'] ? { devServer: { command: values['dev-server'], url: values['dev-url'] } } : {}),
    ...(values.completion ? { completion: values.completion } : {}),
  });
  const id = values.id ?? projectIdFrom(repo, (x) => store.getProject(x) !== undefined);
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw new CliError(`프로젝트 ID는 영어 소문자, 숫자, -만 (32자 이내): ${id}`);
  const project = store.insertProject({ id, name: path.basename(repo), repoPath: repo, defaultBranch: values['default-branch'] ?? defaultBranch(repo), config });
  console.log(`프로젝트 ${project.id}를 등록했습니다.\n`);
  printProject(project);
  if (checks.length === 0) console.log('\n! 정해진 검사가 없습니다. 검사 없이는 검증자가 코드만 읽고 판정합니다 (hq project edit로 추가).');
  return 0;
}

function parseConfig(v: unknown): ProjectConfig {
  const r = ProjectConfigSchema.safeParse(v);
  if (!r.success) throw new CliError(`설정이 올바르지 않습니다: ${formatZodError(r.error)}`);
  return r.data;
}

function list(store: Store): number {
  const all = store.listProjects();
  if (all.length === 0) console.log('등록된 프로젝트가 없습니다. 대상 저장소에서 hq project add를 실행하세요.');
  for (const p of all) console.log(`${p.id.padEnd(16)} ${p.repoPath}  (기본 브랜치 ${p.defaultBranch}, 검사 ${p.config.checks.length}개)`);
  return 0;
}

function pick(store: Store, id: string | undefined): Project {
  if (id) {
    const p = store.getProject(id);
    if (!p) throw new CliError(`프로젝트가 없습니다: ${id}`);
    return p;
  }
  const cwd = process.cwd();
  const p = isGitRepo(cwd) ? store.findProjectByRepo(normalizeRepoPath(repoRoot(cwd))) : undefined;
  if (p) return p;
  const all = store.listProjects();
  if (all.length === 1 && all[0]) return all[0];
  throw new CliError('프로젝트 ID를 지정하세요 (hq project list)');
}

function printProject(p: Project): void {
  console.log(`ID: ${p.id}\n저장소: ${p.repoPath}\n기본 브랜치: ${p.defaultBranch}\n설정:\n${JSON.stringify(p.config, null, 2)}`);
}

function show(store: Store, id: string | undefined): number {
  printProject(pick(store, id));
  return 0;
}

function edit(store: Store, appRoot: string, id: string | undefined): number {
  const p = pick(store, id);
  const file = path.join(appRoot, 'tmp', `project-${p.id}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  const editable = { defaultBranch: p.defaultBranch, ...p.config };
  writeFileSync(file, `${JSON.stringify(editable, null, 2)}\n`);
  for (;;) {
    openEditor(file);
    const text = readFileSync(file, 'utf8');
    if (!text.trim()) {
      console.log('내용이 비어 있어 취소했습니다.');
      return 1;
    }
    try {
      const { defaultBranch: branch, ...rest } = JSON.parse(text) as { defaultBranch?: string } & Record<string, unknown>;
      const config = parseConfig(rest);
      const updated = store.updateProject(p.id, { config, ...(branch ? { defaultBranch: branch } : {}) });
      console.log('저장했습니다. 이미 시작한 실행에는 적용되지 않습니다.\n');
      printProject(updated);
      return 0;
    } catch (e) {
      console.error(e instanceof CliError ? e.message : `JSON이 올바르지 않습니다: ${(e as Error).message}`);
      if (!process.stdin.isTTY) return 1;
      console.error('편집기를 다시 엽니다. 취소하려면 파일 내용을 모두 지우고 저장하세요.');
    }
  }
}
