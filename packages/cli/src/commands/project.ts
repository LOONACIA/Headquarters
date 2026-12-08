// hq project add|list|show|edit: 프로젝트 등록과 설정 (설계 7.1절).
// add는 설정 옵션이 없으면 Claude가 저장소를 읽고 제안한 설정을 사람이 확인한 뒤 등록한다 (설계 7.1절).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import {
  checkProjectConfig,
  describeNaming,
  inspectRepo,
  isGitRepo,
  portInUse,
  ProjectInputError,
  projectIdFrom,
  projectIdProblem,
  ProjectConfigSchema,
  projectRemovalBlockers,
  registerProject,
  removeProject,
  repoRoot,
  suggestProjectConfig,
  updateProjectSettings,
  type AgentEvent,
  type Project,
  type ProjectConfig,
  type ProjectSuggestionResult,
  type Store,
} from '@hq/core';
import { cliAdapters, CliError, mainRepoRoot, normalizeRepoPath, openContext, openEditor, type Context } from '../context.js';
import { displayWidth, padDisplay } from './doctor.js';

export const PROJECT_HELP = `사용법:
  hq project add [저장소 폴더] [옵션]   프로젝트 등록 (기본: 현재 폴더)
  hq project list [--json]              등록된 프로젝트 (--json: JSON 배열)
  hq project show [ID]                  설정 보기 (기본: 현재 폴더의 프로젝트)
  hq project edit [ID]                  설정을 편집기로 고치기 (저장할 때 검사)
  hq project remove <ID> [--yes]        프로젝트와 그 의뢰 기록을 앱에서 지우기 (저장소 폴더와 브랜치는 그대로)

edit: branch 칸은 브랜치 이름 규칙입니다. null이면 길드 설정(데스크톱 앱의 길드 설정, 기본: AI 추천·날짜 없음)을 따릅니다.
  {"prefix": "ai" | "user" | "custom" | "none", "value": "<접두사, user·custom일 때>", "date": false}
  예: {"prefix": "user", "value": "gildong", "date": false} → gildong/cart-total
      {"prefix": "ai", "value": "", "date": true}             → fix/20261206-cart-total
앱 커밋에는 그 일을 한 에이전트를 공동 작성자로 늘 붙입니다
  (Claude: Co-Authored-By: Claude <noreply@anthropic.com>, Codex: Co-authored-by: Codex <noreply@openai.com>).
  커밋 형식은 의뢰마다 설계 담당이 저장소의 최근 커밋을 보고 정합니다.

add: 설정(--config-file 또는 --setup, --check, --dev-server, --desktop-app)을 주지 않으면 Claude가 저장소를 읽고(읽기 전용)
설치 명령, 검사, 개발 서버, 데스크톱 앱 실행 명령을 제안합니다. 확인하고 고친 뒤 등록합니다.
터미널이 아니면 제안을 확인받을 수 없어 거절합니다 (--yes면 제안을 그대로 등록).
연결된 작업 사본(git worktree) 안이면 원래 저장소를 등록합니다.

add 옵션:
  --id <ID>                 프로젝트 ID (기본: 폴더 이름에서 만듦)
  --config-file <파일>      설정 JSON 파일 (hq project edit과 같은 모양, 예:
                            {"setupCommand": "npm ci", "checks": [{"name": "test", "command": "npm test"}],
                             "devServer": null, "desktopApp": null, "completion": "merge"})
                            모르는 칸은 거절합니다. 아래 설정 옵션과 함께 쓰지 않습니다
  --json                    등록한 프로젝트를 JSON으로 (설정을 줄 때나 --no-suggest와 함께)
  --no-suggest              Claude 제안 없이 빈 설정으로 등록
  --yes                     제안을 묻지 않고 그대로 등록
  --setup <명령>            worktree를 만든 뒤 먼저 실행할 설치 명령 (예: "npm ci")
  --check <이름>=<명령>     정해진 검사 (여러 번 쓸 수 있음, 예: --check test="npm test")
  --dev-server <명령>       E2E용 개발 서버 명령 (예: "npm run dev -- --port 5199 --strictPort")
  --dev-url <주소>          개발 서버 주소 (예: http://localhost:5199/). --dev-server와 함께
  --desktop-app <명령>      데스크톱 앱을 띄우는 명령. 감정할 때마다 첫 창을 찍어 감정사에게 보여 주고,
                           --dev-server가 없으면 e2e 기준도 이 앱을 조작해 확인함 (Windows)
                            (예: "dotnet run --project src/App --no-build", Windows 전용)
  --completion <값>         merge | pr (기본: merge)
  --default-branch <이름>   기본 브랜치 (기본: 자동 감지)`;

