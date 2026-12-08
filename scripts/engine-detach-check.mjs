// 엔진 떼기 시제품 점검 (docs/engine-detach.md 4절): 숨긴 앱 + 가짜 에이전트 + HQ_ENGINE_DETACHED=force
// (숨김 실행은 =1로는 떼지 않는다, 설계안 3.9절).
//   1) 앱이 엔진을 따로 띄워 붙는다 (엔진은 앱의 자식 트리 밖, engine.json)
//   2) 의뢰를 붙이고 구현하는 중에 앱을 끝낸다 → 엔진은 살아 의뢰가 최종 결재까지 간다
//   3) 이 점검이 직접 파이프에 붙어 본다: 틀린 토큰은 끊기고, 맞는 토큰이면 runs.get이 된다
//      (인사 전 연결이 알림을 받지 않는 것은 packages/service/test/pipe-hub.test.ts)
//   4) 앱을 다시 열면 새 엔진을 띄우지 않고 같은 엔진에 붙어 최종 결재를 보고, 머지까지 한다
//   5) hq app --quit → 앱과 엔진이 함께 끝나고 engine.json이 지워진다 (시제품에는 --engine 구분이 없음)
//   6) 떼어 띄운 엔진이 남은 채 값 없이 앱을 열면 새 엔진을 띄우지 않고 거기에 붙는다 → engine.stop으로 끈다
// 사용: npm run build 뒤 node scripts/engine-detach-check.mjs [--out <폴더>] [--keep]
// 창은 띄우지 않는다(HQ_HIDDEN). 앱 데이터·저장소는 %TEMP%\hq-detach-* 아래이고, 통과하면 지운다
// (--out이 없으면 스크린샷만 그 아래 shots에 남김).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';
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
  let next = 1;
  let ready;
  const readyP = new Promise((r) => (ready = r));
  const closed = new Promise((r) => socket.once('close', () => r(true)));
  createInterface({ input: socket }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.ready) ready(true);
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

const engineLog = () => {
  try {
    return readFileSync(path.join(t.hqHome, 'logs', 'engine.log'), 'utf8');
  } catch {
    return '';
  }
};
const count = (text, needle) => text.split(needle).length - 1;

let exitCode = 0;
const launched = [];
const engines = new Set();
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
  client.end();

  // 4) 앱을 다시 열면 같은 엔진에 붙는다
  const second = await launch();
  await until(async () => (await second.call('runs.get', { runId: run.id }).catch(() => null))?.run.status === 'awaiting_final_approval', '다시 연 앱');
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

  // 5) hq app --quit: 앱도 엔진도 끝난다 (밖에서 끄라고 한 쪽은 앱 데이터 폴더를 놓아주기를 기다림)
  const cli = fileURLToPath(new URL('../packages/cli/dist/main.js', import.meta.url));
  const q = spawnSync(process.execPath, [cli, 'app', '--quit', '--wait', '30', '--json'], { env, encoding: 'utf8', timeout: 60_000 });
  const quitOut = (() => {
    try {
      return JSON.parse(q.stdout.trim().split('\n').at(-1) ?? '');
    } catch {
      return null;
    }
  })();
  await until(() => !alive(second.pid), '앱 끝남', 30_000).catch(() => {});
  check('hq app --quit → 앱과 엔진이 함께 끝나고 engine.json이 지워짐', q.status === 0 && quitOut?.closed === true && !alive(info.pid) && !alive(second.pid) && !existsSync(infoFile), `종료 코드 ${q.status}, ${q.stdout.trim()}`);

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
  check('화면 오류 없음', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  console.error(e);
  exitCode = 1;
} finally {
  // 남은 앱과 엔진은 끈다 (떼어 돈 엔진은 앱을 닫아도 남음)
  const info = readInfo();
  if (info) engines.add(info.pid);
  if (enginePid) engines.add(enginePid);
  for (const pid of [...launched, ...engines]) {
    if (!pid || !alive(pid)) continue;
    log(`남은 프로세스를 끕니다 (pid ${pid})`);
    try {
      process.kill(pid);
    } catch {}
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
