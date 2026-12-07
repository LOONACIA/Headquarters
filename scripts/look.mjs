// 숨긴 앱으로 화면 보기: 창을 띄우지 않고(HQ_HIDDEN=1) 가짜 길드원으로 데스크톱 앱을 열어 스크린샷과 화면 오류를 남긴다.
// 화면을 고친 뒤 확인하거나 화면 버그를 재현할 때 쓴다 (스킬 글: .claude/skills/hidden-app/SKILL.md). 빌드는 npm run look이 먼저 한다.
// usage: node scripts/look.mjs [--out <폴더>] [--steps <모듈.mjs>] [--real [--source <앱 데이터 폴더>]] [--size 1100x700] [--delay <ms>] [--keep]
//   --steps   화면을 조작하는 모듈: export default async function (ctx) { ... }. 없으면 첫 화면 한 장
//   --real    길드장 앱 기록의 사본으로 연다. 원본은 읽기만 한다 (copyRealHome 주석)
//   --size    창 안쪽 크기 (기본은 앱의 기본 창 1480x920. 앱의 가장 작은 창은 1100x700)
//   --keep    임시 폴더(앱 데이터, 저장소 복제)를 지우지 않는다. --out을 주지 않으면 스크린샷이 그 안에 있어서 늘 남긴다
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';
import { isTerminal } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    steps: { type: 'string' },
    real: { type: 'boolean', default: false },
    source: { type: 'string' },
    size: { type: 'string' },
    delay: { type: 'string', default: '600' },
    keep: { type: 'boolean', default: false },
  },
});
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const desktop = path.join(ROOT, 'packages', 'desktop');

// 고치기 전 빌드를 보고 "고쳐졌다"고 하지 않게: 소스가 빌드보다 새로우면 멈춘다
function newestMtime(dir) {
  let t = 0;
  if (!existsSync(dir)) return t;
  for (const rel of readdirSync(dir, { recursive: true })) {
    const s = statSync(path.join(dir, rel));
    if (s.isFile()) t = Math.max(t, s.mtimeMs);
  }
  return t;
}
const stale = ['core', 'adapters', 'service', 'desktop'].filter((p) => newestMtime(path.join(ROOT, 'packages', p, 'src')) > newestMtime(path.join(ROOT, 'packages', p, 'dist')));
if (stale.length) {
  console.error(`빌드가 소스보다 오래되었습니다 (${stale.join(', ')}). npm run look -- ... 으로 부르거나 npm run build를 먼저 하세요.`);
  process.exit(2);
}
const size = values.size ? values.size.split('x').map(Number) : null;
if (size && (size.length !== 2 || size.some((x) => !Number.isFinite(x) || x <= 0))) {
  console.error(`--size 형식: 1100x700 (${values.size})`);
  process.exit(2);
}

const work = mkdtempSync(path.join(os.tmpdir(), 'hq-look-'));
const home = path.join(work, 'home');
const out = values.out ? path.resolve(values.out) : path.join(work, 'shots');
mkdirSync(home, { recursive: true });
mkdirSync(out, { recursive: true });

function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

/** 원본 객체를 빌려 쓰는 복제. 원본의 브랜치를 모두 로컬 브랜치로 옮기고, 원격은 지운다 (사본에서 밀어 넣어도 원본·GitHub에 닿지 않게) */
function cloneShared(repo, dst, defaultBranch) {
  if (!existsSync(repo)) {
    console.warn(`  저장소가 없습니다: ${repo} (이 거래처의 변경 탭은 비어 보입니다)`);
    return false;
  }
  mkdirSync(path.dirname(dst), { recursive: true });
  const r = git(work, ['clone', '--quiet', '--shared', '--', repo, dst]);
  if (r.status !== 0) {
    console.warn(`  저장소 복제 실패: ${repo}: ${r.stderr.trim()}`);
    return false;
  }
  git(dst, ['fetch', '--quiet', '--update-head-ok', 'origin', '+refs/heads/*:refs/heads/*']);
  git(dst, ['remote', 'remove', 'origin']);
  git(dst, ['checkout', '--quiet', defaultBranch]);
  return true;
}

