// 숨긴 앱으로 화면 보기: 창을 띄우지 않고(HQ_HIDDEN=1) 가짜 에이전트로 데스크톱 앱을 열어 스크린샷과 화면 오류를 남긴다.
// 화면을 고친 뒤 확인하거나 화면 버그를 재현할 때 쓴다 (스킬 글: .agents/skills/hidden-app/SKILL.md). 빌드는 npm run look이 먼저 한다.
// usage: node scripts/look.mjs [--out <폴더>] [--steps <모듈.mjs>] [--real [--source <앱 데이터 폴더>]] [--size 1100x700] [--delay <ms>] [--window] [--keep]
//   --steps   화면을 조작하는 모듈: export default async function (ctx) { ... }. 없으면 첫 화면 한 장
//   --real    길드장 앱 기록의 사본으로 연다. 원본은 읽기만 한다 (copyRealHome 주석)
//   --size    창 안쪽 크기 (기본은 앱의 기본 창 1480x920. 앱의 가장 작은 창은 1100x700)
//   --window  숨긴 앱 대신 보이는 창으로 띄우되, 사용자 화면이 아닌 숨은 데스크톱에서 (Windows만). Windows가 그리는 창 틀과
//             창 단추(최소화·최대화·닫기)까지 찍고 UI Automation으로 누른다(ctx.win). 첫 그림은 창 전체. 트레이·알림·작업 표시줄은 여전히 못 본다
//   --keep    임시 폴더(앱 데이터, 저장소 복제)를 지우지 않는다. --out을 주지 않으면 스크린샷이 그 안에 있어서 늘 남긴다
//             (강제로 끝나 숨긴 앱이 남았으면 다음 look이 앱만 끝내고 폴더는 남긴다)
// 종료 코드: 0 끝남, 1 조작 실패나 화면 오류, 2 준비 실패(오래된 빌드, 기록 사본, 앱 띄우기)
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';
import { isTerminal, jobLauncher, uiaHelper } from '@hq/core';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    steps: { type: 'string' },
    real: { type: 'boolean', default: false },
    source: { type: 'string' },
    size: { type: 'string' },
    delay: { type: 'string', default: '600' },
    keep: { type: 'boolean', default: false },
    window: { type: 'boolean', default: false },
  },
});
if (values.window && process.platform !== 'win32') {
  console.error('--window는 Windows에서만 됩니다 (숨은 데스크톱)');
  process.exit(2);
}
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const pkg = (...p) => path.join(ROOT, 'packages', ...p);
const TMP = os.tmpdir();

/** 가장 새 수정 시각. 폴더면 그 안의 모든 파일. 없거나 지워지는 중인 파일은 건너뛴다 (다른 빌드가 dist를 비우는 중일 수 있음) */
function newest(...targets) {
  let t = 0;
  const see = (f) => {
    try {
      const s = statSync(f);
      if (s.isFile()) t = Math.max(t, s.mtimeMs);
      return s.isDirectory();
    } catch {
      return false;
    }
  };
  for (const target of targets) {
    if (!see(target)) continue;
    let rels = [];
    try {
      rels = readdirSync(target, { recursive: true });
    } catch {
      continue;
    }
    for (const rel of rels) see(path.join(target, rel));
  }
  return t;
}

