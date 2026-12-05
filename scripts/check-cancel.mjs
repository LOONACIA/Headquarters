// 다른 터미널에서 hq cancel로 취소할 때 프로세스 트리가 정리되는지 실제 에이전트로 확인한다 (②계획 M5).
// usage: npm run build && node scripts/check-cancel.mjs [--stage design|implement] [--after <초>] [--keep]
//
// 1. 샘플 저장소에서 hq run을 띄운다 (설계 자동 승인)
// 2. 고른 단계의 에이전트가 시작되고 --after초가 지나면, hq run 아래 프로세스 트리를 기록한다
// 3. 다른 프로세스로 hq cancel을 실행한다
// 4. hq run이 끝나고, 기록한 프로세스가 하나도 남지 않았는지, 상태·worktree·브랜치를 확인한다
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { stage: { type: 'string', default: 'implement' }, after: { type: 'string', default: '15' }, keep: { type: 'boolean' } } });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HQ = path.join(ROOT, 'packages', 'cli', 'dist', 'main.js');
const ROLE = values.stage;
const AFTER_MS = Number(values.after) * 1000;
const GOAL =
  "장바구니 화면에 '쿠폰 제거' 버튼을 추가해 줘. 누르면 적용한 쿠폰이 빠지고, 화면의 할인은 0원, 총액은 할인 전 금액으로 바로 보여야 한다. 쿠폰이 없을 때 눌러도 아무 일도 일어나지 않는다.";

if (process.platform !== 'win32') {
  console.error('Windows 전용 점검입니다');
  process.exit(2);
}
if (!existsSync(HQ)) {
  console.error('빌드가 없습니다. npm run build를 먼저 실행하세요');
  process.exit(2);
}

const work = mkdtempSync(path.join(os.tmpdir(), 'hq-cancel-'));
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
const hq = (args) => spawnSync(process.execPath, [HQ, ...args], { cwd: repo, env, encoding: 'utf8' });
const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8' }).stdout.trim();

/** 모든 프로세스 (pid, 부모, 이름, 시작 시각) */
function processTable() {
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "{0}`t{1}`t{2}`t{3}" -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CreationDate.ToString("o") }'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  return r.stdout
    .split('\n')
    .map((l) => l.trim().split('\t'))
    .filter((c) => c.length === 4)
    .map(([pid, ppid, name, created]) => ({ pid: Number(pid), ppid: Number(ppid), name, created }));
}

function descendants(rootPid) {
  const table = processTable();
  const out = [];
  const queue = [rootPid];
  while (queue.length) {
    const p = queue.shift();
    for (const c of table) {
      if (c.ppid === p && !out.some((o) => o.pid === c.pid)) {
        out.push(c);
        queue.push(c.pid);
      }
    }
  }
  return out;
}

try {
  log(`작업 폴더 ${work}`);
  spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'make-sample-repo.mjs'), repo, '--web'], { stdio: 'ignore' });
  const add = hq(['project', 'add', '--check', 'test=npm test']);
  if (add.status !== 0) throw new Error(`project add 실패: ${add.stderr || add.stdout}`);

  const file = path.join(work, 'run.log');
  const ws = createWriteStream(file);
  const run = spawn(process.execPath, [HQ, 'run', '--auto-approve-design', '--auto-final', 'merge', GOAL], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  run.stdout.pipe(ws);
  run.stderr.pipe(ws);
  let runExit;
  const exited = new Promise((r) => run.on('exit', (code) => r((runExit = code))));
  log(`hq run 시작 (pid ${run.pid}, 로그 ${file})`);

  // 실행 ID와 고른 단계의 에이전트 시작을 기다린다
  let id;
  let attempt;
  for (let i = 0; i < 600 && runExit === undefined; i++) {
    await sleep(1000);
    const list = hq(['list', '--json']);
    if (list.status === 0) id ??= JSON.parse(list.stdout)[0]?.id;
    if (!id) continue;
    const st = hq(['status', id, '--json']);
    if (st.status !== 0) continue;
    attempt = JSON.parse(st.stdout).attempts.find((a) => a.role === ROLE && a.pid && !a.endedAt);
    if (attempt) break;
  }
  if (!attempt) throw new Error(`${ROLE} 에이전트가 시작되지 않았습니다 (hq run 종료 코드 ${runExit})`);
  log(`run ${id}: ${attempt.agent} ${ROLE} 시작 (pid ${attempt.pid}), ${AFTER_MS / 1000}초 뒤 취소`);
  await sleep(AFTER_MS);

  const tree = descendants(run.pid);
  log(`hq run 아래 프로세스 ${tree.length}개: ${[...new Set(tree.map((p) => p.name))].join(', ')}`);
  const tc = Date.now();
  const cancel = hq(['cancel', id]);
  const cancelMs = Date.now() - tc;
  log(`hq cancel 종료 코드 ${cancel.status} (${(cancelMs / 1000).toFixed(1)}초)\n${cancel.stdout.trim().replace(/^/gm, '    ')}`);
  const code = await Promise.race([exited, sleep(60_000).then(() => 'timeout')]);
  log(`hq run 종료 코드 ${code}`);
  await sleep(2000);

  const after = processTable();
  const left = tree.filter((p) => after.some((a) => a.pid === p.pid && a.created === p.created));
  const st = JSON.parse(hq(['status', id, '--json']).stdout);
  const r = st.run;

  console.log('\n결과');
  check(cancel.status === 0, 'hq cancel 종료 코드 0');
  check(cancel.stdout.includes('취소를 요청했습니다'), '진행 중인 프로세스에 요청을 남김 (바로 취소가 아님)');
  check(cancelMs < 15_000, `hq cancel이 15초 안에 끝남 (${(cancelMs / 1000).toFixed(1)}초)`);
  check(code !== 'timeout', 'hq run이 끝남');
  check(tree.length > 0, `취소 전 hq run 아래 프로세스가 있었음 (${tree.length}개)`);
  check(left.length === 0, `기록한 프로세스가 하나도 남지 않음${left.length ? ` (남음: ${left.map((p) => `${p.name}:${p.pid}`).join(', ')})` : ''}`);
  check(r.status === 'cancelled', `상태 cancelled (${r.status}${r.statusReason ? `: ${r.statusReason}` : ''})`);
  check(r.ownerPid === null, '실행 소유권(lease)이 풀림');
  const lastStage = st.stages.at(-1);
  check(lastStage?.status === 'interrupted', `마지막 단계 ${lastStage?.kind} interrupted`);
  const lastAttempt = st.attempts.at(-1);
  check(lastAttempt?.outcome === 'cancelled', `마지막 에이전트 실행 cancelled (${lastAttempt?.agent} ${lastAttempt?.outcome})`);
  check(!r.worktreePath || !existsSync(r.worktreePath), 'worktree 정리됨');
  if (r.branch) check(git('branch', '--list', r.branch).includes(r.branch), `브랜치 ${r.branch}는 남음`);
  check(git('status', '--porcelain') === '', '대상 저장소가 깨끗함');

  console.log(failures.length ? `\n점검 실패 ${failures.length}개` : '\n취소 점검 통과');
  console.log(`기록: ${work}`);
  process.exitCode = failures.length ? 1 : 0;
} catch (e) {
  console.error(e instanceof Error ? e.stack : e);
  process.exitCode = 1;
} finally {
  if (!values.keep && !process.exitCode) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