export async function projectCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (!sub || sub === '-h' || sub === '--help') {
    console.log(PROJECT_HELP);
    return sub ? 0 : 2;
  }
  // 하위 명령 뒤의 도움말 (hq project add --help). -- 뒤는 값이라 보지 않는다
  const end = rest.indexOf('--');
  if ((end < 0 ? rest : rest.slice(0, end)).some((a) => a === '-h' || a === '--help')) {
    console.log(PROJECT_HELP);
    return 0;
  }
  const ctx = openContext();
  try {
    switch (sub) {
      case 'add':
        return await add(ctx, rest);
      case 'list':
        return list(ctx.store, rest);
      case 'show':
        return show(ctx.store, rest[0]);
      case 'edit':
        return edit(ctx.store, ctx.paths.root, rest[0]);
      case 'remove':
        return await remove(ctx, rest);
      default:
        throw new CliError(`알 수 없는 하위 명령: project ${sub}\n\n${PROJECT_HELP}`);
    }
  } finally {
    ctx.store.close();
  }
}

export { projectIdFrom };

async function add(ctx: Context, argv: string[]): Promise<number> {
  const { store } = ctx;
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
      'desktop-app': { type: 'string' },
      'config-file': { type: 'string' },
      json: { type: 'boolean' },
      'no-suggest': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
    },
  });
  if (!values['dev-server'] !== !values['dev-url']) throw new CliError('--dev-server와 --dev-url은 함께 지정하세요');
  const options = values.setup !== undefined || (values.check?.length ?? 0) > 0 || values['dev-server'] !== undefined || values['desktop-app'] !== undefined;
  const fromFile = values['config-file'];
  if (fromFile !== undefined && (options || values.completion !== undefined || values['default-branch'] !== undefined)) {
    throw new CliError('--config-file은 설정 옵션(--setup, --check, --dev-server, --desktop-app, --completion, --default-branch)과 함께 쓸 수 없습니다. 파일에 적으세요');
  }
  const manual = options || fromFile !== undefined;
  // 제안은 사람이 확인해야 등록한다: JSON으로 내보낼 곳에는 확인을 물을 수 없다
  if (values.json && !manual && !values['no-suggest']) throw new CliError('--json은 설정(--config-file 등)이나 --no-suggest와 함께 쓰세요');
  // 검사 규칙은 엔진의 것 (앱과 같다). 제안을 받기 전에 저장소와 ID를 먼저 본다
  const target = registrationTarget(positionals[0] ?? process.cwd());
  const draft = asCli(() => inspectRepo(store, target.dir));
  if (draft.existing) throw new CliError(`이미 등록된 저장소입니다: ${draft.existing} (hq project edit ${draft.existing})`);
  const repo = draft.repoPath;
  const id = values.id ?? draft.id;
  const idProblem = projectIdProblem(store, id);
  if (idProblem) throw new CliError(idProblem);
  const completion = values.completion ? { completion: values.completion } : {};
  // 터미널이 아니면 제안을 보여 주고 물을 수 없다. 사용 한도를 쓰기 전에 거절한다 (사람이 확인하지 않은 명령이 등록되지 않게)
  if (!manual && !values['no-suggest'] && values.yes !== true && process.stdin.isTTY !== true) {
    throw new CliError(
      '터미널이 아니라 Claude 제안을 확인받을 수 없어 등록하지 않았습니다. 설정을 --config-file이나 --setup·--check로 주거나(빈 설정: --no-suggest), 제안을 확인 없이 그대로 등록하려면 --yes를 붙이세요',
    );
  }
  let config: ProjectConfig;
  let defaultBranch = values['default-branch'];
  if (fromFile !== undefined) {
    const file = readConfigFile(fromFile);
    config = parseConfig(file.config);
    defaultBranch = file.defaultBranch;
  } else if (manual || values['no-suggest']) {
    const checks = (values.check ?? []).map((c) => {
      const i = c.indexOf('=');
      if (i <= 0) throw new CliError(`--check는 <이름>=<명령> 형식: ${c}`);
      return { name: c.slice(0, i).trim(), command: c.slice(i + 1).trim() };
    });
    config = parseConfig({
      setupCommand: values.setup ?? null,
      checks,
      ...(values['dev-server'] ? { devServer: { command: values['dev-server'], url: values['dev-url'] } } : {}),
      ...(values['desktop-app'] ? { desktopApp: { command: values['desktop-app'] } } : {}),
      ...completion,
    });
  } else {
    const picked = await suggestAndConfirm(ctx, repo, id, values.yes === true);
    if (picked === 'quit') {
      console.log('등록하지 않았습니다.');
      return 1;
    }
    config = parseConfig({ ...picked, ...completion });
  }

  const project = asCli(() => registerProject(store, { repoPath: repo, id, ...(defaultBranch ? { defaultBranch } : {}), config }));
  const noChecks = '정해진 검사가 없습니다. 검사 없이는 검증자가 코드만 읽고 판정합니다 (hq project edit로 추가).';
  const fromWorktree = target.from ? `연결된 작업 사본(${target.from}) 대신 원래 저장소를 등록했습니다: ${project.repoPath}` : '';
  if (values.json) {
    // stdout에는 JSON만
    console.log(JSON.stringify(project, null, 2));
    if (fromWorktree) console.error(fromWorktree);
    if (config.checks.length === 0) console.error(`! ${noChecks}`);
    return 0;
  }
  if (fromWorktree) console.log(`\n${fromWorktree}`);
  console.log(`\n프로젝트 ${project.id}를 등록했습니다.\n`);
  printProject(project);
  if (config.checks.length === 0) console.log(`\n! ${noChecks}`);
  return 0;
}