// 고치기 전 빌드를 보고 "고쳐졌다"고 하지 않게: 소스가 빌드보다 새로우면 멈춘다.
// tsc 출력(패키지마다 dist)과 화면 묶음(vite, desktop/dist/renderer)은 따로 나온다. 화면 묶음은 desktop·service·core 소스를 가져다 쓴다
const stale = ['core', 'adapters', 'service'].filter((p) => newest(pkg(p, 'src')) > newest(pkg(p, 'dist')));
const DESKTOP_TSC = ['main', 'shared', 'preload'];
if (newest(...DESKTOP_TSC.map((d) => pkg('desktop', 'src', d))) > newest(...DESKTOP_TSC.map((d) => pkg('desktop', 'dist', d)), pkg('desktop', 'dist', '.tsbuildinfo'))) stale.push('desktop');
if (newest(pkg('desktop', 'src'), pkg('service', 'src'), pkg('core', 'src')) > newest(pkg('desktop', 'dist', 'renderer'))) stale.push('desktop 화면 묶음');
if (stale.length) {
  console.error(`빌드가 소스보다 오래되었습니다 (${stale.join(', ')}). npm run look -- ... 으로 부르거나 npm run build를 먼저 하세요.`);
  process.exit(2);
}
const size = values.size ? values.size.split('x').map(Number) : null;
if (size && (size.length !== 2 || size.some((x) => !Number.isFinite(x) || x <= 0))) {
  console.error(`--size 형식: 1100x700 (${values.size})`);
  process.exit(2);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

/**
 * 강제로 끝난 look(도구 시간 초과 등)이 남긴 숨긴 앱을 끝내고, 임시 폴더(기록 사본 포함)를 치운다.
 * look.json이 남아 있고 그 look 프로세스가 없는 폴더만 본다 (정상으로 끝나며 폴더를 남길 때는 look.json을 지운다).
 * 폴더를 남기기로 한 실행(--keep, --out 없음: 그림이 그 안에 있음)은 앱만 끝내고 폴더는 남긴다.
 * 숨긴 앱의 하위 프로세스(렌더러·GPU) 명령줄에는 --user-data-dir=<HQ_HOME>\electron이 있고, 그 부모가 Electron 주 프로세스다.
 * 경로로 찾으므로 같은 electron.exe로 도는 길드장 앱은 건드리지 않는다
 */
function sweepLeftovers() {
  const dead = [];
  for (const name of readdirSync(TMP)) {
    if (!name.startsWith('hq-look-')) continue;
    try {
      const rec = JSON.parse(readFileSync(path.join(TMP, name, 'look.json'), 'utf8'));
      if (!alive(rec.look)) dead.push({ dir: path.join(TMP, name), keep: rec.keep === true });
    } catch {
      // look.json이 없음: 정상으로 끝나며 남긴 폴더이거나, look.json을 쓰기 전 판의 look이 남긴 것
    }
  }
  if (!dead.length) return;
  // Windows PowerShell은 파이프로 내보낼 때 OEM 코드 페이지(한국어 Windows는 CP949)로 쓴다. 한글 경로를 맞게 읽으려면 UTF-8로 내보내게 한다
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CommandLine }"], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20, timeout: 20_000 });
  const rows = (ps.stdout ?? '').split(/\r?\n/).flatMap((line) => {
    const m = /^(\d+) (\d+) (\S+) ?(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), name: m[3].toLowerCase(), cmd: m[4].toLowerCase() }] : [];
  });
  const isElectron = (pid) => rows.some((p) => p.pid === pid && p.name === 'electron.exe');
  const userDataDir = (cmd) => /--user-data-dir=(?:"([^"]*)"|(\S+))/.exec(cmd)?.slice(1).find(Boolean);
  for (const { dir, keep } of dead) {
    // 그 경로를 검색하는 셸 같은 남의 프로세스를 잡지 않게: electron.exe의 --user-data-dir 값이 이 폴더이고 부모도 electron.exe인 것만
    const target = path.join(dir, 'home', 'electron').toLowerCase();
    const mains = [...new Set(rows.filter((p) => p.name === 'electron.exe' && userDataDir(p.cmd) === target && isElectron(p.ppid)).map((p) => p.ppid))];
    for (const pid of mains) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    const procs = mains.length ? ` (숨긴 앱 프로세스 ${mains.join(', ')})` : '';
    try {
      if (keep) {
        rmSync(path.join(dir, 'look.json'), { force: true });
        console.log(`지난 look이 남긴 숨긴 앱을 끝냈습니다. 폴더는 남깁니다: ${dir}${procs}`);
      } else {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
        console.log(`지난 look이 남긴 것을 치웠습니다: ${dir}${procs}`);
      }
    } catch (e) {
      console.warn(`지난 look이 남긴 폴더를 지우지 못했습니다: ${dir} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}

function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

sweepLeftovers();
const work = mkdtempSync(path.join(TMP, 'hq-look-'));
const MARK = path.join(work, 'look.json');
const KEEP_WORK = values.keep || !values.out;
writeFileSync(MARK, JSON.stringify({ look: process.pid, started: Date.now(), keep: KEEP_WORK }));
const home = path.join(work, 'home');
const out = values.out ? path.resolve(values.out) : path.join(work, 'shots');
// 받은 파일 폴더. 결과 폴더에 원래 있던 폴더(Windows는 대소문자를 가리지 않아 Downloads도)와 겹치지 않는 이름
const downloads = path.join(out, 'look-downloads');
const madeDownloads = !existsSync(downloads);
mkdirSync(home, { recursive: true });
mkdirSync(downloads, { recursive: true });
// 같은 결과 폴더를 다시 쓰면 지난 그림이 이번 것처럼 섞인다. 지난 실행이 만든 파일만 지운다 (폴더는 지우지 않는다)
const MANIFEST = path.join(out, 'look-files.txt');
if (existsSync(MANIFEST)) {
  for (const rel of readFileSync(MANIFEST, 'utf8').split('\n').filter(Boolean)) {
    const f = path.resolve(out, rel);
    if (!f.startsWith(out + path.sep)) continue;
    try {
      if (statSync(f).isFile()) rmSync(f);
    } catch {
      // 이미 없음
    }
  }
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
 * - 프로세스 기록: 지운다. 사본 앱은 써 보기 pid 파일(runs/<id>/try-out/pid.json)을 "남은 써 보기"로 보고 열자마자 끝내고,
 *   lease를 넘겨받은 의뢰의 에이전트 pid(attempts.pid)를 "남은 에이전트"로 보고 끝낸다. 그대로 두면 길드장 앱이 돌리는 진짜 프로세스가 죽는다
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
  const isPidFile = (f) => path.basename(f) === 'pid.json' && path.basename(path.dirname(f)) === 'try-out';
  if (existsSync(path.join(source, 'runs'))) cpSync(path.join(source, 'runs'), path.join(home, 'runs'), { recursive: true, filter: (f) => !isPidFile(f) });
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
      copy.prepare('UPDATE attempts SET pid = NULL').run();
      copy.prepare('UPDATE runs SET owner_pid = NULL, heartbeat_at = NULL').run();
      copy.prepare("DELETE FROM settings WHERE key = 'desktop.alive'").run();
    })();
    const open = runs.filter((r) => !isTerminal(r.status));
    console.log(`사본: 거래처 ${projects.length}곳(저장소는 복제), 의뢰 ${runs.length}건, 끝나지 않은 의뢰 ${open.length}건`);
    for (const r of open) console.log(`  ${r.id} ${r.status}: ${r.goal.split('\n')[0].slice(0, 60)}`);
    if (open.length) console.log('  끝나지 않은 의뢰는 사본의 앱이 가짜 에이전트로 이어 가려 한다. 작업 사본이 없어 실패하거나 상태가 바뀔 수 있다 (원본에는 닿지 않음).');
  } finally {
    copy.close();
  }
}

const errors = [];
const shots = [];
let n = 0;
let repoN = 0;
let exitCode = 0;
let app = null;
let uia = null;
/** 이번 실행에서 다 받은 파일 이름 */
let got = [];

/**
 * --window: Playwright는 Electron 대신 이 감싸개를 띄운다 (Playwright가 붙이는 --inspect 같은 인자는 버림).
 * 감싸개는 작업 개체 도우미(hq-job)를 띄우고, 도우미가 숨은 데스크톱에서 Electron을 띄운다. Electron의 표준 오류(디버거 주소)는 그대로 Playwright로 간다.
 * 도우미는 표준 입력이 끝나면 앱을 끄는데 Playwright는 표준 입력을 비워 주므로, 감싸개가 파이프를 열어 둔다.
 * look이 강제로 끝나면(Playwright가 정리하지 못함) 감싸개가 알아채고 파이프를 닫아 앱을 끈다
 */
const JOB_WRAP = `import { spawn } from 'node:child_process';
const p = spawn(process.env.LOOK_JOB_EXE, [], { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
p.on('error', (e) => { console.error('hq-job: ' + e.message); process.exit(1); });
p.on('exit', (code) => process.exit(code ?? 1));
setInterval(() => { try { process.kill(Number(process.env.LOOK_PID), 0); } catch { p.stdin.end(); } }, 2000).unref();
`;

/** UI Automation 도우미에 붙는다 (--window). 요청 형식은 packages/core/src/e2e/uia-helper.ts의 SOURCE, 테스트용 app API는 uia-runner.ts */
async function uiaClient(exe, attach) {
  const p = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let id = 0;
  let err = '';
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    try {
      const m = JSON.parse(l);
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } catch {
      // 응답이 아닌 줄
    }
  });
  p.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-1000)));
  p.stdin.on('error', () => {});
  p.on('close', (code) => {
    for (const f of waiting.values()) f({ ok: false, error: `UI Automation 도우미가 끝났습니다 (${code}) ${err.trim()}` });
    waiting.clear();
  });
  const call = async (op, args = {}) => {
    const r = await new Promise((resolve) => {
      waiting.set(++id, resolve);
      p.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
    if (!r.ok) throw new Error(`UIA ${op}: ${r.error}`);
    return r;
  };
  const close = () => {
    p.stdin.end();
    setTimeout(() => p.kill(), 2000).unref();
  };
  try {
    await call('attach', attach);
  } catch (e) {
    close();
    throw e;
  }
  return { call, close };
}

async function ready(page) {
  await page.waitForSelector('.titlebar .brand', { timeout: 30_000 });
  await page.waitForSelector('.run-list', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(500);
}

try {
  if (values.real) {
    const source = path.resolve(values.source ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Headquarters'));
    try {
      copyRealHome(source);
    } catch (e) {
      throw new Error(`기록 사본을 만들지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // 이 컴퓨터의 gh 로그인·git 이름·Claude Code 설정을 쓰지 않게 (사본에서 PR을 만들거나 스킬 설치 단추가 ~/.claude·~/.agents를 건드리지 않게)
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
    // Codex·Antigravity 스킬 곳(기본 ~/.agents/skills)도 임시로
    HQ_AGENTS_SKILLS_DIR: path.join(work, 'agents-skills'),
  };
  delete env.ELECTRON_RUN_AS_NODE;

  // --window: HQ_HIDDEN 없이(창을 보임) 숨은 데스크톱에서. 데스크톱 이름은 도우미가 끝날 때 남은 창 주인을 끄는 접두사(hq-desk-)로
  let launch = { executablePath: electronPath, args: [pkg('desktop')] };
  let attach = null;
  if (values.window) {
    const [job, helper] = await Promise.all([jobLauncher(), uiaHelper()]);
    if (!job.exe) throw new Error(`작업 개체 도우미를 준비하지 못했습니다: ${job.problem ?? ''}`);
    if (!helper.exe) throw new Error(`UI Automation 도우미를 준비하지 못했습니다: ${helper.problem ?? ''}`);
    const tag = `${process.pid}-${randomBytes(6).toString('hex')}`;
    attach = { exe: helper.exe, job: `Local\\hq-job-look-${tag}`, desktop: `hq-desk-look-${tag}` };
    delete env.HQ_HIDDEN;
    writeFileSync(path.join(work, 'job-wrap.mjs'), JOB_WRAP);
    // 경로는 환경 변수로 (배치 파일은 시스템 코드 페이지로 읽혀 한글 경로가 깨진다)
    writeFileSync(path.join(work, 'job-wrap.cmd'), '@"%LOOK_NODE%" "%LOOK_WRAP%"\r\n');
    Object.assign(env, {
      LOOK_NODE: process.execPath,
      LOOK_WRAP: path.join(work, 'job-wrap.mjs'),
      LOOK_JOB_EXE: job.exe,
      LOOK_PID: String(process.pid),
      HQ_JOB_NAME: attach.job,
      HQ_JOB_COMMAND: `"${electronPath}" --inspect=0 --remote-debugging-port=0 "${pkg('desktop')}"`,
      HQ_JOB_DESKTOP: attach.desktop,
      HQ_JOB_DESKTOP_ONLY: '1',
    });
    launch = { executablePath: path.join(work, 'job-wrap.cmd'), args: [] };
  }

  app = await electron.launch({ ...launch, env, timeout: 60_000 });
  // 숨긴 앱에서도 진짜 창으로 뜨는 것: 폴더 선택 창은 취소로(ctx.pickFolder가 바꿔 끼움), 다운로드(장부 CSV)는 묻지 않고 결과 폴더의 look-downloads로.
  // 이번 실행에서 다 받은 파일만 적어 둔다 (그 폴더에 원래 있던 것이나 강제로 끝난 실행이 남긴 것을 이번 것으로 세지 않게)
  await app.evaluate(({ dialog, session }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    globalThis.lookDownloads = [];
    session.defaultSession.on('will-download', (_e, item) => {
      item.setSavePath(`${dir}/${item.getFilename()}`);
      item.once('done', (_d, state) => state === 'completed' && globalThis.lookDownloads.push(item.getFilename()));
    });
  }, downloads);
  const page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await ready(page);
  if (attach) {
    // Playwright가 붙은 채 숨은 데스크톱에 띄우면 ready-to-show가 오지 않아 창이 숨은 채로 남는다 (2026-12-08. Playwright 없이 띄우면 온다).
    // 앱이 ready-to-show에서 하는 대로 보인다. 숨은 데스크톱이라 사용자 화면의 포커스는 그대로다
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isVisible()) w.show();
    });
    uia = await uiaClient(attach.exe, { job: attach.job, desktop: attach.desktop, launcherPid: 0, timeoutMs: 30_000 });
  }

  /** 조작 모듈에 넘기는 것. page·app은 Playwright 객체 그대로 */
  const ctx = {
    app,
    page,
    home,
    out,
    downloads,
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
    /** 다음 폴더 선택 창이 이 폴더를 고른 것으로 (그 전에는 늘 취소) */
    pickFolder: (dir) =>
      app.evaluate(({ dialog }, d) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] });
      }, dir),
    /** 임시 git 저장소 (main에 첫 커밋, 한글 경로). 임시 폴더 안에 두어 함께 지운다 */
    makeRepo(files = { 'README.md': '# 샘플 앱\n', 'package.json': `${JSON.stringify({ name: 'sample', private: true, scripts: { test: 'node --test', dev: 'vite' } }, null, 2)}\n` }) {
      const repo = path.join(work, 'samples', String(++repoN), '샘플 저장소');
      mkdirSync(repo, { recursive: true });
      for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'HQ Look'], ['config', 'user.email', 'hq-look@example.invalid'], ['config', 'commit.gpgsign', 'false']]) git(repo, args);
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), content);
      }
      git(repo, ['add', '-A']);
      const r = git(repo, ['commit', '-q', '-m', 'initial']);
      if (r.status !== 0) throw new Error(`임시 저장소 첫 커밋 실패: ${r.stderr.trim()}`);
      return repo;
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
    /**
     * --window일 때만: Windows가 그린 창을 UI Automation으로. 선택자는 감정 테스트의 app과 같다(AutomationId 문자열이나 {id, name, nameContains, type, window, index}).
     * 창 단추는 {name: '최대화', type: 'Button'}처럼 (이름은 Windows 표시 언어). 아니면 null
     */
    win: uia && {
      /** 창 전체(틀·창 단추 포함)를 찍는다. window에 창 제목 일부를 주면 그 창 */
      async shot(name, window) {
        const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}.png`);
        await uia.call('shot', { file, ...(window ? { window } : {}) });
        shots.push(file);
        console.log(`스크린샷 ${file}`);
        return file;
      },
      click: (sel, o = {}) => uia.call('click', { sel, ...o }),
      text: async (sel, o = {}) => (await uia.call('text', { sel, ...o })).text,
      find: (sel, o = {}) => uia.call('find', { sel, ...o }),
      windows: async () => (await uia.call('windows')).windows,
      tree: async () => (await uia.call('tree', { maxChars: 20_000 })).text,
      /** 그 밖의 요청 (uia-helper.ts의 op) */
      call: (op, args) => uia.call(op, args),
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
      if (!shots.length) await (ctx.win ? ctx.win.shot('end') : ctx.shot('end'));
    } else {
      await (ctx.win ? ctx.win.shot('start') : ctx.shot('start'));
    }
  } catch (e) {
    exitCode = 1;
    console.error(`조작 실패: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    await ctx.shot('failed').catch(() => {});
  }
} catch (e) {
  exitCode = 2;
  console.error(`준비 실패: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  uia?.close();
  if (app) {
    got = await app.evaluate(() => globalThis.lookDownloads ?? []).catch(() => []);
    await app.close().catch(() => {});
  }
}

if (got.length) console.log(`받은 파일 ${got.length}개: ${got.map((f) => path.join(downloads, f)).join(', ')}`);
else if (madeDownloads) {
  try {
    rmdirSync(downloads);
  } catch {
    // 비어 있지 않음
  }
}
writeFileSync(MANIFEST, [...shots.map((f) => path.basename(f)), ...got.map((f) => `look-downloads/${f}`)].join('\n'));
console.log(`\n스크린샷 ${shots.length}장: ${out}`);
if (errors.length) {
  exitCode ||= 1;
  console.log(`화면 오류 ${errors.length}건:`);
  for (const e of errors.slice(0, 20)) console.log(`  ${e}`);
} else {
  console.log('화면 오류 없음');
}
if (KEEP_WORK) {
  rmSync(MARK, { force: true });
  console.log(`임시 폴더(앱 데이터${values.real ? ', 저장소 복제' : ''}): ${work}`);
} else {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    console.warn(`임시 폴더를 지우지 못했습니다: ${work} (${e instanceof Error ? e.message : String(e)})`);
  }
}
process.exit(exitCode);