/**
 * 길드장 앱 기록의 사본 (--real). 원본은 읽기만 한다.
 * - 기록(hq.db): VACUUM INTO로 한 시점의 사본. 길드장 앱이 열려 있어도 된다
 * - 의뢰 폴더(runs/): 감정서 스크린샷·검사 기록을 사본의 HQ_HOME에서 읽으므로 복사한다
 * - 거래처 저장소: 기록에는 원본 저장소의 절대 경로가 있다. 그대로 두면 사본에서 붙인 의뢰·결재·머지가 원본 저장소에 브랜치를 만들고 머지한다.
 *   그래서 원본 객체를 빌려 쓰는 복제(git clone --shared, 원격 없음)로 바꾼다. 변경 탭은 커밋을 그대로 읽는다
 * - 작업 사본 경로: 임시 폴더 아래로 바꾼다 (원본 작업 사본은 건드리지 않는다)
 */
function copyRealHome(source) {
  const db = path.join(source, 'hq.db');
  if (!existsSync(db)) throw new Error(`기록이 없습니다: ${db}`);
  const src = new Database(db, { readonly: true, fileMustExist: true });
  try {
    src.prepare('VACUUM INTO ?').run(path.join(home, 'hq.db'));
  } finally {
    src.close();
  }
  if (existsSync(path.join(source, 'runs'))) cpSync(path.join(source, 'runs'), path.join(home, 'runs'), { recursive: true });
  const copy = new Database(path.join(home, 'hq.db'));
  try {
    const projects = copy.prepare('SELECT id, repo_path, default_branch FROM projects').all();
    const repos = projects.map((p) => {
      const dst = path.join(work, 'repos', p.id);
      return { id: p.id, repo: cloneShared(p.repo_path, dst, p.default_branch) ? dst : path.join(work, 'missing', p.id) };
    });
    const runs = copy.prepare('SELECT id, status, goal, worktree_path FROM runs').all();
    copy.transaction(() => {
      const setRepo = copy.prepare('UPDATE projects SET repo_path = ? WHERE id = ?');
      for (const r of repos) setRepo.run(r.repo, r.id);
      const setWorktree = copy.prepare('UPDATE runs SET worktree_path = ? WHERE id = ?');
      for (const r of runs) if (r.worktree_path) setWorktree.run(path.join(home, 'worktrees', path.basename(path.dirname(r.worktree_path)), path.basename(r.worktree_path)), r.id);
      copy.prepare("DELETE FROM settings WHERE key = 'desktop.alive'").run();
    })();
    const open = runs.filter((r) => !isTerminal(r.status));
    console.log(`사본: 거래처 ${projects.length}곳(저장소는 복제), 의뢰 ${runs.length}건, 끝나지 않은 의뢰 ${open.length}건`);
    for (const r of open) console.log(`  ${r.id} ${r.status}: ${r.goal.split('\n')[0].slice(0, 60)}`);
    if (open.length) console.log('  끝나지 않은 의뢰는 사본의 앱이 가짜 길드원으로 이어 가려 한다. 작업 사본이 없어 실패하거나 상태가 바뀔 수 있다 (원본에는 닿지 않음).');
  } finally {
    copy.close();
  }
}