/** 등록할 폴더. 연결된 작업 사본(git worktree) 안이면 원래 저장소 (hq submit이 거래처를 찾는 것과 같게: 작업 사본은 지워지고, 머지는 원래 저장소에서 한다) */
function registrationTarget(dir: string): { dir: string; from?: string } {
  if (!isGitRepo(dir)) return { dir };
  const here = path.resolve(repoRoot(dir));
  const main = mainRepoRoot(dir);
  return main && main !== here ? { dir: main, from: here } : { dir };
}

/** --config-file: hq project edit과 같은 모양 ({ defaultBranch?, ...설정 }). 모르는 칸은 거절한다 (스키마는 모르는 칸을 조용히 버려서, 이름을 틀리면 빈 설정으로 등록된다) */
function readConfigFile(file: string): { config: Record<string, unknown>; defaultBranch?: string } {
  let raw: unknown;
  try {
    const text = readFileSync(file, 'utf8');
    // 메모장·PowerShell 5.1이 붙이는 BOM은 떼고 읽는다
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw new CliError(`설정 파일을 읽지 못했습니다: ${file}\n  ${(e as Error).message}`);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new CliError(`설정 파일은 JSON 객체여야 합니다: ${file}`);
  const { defaultBranch, ...config } = raw as Record<string, unknown>;
  const known = new Set(Object.keys(ProjectConfigSchema.shape));
  const unknown = Object.keys(config).filter((k) => !known.has(k));
  if (unknown.length) throw new CliError(`설정 파일에 모르는 칸이 있습니다: ${unknown.join(', ')}\n  쓸 수 있는 칸: defaultBranch, ${[...known].join(', ')}`);
  if (defaultBranch !== undefined && defaultBranch !== null && (typeof defaultBranch !== 'string' || !defaultBranch.trim())) {
    throw new CliError('설정 파일의 defaultBranch는 브랜치 이름(문자열)이어야 합니다');
  }
  return { config, ...(typeof defaultBranch === 'string' ? { defaultBranch: defaultBranch.trim() } : {}) };
}

type PartialConfig = Pick<ProjectConfig, 'setupCommand' | 'checks' | 'devServer' | 'desktopApp'>;

/** Claude 제안을 받아 보여 주고, 사람이 고른 설정을 돌려준다. 제안을 받지 못하면 빈 설정 */
async function suggestAndConfirm(ctx: Context, repo: string, id: string, accept: boolean): Promise<PartialConfig | 'quit'> {
  const empty: PartialConfig = { setupCommand: null, checks: [], devServer: null, desktopApp: null };
  console.log('Claude가 저장소를 읽고 설정을 제안합니다 (읽기 전용, 보통 1~3분)…');
  const adapters = cliAdapters(ctx);
  const logDir = path.join(ctx.paths.root, 'project-suggest', `${id}-${Date.now()}`);
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.once('SIGINT', onSigint);
  let r;
  try {
    r = await suggestProjectConfig({ adapter: adapters['claude-code'], repo, logDir, signal: controller.signal, onEvent: printActivity(repo) });
  } finally {
    process.off('SIGINT', onSigint);
  }
  if (!r.ok) {
    if (controller.signal.aborted) return 'quit';
    console.log(`\n! 제안을 받지 못했습니다: ${r.error}\n  빈 설정으로 등록합니다. 기록: ${logDir}`);
    return empty;
  }
  const s = r.suggestion;
  await showSuggestion(s);
  const config: PartialConfig = { setupCommand: s.setupCommand, checks: s.checks.map(({ name, command }) => ({ name, command })), devServer: s.devServer, desktopApp: s.desktopApp };
  if (accept) {
    console.log('\n(제안대로 등록)');
    return config;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const c = (await rl.question('\n[a] 이대로 등록  [e] 편집기로 고쳐서 등록  [n] 제안 없이(빈 설정) 등록  [q] 등록하지 않기\n> ')).trim().toLowerCase();
      if (c === 'a') return config;
      if (c === 'n') return empty;
      if (c === 'q') return 'quit';
      if (c === 'e') {
        rl.pause();
        const edited = editConfig(ctx.paths.root, id, config);
        rl.resume();
        if (edited) return edited;
        continue;
      }
      console.log('a, e, n, q 중에서 고르세요');
    }
  } finally {
    rl.close();
  }
}

