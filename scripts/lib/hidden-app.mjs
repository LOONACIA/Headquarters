// 점검 스크립트(look, desktop-smoke, desktop-live)가 함께 쓰는 숨긴 앱 도우미:
// 띄울 환경 변수, 화면 오류 모으기, 스크린샷, 강제로 끝난 점검이 남긴 숨긴 앱과 임시 폴더 치우기.
// 쓰는 법은 .agents/skills/hidden-app/SKILL.md.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TMP = os.tmpdir();
/** 점검이 %TEMP%에 만드는 작업 폴더의 접두사 (look, desktop-smoke, desktop-live) */
const WORK_PREFIXES = ['hq-look-', 'hq-desktop-', 'hq-live-'];
/** 작업 폴더의 표시 파일. 옛 look은 look.json({ look: pid })을 썼다 */
const MARKS = ['hq-check.json', 'look.json'];

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

/**
 * 숨긴 앱을 띄울 환경 변수. 앱 데이터(HQ_HOME)와 Codex·Antigravity 스킬 곳(~/.agents/skills)은 늘 work 아래 임시로 둔다.
 * logins가 false면(가짜 에이전트, 기본) gh 로그인·git 사용자 이름·Claude Code 설정도 임시로 바꿔, 사용자 이름 찾기·PR 만들기·스킬 설치 단추가
 * 길드장의 것을 읽거나 건드리지 않게 한다. 진짜 에이전트를 부를 때는 logins: true (Claude Code 로그인을 써야 함)
 */
export function appEnv({ work, home, fake = true, delay, hidden = true, logins = !fake, git = { name: 'HQ Check', email: 'hq-check@example.invalid' } }) {
  const env = { ...process.env, HQ_HOME: home, HQ_QUIET: '1', HQ_AGENTS_SKILLS_DIR: path.join(work, 'agents-skills') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.HQ_FAKE_AGENTS;
  delete env.HQ_FAKE_DELAY_MS;
  if (hidden) env.HQ_HIDDEN = '1';
  else delete env.HQ_HIDDEN;
  if (fake) {
    env.HQ_FAKE_AGENTS = '1';
    if (delay !== undefined) env.HQ_FAKE_DELAY_MS = String(delay);
  }
  if (!logins) {
    const ghDir = path.join(work, 'gh-config');
    mkdirSync(ghDir, { recursive: true });
    const gitGlobal = path.join(work, 'gitconfig');
    writeFileSync(gitGlobal, `[user]\n\tname = ${git.name}\n\temail = ${git.email}\n`);
    Object.assign(env, { GH_CONFIG_DIR: ghDir, GIT_CONFIG_GLOBAL: gitGlobal, CLAUDE_CONFIG_DIR: path.join(work, 'claude-config') });
  }
  return env;
}

/** 화면의 콘솔 오류와 페이지 예외를 errors에 모은다 */
export function collectErrors(page, errors) {
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
}

/** out 폴더에 번호를 붙여 화면을 찍는 함수 shot(page, name). 찍은 경로를 돌려주고, 찍은 장수는 shot.count */
export function shooter(out, log) {
  let n = 0;
  const shot = async (page, name) => {
    const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file });
    log(`스크린샷 ${path.basename(file)}`);
    return file;
  };
  Object.defineProperty(shot, 'count', { get: () => n });
  return shot;
}

/**
 * 작업 폴더에 "이 점검이 쓰는 중"을 적는다. 도구 시간 제한 등으로 점검이 강제로 끝나면 다음 점검(sweepLeftovers)이
 * 그 숨긴 앱을 끄고, keep이 아니면 폴더도 지운다. 정상으로 끝나며 폴더를 남길 때는 release()로 표시를 지운다
 */
export function markWork(work, { home, keep }) {
  const mark = path.join(work, MARKS[0]);
  writeFileSync(mark, JSON.stringify({ pid: process.pid, started: Date.now(), home, keep }));
  return { release: () => rmSync(mark, { force: true }) };
}

/**
 * 강제로 끝난 점검이 남긴 숨긴 앱을 끝내고 임시 폴더(기록 사본 포함)를 치운다.
 * 표시 파일이 남아 있고 그 점검 프로세스가 없는 폴더만 본다. 폴더를 남기기로 한 실행은 앱만 끝내고 폴더는 남긴다.
 * 숨긴 앱의 하위 프로세스(렌더러·GPU) 명령줄에는 --user-data-dir=<HQ_HOME>\electron이 있고, 그 부모가 Electron 주 프로세스다.
 * 경로로 찾으므로 같은 electron.exe로 도는 길드장 앱과 다른 점검의 앱은 건드리지 않는다
 */
export function sweepLeftovers() {
  const dead = [];
  for (const name of readdirSync(TMP)) {
    if (!WORK_PREFIXES.some((p) => name.startsWith(p))) continue;
    const dir = path.join(TMP, name);
    for (const mark of MARKS) {
      let rec;
      try {
        rec = JSON.parse(readFileSync(path.join(dir, mark), 'utf8'));
      } catch {
        continue; // 표시가 없음: 정상으로 끝나며 남긴 폴더이거나, 표시를 쓰기 전 판의 점검이 남긴 것
      }
      const pid = rec.pid ?? rec.look;
      if (!alive(pid)) dead.push({ dir, mark, keep: rec.keep === true, home: rec.home ?? path.join(dir, 'home') });
      break;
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
  for (const { dir, mark, keep, home } of dead) {
    // 그 경로를 검색하는 셸 같은 남의 프로세스를 잡지 않게: electron.exe의 --user-data-dir 값이 이 폴더이고 부모도 electron.exe인 것만
    const target = path.join(home, 'electron').toLowerCase();
    const mains = [...new Set(rows.filter((p) => p.name === 'electron.exe' && userDataDir(p.cmd) === target && isElectron(p.ppid)).map((p) => p.ppid))];
    for (const pid of mains) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    const procs = mains.length ? ` (숨긴 앱 프로세스 ${mains.join(', ')})` : '';
    try {
      if (keep) {
        rmSync(path.join(dir, mark), { force: true });
        console.log(`지난 점검이 남긴 숨긴 앱을 끝냈습니다. 폴더는 남깁니다: ${dir}${procs}`);
      } else {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
        console.log(`지난 점검이 남긴 것을 치웠습니다: ${dir}${procs}`);
      }
    } catch (e) {
      console.warn(`지난 점검이 남긴 폴더를 지우지 못했습니다: ${dir} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}
