// 데스크톱 앱으로 진짜 에이전트로 의뢰 하나를 끝까지 처리한다 (③ U4).
// 화면 샘플 저장소(한글 경로, 개발 서버 있음)를 만들고, 앱 화면에서
// 거래처 등록(설정 제안) → 새 의뢰 → 설계 결재(제안안 채택 승인) → 구현·검사·E2E 감정 → 최종 결재(머지)까지 진행한다.
// 장면이 바뀔 때마다 스크린샷을 남긴다. 실제 에이전트를 부르므로 보통 3~5분, 길면 30분 걸리고 사용 한도를 쓴다.
// 창은 숨긴 채로 돌린다 (HQ_HIDDEN=1: 창을 보이지 않고 포커스도 가져가지 않음, 스크린샷은 CDP로).
// usage: node scripts/desktop-live.mjs [--out <폴더>] [--goal "<목표>"] [--timeout-min 45] [--fake] [--roles design=codex,implement=claude-code] [--show]
//   --fake   가짜 에이전트로 이 스크립트의 흐름만 빠르게 확인
//   --show   창을 띄워 진행을 눈으로 본다 (길드장이 직접 볼 때만)
//   --roles  등록한 뒤 거래처 설정의 고급 칸에서 역할을 바꾸고, 그 에이전트가 그 단계를 했는지 본다
//   --keep   임시 폴더(샘플 저장소, 앱 데이터)를 지우지 않는다. --fake로 통과하고 --out을 주었으면 지운다. 진짜 에이전트 시험은 늘 남긴다
//            (real-trial 스킬의 기록: hq status의 단계별 시간·토큰과 감정서는 앱 데이터에만 있음. 기록을 다 적은 뒤 지운다)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';
import { gitRaw, portInUse } from '@hq/core';
import { appEnv, collectErrors, markWork, shooter, sweepLeftovers } from './lib/hidden-app.mjs';

const GOAL =
  "장바구니 화면에 '쿠폰 제거' 버튼을 추가해 줘. 누르면 적용한 쿠폰이 빠지고, 화면의 할인은 0원, 총액은 할인 전 금액으로 바로 보여야 한다. 쿠폰이 없을 때 눌러도 아무 일도 일어나지 않는다.";
const { values } = parseArgs({
  options: { out: { type: 'string' }, goal: { type: 'string' }, 'timeout-min': { type: 'string', default: '45' }, fake: { type: 'boolean', default: false }, roles: { type: 'string' }, show: { type: 'boolean', default: false }, keep: { type: 'boolean', default: false } },
});
/** --roles design=codex,implement=claude-code */
const ROLES = values.roles ? Object.fromEntries(values.roles.split(',').map((kv) => kv.split('=').map((x) => x.trim()))) : null;
for (const [role, agent] of Object.entries(ROLES ?? {}))
  if (!['design', 'implement', 'verify'].includes(role) || !['claude-code', 'codex', 'antigravity'].includes(agent)) throw new Error(`--roles 형식: design=codex,implement=claude-code (${role}=${agent})`);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const desktop = path.join(ROOT, 'packages', 'desktop');
// 강제로 끝난 점검(look·desktop-smoke·desktop-live)이 남긴 숨긴 앱과 임시 폴더를 먼저 치운다
sweepLeftovers();
const work = mkdtempSync(path.join(os.tmpdir(), 'hq-live-'));
const repo = path.join(work, '길드 샘플', 'shop');
const hqHome = path.join(work, 'hq-home');
const out = values.out ? path.resolve(values.out) : path.join(work, 'shots');
mkdirSync(out, { recursive: true });
mkdirSync(path.dirname(repo), { recursive: true });
const made = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'make-sample-repo.mjs'), repo, '--web'], { encoding: 'utf8' });
if (made.status !== 0) throw new Error(`샘플 저장소를 만들지 못함: ${made.stderr}`);
// 샘플 저장소의 E2E 개발 서버 주소를 다른 프로그램이 쓰고 있으면 감정이 같은 오류로 계속 실패한다
// (넷째 밤에 미리보기용 vite 서버가 이 포트를 잡고 있어 시험 한 번을 날렸다). 요금을 쓰기 전에 멈춘다
const DEV_URL = 'http://127.0.0.1:5199/';
if (!values.fake && (await portInUse(DEV_URL))) {
  console.error(`${DEV_URL} 를 다른 프로그램이 쓰고 있습니다. 샘플 저장소의 개발 서버가 이 주소를 씁니다. 그 프로그램을 끄고 다시 실행하세요.`);
  process.exit(1);
}

