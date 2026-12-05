// 실제 세 CLI로 샘플 저장소를 끝까지 돌려 보는 스모크 점검 (②계획 테스트 전략 5).
// 한글 경로에 샘플을 만들고, 별도 HQ_HOME에서 hq run → (다른 프로세스) hq log --follow → 머지까지 확인한다.
//
// usage: node scripts/smoke.mjs [--kill-during-implement] [--known-failure] [--keep] [--goal "<목표>"]
//   --kill-during-implement  Codex가 일을 시작하면 hq 프로세스 트리를 강제 종료하고 hq resume으로 마무리
//   --known-failure          처음부터 실패하는 테스트가 있는 샘플. 그 실패를 결함으로 보지 않고 머지까지 가는지 확인
//   --web                    화면과 개발 서버가 있는 샘플에 "쿠폰 제거 버튼" 목표. E2E(테스트 작성 → Chrome 실행 → 판정)를 확인
//   --keep                   끝나도 임시 폴더를 남김 (실패하면 항상 남김)
// 종료 코드: 0 통과, 1 실패, 2 준비 실패
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: { 'kill-during-implement': { type: 'boolean' }, 'known-failure': { type: 'boolean' }, web: { type: 'boolean' }, keep: { type: 'boolean' }, goal: { type: 'string' } },
});
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HQ = path.join(ROOT, 'packages', 'cli', 'dist', 'main.js');
const WEB = values.web;
const WEB_GOAL =
  "장바구니 화면에 '쿠폰 제거' 버튼을 추가해 줘. 누르면 적용한 쿠폰이 빠지고, 화면의 할인은 0원, 총액은 할인 전 금액으로 바로 보여야 한다. 쿠폰이 없을 때 눌러도 아무 일도 일어나지 않는다.";
const GOAL =
  values.goal ??
  (WEB ? WEB_GOAL : null) ??
  '장바구니에서 상품을 빼는 removeItem(cart, sku, qty) 함수를 추가해 줘. qty를 생략하면 그 상품을 전부 빼고, 남은 수량이 0 이하가 되면 항목을 지운다. 없는 sku면 아무것도 하지 않는다.';

if (!existsSync(HQ)) {
  console.error('빌드가 없습니다. npm run build를 먼저 실행하세요');
  process.exit(2);
}