function printActivity(repo: string): (e: AgentEvent) => void {
  let last = '';
  return (e) => {
    const detail = e.type === 'tool' && e.status === 'started' ? [e.name, e.detail].filter(Boolean).join(' ') : e.type === 'activity' ? (e.detail ?? '') : '';
    if (!detail) return;
    // 저장소 안의 경로는 상대 경로로
    let text = detail;
    for (const r of [repo, repo.replaceAll('/', '\\')]) text = text.replaceAll(`${r}\\`, '').replaceAll(`${r}/`, '').replaceAll(r, '.');
    const line = `  · ${text}`.slice(0, 120);
    if (line !== last) console.log(line);
    last = line;
  };
}

async function showSuggestion(s: ProjectSuggestionResult): Promise<void> {
  console.log(`\n제안${s.model ? ` (${s.model})` : ''}`);
  console.log(`  설치 명령: ${s.setupCommand ?? '(없음)'}`);
  if (s.checks.length === 0) console.log('  검사: (없음)');
  for (const c of s.checks) console.log(`  검사 ${c.name}: ${c.command}${c.why ? `\n      ${c.why}` : ''}`);
  if (s.devServer) {
    console.log(`  개발 서버: ${s.devServer.command}\n      주소 ${s.devServer.url}`);
    if (await portInUse(s.devServer.url)) console.log('      ! 지금 그 포트를 다른 프로그램이 쓰고 있습니다. 검증할 때 이 포트가 비어 있어야 합니다');
  } else console.log(`  개발 서버: (없음${s.desktopApp ? '' : ', E2E 검증을 하지 않음'})`);
  if (s.desktopApp) console.log(`  데스크톱 앱: ${s.desktopApp.command}\n      감정할 때마다 첫 창을 찍어 감정사에게 보여 줍니다${s.devServer ? '' : '. e2e 기준은 이 앱을 띄워 조작해 확인합니다'}`);
  if (s.notes) console.log(`  메모: ${s.notes}`);
  for (const d of s.dropped) console.log(`  ! 뺀 항목 — ${d}`);
}