// Codex·Antigravity 스킬 곳은 임시로 (앱을 열 때 길드장의 ~/.agents/skills를 "이전 것"으로 알리지 않게). Claude Code 설정·gh·git은 로그인 때문에 그대로
const env = appEnv({ work, home: hqHome, fake: values.fake, delay: 700, hidden: !values.show, logins: true });
// 강제로 끝나면 다음 점검이 숨긴 앱(진짜 에이전트를 부르는 중일 수 있음)을 끈다. 스크린샷이 이 폴더 안에 있으면 폴더는 남긴다
const mark = markWork(work, { home: hqHome, keep: values.keep || !values.out });
const deadline = Date.now() + Number(values['timeout-min']) * 60_000;
const t0 = Date.now();
const results = [];
const errors = [];
const timeline = [];
const log = (m) => {
  const line = `[${String(Math.round((Date.now() - t0) / 1000)).padStart(5)}s] ${m}`;
  timeline.push(line);
  console.log(line);
};
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};
const shot = shooter(out, log);

/** 길드원 셋(직무)의 방과 몸짓. 바뀌면 스크린샷을 남긴다 */
async function sceneKey(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.agent[data-duty]')]
      .map((a) => `${a.getAttribute('data-duty')}:${a.getAttribute('data-room') ?? ''}:${[...a.classList].find((c) => c.startsWith('pose-')) ?? ''}`)
      .join(' '),
  );
}

/** 결재 패널이나 끝 상태가 나올 때까지 기다리며 장면이 바뀔 때마다 찍는다 */
async function watchUntil(page, selectors, label) {
  let last = '';
  let lastShot = 0;
  for (;;) {
    if (Date.now() > deadline) throw new Error(`${label}: 시간 초과`);
    for (const sel of selectors) if ((await page.locator(sel).count()) > 0) return sel;
    const key = await sceneKey(page);
    if (key !== last && Date.now() - lastShot > 20_000 && shot.count < 40) {
      last = key;
      lastShot = Date.now();
      const busy = key
        .split(' ')
        .filter((k) => !/pose-idle|pose-resting/.test(k))
        .map((k) => k.split(':')[0])
        .join('+');
      log(`장면: ${key}`);
      await shot(page, `scene-${busy || 'idle'}`);
    }
    await page.waitForTimeout(3000);
  }
}