const work = mkdtempSync(path.join(os.tmpdir(), 'hq-smoke-'));
const repo = path.join(work, '샘플 저장소');
const env = { ...process.env, HQ_HOME: path.join(work, 'hq-home') };
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => {
  console.log(`  ${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures.push(what);
};

function hq(args) {
  const r = spawnSync(process.execPath, [HQ, ...args], { cwd: repo, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`hq ${args.join(' ')} 실패 (${r.status}): ${r.stderr || r.stdout}`);
  return r.stdout;
}
const hqJson = (args) => JSON.parse(hq([...args, '--json']));
const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8' }).stdout.trim();

function start(name, args) {
  const file = path.join(work, `${name}.log`);
  const ws = createWriteStream(file);
  const p = spawn(process.execPath, [HQ, ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  p.stdout.pipe(ws);
  p.stderr.pipe(ws);
  const exited = new Promise((r) => p.on('exit', (code) => r(code)));
  log(`${name} 시작 (pid ${p.pid}, 로그 ${file})`);
  return { p, file, exited };
}

function processIds(image) {
  if (process.platform !== 'win32') return [];
  const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  return r.stdout
    .split('\n')
    .filter((l) => l.startsWith('"'))
    .map((l) => Number(l.split('","')[1]));
}

// ---------- 준비 ----------
log(`작업 폴더 ${work}`);
const KNOWN = values['known-failure'];
const KNOWN_NAME = 'points: 1% 포인트 적립';
const made = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'make-sample-repo.mjs'), repo, ...(KNOWN ? ['--known-failure'] : []), ...(WEB ? ['--web'] : [])], { encoding: 'utf8' });
if (made.status !== 0) {
  console.error(made.stderr);
  process.exit(2);
}
let devUrl;
if (WEB) {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  devUrl = `http://localhost:${port}/`;
  hq(['project', 'add', '--check', 'test=npm test', '--dev-server', `node serve.mjs ${port}`, '--dev-url', devUrl]);
} else {
  hq(['project', 'add', '--check', 'test=npm test']);
}

// ---------- 실행 ----------
const codexBefore = new Set(processIds('codex.exe'));
const run = start('run', ['run', '--auto-approve-design', '--auto-final', 'merge', GOAL]);
let runId;
for (let i = 0; i < 60 && !runId; i++) {
  await sleep(500);
  runId = /실행 (\d{8}-[0-9a-f]{4}) 시작/.exec(readFileSync(run.file, 'utf8'))?.[1];
}
if (!runId) {
  console.error(readFileSync(run.file, 'utf8'));
  process.exit(2);
}
log(`run ${runId}`);
const follow = start('follow', ['log', runId, '--follow']);

let killed = false;
if (values['kill-during-implement']) {
  for (let i = 0; i < 1800 && !killed; i++) {
    await sleep(1000);
    const status = hqJson(['status', runId]).run;
    if (['done', 'failed', 'cancelled', 'escalated', 'awaiting_final_approval'].includes(status.status)) {
      log(`구현 중에 종료할 시점을 놓침 (${status.status})`);
      break;
    }
    const codexLines = readFileSync(follow.file, 'utf8')
      .split('\n')
      .filter((l) => /^\d\d:\d\d:\d\d\s+codex\s/.test(l)).length;
    if (status.status === 'implementing' && codexLines >= 3) {
      await sleep(15_000);
      const owner = hqJson(['status', runId]).run.ownerPid;
      log(`Codex 활동 ${codexLines}줄 → hq 프로세스 ${owner} 트리 강제 종료`);
      spawnSync('taskkill', ['/PID', String(owner), '/T', '/F'], { stdio: 'ignore' });
      killed = true;
    }
  }
}
const runExit = await run.exited;
log(`hq run 종료 코드 ${runExit}`);

if (killed) {
  await sleep(2000);
  const leftover = processIds('codex.exe').filter((p) => !codexBefore.has(p));
  const mid = hqJson(['status', runId]).run;
  log(`중단 시점: ${mid.status}, Codex 세션 ${mid.implSessionId}`);
  const resume = start('resume', ['resume', runId, '--auto-final', 'merge']);
  log(`hq resume 종료 코드 ${await resume.exited}`);
  console.log('\n중단과 재개');
  check(leftover.length === 0, `강제 종료 뒤 남은 codex.exe 없음 (${leftover.join(', ') || '없음'})`);
  check(mid.status === 'implementing' && !!mid.implSessionId, '중단 시점에 구현 상태와 Codex 세션 ID가 저장됨');
}

const followExit = await Promise.race([follow.exited, sleep(15_000).then(() => 'timeout')]);
if (followExit === 'timeout') follow.p.kill();

// ---------- 확인 ----------
const { run: end, attempts, stages } = hqJson(['status', runId]);
const followText = readFileSync(follow.file, 'utf8');
console.log('\n결과');
check(end.status === 'done', `상태 done (${end.status}${end.statusReason ? `: ${end.statusReason}` : ''})`);
check(followExit === 0, 'hq log --follow가 실행 종료와 함께 끝남');
for (const needle of ['▶ 설계 시작', '→ 의뢰서(spec)', '▶ 구현 시작', '✓ 검사 test', '⚖ 검증 1회차', '→ 감정서(report)', '● 상태: 완료']) {
  check(followText.includes(needle), `log --follow에 "${needle}"`);
}
check(!followText.includes(end.worktreePath ?? '\u0000'), '활동 설명에 worktree 절대 경로가 없음');
check(!/💬 \{/.test(followText), '구조화 출력(JSON)이 말풍선으로 나오지 않음');
const parents = git('rev-list', '--parents', '-n', '1', 'main').split(' ').length;
check(parents === 3, 'main 최신 커밋이 --no-ff 머지 커밋');
const subjects = git('log', '--topo-order', '--format=%s', 'main');
for (const s of ['hq: spec approved', 'hq: implement attempt 1', 'hq: verify round 1', 'hq: merge']) check(subjects.includes(s), `커밋 "${s}"`);
const reportFile = path.join(repo, end.runDir ?? '', `report-${end.verifyRound}.json`);
const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : undefined;
check(report?.verdict === 'pass', `report-${end.verifyRound}.json verdict pass (${report?.verdict})`);
check(git('status', '--porcelain') === '', '대상 저장소가 깨끗함');
check(!existsSync(end.worktreePath ?? ''), 'worktree 정리됨');
check(git('branch', '--list', 'hq/*') === '', '머지한 브랜치 정리됨');
if (KNOWN) {
  // 기준선 실패는 그대로 남고, 새 실패는 없어야 한다
  const tap = spawnSync(process.execPath, ['--test', '--test-reporter=tap'], { cwd: repo, encoding: 'utf8' });
  const notOk = tap.stdout.split('\n').filter((l) => /^\s*not ok \d+ - /.test(l) && !/\.js$/.test(l.trim()));
  check(notOk.length === 1 && notOk[0].includes(KNOWN_NAME), `머지 뒤 main에서 실패는 기준선 테스트 하나뿐 (${notOk.map((l) => l.trim()).join(' | ') || '없음'})`);
} else {
  const test = spawnSync('npm.cmd', ['test'], { cwd: repo, encoding: 'utf8', shell: true });
  check(test.status === 0, '머지 뒤 main에서 npm test 통과');
}
if (KNOWN) {
  console.log('\n기준선 비교');
  check(followText.includes('기준선 test') && followText.includes('작업 전부터 실패'), 'log --follow에 기준선 검사 실패가 보임');
  check(followText.includes('기준선의 실패뿐이라 통과로 봄'), '검사가 기준선 실패만 있어 통과로 판정됨');
  const rc = report?.checks?.[0];
  check(rc?.baselineFailed === true && Array.isArray(rc?.newFailures) && rc.newFailures.length === 0, `report의 검사: baselineFailed, 새 실패 없음 (${JSON.stringify(rc)})`);
  const checkStages = stages.filter((s) => s.kind === 'checks');
  const knownBlamed = checkStages.some((s) => (s.output ?? []).some?.((c) => (c.newFailures ?? []).some((f) => f.includes(KNOWN_NAME))));
  check(!knownBlamed, `어느 검사 회차에서도 기준선 테스트를 새 실패로 보지 않음 (검사 ${checkStages.length}회, 구현 재시도 ${end.implRetries})`);
}
if (WEB) {
  console.log('\nE2E');
  const acceptance = JSON.parse(readFileSync(path.join(repo, end.runDir ?? '', 'acceptance.json'), 'utf8'));
  const e2eIds = acceptance.criteria.filter((c) => c.verify === 'e2e').map((c) => c.id);
  check(e2eIds.length > 0, `설계에 e2e 기준이 있음 (${e2eIds.join(', ') || '없음'})`);
  for (const needle of ['◌ 개발 서버 준비됨', '→ E2E 테스트', '◌ 개발 서버 끔']) check(followText.includes(needle), `log --follow에 "${needle}"`);
  const tests = report?.e2e?.tests ?? [];
  check(tests.length > 0 && tests.every((t) => t.pass), `마지막 report의 E2E 테스트 모두 통과 (${tests.map((t) => `${t.id}:${t.pass}`).join(', ')})`);
  const shots = tests.map((t) => path.join(env.HQ_HOME, 'runs', runId, t.screenshot ?? '-'));
  check(shots.length > 0 && shots.every((f) => existsSync(f)), `스크린샷이 앱 데이터에 있음 (${shots.length}장)`);
  const verifyAttempts = attempts.filter((a) => a.role === 'verify' && a.outcome === 'ok');
  check(verifyAttempts.filter((a) => a.resumedSession).length === end.verifyRound, `회차마다 판정이 같은 검증자 대화를 이어 감 (검증 ${end.verifyRound}회차, 호출 ${verifyAttempts.length}번)`);
  const free = await new Promise((r) => {
    const c = net.connect(Number(new URL(devUrl).port), '127.0.0.1');
    c.once('connect', () => (c.destroy(), r(false)));
    c.once('error', () => r(true));
  });
  check(free, '끝난 뒤 개발 서버 포트가 비어 있음');
  const e2eLines = followText.split('\n').filter((l) => /E2E AC-\d+/.test(l)).map((l) => l.trim());
  console.log(`  (구현 재시도 ${end.implRetries}번, 검증 ${end.verifyRound}회차)`);
  for (const l of e2eLines) console.log(`    ${l}`);
}
if (killed) check(attempts.some((a) => a.agent === 'codex' && a.resumedSession && a.outcome === 'ok'), '재개한 구현이 같은 Codex 세션을 이어 감');

console.log('\n에이전트 실행');
for (const a of attempts) console.log(`  ${a.agent.padEnd(11)} ${a.role.padEnd(9)} ${String(a.outcome).padEnd(11)} resumed=${a.resumedSession}`);
console.log(`단계 ${stages.length}개, 걸린 시간 ${((Date.now() - t0) / 1000).toFixed(0)}초`);
console.log(git('log', '--graph', '--oneline', '-n', '8', 'main'));

if (failures.length) {
  console.log(`\n실패 ${failures.length}건. 기록: ${work}`);
  process.exit(1);
}
console.log('\n스모크 통과');
if (values.keep) console.log(`기록: ${work}`);
else rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
