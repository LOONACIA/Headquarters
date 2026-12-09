// 엔진 떼기 점검 (docs/engine-detach.md, 설계 결정 59): 숨긴 앱 + 가짜 에이전트 + HQ_ENGINE_DETACHED=force
// (숨김 실행은 =1로는 떼지 않는다, engine-detach.md 3.9절).
//   1) 앱이 엔진을 따로 띄워 붙는다 (엔진은 앱의 자식 트리 밖, engine.json)
//   2) 의뢰를 붙이고 구현하는 중에 앱을 끝낸다 → 엔진은 살아 의뢰가 최종 결재까지 간다.
//      화면이 없을 때 hq app --quit은 끌 화면이 없다고 하고 엔진을 두며, 엔진은 화면이 맡긴 글 틀로 알림을 짓는다 (점검이라 기록만)
//   3) 이 점검이 직접 파이프에 붙어 본다: 틀린 토큰은 끊기고, 맞는 토큰이면 runs.get이 된다
//      (인사 전 연결이 알림을 받지 않는 것은 packages/service/test/pipe-hub.test.ts)
//   4) 앱을 다시 열면 새 엔진을 띄우지 않고 같은 엔진에 붙어(붙은 화면은 살아 있다는 표시에 바로 적힘) 최종 결재를 보고, 머지까지 한다
//   5) hq app --quit → 화면만 꺼지고 엔진은 남는다. hq app --quit --engine → 엔진도 끝나고 engine.json이 지워진다
//   6) 떼어 띄운 엔진이 남은 채 값 없이 앱을 열면 새 엔진을 띄우지 않고 거기에 붙는다 → engine.stop으로 끈다
//   7) 옛 빌드 엔진(engine.json의 지문을 바꿔 흉내): 구현 중에 앱을 다시 열면 띠를 띄우고 엔진은 쉬는 틈에 끝난다 →
//      앱이 새 엔진을 띄워 붙고 의뢰는 최종 결재까지 (단계 중단 없음, 구현은 한 번)
//      (검사·감정은 옛 엔진이 끝난 뒤에 시작함). 화면이 붙어 있을 때는 엔진이 알리지 않는다(2단계)
//   8) 스스로 끝나기 (HQ_ENGINE_IDLE_MS=2000): 화면이 붙어 있으면 할 일이 없어도 끝나지 않고, 구현 중에 앱을 끝내면 엔진은
//      할 일을 마칠 때까지 살고, 그 뒤 스스로 끝난다
//   9) 다시 켜는 중에 화면이 모두 꺼지면 엔진이 다음 엔진을 스스로 띄워 의뢰가 최종 결재까지 (넘기는 틈에도 표시가 의뢰를 쥠)
//  10) 쉬는 옛 엔진(지문 없음)은 화면이 붙자 곧바로 새 엔진으로 바뀐다 (엔진이 곧바로 끝나도 화면이 새 엔진을 띄움)
//  11) 트레이가 붙은 엔진 (설계 결정 60, 가짜 트레이 도우미를 ui.tray로 맡김. 진짜 도우미는 트레이 아이콘이 보여 점검하지 않음):
//      화면도 할 일도 없어도 끝나지 않고, 트레이의 끄기면 붙은 화면에 끄라고 알리고 엔진과 트레이가 끝나며,
//      화면 없이 다시 켜면 다음 엔진이 트레이를 다시 띄우고, 트레이가 죽으면 엔진은 할 일이 없을 때 스스로 끝난다.
//      엔진이 강제로 꺼져도 트레이는 연결이 끊긴 것을 보고 스스로 끝난다 (엔진의 작업 개체 밖, 아이콘이 남지 않게).
//      1~10단계의 숨긴 앱은 엔진에 트레이를 맡기지 않는다 (점검이 길드장 작업 표시줄에 아이콘을 띄우지 않게)
// 사용: npm run build 뒤 node scripts/engine-detach-check.mjs [--out <폴더>] [--keep]
// 창은 띄우지 않는다(HQ_HIDDEN). 앱 데이터·저장소는 %TEMP%\hq-detach-* 아래이고, 통과하면 지운다
// (--out이 없으면 스크린샷만 그 아래 shots에 남김).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';
import { appPaths, desktopAlive, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';

const { values } = parseArgs({ options: { out: { type: 'string' }, keep: { type: 'boolean', default: false } } });
const desktop = fileURLToPath(new URL('../packages/desktop', import.meta.url));
const t = makeTempRepo({ 'README.md': '# 샘플\n' }, { prefix: 'hq-detach-' });
const out = values.out ? path.resolve(values.out) : path.join(t.root, 'shots');
mkdirSync(out, { recursive: true });
const ghDir = path.join(t.root, 'gh-config');
mkdirSync(ghDir, { recursive: true });
const gitGlobal = path.join(t.root, 'gitconfig');
writeFileSync(gitGlobal, '[user]\n\tname = HQ Check\n\temail = hq-check@example.invalid\n');
const env = {
  ...process.env,
  HQ_HOME: t.hqHome,
  HQ_HIDDEN: '1',
  HQ_QUIET: '1',
  HQ_FAKE_AGENTS: '1',
  // 구현 중에 앱을 끝낼 틈이 있게 가짜 에이전트를 느리게
  HQ_FAKE_DELAY_MS: '1500',
  HQ_ENGINE_DETACHED: 'force',
  GH_CONFIG_DIR: ghDir,
  GIT_CONFIG_GLOBAL: gitGlobal,
  CLAUDE_CONFIG_DIR: path.join(t.root, 'claude-config'),
  HQ_AGENTS_SKILLS_DIR: path.join(t.root, 'agents-skills'),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.HQ_ENGINE_LISTEN;

const t0 = Date.now();
const results = [];
const errors = [];
const log = (m) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s] ${m}`);
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
};
const infoFile = path.join(t.hqHome, 'engine.json');
const readInfo = () => (existsSync(infoFile) ? JSON.parse(readFileSync(infoFile, 'utf8')) : null);
/** 엔진이 적은 살아 있다는 표시 */
const aliveNow = () => {
  const store = Store.open(appPaths(t.hqHome).db);
  try {
    return desktopAlive(store);
  } finally {
    store.close();
  }
};
/** 살아 있다는 표시의 붙은 화면 pid들 (engine-detach.md 3.6절) */
const aliveUi = () => aliveNow()?.ui ?? [];
const until = async (fn, label, ms = 90_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`${label}: 시간 초과`);
    await new Promise((r) => setTimeout(r, 300));
  }
};

/** 이 점검이 직접 엔진 파이프에 붙는 연결 (화면 없이) */
async function pipeClient(pipe, token) {
  const socket = await new Promise((resolve, reject) => {
    const s = net.connect(pipe);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
  socket.setEncoding('utf8');
  const pending = new Map();
  const pushes = [];
  let next = 1;
  let ready;
  const readyP = new Promise((r) => (ready = r));
  const closed = new Promise((r) => socket.once('close', () => r(true)));
  createInterface({ input: socket }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.ready) ready(true);
    else if (m.push) pushes.push(m.push);
    else if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  });
  socket.write(`${JSON.stringify({ hello: { token, version: 'check' } })}\n`);
  const greeted = await Promise.race([readyP, closed.then(() => false), new Promise((r) => setTimeout(() => r(false), 5000))]);
  return {
    greeted,
    closed,
    pushes,
    call: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = next++;
        pending.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
        socket.write(`${JSON.stringify({ id, method, params })}\n`);
      }),
    end: () => socket.end(),
  };
}

async function launch(over = env) {
  const app = await electron.launch({ executablePath: electronPath, args: [desktop], env: over, timeout: 60_000 });
  launched.push(app.process().pid);
  const page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.waitForSelector('.titlebar .brand', { timeout: 30_000 });
  // 화면이 백엔드 준비를 기다리게 (첫 호출이 붙기 전에 가면 쌓였다 나감)
  const call = (method, params = {}) => page.evaluate(([m, p]) => window.hq.call(m, p), [method, params]);
  return { app, page, call, pid: app.process().pid };
}

/**
 * 앱 아래(자손)에서 도는 서비스 서버(자식 엔진) pid들. 떼어 돈 엔진에 붙었으면 없다.
 * Playwright는 Electron을 cmd.exe로 감싸 띄워서 app.process()는 그 cmd이고, 엔진은 손자다
 */
const childEngines = (pid) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }'], { encoding: 'utf8', windowsHide: true });
  const procs = r.stdout
    .split(/\r?\n/)
    .map((l) => /^(\d+) (\d+) ?(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), cmd: m[3] }));
  const under = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of procs) if (under.has(p.parent) && !under.has(p.pid)) (under.add(p.pid), (grew = true));
  }
  return procs.filter((p) => p.pid !== pid && under.has(p.pid) && /server\.js/.test(p.cmd)).map((p) => p.pid);
};

const cli = fileURLToPath(new URL('../packages/cli/dist/main.js', import.meta.url));
/**
 * hq app 명령 (같은 앱 데이터). spawnSync를 쓰지 않는다: Playwright로 띄운 Electron은 끝날 때 디버거가 떨어지기를 기다려서
 * ("Waiting for the debugger to disconnect"), 이 프로세스가 막혀 있으면 앱이 끝나지 않는다
 */
const hqApp = (args) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, [cli, 'app', ...args], { env });
    let stdout = '';
    c.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    c.on('exit', (status) => {
      let out = null;
      try {
        out = JSON.parse(stdout.trim().split('\n').at(-1) ?? '');
      } catch {}
      resolve({ status, out, stdout: stdout.trim() });
    });
  });

const engineLog = () => {
  try {
    return readFileSync(path.join(t.hqHome, 'logs', 'engine.log'), 'utf8');
  } catch {
    return '';
  }
};
const count = (text, needle) => text.split(needle).length - 1;

/** 11단계의 가짜 트레이 도우미: 엔진이 넘긴 파이프·토큰으로 tray 인사를 하고, 붙음·끝남을 기록한다. <기록>.quit<pid> 파일이 생기면 끄기를 보낸다 */
const FAKE_TRAY = `import net from 'node:net';
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
const file = process.env.FAKE_TRAY_LOG;
const note = (o) => appendFileSync(file, JSON.stringify({ pid: process.pid, engine: Number(process.env.HQ_TRAY_ENGINE_PID), ...o }) + '\\n');
const s = net.connect(process.env.HQ_TRAY_PIPE);
s.setEncoding('utf8');
s.on('error', () => {});
s.on('connect', () => s.write(JSON.stringify({ hello: { token: process.env.HQ_TRAY_TOKEN, version: process.env.HQ_TRAY_VERSION, tray: process.pid } }) + '\\n'));
createInterface({ input: s }).on('line', (l) => {
  if (JSON.parse(l).ready) note({ event: 'greeted', app: process.env.HQ_TRAY_APP });
});
const timer = setInterval(() => {
  if (!existsSync(file + '.quit' + process.pid)) return;
  clearInterval(timer);
  s.write(JSON.stringify({ id: 1, method: 'engine.quitAll', params: {} }) + '\\n');
}, 100);
s.on('close', () => {
  note({ event: 'closed' });
  process.exit(0);
});
`;

let exitCode = 0;
const launched = [];
const engines = new Set();
/** 11단계의 가짜 트레이 도우미 */
const trays = new Set();
let enginePid = null;
let n = 0;
const shot = async (page, name) => {
  const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  log(`스크린샷 ${path.basename(file)}`);
};
try {
  log(`작업 폴더 ${t.root}`);
  // 1) 앱이 엔진을 따로 띄워 붙는다
  const first = await launch();
  const info = await until(() => readInfo(), 'engine.json');
  enginePid = info.pid;
  engines.add(info.pid);
  const electronPid = first.app.process().pid;
  check('앱이 엔진을 따로 띄움 (engine.json)', alive(info.pid) && info.pid !== electronPid, `엔진 pid ${info.pid}`);
  const project = await until(() => first.call('projects.add', { repoPath: t.repo, config: { checks: [] } }).catch(() => null), '거래처 등록', 30_000);
  const run = await first.call('runs.create', { projectId: project.id, goal: 'hq-fake.md를 만들어' });
  await until(async () => (await first.call('runs.get', { runId: run.id })).run.status === 'awaiting_design_approval', '설계 결재');
  await first.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
  await until(async () => (await first.call('runs.get', { runId: run.id })).run.status === 'implementing', '구현 시작');
  await first.page.click(`.run-card[data-run="${run.id}"]`);
  await shot(first.page, 'implementing');

  // 2) 구현 중에 앱을 끝낸다 (트레이의 끝내기와 같은 길: before-quit → backend.shutdown)
  const before = await first.call('runs.get', { runId: run.id });
  const implementing = before.stages.filter((s) => s.kind === 'implement' && s.status === 'running');
  await first.app.evaluate(({ app }) => app.quit());
  await until(() => !alive(electronPid), '앱 끝남', 30_000);
  check('구현 단계가 도는 중에 앱을 끝냄', implementing.length === 1);
  check('앱을 끝내도 엔진은 삶', alive(info.pid));
  // 화면이 없으면 hq app --quit은 끌 것이 없고 엔진을 두고 간다 (화면 수는 살아 있다는 표시의 ui, engine-detach.md 3.6절)
  const noScreen = await hqApp(['--quit', '--json']);
  check('화면이 없으면 hq app --quit은 엔진을 두고 감', noScreen.status === 0 && noScreen.out?.wasRunning === false && noScreen.out?.engineRunning === true && alive(info.pid), noScreen.stdout);

  // 3) 직접 붙어 보기: 틀린 토큰은 끊기고, 맞는 토큰이면 화면 없이도 의뢰가 진행된 것을 본다
  const wrong = await pipeClient(info.pipe, 'x'.repeat(48));
  check('틀린 토큰의 연결은 받지 않음', !wrong.greeted && (await Promise.race([wrong.closed, new Promise((r) => setTimeout(() => r(false), 3000))])));
  const client = await pipeClient(info.pipe, info.token);
  check('맞는 토큰이면 붙음', client.greeted === true);
  const atFinal = await until(async () => {
    const r = await client.call('runs.get', { runId: run.id });
    return r.run.status === 'awaiting_final_approval' ? r : null;
  }, '화면 없이 최종 결재까지');
  check('화면이 없는 동안 의뢰가 최종 결재까지 감', true, atFinal.stages.map((s) => `${s.kind}:${s.status}`).join(' '));
  const interrupted = atFinal.stages.filter((s) => s.status === 'interrupted');
  check('구현이 중단되지 않음 (다시 한 단계 없음)', interrupted.length === 0, interrupted.map((s) => s.kind).join(', '));
  // 화면이 없을 때 엔진이 알린다: 화면이 맡긴 글 틀(길드 말 "최종 결재 · ", 엔진 말은 "최종 결재 대기 · ")로. 점검은 조용해서 띄우지 않고 기록만
  const notice = await until(() => /\(알림, 띄우지 않음\) 최종 결재 · hq-fake\.md를 만들어/.test(engineLog()), '화면 없을 때의 알림 기록', 15_000).catch(() => false);
  // 설계 결재는 화면이 붙어 있을 때라 엔진이 알리지 않는다 (화면이 알림. 엔진도 알리면 두 번 감)
  const notices = engineLog().split('\n').filter((l) => l.includes('(알림'));
  check('화면이 없을 때만 엔진이 화면의 글 틀로 알림을 지음 (점검은 기록만)', notice === true && notices.length === 1, notices.join(' | ') || '없음');
  client.end();

  // 4) 앱을 다시 열면 같은 엔진에 붙는다
  const second = await launch();
  await until(async () => (await second.call('runs.get', { runId: run.id }).catch(() => null))?.run.status === 'awaiting_final_approval', '다시 연 앱');
  // 붙은 화면은 첫 호출에 답하기 전에 살아 있다는 표시에 적힌다 (3초 차례를 기다리면 막 연 화면을 hq app --quit이 못 봄)
  const screenPid = await second.app.evaluate(() => process.pid);
  const ui = aliveUi();
  check('붙은 화면이 살아 있다는 표시에 바로 적힘', ui.includes(screenPid), `ui ${JSON.stringify(ui)}, 화면 pid ${screenPid}`);
  // 새 엔진을 띄웠다가 진 뒤(종료 코드 3) 옛 엔진에 붙어도 위 조건은 지나가니, 띄우지 않았는지를 본다
  const elog = engineLog();
  check(
    '다시 연 앱이 새 엔진을 띄우지 않고 같은 엔진에 붙음',
    readInfo()?.pid === info.pid && count(elog, '에서 듣습니다') === 1 && !elog.includes('이미 돌고 있습니다') && childEngines(second.pid).length === 0,
    `엔진 기록의 "듣습니다" ${count(elog, '에서 듣습니다')}번`,
  );
  await second.page.click(`.run-card[data-run="${run.id}"]`);
  await second.page.waitForSelector('.gate-final', { timeout: 30_000 });
  await shot(second.page, 'final-gate-after-reopen');
  await second.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
  await until(async () => (await second.call('runs.get', { runId: run.id })).run.status === 'done', '머지');
  check('다시 연 앱에서 머지까지', true);

  // 5) hq app --quit은 화면만 끈다 (엔진은 할 일을 마치면 스스로). --engine이면 엔진까지 (끄라고 한 쪽은 앱 데이터 폴더를 놓아주기를 기다림)
  const q = await hqApp(['--quit', '--wait', '30', '--json']);
  await until(() => !alive(second.pid), '앱 끝남', 30_000).catch(() => {});
  check('hq app --quit → 화면만 꺼지고 엔진은 남음', q.status === 0 && q.out?.closed === true && q.out?.engineRunning === true && !alive(second.pid) && alive(info.pid) && existsSync(infoFile), q.stdout);
  const qe = await hqApp(['--quit', '--engine', '--wait', '30', '--json']);
  check('hq app --quit --engine → 엔진도 끝나고 engine.json이 지워짐', qe.status === 0 && qe.out?.closed === true && qe.out?.engineRunning === false && !alive(info.pid) && !existsSync(infoFile), qe.stdout);

  // 6) 떼어 띄운 엔진이 남은 채 값 없이 앱을 열면 거기에 붙는다 (같은 DB를 두 엔진이 나눠 맡지 않게)
  const third = await launch();
  const info2 = await until(() => readInfo(), '새 engine.json');
  engines.add(info2.pid);
  await third.app.evaluate(({ app }) => app.quit());
  await until(() => !alive(third.pid), '앱 끝남', 30_000);
  const plainEnv = { ...env };
  delete plainEnv.HQ_ENGINE_DETACHED;
  const fourth = await launch(plainEnv);
  const listed = await until(() => fourth.call('runs.list', {}).catch(() => null), '값 없이 연 앱의 목록', 30_000);
  check(
    '떼어 띄운 엔진이 남아 있으면 값 없이 연 앱도 거기에 붙음',
    info2.pid !== info.pid && readInfo()?.pid === info2.pid && Array.isArray(listed) && childEngines(fourth.pid).length === 0 && count(engineLog(), '에서 듣습니다') === 2,
    `엔진 pid ${info2.pid}, 앱의 자식 엔진 ${childEngines(fourth.pid).length}개`,
  );
  const stopper = await pipeClient(info2.pipe, info2.token);
  await stopper.call('engine.stop');
  await until(() => !alive(info2.pid), '엔진 끝남', 30_000);
  check('engine.stop으로 엔진이 끝나고 engine.json이 지워짐', !existsSync(infoFile));
  await fourth.app.close().catch(() => {});
  // 대조: 엔진이 없으면 값 없이 연 앱은 지금처럼 자식 엔진을 띄운다 (위의 "자식 엔진 0개"가 찾는 법이 틀려 지나가지 않게)
  const fifth = await launch(plainEnv);
  await until(() => fifth.call('runs.list', {}).catch(() => null), '자식 엔진 앱의 목록', 30_000);
  const kids = childEngines(fifth.pid);
  check('대조: 엔진이 없으면 값 없이 연 앱은 자식 엔진을 띄우고 engine.json을 쓰지 않음', kids.length === 1 && !existsSync(infoFile), `자식 엔진 ${kids.length}개`);
  await fifth.app.close().catch(() => {});

  // 7) 옛 빌드 엔진: 화면을 고쳐 다시 켰는데 엔진은 옛 것이면 쉬는 틈에 새 엔진으로 바꾼다 (engine-detach.md 3.7·3.8절).
  //    구현이 길게 (엔진은 A가 띄우므로 A의 값) 하고, 구현 중에 engine.json의 지문을 바꿔 옛 빌드를 흉내 낸다
  const slow = { ...env, HQ_FAKE_DELAY_MS: '6000' };
  const a = await launch(slow);
  const old = await until(() => readInfo(), '7단계 engine.json');
  engines.add(old.pid);
  const run2 = await a.call('runs.create', { projectId: project.id, goal: 'hq-fake2.md를 만들어' });
  await until(async () => (await a.call('runs.get', { runId: run2.id })).run.status === 'awaiting_design_approval', '설계 결재 (7단계)');
  await a.call('runs.decide', { runId: run2.id, gate: 'design', decision: { action: 'approve' } });
  await until(async () => (await a.call('runs.get', { runId: run2.id })).run.status === 'implementing', '구현 시작 (7단계)');
  // 화면 떼기는 hq app --quit으로 (Playwright의 close·evaluate(app.quit)는 Electron이 디버거가 떨어지기를 기다리는 동안 몇 분씩 남을 때가 있음)
  const qa = await hqApp(['--quit', '--wait', '30', '--json']);
  if (!qa.out?.closed) throw new Error(`7단계 화면을 끄지 못함: ${qa.stdout}`);
  writeFileSync(infoFile, JSON.stringify({ ...readInfo(), build: 'old-build' }, null, 2));
  const b = await launch();
  await b.page.waitForSelector('.down-banner.show.info', { timeout: 30_000 });
  await shot(b.page, 'engine-draining');
  const drained = await until(() => !alive(old.pid), '옛 엔진이 쉬는 틈에 끝남');
  const drainedAt = Date.now();
  const fresh = await until(() => {
    const i = readInfo();
    return i && i.pid !== old.pid && alive(i.pid) ? i : null;
  }, '새 엔진');
  engines.add(fresh.pid);
  const final2 = await until(async () => {
    const r = await b.call('runs.get', { runId: run2.id }).catch(() => null);
    return r?.run.status === 'awaiting_final_approval' ? r : null;
  }, '새 엔진에서 최종 결재까지');
  await b.page.waitForSelector('.down-banner.show', { state: 'hidden', timeout: 30_000 }).catch(() => {});
  const banner = await b.page.$('.down-banner.show');
  const olog = engineLog();
  const bad2 = final2.stages.filter((s) => s.status === 'interrupted');
  // 구현 다음 단계(검사·감정)는 옛 엔진이 끝난 뒤 새 엔진이 시작했다 (옛 엔진이 다음 단계까지 해 버리지 않음. 감정은 가짜로도 6초)
  const afterImpl = final2.stages.filter((s) => s.kind === 'checks' || s.kind === 'verify');
  const early = afterImpl.filter((s) => Date.parse(s.startedAt) < drainedAt - 1_000);
  check(
    '옛 빌드 엔진은 도는 단계를 마치고 다음 단계 전에 끝나고, 앱이 새 엔진에 붙어 이어 감',
    drained && olog.includes('쉬는 틈에 다시 켭니다') && olog.includes('도는 단계가 모두 끝나') && fresh.build !== 'old-build' && bad2.length === 0 && final2.stages.filter((s) => s.kind === 'implement').length === 1 && afterImpl.length >= 1 && early.length === 0 && !banner,
    `${final2.stages.map((s) => `${s.kind}:${s.status}`).join(' ')}, 옛 엔진이 시작한 다음 단계 ${early.map((s) => s.kind).join(',') || '없음'}, 띠 ${banner ? '남음' : '사라짐'}`,
  );
  await shot(b.page, 'after-engine-restart');
  const stopper2 = await pipeClient(fresh.pipe, fresh.token);
  await stopper2.call('engine.stop');
  await until(() => !alive(fresh.pid), '7단계 엔진 끝남', 30_000);
  await b.app.close().catch(() => {});

  // 8) 스스로 끝나기: 화면도 할 일도 없이 2초가 지나면 엔진이 끝난다. 구현 중에는 화면이 없어도 끝나지 않는다 (가짜 에이전트 한 번에 4초)
  const c = await launch({ ...env, HQ_ENGINE_IDLE_MS: '2000', HQ_FAKE_DELAY_MS: '4000' });
  const idleInfo = await until(() => readInfo(), '8단계 engine.json');
  engines.add(idleInfo.pid);
  const run3 = await c.call('runs.create', { projectId: project.id, goal: 'hq-fake3.md를 만들어' });
  await until(async () => (await c.call('runs.get', { runId: run3.id })).run.status === 'awaiting_design_approval', '설계 결재 (8단계)');
  // 화면이 붙어 있으면 할 일이 없어도(결재 대기는 할 일이 아님) 끝나지 않는다
  const idleLines = count(engineLog(), '할 일도 없이');
  await new Promise((r) => setTimeout(r, 6_000));
  check('화면이 붙어 있으면 할 일이 없어도 엔진이 끝나지 않음', alive(idleInfo.pid) && count(engineLog(), '할 일도 없이') === idleLines, '2초 기준으로 6초 기다림');
  await c.call('runs.decide', { runId: run3.id, gate: 'design', decision: { action: 'approve' } });
  await until(async () => (await c.call('runs.get', { runId: run3.id })).run.status === 'implementing', '구현 시작 (8단계)');
  const qc = await hqApp(['--quit', '--wait', '30', '--json']);
  if (!qc.out?.closed) throw new Error(`8단계 화면을 끄지 못함: ${qc.stdout}`);
  const quitAt = Date.now();
  await until(() => !alive(idleInfo.pid), '엔진이 스스로 끝남', 120_000);
  const lived = Date.now() - quitAt;
  const store = Store.open(appPaths(t.hqHome).db);
  const r3 = store.getRun(run3.id);
  const s3 = store.listStages(run3.id);
  store.close();
  check(
    '화면이 없어도 할 일을 마칠 때까지 살고, 그 뒤 스스로 끝남',
    r3?.status === 'awaiting_final_approval' && s3.every((s) => s.status !== 'interrupted') && engineLog().includes('할 일도 없이 2초가 지나') && !existsSync(infoFile),
    `${r3?.status}, 앱을 끈 뒤 ${Math.round(lived / 1000)}초 삶`,
  );

  // 9) 쉬는 틈에 다시 켜는 중에 화면이 모두 꺼지면(띠를 본 뒤 트레이의 끝내기) 엔진이 다음 엔진을 스스로 띄워 이어 간다.
  //    넘기는 틈에도 살아 있다는 표시가 의뢰를 쥐고 있다 (hq wait가 '앱이 닫힘'·'아무도 진행하지 않음'으로 보지 않게)
  const d = await launch(slow);
  const old9 = await until(() => readInfo(), '9단계 engine.json');
  engines.add(old9.pid);
  const run4 = await d.call('runs.create', { projectId: project.id, goal: 'hq-fake4.md를 만들어' });
  await until(async () => (await d.call('runs.get', { runId: run4.id })).run.status === 'awaiting_design_approval', '설계 결재 (9단계)');
  await d.call('runs.decide', { runId: run4.id, gate: 'design', decision: { action: 'approve' } });
  await until(async () => (await d.call('runs.get', { runId: run4.id })).run.status === 'implementing', '구현 시작 (9단계)');
  const qd = await hqApp(['--quit', '--wait', '30', '--json']);
  if (!qd.out?.closed) throw new Error(`9단계 화면을 끄지 못함: ${qd.stdout}`);
  writeFileSync(infoFile, JSON.stringify({ ...readInfo(), build: 'old-build' }, null, 2));
  const e9 = await launch();
  await e9.page.waitForSelector('.down-banner.show.info', { timeout: 30_000 });
  const qe9 = await hqApp(['--quit', '--wait', '30', '--json']);
  if (!qe9.out?.closed) throw new Error(`9단계 둘째 화면을 끄지 못함: ${qe9.stdout}`);
  // 옛 엔진이 끝나고 다음 엔진이 표시를 고쳐 쓸 때까지 촘촘히 본다: 표시가 비거나 의뢰를 놓은 순간이 없어야 한다
  let gap = null;
  let next9 = null;
  {
    const store = Store.open(appPaths(t.hqHome).db);
    const end = Date.now() + 90_000;
    try {
      while (!next9) {
        if (Date.now() > end) throw new Error('9단계 다음 엔진: 시간 초과');
        const a9 = desktopAlive(store);
        if (!a9?.holding?.includes(run4.id)) gap ??= a9 ? `pid ${a9.pid} holding ${JSON.stringify(a9.holding)}` : '표시 없음';
        const i = readInfo();
        if (!alive(old9.pid) && i && i.pid !== old9.pid && alive(i.pid) && a9?.pid === i.pid) next9 = i;
        else await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      store.close();
    }
  }
  engines.add(next9.pid);
  const s4 = await until(() => {
    const store = Store.open(appPaths(t.hqHome).db);
    try {
      return store.getRun(run4.id)?.status === 'awaiting_final_approval' ? store.listStages(run4.id) : null;
    } finally {
      store.close();
    }
  }, '9단계 다음 엔진에서 최종 결재까지');
  const log9 = engineLog();
  check(
    '다시 켜는 중에 화면이 모두 꺼지면 엔진이 다음 엔진을 띄워 이어 감 (넘기는 틈에도 표시가 의뢰를 쥠)',
    log9.includes('붙은 화면이 없어 이 엔진이 띄움') &&
      gap === null &&
      s4.every((x) => x.status !== 'interrupted') &&
      s4.filter((x) => x.kind === 'implement').length === 1 &&
      /\(알림, 띄우지 않음\) 최종 결재 · hq-fake4\.md를 만들어/.test(log9),
    `${s4.map((x) => `${x.kind}:${x.status}`).join(' ')}, 넘기는 틈의 표시 ${gap ?? '늘 의뢰를 쥠'}`,
  );
  const stopper9 = await pipeClient(next9.pipe, next9.token);
  await stopper9.call('engine.stop');
  await until(() => !alive(next9.pid), '9단계 엔진 끝남', 30_000);

  // 10) 쉬는 엔진이 옛 것(지문을 적기 전의 엔진: engine.json에 build가 없음)이면 화면이 붙자마자 새 엔진으로 바뀐다.
  //     도는 단계가 없어 엔진이 곧바로 끝나도 화면이 새 엔진을 띄워 붙는다 ('다시 켜는 중' 알림이 닿기 전에 끝나도)
  const f = await launch();
  const old10 = await until(() => readInfo(), '10단계 engine.json');
  engines.add(old10.pid);
  await until(() => f.call('runs.list', {}).catch(() => null), '10단계 목록', 30_000);
  const qf = await hqApp(['--quit', '--wait', '30', '--json']);
  if (!qf.out?.closed) throw new Error(`10단계 화면을 끄지 못함: ${qf.stdout}`);
  const { build: _noBuild, ...withoutBuild } = readInfo();
  writeFileSync(infoFile, JSON.stringify(withoutBuild, null, 2));
  const g = await launch();
  await until(() => !alive(old10.pid), '10단계 옛 엔진이 끝남', 30_000);
  const next10 = await until(() => {
    const i = readInfo();
    return i && i.pid !== old10.pid && alive(i.pid) ? i : null;
  }, '10단계 새 엔진', 30_000);
  engines.add(next10.pid);
  const gPid = await g.app.evaluate(() => process.pid);
  const attached = await until(() => {
    const a10 = aliveNow();
    return a10?.pid === next10.pid && a10.ui?.includes(gPid) ? a10 : null;
  }, '10단계 화면이 새 엔진에 붙음', 30_000).catch(() => null);
  const listed10 = attached ? await g.call('runs.list', {}).catch(() => null) : null;
  check('쉬는 옛 엔진(지문 없음)은 화면이 붙자 곧바로 새 엔진으로 바뀌고 화면이 붙음', attached !== null && listed10 !== null && next10.build !== undefined, `새 엔진 pid ${next10.pid}, 빌드 ${next10.build}`);
  const qg = await hqApp(['--quit', '--engine', '--wait', '30', '--json']);
  if (!qg.out?.closed) throw new Error(`10단계 앱·엔진을 끄지 못함: ${qg.stdout}`);

  check('숨긴 앱은 엔진에 트레이를 맡기지 않음 (1~10단계 엔진 기록에 트레이 없음)', count(engineLog(), '트레이를 띄웠습니다') === 0, '');

  // 11) 트레이가 붙은 엔진 (설계 결정 60). 점검이 화면 대신 엔진을 직접 띄우고, 트레이 도우미로 가짜(node 스크립트)를 맡긴다
  //     (진짜 도우미 dist/tray/tray.js는 트레이 아이콘이 보여 점검하지 않음). 가짜는 붙으면 기록하고, 신호 파일이 생기면 끄기(engine.quitAll)를 보낸다
  const serverJs = fileURLToPath(new URL('../packages/service/dist/server.js', import.meta.url));
  const trayLog = path.join(t.root, 'fake-tray.jsonl');
  const fakeTray = path.join(t.root, 'fake-tray.mjs');
  writeFileSync(fakeTray, FAKE_TRAY);
  const trayEvents = () => (existsSync(trayLog) ? readFileSync(trayLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const trayGreeted = (enginePid) => trayEvents().find((e) => e.event === 'greeted' && e.engine === enginePid) ?? null;
  const trayClosed = (pid) => trayEvents().some((e) => e.pid === pid && e.event === 'closed');
  const startEngine = async (label) => {
    mkdirSync(path.join(t.hqHome, 'logs'), { recursive: true });
    const fd = openSync(path.join(t.hqHome, 'logs', 'engine.log'), 'a');
    const p = spawn(process.execPath, [serverJs], {
      env: { ...env, HQ_ENGINE_LISTEN: '1', HQ_ENGINE_IDLE_MS: '2000', FAKE_TRAY_LOG: trayLog },
      cwd: t.hqHome,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
      detached: true,
    });
    p.unref();
    engines.add(p.pid);
    return until(() => {
      const i = readInfo();
      return i && i.pid === p.pid ? i : null;
    }, label, 30_000);
  };
  const handTray = (client) => client.call('ui.tray', { exe: process.execPath, script: fakeTray, app: desktop });
  const e11 = await startEngine('11단계 엔진');
  const s11 = await pipeClient(e11.pipe, e11.token);
  await handTray(s11);
  const t11 = await until(() => trayGreeted(e11.pid), '11단계 트레이가 붙음', 30_000);
  trays.add(t11.pid);
  s11.end();
  await new Promise((r) => setTimeout(r, 6_000));
  check('트레이가 붙은 엔진은 화면도 할 일도 없어도 끝나지 않음 (트레이는 열 앱 폴더를 받음)', alive(e11.pid) && t11.app === desktop, '2초 기준으로 6초 기다림');
  const s11b = await pipeClient(e11.pipe, e11.token);
  writeFileSync(`${trayLog}.quit${t11.pid}`, '');
  await until(() => !alive(e11.pid), '11단계 트레이의 끄기로 엔진이 끝남', 30_000);
  const t11closed = await until(() => trayClosed(t11.pid), '11단계 트레이가 끝남', 10_000).catch(() => false);
  check(
    '트레이의 끄기면 붙은 연결에 끄라고(엔진까지) 알리고 엔진과 트레이가 끝남 (engine.json 지움)',
    s11b.pushes.some((p) => p.type === 'quit' && p.engine === true) && t11closed && !existsSync(infoFile),
    `알림 ${JSON.stringify(s11b.pushes.filter((p) => p.type === 'quit'))}`,
  );
  // 화면 없이 다시 켜면 다음 엔진이 넘겨받은 트레이를 다시 띄운다. 그 트레이가 죽으면 엔진은 할 일이 없을 때 스스로 끝난다
  const e12 = await startEngine('11단계 둘째 엔진');
  const s12 = await pipeClient(e12.pipe, e12.token);
  await handTray(s12);
  const t12 = await until(() => trayGreeted(e12.pid), '11단계 둘째 트레이가 붙음', 30_000);
  trays.add(t12.pid);
  await s12.call('engine.restartWhenIdle');
  s12.end();
  const e13 = await until(() => {
    const i = readInfo();
    return i && i.pid !== e12.pid && alive(i.pid) ? i : null;
  }, '11단계 다음 엔진', 60_000);
  engines.add(e13.pid);
  const t13 = await until(() => trayGreeted(e13.pid), '11단계 다음 엔진의 트레이', 30_000).catch(() => null);
  if (t13) trays.add(t13.pid);
  check('화면 없이 다시 켜면 다음 엔진이 트레이를 다시 띄움 (앞 엔진의 트레이는 끝남)', t13 !== null && t13.pid !== t12.pid && trayClosed(t12.pid), `트레이 ${t12.pid} → ${t13?.pid}`);
  const idleBefore = count(engineLog(), '할 일도 없이');
  if (t13) process.kill(t13.pid);
  await until(() => !alive(e13.pid), '11단계 트레이 없이 스스로 끝남', 30_000);
  check('트레이가 죽으면 엔진은 할 일이 없을 때 스스로 끝남', count(engineLog(), '할 일도 없이') === idleBefore + 1 && !existsSync(infoFile), '');
  // 엔진을 강제로 꺼도(트레이의 끄기가 멎은 엔진을 끌 때) 트레이는 연결이 끊긴 것을 본다. 엔진의 작업 개체 안이면 함께 꺼져 끊김을 못 봄(아이콘이 남음)
  const e14 = await startEngine('11단계 넷째 엔진');
  const s14 = await pipeClient(e14.pipe, e14.token);
  await handTray(s14);
  const t14 = await until(() => trayGreeted(e14.pid), '11단계 넷째 트레이가 붙음', 30_000);
  trays.add(t14.pid);
  s14.end();
  spawnSync('taskkill', ['/PID', String(e14.pid), '/F'], { stdio: 'ignore', windowsHide: true });
  await until(() => !alive(e14.pid), '11단계 넷째 엔진이 꺼짐', 15_000);
  const t14closed = await until(() => trayClosed(t14.pid), '11단계 넷째 트레이가 끊김을 봄', 10_000).catch(() => false);
  check('엔진이 강제로 꺼져도 트레이는 끊김을 보고 스스로 끝남 (엔진의 작업 개체 밖)', t14closed, `트레이 ${t14.pid}`);
  rmSync(infoFile, { force: true });

  check('화면 오류 없음', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  console.error(e);
  exitCode = 1;
} finally {
  // 남은 앱과 엔진은 끈다 (떼어 돈 엔진은 앱을 닫아도 남음)
  const info = readInfo();
  if (info) engines.add(info.pid);
  if (enginePid) engines.add(enginePid);
  for (const pid of [...launched, ...engines, ...trays]) {
    if (!pid || !alive(pid)) continue;
    log(`남은 프로세스를 끕니다 (pid ${pid})`);
    // 띄운 앱의 pid는 cmd.exe 감싸개라 나무째 끈다 (감싸개만 끄면 Electron이 디버거를 기다리며 남음)
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else {
      try {
        process.kill(pid);
      } catch {}
    }
    await until(() => !alive(pid), '끝남', 15_000).catch(() => {});
  }
}

const failed = results.filter((r) => !r.ok);
const ok = !failed.length && !exitCode;
console.log(`\n${ok ? '✓ 엔진 떼기 점검 통과' : '✗ 엔진 떼기 점검 실패'} (${results.length - failed.length}/${results.length}, ${Math.round((Date.now() - t0) / 1000)}초)`);
console.log(`스크린샷: ${out}`);
if (ok && !values.keep) {
  // 통과: 앱 데이터·저장소는 지운다. --out이 없으면 스크린샷(shots)만 남긴다
  for (const name of values.out ? ['.'] : readdirSync(t.root).filter((n) => n !== 'shots')) {
    try {
      rmSync(path.join(t.root, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e) {
      console.warn(`지우지 못함: ${path.join(t.root, name)} (${e.message})`);
    }
  }
} else console.log(`앱 데이터: ${t.hqHome}`);
process.exit(ok ? 0 : 1);
