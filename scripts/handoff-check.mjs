// 넘기기 점검: 실제 앱 백엔드 프로세스(가짜 에이전트, 임시 앱 데이터) + 실제 hq CLI로
// 등록 전 submit 거절 → 설정 파일로 등록(worktree에서) → submit → 열린 앱이 맡음 → 설계 결재(앱에서) → --after → 최종 결재 → 머지 → 준비 실패는 길드장 호출 → 앱을 닫으면 알림 (약 30초, 에이전트를 부르지 않음)
// 사용: npm run check:handoff
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const HQ = fileURLToPath(new URL('..', import.meta.url));
const root = mkdtempSync(path.join(os.tmpdir(), 'hq-넘기기-'));
const repo = path.join(root, '샘플 저장소');
const home = path.join(root, 'hq-home');
mkdirSync(repo);
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'test@example.invalid');
git('config', 'user.name', '테스트');
writeFileSync(path.join(repo, 'README.md'), '# 샘플\n');
git('add', '.');
git('commit', '-qm', '처음');

const env = { ...process.env, HQ_HOME: home, HQ_FAKE_AGENTS: '1', HQ_FAKE_DELAY_MS: '50' };
delete env.HQ_GUILD_AGENT;
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '통과' : '실패'} · ${name}${extra ? ` — ${extra}` : ''}`);
};

const backend = spawn(process.execPath, [path.join(HQ, 'packages/service/dist/server.js')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
let stderr = '';
backend.stderr.on('data', (d) => (stderr += d));
const pushes = [];
const waiters = new Map();
let nextId = 1;
let readyResolve;
const ready = new Promise((r) => (readyResolve = r));
createInterface({ input: backend.stdout }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.ready) readyResolve();
  else if (m.push) pushes.push(m.push);
  else if (m.id && waiters.has(m.id)) {
    const w = waiters.get(m.id);
    waiters.delete(m.id);
    m.error ? w.reject(new Error(m.error)) : w.resolve(m.result);
  }
});
const call = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiters.set(id, { resolve, reject });
    backend.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
// 비동기로: spawnSync는 이벤트 루프를 막아 백엔드 알림을 읽지 못하게 한다
const hq = (args, extraEnv = {}, cwd = repo) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(HQ, 'packages/cli/dist/main.js'), ...args], { cwd, env: { ...env, ...extraEnv } });
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('close', (code) => resolve({ code, out, err }));
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await ready;
  // 스킬처럼 등록: 등록 전 submit은 거절 → 사용자가 확인한 설정 파일로 hq project add (worktree 세션에서 불러도 원래 저장소가 등록됨)
  const wt = path.join(root, '작업 사본');
  git('worktree', 'add', '-q', wt, '-b', 'side');
  const before = await hq(['submit', '--json', '의뢰'], {}, wt);
  check('등록 전 submit 거절', before.code !== 0 && before.err.includes('거래처로 등록되어 있지 않습니다'), `코드 ${before.code}`);
  writeFileSync(path.join(root, 'project.json'), JSON.stringify({ setupCommand: null, checks: [], completion: 'merge' }));
  const add = await hq(['project', 'add', '--config-file', path.join(root, 'project.json'), '--json'], {}, wt);
  const project = add.code === 0 ? JSON.parse(add.out) : {};
  check('hq project add --config-file: worktree에서 불러도 원래 저장소를 등록', add.code === 0 && path.resolve(project.repoPath) === path.resolve(repo), add.code === 0 ? project.repoPath : add.err.trim());
  git('worktree', 'remove', wt);
  await sleep(300); // 살아 있다는 표시가 써지도록

  // HQ가 띄운 에이전트 안에서는 거절
  const guild = await hq(['submit', '--json', '의뢰'], { HQ_GUILD_AGENT: 'implement' });
  check('에이전트 안에서 submit 거절', guild.code !== 0 && guild.err.includes('에이전트(implement'), `코드 ${guild.code}`);
  // 에이전트 안에서는 읽기 명령만 (결재 없이 머지까지 가는 hq run 같은 명령도 막음)
  const guildRun = await hq(['run', '--auto-approve-design', '--auto-final', 'merge', '의뢰'], { HQ_GUILD_AGENT: 'implement' });
  const guildList = await hq(['list'], { HQ_GUILD_AGENT: 'implement' });
  check('에이전트 안에서는 읽기 명령만 (run 거절, list 됨)', guildRun.code !== 0 && guildRun.err.includes('읽기 명령만') && guildList.code === 0, `run ${guildRun.code} · list ${guildList.code}`);

  writeFileSync(path.join(root, 'goal.txt'), '안내 파일을 하나 만들어 줘.\n끝 기준: 파일이 있음');
  const t0 = Date.now();
  const sub = await hq(['submit', '--goal-file', path.join(root, 'goal.txt'), '--json']);
  const s = JSON.parse(sub.out);
  check('submit: 접수만 하고 앱이 열려 있다고 알림', sub.code === 0 && s.status === 'queued' && s.appRunning === true && s.projectId === project.id, sub.out.trim());

  const w1 = await hq(['wait', s.id, '--timeout', '60', '--json']);
  const b1 = JSON.parse(w1.out);
  check('wait: 설계 결재에서 멈춤', w1.code === 0 && b1.gate === 'design' && b1.decided === false && b1.reached === true, `${((Date.now() - t0) / 1000).toFixed(1)}초 · ${b1.status}`);
  check('앱이 맡았다는 기록', pushes.some((p) => p.type === 'log' && p.message.includes('밖에서 만든 실행을 맡았습니다') && p.message.includes(s.id)));
  check('앱 화면에 진행 알림(driver)', pushes.some((p) => p.type === 'driver' && p.runId === s.id && p.driving === 'running'));
  check('앱 화면에 결재 알림(notice)', pushes.some((p) => p.type === 'notice' && JSON.stringify(p).includes(s.id)));
  const list = await call('runs.list', {});
  check('앱 목록에 보임', JSON.stringify(list).includes(s.id));

  // 사람 대신 앱에서 결재
  // 스킬처럼: 알린 설계 결재의 stop.key를 --after로 넘겨 기다리기 시작 → 앱에서 승인 → 최종 결재에서 멈춤
  const designKey = b1.stop?.key;
  const same = await hq(['wait', s.id, '--until', 'next', '--timeout', '3', '--json']);
  check('wait --until next: 지금 결재는 건너뜀 (승인 전엔 시간 초과)', same.code === 3 && JSON.parse(same.out).gate === 'design');
  const nextWait = hq(['wait', s.id, '--after', designKey, '--timeout', '60', '--json']);
  await sleep(2500);
  await call('runs.decide', { runId: s.id, gate: 'design', decision: { action: 'approve' } });
  const w2 = await nextWait;
  const b2 = JSON.parse(w2.out);
  check('wait: 최종 결재에서 멈춤, 감정 요약', w2.code === 0 && b2.gate === 'final' && b2.report?.verdict === 'pass', JSON.stringify(b2.report));
  const text = await hq(['wait', s.id, '--timeout', '0']);
  console.log(text.out.trim().split('\n').map((l) => `    ${l}`).join('\n'));

  await call('runs.decide', { runId: s.id, gate: 'final', decision: { action: 'merge' } });
  const w3 = await hq(['wait', s.id, '--until', 'end', '--timeout', '60', '--json']);
  const b3 = JSON.parse(w3.out);
  check('wait --until end: 머지로 끝', w3.code === 0 && b3.status === 'done' && b3.finished === true && b3.worktreePath === null, b3.status);
  check('main에 머지됨', git('log', '--oneline', 'main').split('\n').length > 1, git('log', '--oneline', '-3', 'main').replaceAll('\n', ' | '));

  // 준비(작업 사본 만들기) 실패: 접수 상태로 남지 않고 길드장 호출로 → 원인을 치우고 같은 단계 다시
  git('branch', '-m', 'main', 'trunk'); // 기본 브랜치 이름이 바뀐 것처럼
  const bad = JSON.parse((await hq(['submit', '--json', '기본 브랜치가 없어진 뒤의 의뢰'])).out);
  const w6 = await hq(['wait', bad.id, '--timeout', '60', '--json']);
  const b6 = JSON.parse(w6.out);
  check('준비 실패: 길드장 호출로 알림 (접수에 남지 않음)', w6.code === 0 && b6.status === 'escalated' && b6.stop?.kind === 'gate' && /^준비 단계가 2번 실패/.test(b6.reason ?? ''), (b6.reason ?? b6.status).slice(0, 90));
  // 앱 화면이 읽는 것(작업 사본·브랜치가 없는 호출)도 오류 없이
  const detail = await call('runs.get', { runId: bad.id });
  const attention = await call('runs.attention', {});
  check('준비 실패 호출: 앱 상세·결재 목록이 읽힘', detail.gateView?.gate === 'escalation' && JSON.stringify(detail.gateView).includes('retry_stage') && JSON.stringify(attention).includes(bad.id), JSON.stringify(detail.gateView).slice(0, 120));
  git('branch', '-m', 'trunk', 'main');
  await call('runs.decide', { runId: bad.id, gate: 'escalation', decision: { action: 'retry_stage' } });
  const w7 = await hq(['wait', bad.id, '--after', b6.stop.key, '--timeout', '60', '--json']);
  check('고친 뒤 같은 단계 다시: 설계 결재까지', w7.code === 0 && JSON.parse(w7.out).gate === 'design');

  // 앱을 닫으면 표시가 지워진다
  backend.stdin.end();
  await new Promise((r) => backend.once('exit', r));
  const w4 = await hq(['wait', s.id, '--timeout', '0', '--json']);
  check('앱을 닫으면 appRunning false', JSON.parse(w4.out).appRunning === false);
  const sub2 = await hq(['submit', '--json', '닫힌 뒤 의뢰']);
  check('앱이 닫혀 있으면 submit이 알림', JSON.parse(sub2.out).appRunning === false);
  const w5 = await hq(['wait', JSON.parse(sub2.out).id, '--timeout', '30']);
  check('닫힌 채 wait: 기다리지 않고 바로 "앱이 닫혀 있음"으로 돌아옴', w5.code === 0 && w5.out.includes('앱이 닫혀 있어'), w5.out.trim().replaceAll('\n', ' | '));
} catch (e) {
  check('예외 없음', false, String(e?.stack ?? e));
} finally {
  if (backend.exitCode === null) backend.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} 통과`);
  if (failed && stderr) console.log(`백엔드 표준 오류:\n${stderr.slice(-2000)}`);
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  process.exit(failed ? 1 : 0);
}