if (values.real) {
  const source = path.resolve(values.source ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Headquarters'));
  try {
    copyRealHome(source);
  } catch (e) {
    console.error(`기록 사본을 만들지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    process.exit(2);
  }
}

// 이 컴퓨터의 gh 로그인·git 이름·Claude Code 설정을 쓰지 않게 (사본에서 PR을 만들거나 스킬 설치 단추가 ~/.claude를 건드리지 않게)
const ghDir = path.join(work, 'gh-config');
mkdirSync(ghDir, { recursive: true });
const gitGlobal = path.join(work, 'gitconfig');
writeFileSync(gitGlobal, '[user]\n\tname = HQ Look\n\temail = hq-look@example.invalid\n');
const env = {
  ...process.env,
  HQ_HOME: home,
  HQ_HIDDEN: '1',
  HQ_QUIET: '1',
  HQ_FAKE_AGENTS: '1',
  HQ_FAKE_DELAY_MS: values.delay,
  GH_CONFIG_DIR: ghDir,
  GIT_CONFIG_GLOBAL: gitGlobal,
  CLAUDE_CONFIG_DIR: path.join(work, 'claude-config'),
};
delete env.ELECTRON_RUN_AS_NODE;

const errors = [];
const shots = [];
const temps = [];
let n = 0;

async function ready(page) {
  await page.waitForSelector('.titlebar .brand', { timeout: 30_000 });
  await page.waitForSelector('.run-list', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(500);
}

let exitCode = 0;
const app = await electron.launch({ executablePath: electronPath, args: [desktop], env, timeout: 60_000 });
try {
  const page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await ready(page);

  /** 조작 모듈에 넘기는 것. page·app은 Playwright 객체 그대로 */
  const ctx = {
    app,
    page,
    home,
    out,
    log: (m) => console.log(m),
    wait: (ms) => page.waitForTimeout(ms),
    /** 스크린샷: 결과 폴더에 번호를 붙여 저장하고 경로를 돌려준다. { selector }를 주면 그 요소만 */
    async shot(name, o = {}) {
      const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}.png`);
      const { selector, ...rest } = o;
      if (selector) await page.locator(selector).first().screenshot({ ...rest, path: file });
      else await page.screenshot({ ...rest, path: file });
      shots.push(file);
      console.log(`스크린샷 ${file}`);
      return file;
    },
    /** 백엔드 메서드 호출 (packages/service/src/protocol/rpc.ts의 이름과 인자) */
    call: (method, params = {}) => page.evaluate(([m, p]) => window.hq.call(m, p), [method, params]),
    /** 다음 폴더 선택 창이 이 폴더를 고른 것으로 (진짜 창은 숨긴 앱에서도 뜬다) */
    pickFolder: (dir) =>
      app.evaluate(({ dialog }, d) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] });
      }, dir),
    /** 임시 git 저장소 (main에 첫 커밋). 끝나면 지운다 */
    makeRepo(files = { 'README.md': '# 샘플 앱\n', 'package.json': `${JSON.stringify({ name: 'sample', private: true, scripts: { test: 'node --test', dev: 'vite' } }, null, 2)}\n` }) {
      const t = makeTempRepo(files, { prefix: 'hq-look-repo-' });
      temps.push(t);
      return t.repo;
    },
    /** 거래처 등록을 백엔드로 바로 하고 화면을 다시 읽는다 (등록 창을 볼 게 아니면 이쪽이 빠름) */
    async addProject(repo, config = { checks: [{ name: 'test', command: 'node --test' }] }) {
      const p = await ctx.call('projects.add', { repoPath: repo, config });
      await ctx.reload();
      return p;
    },
    async reload() {
      await page.reload();
      await ready(page);
    },
    /** 창 안쪽 크기 바꾸기 (앱의 가장 작은 창 1100x700보다 작게는 안 됨) */
    async size(w, h) {
      await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0]?.setContentSize(cw, ch), [w, h]);
      await page.waitForTimeout(300);
    },
  };

  if (size) await ctx.size(size[0], size[1]);
  try {
    if (values.steps) {
      const mod = await import(pathToFileURL(path.resolve(values.steps)).href);
      if (typeof mod.default !== 'function') throw new Error(`${values.steps}: export default async function (ctx) { ... } 가 없습니다`);
      await mod.default(ctx);
      if (!shots.length) await ctx.shot('end');
    } else {
      await ctx.shot('start');
    }
  } catch (e) {
    exitCode = 1;
    console.error(`조작 실패: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    await ctx.shot('failed').catch(() => {});
  }
} finally {
  await app.close().catch(() => {});
}

console.log(`\n스크린샷 ${shots.length}장: ${out}`);
if (errors.length) {
  exitCode = 1;
  console.log(`화면 오류 ${errors.length}건:`);
  for (const e of errors.slice(0, 20)) console.log(`  ${e}`);
} else {
  console.log('화면 오류 없음');
}
for (const t of temps) if (!values.keep) t.cleanup();
if (values.keep || !values.out) console.log(`임시 폴더(앱 데이터${values.real ? ', 저장소 복제' : ''}): ${work}`);
else {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    console.warn(`임시 폴더를 지우지 못했습니다: ${work} (${e instanceof Error ? e.message : String(e)})`);
  }
}
process.exit(exitCode);