let exitCode = 0;
let app;
try {
  log(`작업 폴더 ${work}`);
  app = await electron.launch({ executablePath: electronPath, args: [desktop], env, timeout: 60_000 });
  const page = await app.firstWindow();
  collectErrors(page, errors);
  await page.setViewportSize({ width: 1600, height: 960 }).catch(() => {});
  await page.waitForSelector('.welcome', { timeout: 30_000 });

  // 거래처 등록: 전략가의 설정 제안을 그대로 쓴다
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, repo);
  await page.click('#add-project');
  await page.click('dialog >> text=저장소 폴더 고르기');
  await page.waitForFunction(() => document.querySelector('dialog .path')?.textContent?.includes('기본 브랜치'));
  await page.click('dialog >> text=설정 제안 받기');
  await page.waitForFunction(() => !document.querySelector('dialog [data-work-status]')?.textContent?.includes('읽는 중'), null, { timeout: 6 * 60_000 });
  const fields = await page.evaluate(() => {
    const v = (/** @type {string} */ k) => /** @type {HTMLInputElement} */ (document.querySelector(`dialog [data-field="${k}"]`)).value;
    const checks = [...document.querySelectorAll('dialog .check-row')].map((r) => `${/** @type {HTMLInputElement} */ (r.querySelector('[data-check-name]')).value}=${/** @type {HTMLInputElement} */ (r.querySelector('[data-check-command]')).value}`);
    return { source: document.querySelector('dialog [data-work-source]')?.textContent ?? '', setup: v('setup'), checks: checks.join('\n'), devCmd: v('devCmd'), devUrl: v('devUrl'), appCmd: v('appCmd') };
  });
  log(`제안: ${JSON.stringify(fields)}`);
  await shot(page, 'add-project');
  if (values.fake) {
    // 가짜 전략가는 저장소를 읽지 않고 빈 제안을 낸다 (검사 없이도 의뢰는 끝까지 감)
    check('전략가가 설정을 제안 (가짜: 빈 제안)', /전략가가/.test(fields.source), fields.source);
  } else {
    check('전략가가 검사 명령을 제안', /전략가가/.test(fields.source) && /npm test|node --test/.test(fields.checks), `${fields.source} · ${fields.checks}`);
    check('전략가가 개발 서버를 제안', /serve\.mjs/.test(fields.devCmd), `${fields.devCmd} ${fields.devUrl}`);
  }
  await page.click('dialog >> button:has-text("등록")');
  await page.waitForSelector('dialog', { state: 'detached' });
  // 역할 바꾸기: 거래처 설정의 접힌 고급 칸에서
  if (ROLES) {
    await page.click('#edit-project');
    await page.waitForSelector('dialog >> text=거래처 설정');
    await page.click('dialog details[data-advanced] > summary');
    for (const [role, agent] of Object.entries(ROLES)) await page.selectOption(`dialog select[data-role="${role}"]`, agent);
    await page.locator('dialog details[data-advanced]').scrollIntoViewIfNeeded();
    await shot(page, 'roles');
    await page.click('dialog >> button:has-text("저장")');
    await page.waitForSelector('dialog', { state: 'detached' });
    log(`역할 배정: ${values.roles}`);
  }

  // 새 의뢰
  await page.click('#new-run');
  await page.fill('dialog textarea', values.goal ?? GOAL);
  await page.click('dialog >> text=게시판에 붙이기');
  await page.waitForSelector('.run-card.selected', { timeout: 15_000 });
  log('의뢰를 붙였습니다');

  // 설계 결재: 질문이 있으면 제안안을 그대로 채택(답을 비워 두고 승인)
  let sel = await watchUntil(page, ['.gate-design', '.gate-escalation', '.gate-final'], '설계');
  if (sel === '.gate-design') {
    const crit = await page.locator('.gate-design .criteria li').count();
    const qs = await page.locator('.gate-design .question').count();
    const e2e = await page.locator('.gate-design .criteria .kind-e2e').count();
    await shot(page, 'design-gate');
    check('설계 결재: 완료 기준', crit > 0, `기준 ${crit}개(e2e ${e2e}), 질문 ${qs}개`);
    await page.click('.gate-design button:has-text("승인 도장")');
    log('설계 승인');
    sel = await watchUntil(page, ['.gate-final', '.gate-escalation'], '구현·감정');
  }
  if (sel === '.gate-escalation') {
    await shot(page, 'escalation');
    const text = await page.locator('.gate-escalation').innerText();
    check('길드장 호출 없이 최종 결재까지', false, text.slice(0, 300).replace(/\s+/g, ' '));
  } else {
    await shot(page, 'final-gate');
    const pass = await page.locator('.gate-final .results li.verdict-pass').count();
    const fail = await page.locator('.gate-final .results li.verdict-fail, .gate-final .results li.verdict-blocked').count();
    check('최종 결재: 감정 결과', pass > 0 && fail === 0, `합격 ${pass}, 불합격·보류 ${fail}`);
    for (const tab of ['spec', 'report', 'diff', 'stages', 'log']) {
      await page.click(`.tab[data-tab="${tab}"]`);
      await page.waitForTimeout(700);
      await shot(page, `tab-${tab}`);
    }
    await page.click('.gate-final button:has-text("보상 수령")');
    await page.click('dialog.ask [data-role=ok]');
    await page.waitForSelector('.room-vault.celebrate', { timeout: 120_000 });
    await page.waitForTimeout(1600);
    await shot(page, 'done');
    const merges = gitRaw(repo, ['log', '--merges', '--oneline']).stdout.trim();
    check('대상 저장소에 머지됨', merges !== '', merges.split('\n')[0]);
    check('대상 저장소가 깨끗함', gitRaw(repo, ['status', '--porcelain']).stdout.trim() === '');
  }
  const stages = await page.evaluate(async () => {
    const id = document.querySelector('.run-card.selected')?.getAttribute('data-run');
    // @ts-ignore
    const d = await window.hq.call('runs.get', { runId: id });
    return { id, status: d.run.status, attempts: d.attempts?.map((a) => `${a.role}/${a.agent}:${a.outcome}`) };
  }).catch((e) => ({ error: String(e) }));
  log(`실행: ${JSON.stringify(stages)}`);
  if (ROLES)
    check(
      '고급 칸에서 맡긴 에이전트가 그 단계를 함',
      Object.entries(ROLES).every(([role, agent]) => (stages.attempts ?? []).some((a) => a.startsWith(`${role}/${agent}:`))),
      (stages.attempts ?? []).join(', '),
    );
  check('화면 오류 없음', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  log(`오류: ${e instanceof Error ? e.stack : String(e)}`);
  try {
    const page = await app?.firstWindow();
    if (page) await shot(page, 'error');
  } catch {
    // 화면을 찍지 못함
  }
  exitCode = 1;
} finally {
  const closing = Date.now();
  await app?.close().catch(() => {});
  log(`앱 닫음 (${Date.now() - closing}ms)`);
}

const failed = results.filter((r) => !r.ok);
const summary = `${failed.length || exitCode ? '✗ 실제 실행 점검 실패' : '✓ 실제 실행 점검 통과'} (${results.length - failed.length}/${results.length}, ${Math.round((Date.now() - t0) / 60_000)}분)`;
log(summary);
writeFileSync(path.join(out, 'timeline.txt'), `${timeline.join('\n')}\n`);
const ok = !(failed.length || exitCode);
console.log(`스크린샷과 기록: ${out}`);
if (ok && values.fake && values.out && !values.keep) {
  // 가짜 에이전트로 통과: 샘플 저장소·앱 데이터는 지운다 (스크린샷과 기록은 --out 폴더에 남음)
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    console.warn(`임시 폴더를 지우지 못했습니다: ${work} (${e instanceof Error ? e.message : String(e)})`);
  }
} else {
  mark.release();
  console.log(`앱 데이터: ${hqHome}\n저장소: ${repo}`);
}
if (!existsSync(out)) console.log('(스크린샷 폴더 없음)');
process.exit(ok ? 0 : 1);