/** 제안을 편집기로 고친다. 비우면 null(다시 고르기) */
function editConfig(appRoot: string, id: string, config: PartialConfig): PartialConfig | null {
  const file = path.join(appRoot, 'tmp', `project-${id}-suggest.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  for (;;) {
    openEditor(file);
    const text = readFileSync(file, 'utf8');
    if (!text.trim()) return null;
    try {
      const c = parseConfig(JSON.parse(text));
      return { setupCommand: c.setupCommand, checks: c.checks, devServer: c.devServer, desktopApp: c.desktopApp };
    } catch (e) {
      console.error(e instanceof CliError ? e.message : `JSON이 올바르지 않습니다: ${(e as Error).message}`);
      console.error('편집기를 다시 엽니다. 그만두려면 파일 내용을 모두 지우고 저장하세요.');
    }
  }
}

function parseConfig(v: unknown): ProjectConfig {
  return asCli(() => checkProjectConfig(v));
}

/** 엔진이 받은 값을 거절하면(ProjectInputError) 그 글 그대로 CLI 오류로 */
function asCli<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof ProjectInputError) throw new CliError(e.message);
    throw e;
  }
}

export interface ProjectListItem {
  id: string;
  name: string;
  repoPath: string;
  defaultBranch: string;
  config: {
    checks: string[];
    hasDevServer: boolean;
    completion: ProjectConfig['completion'];
  };
}

export function projectListItem(p: Project): ProjectListItem {
  return {
    id: p.id,
    name: p.name,
    repoPath: p.repoPath,
    defaultBranch: p.defaultBranch,
    config: {
      checks: p.config.checks.map(({ name }) => name),
      hasDevServer: p.config.devServer !== null,
      completion: p.config.completion,
    },
  };
}

function list(store: Store, argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean' } } });
  const all = store.listProjects();
  if (values.json) {
    console.log(JSON.stringify(all.map(projectListItem), null, 2));
    return 0;
  }
  if (all.length === 0) console.log('등록된 프로젝트가 없습니다. 대상 저장소에서 hq project add를 실행하세요.');
  const width = Math.max(16, ...all.map((p) => displayWidth(p.id)));
  for (const p of all) console.log(`${padDisplay(p.id, width)}  ${p.repoPath}  (기본 브랜치 ${p.defaultBranch}, 검사 ${p.config.checks.length}개)`);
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

/** 프로젝트와 그 의뢰 기록을 앱에서 지운다. 끝나지 않은 의뢰가 있으면 거절한다 */
async function remove(ctx: Context, argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, options: { yes: { type: 'boolean', default: false } }, allowPositionals: true });
  const id = positionals[0];
  if (!id) throw new CliError('지울 프로젝트 ID를 지정하세요 (hq project list)');
  const p = ctx.store.getProject(id);
  if (!p) throw new CliError(`프로젝트가 없습니다: ${id}`);
  const blockers = projectRemovalBlockers(ctx.store, id);
  if (blockers.length) throw new CliError(`끝나지 않은 의뢰 ${blockers.length}건이 있어 지울 수 없습니다: ${blockers.map((r) => `${r.id}(${r.status})`).join(', ')}
  hq cancel <실행 ID>로 철회하거나 끝낸 뒤에 다시 하세요`);
  const count = ctx.store.listRuns({ projectId: id, limit: 100_000 }).length;
  console.log(`프로젝트 ${p.id} (${p.repoPath})와 의뢰 기록 ${count}건을 앱에서 지웁니다. 저장소 폴더와 브랜치는 그대로 둡니다.`);
  if (!values.yes) {
    if (!process.stdin.isTTY) throw new CliError('터미널이 아니면 --yes를 붙여 주세요');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question('지울까요? [y/N] ')).trim().toLowerCase();
    rl.close();
    if (answer !== 'y' && answer !== 'yes') {
      console.log('지우지 않았습니다.');
      return 1;
    }
  }
  const r = removeProject(ctx.store, ctx.paths, id);
  console.log(`지웠습니다: 의뢰 ${r.runs}건, 남아 있던 작업 사본 ${r.worktrees}개`);
  for (const w of r.warnings) console.log(`! ${w}`);
  return 0;
}

function printProject(p: Project): void {
  const naming = p.config.branch ? describeNaming(p.config.branch) : '길드 설정 따르기';
  console.log(`ID: ${p.id}\n저장소: ${p.repoPath}\n기본 브랜치: ${p.defaultBranch}\n브랜치 이름: ${naming}\n설정:\n${JSON.stringify(p.config, null, 2)}`);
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
      // 편집기에 보여 준 설정 전체를 받으므로 통째로 바꾼다 (지운 항목은 기본값)
      const updated = asCli(() => updateProjectSettings(store, p.id, { config: rest, ...(branch ? { defaultBranch: branch } : {}) }, 'replace'));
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
