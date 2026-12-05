// 실제 세 CLI로 샘플 저장소에서 비교 실험 1건 (②계획 M6 검증).
// 파이프라인(설계 자동 승인, 머지) → 같은 base에서 단독 실행 → hq experiment report(표, CSV) 확인.
//
// usage: node scripts/experiment-sample.mjs [--web] [--solo-agent claude-code|codex] [--goal "<목표>"] [--keep]
//   --web   화면과 개발 서버가 있는 샘플에 "쿠폰 제거 버튼" 목표 (E2E 검증, 다시 그리지 않는 함정이 있음)
// 종료 코드: 0 통과, 1 실패, 2 준비 실패
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { web: { type: 'boolean' }, 'solo-agent': { type: 'string' }, goal: { type: 'string' }, keep: { type: 'boolean' } } });
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HQ = path.join(ROOT, 'packages', 'cli', 'dist', 'main.js');
const WEB = values.web;
const AGENT = values['solo-agent'] ?? 'claude-code';
const GOAL =
  values.goal ??
  (WEB
    ? "장바구니 화면에 '쿠폰 제거' 버튼을 추가해 줘. 누르면 적용한 쿠폰이 빠지고, 화면의 할인은 0원, 총액은 할인 전 금액으로 바로 보여야 한다. 쿠폰이 없을 때 눌러도 아무 일도 일어나지 않는다."
    : '장바구니에서 상품을 빼는 removeItem(cart, sku, qty) 함수를 추가해 줘. qty를 생략하면 그 상품을 전부 빼고, 남은 수량이 0 이하가 되면 항목을 지운다. 없는 sku면 아무것도 하지 않는다.');

if (!existsSync(HQ)) {
  console.error('빌드가 없습니다. npm run build를 먼저 실행하세요');
  process.exit(2);
}
const work = mkdtempSync(path.join(os.tmpdir(), 'hq-experiment-'));
const repo = path.join(work, '샘플 저장소');
const env = { ...process.env, HQ_HOME: path.join(work, 'hq-home') };
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);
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
const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8' }).stdout.trim();

log(`작업 폴더 ${work}`);
const made = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'make-sample-repo.mjs'), repo, ...(WEB ? ['--web'] : [])], { encoding: 'utf8' });
if (made.status !== 0) {
  console.error(made.stderr);
  process.exit(2);
}
if (WEB) {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  hq(['project', 'add', '--check', 'test=npm test', '--dev-server', `node serve.mjs ${port}`, '--dev-url', `http://localhost:${port}/`]);
} else {
  hq(['project', 'add', '--check', 'test=npm test']);
}

const file = path.join(work, 'experiment.log');
const ws = createWriteStream(file);
const p = spawn(process.execPath, [HQ, 'experiment', '--auto-approve-design', '--auto-final', 'merge', '--solo-agent', AGENT, GOAL], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
p.stdout.pipe(ws);
p.stderr.pipe(ws);
log(`hq experiment 시작 (pid ${p.pid}, 로그 ${file})`);
const code = await new Promise((r) => p.on('exit', r));
await new Promise((r) => ws.end(r));
log(`hq experiment 종료 코드 ${code}`);
const out = readFileSync(file, 'utf8');
const pipelineId = /실험 1\/2 — 파이프라인 실행 (\d{8}-[0-9a-f]{4})/.exec(out)?.[1];
const soloId = /실험 2\/2 — 단독 실행 (\d{8}-[0-9a-f]{4})/.exec(out)?.[1];

console.log('\n결과');
check(code === 0, `hq experiment 종료 코드 0 (${code})`);
check(!!pipelineId && !!soloId, `두 실행 ID (${pipelineId}, ${soloId})`);
if (!pipelineId || !soloId) {
  console.log(out.slice(-3000));
  process.exit(1);
}
const pipe = JSON.parse(hq(['status', pipelineId, '--json']));
const solo = JSON.parse(hq(['status', soloId, '--json']));
check(pipe.run.status === 'done', `파이프라인 완료 (${pipe.run.status})`);
check(solo.run.status === 'done', `단독 실행 완료 (${solo.run.status}: ${solo.run.statusReason})`);
check(solo.run.baseCommit === pipe.run.baseCommit, '같은 base 커밋');
check(solo.run.kind === 'solo' && solo.run.soloAgent === AGENT && solo.run.specFrom === pipelineId, '단독 실행 기록 (kind, 에이전트, 기준 출처)');
const soloAttempt = solo.attempts.find((a) => a.role === 'solo');
check(soloAttempt?.agent === AGENT && soloAttempt?.outcome === 'ok', `단독 실행 에이전트 ${AGENT} 성공 (${soloAttempt?.outcome})`);
// 단독 실행 프롬프트에 spec·기준이 없어야 한다
const soloPrompt = readFileSync(soloAttempt.promptFile, 'utf8');
const acceptance = JSON.parse(git('show', `main:${pipe.run.runDir}/acceptance.json`));
check(!acceptance.criteria.some((c) => soloPrompt.includes(c.desc)) && !/AC-\d+/.test(soloPrompt), '단독 실행 프롬프트에 완료 기준이 없음');
check(git('branch', '--list', solo.run.branch) !== '', `단독 실행 브랜치가 남음 (${solo.run.branch})`);
check(git('merge-base', '--is-ancestor', solo.run.branch, 'main') === '' && spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', solo.run.branch, 'main']).status !== 0, '단독 실행 브랜치는 main에 머지되지 않음');
check(!existsSync(solo.run.worktreePath ?? ''), '단독 실행 worktree 정리됨');
check(git('status', '--porcelain') === '', '대상 저장소가 깨끗함');

const csv = path.join(work, 'experiment.csv');
const report = JSON.parse(hq(['experiment', 'report', soloId, '--json', '--csv', csv]))[0];
check(report.sameSpec === true, '채점 기준이 같은 설계 회차');
check(report.sameVerifier === true, `검증 에이전트·모델·격리가 같음 (${report.solo.verifier?.agent} ${report.solo.verifier?.models.join(',')})`);
check(report.sameIsolation === true, '두 쪽에서 모두 쓴 에이전트의 격리 설정이 같음');
check(readFileSync(csv, 'utf8').trim().split(/\r?\n/).length === 3, 'CSV 3줄 (머리글 + 두 쪽)');

console.log(`\n${hq(['experiment', 'report', soloId])}`);
console.log(`걸린 시간 ${((Date.now() - t0) / 1000).toFixed(0)}초`);
if (failures.length) {
  console.log(`\n실패 ${failures.length}건. 기록: ${work}`);
  process.exit(1);
}
console.log('\n비교 실험 통과');
if (values.keep) console.log(`기록: ${work}`);
else rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
