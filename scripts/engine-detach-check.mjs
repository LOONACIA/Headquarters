// 엔진 떼기 시제품 점검 (docs/engine-detach.md 4절): 숨긴 앱 + 가짜 에이전트 + HQ_ENGINE_DETACHED=1.
//   1) 앱이 엔진을 따로 띄워 붙는다 (엔진은 앱의 자식 트리 밖, engine.json)
//   2) 의뢰를 붙이고 구현하는 중에 앱을 끝낸다 → 엔진은 살아 의뢰가 최종 결재까지 간다
//   3) 이 점검이 직접 파이프에 붙어 본다: 틀린 토큰은 끊기고, 맞는 토큰이면 runs.get이 된다
//   4) 앱을 다시 열면 새 엔진을 띄우지 않고 같은 엔진에 붙어 최종 결재를 보고, 머지까지 한다
//   5) engine.stop으로 엔진을 끈다 → 프로세스가 끝나고 engine.json이 지워진다
// 사용: npm run build 뒤 node scripts/engine-detach-check.mjs [--out <폴더>] [--keep]
// 창은 띄우지 않는다(HQ_HIDDEN). 앱 데이터·저장소는 %TEMP%\hq-detach-* 아래이고, 통과하면 지운다.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  HQ_ENGINE_DETACHED: '1',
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

async function launch() {
  const app = await electron.launch({ executablePath: electronPath, args: [desktop], env, timeout: 60_000 });
  const page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.waitForSelector('.titlebar .brand', { timeout: 30_000 });
  // 화면이 백엔드 준비를 기다리게 (첫 호출이 붙기 전에 가면 쌓였다 나감)
  const call = (method, params = {}) => page.evaluate(([m, p]) => window.hq.call(m, p), [method, params]);
  return { app, page, call };
}

let exitCode = 0;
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
  check('다시 연 앱이 같은 엔진에 붙음', readInfo()?.pid === info.pid);
  await second.page.click(`.run-card[data-run="${run.id}"]`);
  await second.page.waitForSelector('.gate-final', { timeout: 30_000 });
  await shot(second.page, 'final-gate-after-reopen');
  await second.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
  await until(async () => (await second.call('runs.get', { runId: run.id })).run.status === 'done', '머지');
  check('다시 연 앱에서 머지까지', true);

  // 5) 엔진 끄기
  const stopper = await pipeClient(info.pipe, info.token);
  await stopper.call('engine.stop');
  await until(() => !alive(info.pid), '엔진 끝남', 30_000);
  check('engine.stop으로 엔진이 끝나고 engine.json이 지워짐', !existsSync(infoFile));
  await second.app.close().catch(() => {});
  check('화면 오류 없음', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  console.error(e);
  exitCode = 1;
} finally {
  // 남은 엔진은 끈다 (떼어 돈 프로세스라 앱을 닫아도 남음)
  const pid = readInfo()?.pid ?? enginePid;
  if (pid && alive(pid)) {
    log(`남은 엔진을 끕니다 (pid ${pid})`);
    try {
      process.kill(pid);
    } catch {}
    await until(() => !alive(pid), '엔진 끝남', 15_000).catch(() => {});
  }
}

const failed = results.filter((r) => !r.ok);
const ok = !failed.length && !exitCode;
console.log(`\n${ok ? '✓ 엔진 떼기 점검 통과' : '✗ 엔진 떼기 점검 실패'} (${results.length - failed.length}/${results.length}, ${Math.round((Date.now() - t0) / 1000)}초)`);
console.log(`스크린샷: ${out}`);
if (ok && !values.keep && values.out) rmSync(t.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
else console.log(`앱 데이터: ${t.hqHome}`);
process.exit(ok ? 0 : 1);
