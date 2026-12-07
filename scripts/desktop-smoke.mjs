// 데스크톱 앱 화면 자동 점검 (③ U0~U3): 가짜 길드원(HQ_FAKE_AGENTS=1)과 임시 저장소로
// 거래처 등록 → 새 의뢰 → 설계 결재(수정 요청 1번 → 승인) → 최종 결재(머지) → 완료를 화면에서 끝까지 하고, 거래처 설정을 고친 뒤
// 가짜 상황 두 가지(사용 한도 → 여관 → 자동 재개, 오류 반복 → 길드장 호출 → 같은 단계 다시)를 거친 뒤
// (그 사이에 같은 거래처의 다음 의뢰가 앞 의뢰를 기다리지 않는지, 기본 브랜치가 앞으로 가면 최종 결재에 알리는지도 본다)
// 앱을 다시 열어 장면이 복원되는지 본다. 단계마다 스크린샷을 남긴다.
// 창은 숨긴 채로 돌린다 (HQ_HIDDEN=1: 창을 보이지 않고 포커스도 가져가지 않음, 스크린샷은 CDP로).
// usage: node scripts/desktop-smoke.mjs [--out <스크린샷 폴더>] [--keep] [--delay <ms>] [--show]
//   --show  창을 띄워 진행을 눈으로 본다 (길드장이 직접 볼 때만)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';
import { gitRaw, HQ_SKILL_MARK } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';

const { values } = parseArgs({ options: { out: { type: 'string' }, keep: { type: 'boolean', default: false }, delay: { type: 'string', default: '900' }, show: { type: 'boolean', default: false } } });
const desktop = fileURLToPath(new URL('../packages/desktop', import.meta.url));
// package.json: 거래처 등록에서 파일만 보고 바로 채우는 것(설치 명령·검사·개발 서버)을 보려고 둔다. 의존성이 없어 설치하지 않는다
const t = makeTempRepo(
  {
    'README.md': '# 샘플 앱\n\n데스크톱 점검용 저장소입니다.\n',
    'package.json': `${JSON.stringify({ name: 'sample', private: true, scripts: { test: 'node --test', dev: 'vite' } }, null, 2)}\n`,
  },
  { prefix: 'hq-desktop-' },
);
const out = values.out ? path.resolve(values.out) : path.join(t.root, 'shots');
mkdirSync(out, { recursive: true });
// 사용자 이름 찾기가 이 컴퓨터의 gh 로그인·git 이름을 읽지 않게: 빈 gh 설정 폴더와 가짜 git 사용자 이름
const ghDir = path.join(t.root, 'gh-config');
mkdirSync(ghDir, { recursive: true });
const gitGlobal = path.join(t.root, 'gitconfig');
writeFileSync(gitGlobal, '[user]\n\tname = Hong Gildong\n\temail = gildong@example.invalid\n');
// Claude Code 스킬 설치 버튼이 길드장의 ~/.claude를 건드리지 않게
const claudeConfig = path.join(t.root, 'claude-config');
const env = { ...process.env, HQ_HOME: t.hqHome, HQ_FAKE_AGENTS: '1', HQ_FAKE_DELAY_MS: values.delay, HQ_QUIET: '1', GH_CONFIG_DIR: ghDir, GIT_CONFIG_GLOBAL: gitGlobal, CLAUDE_CONFIG_DIR: claudeConfig };
delete env.ELECTRON_RUN_AS_NODE;
if (values.show) delete env.HQ_HIDDEN;
else env.HQ_HIDDEN = '1';

const t0 = Date.now();
const results = [];
const errors = [];
const log = (m) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s] ${m}`);
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
};

async function launch() {
  const app = await electron.launch({ executablePath: electronPath, args: [desktop], env, timeout: 60_000 });
  const page = await app.firstWindow();
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.waitForSelector('.titlebar .brand', { timeout: 30_000 });
  return { app, page };
}
let n = 0;
const shot = async (page, name) => {
  const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  log(`스크린샷 ${path.basename(file)}`);
};

// 앱을 열 때 이전 스킬 알림: 이 앱이 설치했지만 지금 스킬 글과 다른 파일을 미리 둔다
const skillFile = path.join(claudeConfig, 'skills', 'hq', 'SKILL.md');
mkdirSync(path.dirname(skillFile), { recursive: true });
writeFileSync(skillFile, `---\nname: hq\ndescription: 이전 것\n---\n${HQ_SKILL_MARK}\n이전 스킬 글\n`);

let exitCode = 0;
try {
  log(`작업 폴더 ${t.root}`);
  const { app, page } = await launch();
  await page.waitForSelector('.welcome');
  // 이전 스킬 알림 → 업데이트 단추
  const skillToast = await page.waitForSelector('#skill-update', { timeout: 10_000 }).then(() => true, () => false);
  if (skillToast) await page.click('#skill-update');
  const skillUpdated = await page
    .waitForFunction(() => [...document.querySelectorAll('.toast')].some((x) => x.textContent?.includes('업데이트했습니다')), null, { timeout: 10_000 })
    .then(() => true, () => false);
  const skillText = readFileSync(skillFile, 'utf8');
  check('앱을 열 때 이전 스킬이면 알림, 단추로 업데이트', skillToast && skillUpdated && !skillText.includes('이전 스킬 글') && skillText.includes(HQ_SKILL_MARK) && !skillText.includes('{{HQ}}'));
  // 알림은 누르면 닫힌다. 남겨 두면 본부 화면의 높이 손잡이를 가려 다음 점검이 끌지 못한다
  for (const t of await page.locator('.toast').all()) await t.click().catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 5_000 }).catch(() => {});
  // 구독 사용량: 첫 화면 소개 카드마다 5시간·주간 막대. 가짜 도른의 주간 86%는 주의 색
  await page.waitForFunction(() => document.querySelectorAll('.welcome-card .usage-win').length === 6, null, { timeout: 15_000 }).catch(() => {});
  const welcomeUsage = await page.locator('.welcome-card .usage').allInnerTexts();
  // 기본 창에서는 이름표에 역할까지 ("도른 · 대장장이"), 좁게 줄어들 때만 이름만
  check('본부 이름표: 기본 창에서는 역할까지 보임', (await page.locator('.hq-view.compact').count()) === 0 && (await page.locator('.hq-view .agent-name .duty').first().isVisible()));
  check('첫 화면: 빈 게시판 쪽지에 거래처 등록 단추, 환영 패널에 처음 쓰는 순서 (지금 할 일: 거래처 등록)', (await page.locator('.run-list .empty .btn').innerText()).includes('거래처 등록하기') && (await page.locator('.welcome-steps li.now').innerText()).includes('거래처 등록'));
  check('첫 화면: 길드원마다 구독 사용량 (5시간·주간)', welcomeUsage.length === 3 && welcomeUsage.every((x) => /5시간/.test(x) && /주간/.test(x)) && (await page.locator('.welcome-card .usage-win.warn').count()) === 1, welcomeUsage.join(' / ').replace(/\s+/g, ' '));
  await shot(page, 'empty');

  // 본부 화면(3D): 카메라를 돌리면 길드원 겹층도 옮겨 가고, 손잡이로 높이를 바꾸면 기억하며 두 번 누르면 처음 크기
  const elinAt = () => page.locator('.agent[data-agent="claude-code"]').evaluate((e) => e.style.transform);
  const elin0 = await elinAt();
  await page.click('.hq-turn-btn >> nth=1');
  const turned = await elinAt();
  await page.click('.hq-turn-btn >> nth=0');
  check('본부 화면: 돌리기 단추로 카메라가 돌고 이름표가 따라감', turned !== elin0 && (await elinAt()) === elin0, `${elin0} → ${turned}`);
  const hqH = () => page.locator('.hq-view').evaluate((e) => Math.round(e.getBoundingClientRect().height));
  const h0 = await hqH();
  const split = await page.locator('.hq-split').boundingBox();
  await page.mouse.move(split.x + split.width / 2, split.y + split.height / 2);
  await page.mouse.down();
  await page.mouse.move(split.x + split.width / 2, split.y + split.height / 2 + 90, { steps: 4 });
  await page.mouse.up();
  const h1 = await hqH();
  const savedH = await page.evaluate(() => localStorage.getItem('hq.viewHeight'));
  await page.dblclick('.hq-split');
  const h2 = await hqH();
  check('본부 화면: 손잡이로 높이를 바꾸고 두 번 누르면 처음 크기', h1 > h0 + 60 && savedH === String(h1) && h2 === h0, `${h0} → ${h1} → ${h2}`);
  // 끌지 않고 한 번 누르기만 하면 높이를 정하지 않는다 (화면 비율 맞춤 그대로)
  await page.click('.hq-split');
  check('본부 화면: 손잡이를 누르기만 하면 높이를 저장하지 않음', (await page.evaluate(() => localStorage.getItem('hq.viewHeight'))) === null && (await hqH()) === h0);

  // 거래처 등록: 폴더 고르기 창은 주 프로세스에서 바꿔 끼운다 (앱 코드는 그대로)
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, t.repo);
  await page.click('#add-project');
  await page.waitForSelector('dialog [data-work-source]');
  check('거래처 등록: 폴더를 고르기 전에는 요약 없이 안내만', !(await page.locator('dialog [data-work-summary]').isVisible()) && /폴더를 고르면/.test(await page.locator('dialog [data-work-source]').innerText()));
  await page.click('dialog >> text=저장소 폴더 고르기');
  await page.waitForFunction(() => document.querySelector('dialog .path')?.textContent?.includes('기본 브랜치'));
  // 폴더를 고르면 엘린을 부르지 않고 파일만 보고 바로 채운다. 칸은 접혀 있고 요약으로 보인다 (2026-12-07 길드장 결정)
  const summaryOf = async (key) => (await page.locator(`dialog [data-summary="${key}"]`).innerText()).replace(/\s+/g, ' ').trim();
  const detected = {
    source: await page.locator('dialog [data-work-source]').innerText(),
    setup: await summaryOf('setup'),
    checks: await summaryOf('checks'),
    dev: await summaryOf('devServer'),
    folded: !(await page.locator('dialog [data-field="setup"]').isVisible()) && !(await page.locator('dialog [data-branch-follow="guild"]').isVisible()),
  };
  await shot(page, 'add-project-detected');
  check(
    '거래처 등록: 폴더를 고르면 파일만 보고 바로 채움 (설치 없음, npm test, Vite 개발 서버 5199), 칸은 접혀 있음',
    /파일을 보고 추정 · Node \(npm\) · package\.json/.test(detected.source) &&
      /없음 ?package\.json에 의존성이 없어/.test(detected.setup) &&
      /test npm test ?package\.json의 "test" 스크립트: node --test/.test(detected.checks) &&
      detected.dev.includes('npm run dev -- --port 5199 --strictPort → http://localhost:5199/') &&
      detected.folded,
    JSON.stringify(detected),
  );
  // 직접 고치기: 개발 서버 명령의 포트를 바꾸면 주소가 따라간다
  await page.click('dialog [data-work-edit] > summary');
  await page.fill('dialog [data-field="devCmd"]', 'npm run dev -- --port 5300 --strictPort');
  const followed = [await page.inputValue('dialog [data-field="devUrl"]'), await page.locator('dialog [data-work-source]').innerText()];
  check('거래처 등록: 개발 서버 포트를 고치면 주소가 따라가고, 고친 것이 보임', followed[0] === 'http://localhost:5300/' && followed[1].endsWith('· 직접 고침'), followed.join(' / '));
  await page.click('dialog >> text=설정 제안 받기');
  await page.waitForSelector('dialog >> text=가짜 에이전트의 제안', { timeout: 30_000 });
  check('거래처 등록: 엘린 제안이 오면 그 값으로 바뀜', /엘린이 저장소를 읽고 제안/.test(await page.locator('dialog [data-work-source]').innerText()) && (await page.inputValue('dialog [data-field="devCmd"]')) === '');
  // 검사 이름을 비우면 명령에서 짓는다
  await page.fill('dialog [data-check-command] >> nth=0', 'node -e "process.exit(0)"');
  const autoName = await summaryOf('checks');
  check('거래처 등록: 검사 이름을 비우면 저절로 지음 (check)', autoName.startsWith('check node -e'), autoName);
  await shot(page, 'add-project');
  await page.click('dialog >> button:has-text("등록")');
  await page.waitForSelector('dialog', { state: 'detached' });
  check('거래처 등록', true);

  // 새 의뢰
  await page.click('#new-run');
  await page.fill('dialog textarea', '안내 파일 hq-fake.md를 만들어 줘');
  await page.click('dialog >> text=게시판에 붙이기');
  await page.waitForSelector('.run-card.selected', { timeout: 10_000 });
  await page.waitForSelector('.agent[data-agent="claude-code"].pose-reading, .agent[data-agent="claude-code"].pose-thinking', { timeout: 20_000 });
  await page.waitForTimeout(300);
  await shot(page, 'designing');
  check('전략실에서 설계 중', true);
  // 의뢰인이 정문으로 들어와 창구 앞에서 의뢰를 말한다
  const visitorSays = await page
    .waitForSelector('.visitor-bubble.show', { timeout: 8_000 })
    .then((e) => e.innerText())
    .catch(() => '');
  check('본부 화면: 새 의뢰를 붙이면 의뢰인이 창구에 와서 의뢰를 말함', visitorSays.includes('hq-fake.md'), visitorSays);

  // 설계 결재: 질문에 답하면 승인이 막히고 수정 요청이 열린다 → 수정 요청 → 2회차 승인
  await page.waitForSelector('.gate-design', { timeout: 60_000 });
  const gm = await page.locator('.agent[data-agent="claude-code"]').getAttribute('class');
  check('전략가가 집무실 앞에서 기다림', /pose-waiting/.test(gm ?? ''), gm ?? '');
  check('결재 종이 울림', (await page.locator('.bell.ringing').count()) === 1);
  await page.click('.gm-hit');
  check('본부 화면: 길드장을 누르면 결재 패널을 깜빡여 알림', (await page.locator('.gate-design.flash').count()) === 1);
  await page.waitForSelector('.tab.active[data-tab="spec"]', { timeout: 5_000 }).catch(() => {});
  await page.waitForSelector('.tab-body .criteria li', { timeout: 5_000 }).catch(() => {});
  await page.waitForFunction(() => document.querySelector('#inbox')?.textContent?.includes('결재 대기 1'), null, { timeout: 5_000 }).catch(() => {});
  // 결재를 기다리는 카드에 기다린 시간 칩 자리가 있다 (10분이 안 되면 비어서 보이지 않음)
  check('결재 대기 카드: 기다린 시간 칩은 10분 전에는 숨김', (await page.locator('.run-card.needs-gate .wait-age').count()) === 1 && !(await page.locator('.run-card.needs-gate .wait-age').isVisible()));
  check('설계 결재를 열면 가운데에 의뢰서 탭', (await page.locator('.tab.active[data-tab="spec"]').count()) === 1 && (await page.locator('.tab-body .criteria li').count()) >= 1);
  check('게시판에 결재 대기 1, 창 제목에 (1)', (await page.locator('#inbox').innerText()).includes('결재 대기 1') && (await page.title()).startsWith('(1) '), await page.title());
  // 창 틀 대신 그린 제목 표시줄: 끌기 영역, 오른쪽 운영체제 단추 자리를 비움, 결재 수 단추는 누를 수 있게
  const bar = await page.evaluate(() => {
    const el = document.querySelector('.titlebar');
    const chip = document.querySelector('#title-waiting');
    const o = navigator.windowControlsOverlay;
    return {
      text: el?.textContent ?? '',
      drag: el ? getComputedStyle(el).getPropertyValue('-webkit-app-region') : '',
      chip: chip?.textContent ?? '',
      chipDrag: chip ? getComputedStyle(chip).getPropertyValue('-webkit-app-region') : '',
      clear: o?.visible ? chip.getBoundingClientRect().right <= o.getTitlebarAreaRect().right : true,
    };
  });
  check('제목 표시줄: 길드 본부 이름과 결재 1, 창 단추와 겹치지 않음', bar.text.includes('Headquarters') && bar.chip === '결재 1' && bar.drag === 'drag' && bar.chipDrag === 'no-drag' && bar.clear, JSON.stringify(bar));
  check('결재 중에는 머리에 철회 버튼이 없음 (결재 패널에만)', (await page.locator('.detail-actions button:has-text("의뢰 철회")').count()) === 0 && (await page.locator('.gate-design button:has-text("철회")').count()) === 1);
  await shot(page, 'design-gate');
  await page.fill('.gate-design .question textarea', '파일 이름은 hq-fake.md 그대로 좋아요. 내용에 날짜도 넣어 주세요');
  check('답변하면 승인 비활성', await page.locator('.gate-design button:has-text("승인 도장")').isDisabled());
  await page.click('.gate-design button:has-text("수정 요청")');
  await page.waitForSelector('.gate-design h3:has-text("2회차")', { timeout: 60_000 });
  check('수정 요청 → 2회차 설계', true);
  check(
    '2회차: 1회차와 달라진 기준 표시 (새 기준 1개, 질문 없음)',
    (await page.locator('.gate-design .crit-diff').innerText()).includes('새 기준 1개') &&
      (await page.locator('.gate-design li.crit-new').count()) === 1 &&
      (await page.locator('.gate-design .question').count()) === 0,
  );
  // 브랜치 이름: 기본 규칙(AI 추천, 날짜 없음)으로 만든 이름. 고치면 저장소에 비춰 보고, 쓸 수 없으면 승인을 막는다
  const gateBranch = await page.inputValue('#gate-branch');
  const gateNote = await page.locator('.gate-design .branch-note').innerText();
  await page.fill('#gate-branch', 'main');
  await page.waitForFunction(() => /기본 브랜치/.test(document.querySelector('.gate-design .branch-note')?.textContent ?? ''), null, { timeout: 5_000 }).catch(() => {});
  const blocked = [await page.locator('.gate-design .branch-note').innerText(), await page.locator('.gate-design button:has-text("승인 도장")').isDisabled()];
  await page.fill('#gate-branch', 'docs/hq-fake-guide');
  await page.waitForFunction(() => /고친 이름으로/.test(document.querySelector('.gate-design .branch-note')?.textContent ?? ''), null, { timeout: 5_000 }).catch(() => {});
  check(
    '설계 결재: 브랜치 전체 이름 (AI 추천 docs/…), 기본 브랜치 이름은 막고 고친 이름은 받음',
    gateBranch === 'docs/fake-request' && /규칙: AI 추천/.test(gateNote) && /기본 브랜치/.test(String(blocked[0])) && blocked[1] === true && !(await page.locator('.gate-design button:has-text("승인 도장")').isDisabled()),
    `${gateBranch} · ${gateNote} · ${blocked.join(' / ')}`,
  );
  await shot(page, 'design-gate-r2');
  await page.click('.gate-design button:has-text("승인 도장")');

  // 구현 → 검사 → 감정
  await page.waitForSelector('.agent[data-agent="codex"].pose-editing, .agent[data-agent="codex"].pose-thinking', { timeout: 30_000 });
  await page.waitForTimeout(500);
  await shot(page, 'workshop');
  check('공방에서 구현 중', true);
  await page.waitForSelector('.flag.pass', { timeout: 60_000 });
  await page.waitForSelector('.gate-final', { timeout: 90_000 });
  check('감정소 도장 합격', (await page.locator('.stamp.show.pass').count()) === 1);
  await page.waitForSelector('.tab.active[data-tab="report"]', { timeout: 5_000 }).catch(() => {});
  check('최종 결재가 되면 가운데에 감정서 탭', (await page.locator('.tab.active[data-tab="report"]').count()) === 1);
  await shot(page, 'final-gate');
  // 없어야 할 것: 집무실에서 결재를 기다리는 길드원의 말풍선이 방 명패·간판에 가리는 것 (진짜 길드원 시험에서 봄).
  // 가짜 길드원은 이때 말풍선이 떠 있지 않을 때가 많아, 진짜 감정사가 남긴 길이의 말을 잠깐 띄워 잰다
  await page.waitForSelector('.agent.pose-waiting:not(.walking)', { timeout: 10_000 });
  const bubbleCover = await page.evaluate(async () => {
    const b = document.querySelector('.agent.pose-waiting .agent-bubble');
    const [text, shown] = [b.textContent, b.classList.contains('show')];
    b.textContent = '두 E2E 테스트가 모두 통과했고 스크린샷에서도 화면 표시와 배지 미표시·오류 숨김 상태를 확인했습니다. AC-1부터 AC-11까지 모든 완료 기준에 대해…';
    b.classList.add('show');
    Object.assign(b.style, { transition: 'none', pointerEvents: 'auto' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = b.getBoundingClientRect();
    const covered = new Set();
    for (let fx = 0.05; fx < 1; fx += 0.1) {
      for (let fy = 0.15; fy < 1; fy += 0.35) {
        const e = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
        if (e && !b.contains(e)) covered.add(e.getAttribute('class') || e.tagName);
      }
    }
    Object.assign(b.style, { transition: '', pointerEvents: '' });
    b.textContent = text;
    if (!shown) b.classList.remove('show');
    return [...covered];
  });
  check('결재를 기다리는 길드원의 말풍선이 방 명패·간판에 가리지 않음', bubbleCover.length === 0, bubbleCover.join(', '));

  // 최종 결재: 고칠 점을 적으면 머지 대신 "고쳐 오게 하기" → 공방·시험장·감정소를 다시 거쳐 최종 결재로
  const reworkBtn = page.locator('.gate-final button:has-text("고쳐 오게 하기")');
  const mergeBtn = page.locator('.gate-final button:has-text("보상 수령")');
  const reworkBefore = [await reworkBtn.isDisabled(), await mergeBtn.isDisabled()];
  await page.fill('.gate-final textarea', '안내 파일 끝에 빈 줄을 하나 더 넣어 주세요');
  const typed = [await reworkBtn.isDisabled(), await mergeBtn.isDisabled()];
  check('최종 결재: 고칠 점을 적으면 머지 대신 고쳐 오게 하기', reworkBefore.join() === 'true,false' && typed.join() === 'false,true', `before=${reworkBefore} typed=${typed}`);
  await reworkBtn.click();
  // 결재 패널이 내려갔다가(공방으로) 감정 2회차를 마치고 다시 올라와야 한다
  await page.waitForSelector('.gate-final', { state: 'detached', timeout: 30_000 });
  await page.waitForSelector('.gate-final', { timeout: 90_000 });
  const reworked = await page.locator('.detail .run-meta, .detail dl').first().innerText().catch(() => page.locator('.detail').innerText());
  // 최종 결재로 돌아오면 가운데는 감정서 탭이 된다. 기록은 기록 탭에서 읽는다
  check('고쳐 오게 한 뒤 최종 결재로 돌아오면 다시 감정서 탭', (await page.locator('.tab.active[data-tab="report"]').count()) === 1);
  await page.click('.tab[data-tab="log"]');
  const reworkLog = await page.locator('.tab-body').innerText().catch(() => '');
  check('고쳐 오게 한 의뢰가 시험·감정을 다시 거쳐 최종 결재로 돌아옴', /구현\s*2회차/.test(reworked) && /감정\s*2회차/.test(reworked) && /최종 결재: 고쳐 오게 함/.test(reworkLog), reworked.replace(/\s+/g, ' '));

  // 최종 결재: 머지 (확인 상자)
  await page.click('.gate-final button:has-text("보상 수령")');
  await page.click('dialog.ask [data-role=ok]');
  await page.waitForSelector('.room-vault.celebrate', { timeout: 60_000 });
  await page.waitForTimeout(1600);
  await shot(page, 'done');
  check('주점에서 축하', (await page.locator('.agent.pose-celebrating').count()) === 3);

  const tabChecks = {
    spec: ['의뢰서 탭에 완료 기준', '.tab-body .criteria li', 2],
    report: ['감정서 탭에 합격 기준', '.tab-body .results li.verdict-pass', 2],
    diff: ['변경 탭에 추가 줄', '.tab-body pre.diff .add', 1],
    stages: ['단계 탭에 에이전트 호출', '.tab-body table.grid tbody tr', 4],
  };
  for (const [tab, [name, sel, min]] of Object.entries(tabChecks)) {
    await page.click(`.tab[data-tab="${tab}"]`);
    await page.waitForFunction(() => !document.querySelector('.tab-body')?.textContent?.includes('읽는 중'));
    const count = await page.locator(sel).count();
    check(name, count >= min, `${count}개`);
    await shot(page, `tab-${tab}`);
  }
  check('길드원 카드 3장', (await page.locator('.crew-card').count()) === 3);
  check('길드원 카드에 구독 사용량', (await page.locator('.crew-card .usage-win').count()) === 6);

  // 길드원 상태 창: 구독 사용량 표와 다시 확인
  await page.click('button:has-text("길드원 상태")');
  await page.waitForSelector('dialog .usage-table tr', { timeout: 15_000 });
  await page.click('#usage-refresh');
  await page.waitForFunction(() => !document.querySelector('#usage-refresh')?.hasAttribute('disabled'));
  const usageRows = await page.locator('dialog .usage-table tr').allInnerTexts();
  check('길드원 상태: 구독 사용량 표와 다시 확인', usageRows.length === 3 && usageRows.every((r) => /다시 채워짐/.test(r)) && (await page.locator('dialog .usage-table td > .usage-win').evaluateAll((els) => els.every((e, i) => i % 2 === 0 || e.getBoundingClientRect().top > els[i - 1].getBoundingClientRect().top))), usageRows.map((r) => r.replace(/\s+/g, ' ')).join(' / '));
  await shot(page, 'agents-usage');
  await page.click('dialog button:has-text("닫기")');

  const merged = existsSync(path.join(t.repo, 'hq-fake.md')) && gitRaw(t.repo, ['log', '--merges', '--oneline']).stdout.trim() !== '';
  check('대상 저장소에 머지됨', merged);
  // 머지 커밋: 설계 담당이 정한 제목, 끝 표기에 의뢰 번호 (결정 47). 브랜치 이름은 기록 폴더 이름으로 확인
  const mergeMsg = gitRaw(t.repo, ['log', '--merges', '-1', '--format=%s%n%(trailers:key=Headquarters-Run,valueonly)']).stdout.trim();
  check(
    '결재에서 고친 브랜치 이름으로 일하고, 설계 담당이 정한 제목으로 머지함',
    /^(docs|feat): 가짜 의뢰 처리\n\d{8}-\w+$/.test(mergeMsg) && gitRaw(t.repo, ['ls-tree', '-d', '--name-only', 'HEAD', '.headquarters/runs/']).stdout.includes('-hq-fake-guide'),
    mergeMsg.replace('\n', ' / '),
  );
  check('대상 저장소가 깨끗함', gitRaw(t.repo, ['status', '--porcelain']).stdout.trim() === '');

  // 거래처 설정 고치기: 검사를 하나 더 넣으면 다음 의뢰부터 시험장 깃발이 둘
  // (CLI로 넣은 듯한 60의 배수가 아닌 시간 제한: 고급 칸이 분으로 반올림해 몰래 바꾸지 않는지 본다)
  const pid = await page.evaluate(async () => (await window.hq.call('projects.list', {}))[0].id);
  await page.evaluate(async (id) => {
    const p = (await window.hq.call('projects.list', {})).find((x) => x.id === id);
    await window.hq.call('projects.update', { id, config: { timeouts: { ...p.config.timeouts, designSec: 90 } } });
  }, pid);
  await page.click('#edit-project');
  await page.waitForSelector('dialog >> text=거래처 설정');
  const checkRows = () => page.$$eval('dialog .check-row', (rows) => rows.map((r) => `${r.querySelector('[data-check-name]').value}=${r.querySelector('[data-check-command]').value}`));
  const before = await checkRows();
  check('설정 창에 지금 설정이 채워져 있음 (검사는 줄마다 이름·명령 칸)', before.length === 1 && before[0] === 'check=node -e "process.exit(0)"', before.join(' | '));
  await shot(page, 'project-settings');
  await page.waitForFunction(() => /AI 추천/.test(document.querySelector('dialog label[data-branch-follow="guild"]')?.textContent ?? ''), null, { timeout: 5_000 }).catch(() => {});
  const follow = await page.locator('dialog label[data-branch-follow="guild"]').innerText();
  check('거래처 설정: 브랜치 이름은 길드 설정 따르기 (AI 추천)', (await page.locator('dialog label[data-branch-follow="guild"] input').isChecked()) && /AI 추천 \(예: fix\/cart-total\)/.test(follow), follow);
  check('거래처 설정: 커밋 공동 작성자 칸이 없음 (늘 붙임)', (await page.locator('dialog [data-co-authors]').count()) === 0 && !(await page.locator('dialog').innerText()).includes('공동 작성자'));
  const appDataWarning = page.locator('dialog [data-app-data-warning]');
  check('거래처 설정: 앱 실행 명령 아래에 실제 데이터 폴더 경고가 보임 (P40)', (await appDataWarning.isVisible()) && /실제 데이터 폴더/.test(await appDataWarning.innerText()));
  // 고급 칸: 처음엔 접혀 있고, 펼치면 지금 역할 배정·시간 제한이 채워져 있다. 구현 후보는 셋 다 (미라는 S11부터)
  const advanced = page.locator('dialog details[data-advanced]');
  const advFolded = !(await page.locator('dialog select[data-role="design"]').isVisible());
  await advanced.locator('summary').click();
  const advValues = [
    await page.locator('dialog select[data-role="design"]').inputValue(),
    await page.locator('dialog select[data-role="implement"]').inputValue(),
    await page.locator('dialog select[data-role="verify"]').inputValue(),
    await page.locator('dialog input[data-timeout="implementSec"]').inputValue(),
    await page.locator('dialog input[data-timeout="e2eTestSec"]').inputValue(),
  ];
  const implementChoices = await page.locator('dialog select[data-role="implement"] option').allInnerTexts();
  check(
    '거래처 설정: 고급 칸에 역할 배정·시간 제한이 채워져 있음, 미라도 구현 후보',
    advFolded && advValues.join() === 'claude-code,codex,antigravity,45,30' && implementChoices.length === 3 && implementChoices.some((x) => x.includes('미라')),
    `${advValues.join()} / ${implementChoices.join(', ')}`,
  );
  // 역할 배정 안내: 기본 조합은 안내 없음, 시험해 지나간 조합(도른 설계 · 엘린 구현)은 알리기만, 시험하지 않은 조합과 스스로 감정은 경고
  const roleNote = async () => {
    const el = page.locator('dialog small[data-role-note]');
    return [(await el.innerText()).trim(), await el.evaluate((x) => x.classList.contains('bad'))];
  };
  const setRoles = async (design, implement, verify) => {
    await page.selectOption('dialog select[data-role="design"]', design);
    await page.selectOption('dialog select[data-role="implement"]', implement);
    await page.selectOption('dialog select[data-role="verify"]', verify);
  };
  await setRoles('codex', 'claude-code', 'antigravity');
  const testedNote = await roleNote();
  await setRoles('antigravity', 'codex', 'antigravity');
  const untestedNote = await roleNote();
  await setRoles('codex', 'claude-code', 'claude-code');
  const selfNote = await roleNote();
  await setRoles('claude-code', 'antigravity', 'codex');
  const agyNote = await roleNote();
  await setRoles('claude-code', 'codex', 'antigravity');
  const defaultNote = await roleNote();
  check(
    '거래처 설정: 역할 배정 안내 (시험한 조합은 알리기만, 시험하지 않은 조합·스스로 감정은 경고, 미라 구현은 인터넷 제약)',
    /한 번 시험해 머지까지/.test(testedNote[0]) && !testedNote[1] &&
      /시험하지 않은 조합/.test(untestedNote[0]) && /도른 설계 · 엘린 구현 · 미라 감정, 엘린 설계 · 미라 구현 · 도른 감정입니다/.test(untestedNote[0]) && untestedNote[1] &&
      /엘린이 만든 것을 스스로 감정/.test(selfNote[0]) && selfNote[1] &&
      /한 번 시험해 머지까지/.test(agyNote[0]) && /미라가 구현하면 .*인터넷을 쓰지 못합니다/.test(agyNote[0]) && !agyNote[1] &&
      defaultNote[0] === '' && !defaultNote[1],
    [testedNote, untestedNote, selfNote, agyNote, defaultNote].map((x) => `${x[1] ? '경고' : '알림'} "${x[0]}"`).join(' / '),
  );
  await advanced.scrollIntoViewIfNeeded();
  await shot(page, 'project-advanced');
  await page.click('dialog [data-add-check]');
  await page.fill('dialog [data-check-name] >> nth=1', 'lint');
  await page.fill('dialog [data-check-command] >> nth=1', 'node -e "process.exit(0)"');
  // 데스크톱 앱 첫 화면: 다음 의뢰 하나만 창을 띄워 찍는다 (찍은 뒤 설정을 비워 창이 계속 뜨지 않게)
  const appCmd = page.locator('dialog input[placeholder^="예: dotnet run"]');
  const windowsApp = process.platform === 'win32';
  if (windowsApp) await appCmd.fill(`powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = '샘플 앱'; $f.Width = 480; $f.Height = 320; [void]$f.ShowDialog()"`);
  const designShown = await page.locator('dialog input[data-timeout="designSec"]').inputValue();
  await page.click('dialog >> button:has-text("저장")');
  await page.waitForSelector('dialog', { state: 'detached' });
  const designKept = await page.evaluate(async (id) => (await window.hq.call('projects.list', {})).find((x) => x.id === id).config.timeouts.designSec, pid);
  check('거래처 설정: 고급 칸이 건드리지 않은 시간 제한은 그대로 저장 (90초 → 1.5분으로 보이고 90초 유지)', designShown === '1.5' && designKept === 90, `${designShown}분 → ${designKept}초`);

  // 길드 설정: 동시 진행은 기본 제한 없음, 고치면 저장된다 (점검의 나머지는 제한 없이 진행)
  const openGuild = async () => {
    await page.click('#guild-settings');
    await page.waitForSelector('dialog >> text=길드 설정');
    return page.locator('#concurrency').inputValue();
  };
  const limitDefault = await openGuild();
  const handoverDefault = [await page.locator('#limit-handover').isChecked(), await page.locator('#owner-agents input:checked').evaluateAll((els) => els.map((e) => e.dataset.ownerAgent).join(','))];
  // 브랜치 이름: 기본은 AI 추천. 사용자 이름을 고르면 찾아서 채운다 (점검에서는 가짜 git 사용자 이름)
  const branchDefault = [await page.locator('#guild-branch label[data-branch-mode="ai"] input[type=radio]').isChecked(), await page.locator('#guild-branch [data-branch-preview]').innerText()];
  await page.click('#guild-branch label[data-branch-mode="user"] input[type=radio]');
  await page.waitForFunction(() => document.querySelector('#guild-branch input[data-branch-value="user"]')?.value === 'hong-gildong', null, { timeout: 10_000 }).catch(() => {});
  const userPreview = await page.locator('#guild-branch [data-branch-preview]').innerText();
  check(
    '길드 설정: 브랜치 이름 기본은 AI 추천, 사용자 이름을 고르면 찾아서 채움',
    branchDefault[0] === true && /fix\/cart-total/.test(String(branchDefault[1])) && userPreview.includes('hong-gildong/cart-total') && /git 사용자 이름에서 찾음/.test(await page.locator('#guild-branch .branch-found').innerText()),
    `${branchDefault[1]} → ${userPreview}`,
  );
  await page.locator('#guild-branch').scrollIntoViewIfNeeded();
  await shot(page, 'guild-branch');
  await page.selectOption('#concurrency', '2');
  // 사용 한도 넘기기를 끈다: 아래 [휴식] 의뢰가 다른 길드원에게 넘어가지 않고 여관에서 쉬게 (넘기기는 엔진 테스트가 지킨다)
  await page.uncheck('#limit-handover');
  await page.click('dialog >> button:has-text("저장")');
  await page.waitForSelector('dialog', { state: 'detached' });
  const limitSaved = await openGuild();
  check('길드 설정: 동시 진행은 기본 제한 없음, 고치면 저장됨', limitDefault === '' && limitSaved === '2', `${limitDefault || '제한 없음'} → ${limitSaved}`);
  const handoverSaved = [await page.locator('#limit-handover').isChecked(), await page.locator('#owner-agents input').first().isDisabled()];
  check('길드 설정: 사용 한도 넘기기는 기본 켬(길드장이 직접 쓰는 길드원은 엘린), 끄면 저장됨', JSON.stringify(handoverDefault) === '[true,"claude-code"]' && JSON.stringify(handoverSaved) === '[false,true]', `${JSON.stringify(handoverDefault)} → ${JSON.stringify(handoverSaved)}`);
  check('길드 설정: 브랜치 이름 규칙이 저장됨', (await page.locator('#guild-branch label[data-branch-mode="user"] input[type=radio]').isChecked()) && (await page.inputValue('#guild-branch input[data-branch-value="user"]')) === 'hong-gildong');
  // Codex 샌드박스 칸: 가짜 길드원 모드에서는 쓰지 않는다고 알린다 (실제 점검은 단위 테스트와 hq doctor로 확인)
  const sandboxState = await page.locator('#codex-sandbox-state').filter({ hasText: '가짜 길드원' }).textContent({ timeout: 10_000 }).catch(() => '');
  check('길드 설정: Codex 샌드박스 칸 (가짜 길드원 모드 안내)', !!sandboxState && (await page.locator('#codex-sandbox').isDisabled()), sandboxState ?? '');
  await shot(page, 'guild-settings');
  // Claude Code 스킬 (앞에서 업데이트해 최신): 제거 → 설치(바로 적용) → 제거. 설치 위치는 점검용 CLAUDE_CONFIG_DIR
  const skillAt = async (state) => page.waitForSelector(`#hq-skill-state[data-state="${state}"]`, { timeout: 10_000 }).then(() => true, () => false);
  const skillButtons = async () => [await page.locator('#hq-skill-install').isVisible(), await page.locator('#hq-skill-uninstall').isVisible()];
  const skillWasCurrent = (await skillAt('current')) && JSON.stringify(await skillButtons()) === '[false,true]';
  await page.click('#hq-skill-uninstall');
  const skillMissing = (await skillAt('missing')) && JSON.stringify(await skillButtons()) === '[true,false]' && !existsSync(skillFile);
  await page.click('#hq-skill-install');
  const skillInstalled = (await skillAt('current')) && JSON.stringify(await skillButtons()) === '[false,true]' && existsSync(skillFile) && readFileSync(skillFile, 'utf8').includes('<!-- hq-skill:managed');
  await page.locator('#hq-skill').scrollIntoViewIfNeeded();
  await shot(page, 'guild-skill');
  await page.click('#hq-skill-uninstall');
  const skillRemoved = (await skillAt('missing')) && !existsSync(skillFile);
  check('길드 설정: Claude Code 스킬 설치·제거 (점검용 폴더)', skillWasCurrent && skillMissing && skillInstalled && skillRemoved, `최신 ${skillWasCurrent} → 제거 ${skillMissing} → 설치 ${skillInstalled} → 제거 ${skillRemoved}`);
  await page.selectOption('#concurrency', '');
  await page.click('dialog >> button:has-text("저장")');
  await page.waitForSelector('dialog', { state: 'detached' });

  // 가짜 상황 1: 사용 한도 → 여관에서 휴식 → 스스로 재개 → 최종 결재에서 철회
  const newRun = async (goal) => {
    await page.click('#new-run');
    await page.fill('dialog textarea', goal);
    await page.click('dialog >> text=게시판에 붙이기');
    await page.waitForSelector('dialog', { state: 'detached' });
    await page.waitForSelector('.gate-design', { timeout: 60_000 });
    const branch = await page.inputValue('#gate-branch');
    await page.click('.gate-design button:has-text("승인 도장")');
    return branch;
  };
  const withdraw = async () => {
    const id = await page.locator('.run-card.selected').getAttribute('data-run');
    await page.click('.gate-final button:has-text("의뢰 철회")');
    await page.click('dialog.ask [data-role=ok]');
    await page.waitForFunction((id) => document.querySelector(`.run-card[data-run="${id}"]`)?.textContent?.includes('철회'), id, { timeout: 30_000 });
  };
  const innBranch = await newRun('[휴식] [여러 파일] 여관에서 쉬었다가 해 줘');
  check('길드 설정을 바꾼 뒤 새 의뢰는 사용자 이름 접두사', innBranch === 'hong-gildong/fake-request', innBranch);
  await page.waitForSelector('.agent[data-agent="codex"][data-room="inn"].pose-resting', { timeout: 60_000 });
  await page.waitForTimeout(400);
  const innSign = await page.locator('.inn-sign').innerText();
  await page.waitForTimeout(1600); // 여관까지 걸어가는 모습이 끝난 뒤에 찍는다
  await shot(page, 'inn');
  check('사용 한도: 도른이 여관에서 휴식, 일어날 시각 표시', /일어남/.test(innSign), innSign);
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  check('사용 한도: 스스로 재개해 최종 결재까지', true);
  // 변경 탭: 파일 목록, 잠금 파일은 접어 두고 펼칠 때 그림, 한글·공백 경로, 줄 번호
  await page.click('.tab[data-tab="diff"]');
  await page.waitForSelector('.tab-body .diff-view', { timeout: 10_000 });
  const diffView = await page.evaluate(() => ({
    list: [...document.querySelectorAll('.diff-files li .diff-path')].map((x) => x.textContent),
    open: [...document.querySelectorAll('details.diff-file')].map((d) => `${d.dataset.path}:${d.open ? 'open' : 'fold'}`),
    lockLines: document.querySelectorAll('details.diff-file[data-path="package-lock.json"] .diff-lines > span').length,
    gutter: [...document.querySelectorAll('details.diff-file[data-path="notes/한글 목록.md"] .diff-lines > span.add i')].map((i) => i.textContent).join(','),
  }));
  await page.click('details.diff-file[data-path="package-lock.json"] > summary');
  // toggle 이벤트는 누른 뒤 따로 온다
  await page.waitForSelector('details.diff-file[data-path="package-lock.json"] .diff-lines > span', { timeout: 3_000 }).catch(() => {});
  const lockOpened = await page.locator('details.diff-file[data-path="package-lock.json"] .diff-lines > span').count();
  check(
    '변경 탭: 파일 목록과 파일별 칸 (잠금 파일은 접어 둠)',
    diffView.list.join('|') === 'hq-fake.md|notes/한글 목록.md|package-lock.json' && diffView.open.join('|') === 'hq-fake.md:open|notes/한글 목록.md:open|package-lock.json:fold' && diffView.lockLines === 0 && lockOpened > 0 && diffView.gutter === ',1,,2,,3,,4,,5',
    JSON.stringify({ ...diffView, lockOpened }),
  );
  await shot(page, 'tab-diff-files');
  await page.click('.tab[data-tab="report"]');
  if (windowsApp) {
    await page.waitForSelector('.gate-final .app-window img', { timeout: 15_000 }).catch(() => {});
    const appWindow = await page.locator('.gate-final .app-window').innerText().catch(() => '');
    check('데스크톱 앱: 최종 결재에 감정 전에 찍은 첫 화면', /"샘플 앱"/.test(appWindow) && (await page.locator('.gate-final .app-window img').count()) === 1, appWindow.replace(/\s+/g, ' ').slice(0, 120));
    await page.locator('.gate-final .app-window').scrollIntoViewIfNeeded();
    // 좁은 결재 칸에서도 그림 비율을 지킨다 (높이를 고정하고 폭만 줄이면 오른쪽 닫기 단추가 잘렸음)
    const fitShot = await page.locator('.gate-final .app-window img').evaluate((img) => {
      const frame = img.closest('.shot-frame').getBoundingClientRect();
      const panel = img.closest('.gate-final').getBoundingClientRect();
      const r = img.getBoundingClientRect();
      return { ratio: +(r.width / r.height).toFixed(2), natural: +(img.naturalWidth / img.naturalHeight).toFixed(2), inside: frame.right <= panel.right + 1 };
    });
    check('데스크톱 앱: 첫 화면 그림은 좁은 칸에서도 비율 그대로', Math.abs(fitShot.ratio - fitShot.natural) < 0.03 && fitShot.inside, JSON.stringify(fitShot));
    // 넓은 감정서 탭에서는 원래 폭(최대 520)쯤으로: 칸 폭만큼 늘이지 않는다 (비율은 CSS만으로도 지켜지니 폭을 따로 본다).
    // 앱 창(466×313)은 틀 높이(300)보다 조금 길 뿐이라 아래를 가리지 않고 높이에 맞춰 조금 줄인다
    // (처음 판은 13px를 가리고 "위쪽만 보입니다"를 띄웠다: 이 확인을 넣으며 찾음)
    await page.click('.tab[data-tab="report"]');
    await page.waitForSelector('.tab-body .app-window img', { timeout: 5_000 });
    await page.waitForFunction(() => document.querySelector('.tab-body .app-window img')?.complete);
    const wideShot = await page.locator('.tab-body .app-window img').evaluate((img) => ({
      frame: Math.round(img.closest('.shot-frame').getBoundingClientRect().width),
      natural: img.naturalWidth,
      body: Math.round(img.closest('.tab-body').getBoundingClientRect().width),
      note: img.closest('.shot').querySelector('.shot-note')?.textContent ?? null,
      cropped: img.getBoundingClientRect().height > img.closest('.shot-frame').clientHeight + 1,
    }));
    check(
      '감정서 탭: 앱 첫 화면 그림은 원래 폭(최대 520) 가까이, 조금 긴 그림은 가리지 않고 줄임',
      wideShot.body > Math.min(wideShot.natural, 520) + 40 &&
        wideShot.frame <= Math.min(wideShot.natural, 520) + 5 &&
        wideShot.frame >= Math.min(wideShot.natural, 520) * 0.9 &&
        wideShot.note === '' &&
        wideShot.cropped === false,
      JSON.stringify(wideShot),
    );
    // 키보드로도 크게·작게
    const shotImg = page.locator('.gate-final .app-window img');
    await shotImg.focus();
    await page.keyboard.press('Enter');
    const zoomed = await shotImg.evaluate((img) => img.closest('.shot').classList.contains('zoom'));
    await page.keyboard.press(' ');
    const unzoomed = await shotImg.evaluate((img) => !img.closest('.shot').classList.contains('zoom'));
    check('스크린샷: 키보드(Enter·Space)로 크게·작게', zoomed && unzoomed, `${zoomed} ${unzoomed}`);
    await shot(page, 'app-window');
    // 직접 써 보기: 작업 폴더에서 앱을 띄웠다가 멈추기. 그동안 결재 버튼은 그대로 쓸 수 있다
    await page.click('.gate-final .try-out button:has-text("앱 띄우기")');
    await page.waitForSelector('.gate-final .try-out .try-note.good', { timeout: 15_000 }).catch(() => {});
    const tryRunning = await page.locator('.gate-final .try-out').innerText();
    const gateFree = await page.evaluate(() => [...document.querySelectorAll('.gate-final .gate-actions button')].filter((b) => b.disabled).map((b) => b.textContent?.trim()));
    await page.click('.gate-final .try-out button:has-text("멈추기")');
    await page.waitForSelector('.gate-final .try-out button:has-text("앱 띄우기")', { timeout: 15_000 }).catch(() => {});
    const tryStopped = await page.locator('.gate-final .try-out').innerText();
    check(
      '직접 써 보기: 작업 폴더에서 앱을 띄우고 멈춤, 머지·철회 버튼은 잠기지 않음',
      /앱을 띄웠습니다/.test(tryRunning) && /저절로 끕니다/.test(tryRunning) && /길드장이 껐습니다/.test(tryStopped) && !gateFree.some((t) => /보상 수령|의뢰 철회/.test(t ?? '')),
      `${tryRunning.replace(/\s+/g, ' ')} → ${tryStopped.replace(/\s+/g, ' ')} · 잠긴 버튼: ${gateFree.join(',')}`,
    );
    await page.click('#edit-project');
    await page.waitForSelector('dialog >> text=거래처 설정');
    await appCmd.fill('');
    await page.click('dialog >> button:has-text("저장")');
    await page.waitForSelector('dialog', { state: 'detached' });
  }
  check('고친 설정이 새 의뢰에 적용 (시험장 깃발 2개)', (await page.locator('.flags .flag').count()) === 2, `${await page.locator('.flags .flag').count()}개`);

  // 같은 거래처의 다음 의뢰도 앞 의뢰를 기다리지 않고 최신 기본 브랜치에서 바로 시작한다.
  // 그사이 사용자가 main에 커밋하면 앞 의뢰의 최종 결재에 알린다 (P24)
  gitRaw(t.repo, ['commit', '-q', '--allow-empty', '-m', '사용자가 그사이 커밋함']);
  // 키보드로: Ctrl+N으로 새 의뢰 창, Ctrl+Enter로 붙이기
  await page.keyboard.press('Control+n');
  await page.waitForSelector('dialog textarea');
  // 쓰다가 Esc로 닫아도 다시 열면 되살아난다
  await page.fill('dialog textarea', '쓰다 만 의뢰');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.keyboard.press('Control+n');
  await page.waitForSelector('dialog textarea');
  check('새 의뢰: Esc로 닫았다 다시 열면 쓰던 내용이 되살아남', (await page.locator('dialog textarea').inputValue()) === '쓰다 만 의뢰' && (await page.locator('dialog .draft-note').count()) === 1);
  await page.fill('dialog textarea', '[호출] 망치가 부러지는 의뢰');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('dialog', { state: 'detached' });
  check('Ctrl+N으로 새 의뢰 창, Ctrl+Enter로 붙이기', true);
  await page.waitForSelector('.gate-design', { timeout: 60_000 });
  check('앞 의뢰가 최종 결재를 기다리는 동안 다음 의뢰가 바로 시작', /최종 결재/.test(await page.locator('.run-card:has-text("여관에서 쉬었다가")').innerText()));
  // 결재가 없는 의뢰(끝난 의뢰)를 고르면 앞 의뢰의 결재 패널이 남지 않는다
  await page.click('.run-card:has-text("hq-fake.md를 만들어")');
  await page.waitForFunction(() => document.querySelector('.run-card.selected')?.textContent?.includes('hq-fake.md를 만들어'));
  await page.waitForTimeout(500);
  check('결재가 없는 의뢰를 고르면 앞 의뢰의 결재 패널이 남지 않음', (await page.locator('.detail .gate').count()) === 0);
  await page.click('.run-card:has-text("여관에서 쉬었다가")');
  await page.waitForSelector('.gate-final .warn-box.drift', { timeout: 10_000 });
  check('최종 결재: 기본 브랜치가 앞으로 갔다고 알림 (충돌 없음)', /커밋 1개/.test(await page.locator('.gate-final .warn-box.drift').innerText()));
  await shot(page, 'final-drift');

  // 같은 파일을 main에서 다르게 고침 → 머지를 누르면 기본 브랜치를 합치다 충돌 → 도른이 두 쪽을 살려 해결 → 시험·감정 → 최종 결재로 돌아옴
  writeFileSync(path.join(t.repo, 'hq-fake.md'), '# 가짜 구현\n\n사용자가 main에서 고친 줄\n');
  gitRaw(t.repo, ['commit', '-q', '-am', '사용자가 같은 파일을 고침']);
  await page.click('.run-card:has-text("hq-fake.md를 만들어")');
  await page.click('.run-card:has-text("여관에서 쉬었다가")');
  await page.waitForFunction(() => /hq-fake\.md/.test(document.querySelector('.gate-final .warn-box.drift')?.textContent ?? ''), null, { timeout: 10_000 });
  const conflictText = await page.locator('.gate-final .warn-box.drift').innerText();
  check('최종 결재: 충돌할 파일과 "도른이 해결" 안내', /커밋 2개/.test(conflictText) && /도른이 해결/.test(conflictText), conflictText.replace(/\n/g, ' / '));
  await page.click('.gate-final button:has-text("보상 수령")');
  await page.click('dialog.ask [data-role=ok]');
  // 결재를 하나 끝내면 기다리던 다음 결재(망치 의뢰의 설계 결재)로 넘어간다
  await page.waitForFunction(() => document.querySelector('.run-card.selected')?.textContent?.includes('망치가 부러지는'), null, { timeout: 10_000 }).catch(() => {});
  await page.waitForSelector('.gate-design', { timeout: 10_000 }).catch(() => {});
  check(
    '결재를 끝내면 기다리던 다음 결재로 넘어감 (의뢰서 탭)',
    /망치가 부러지는/.test(await page.locator('.run-card.selected').innerText()) && (await page.locator('.gate-design').count()) === 1 && (await page.locator('.tab.active[data-tab="spec"]').count()) === 1,
  );
  await shot(page, 'next-gate');
  await page.click('.run-card:has-text("여관에서 쉬었다가")');
  // 결재가 없는 의뢰를 보는 동안 다른 결재가 기다리면 "다음 결재" 줄
  await page.waitForSelector('#next-gate', { timeout: 10_000 }).catch(() => {});
  check('결재가 없는 의뢰에서 다음 결재 줄', /망치가 부러지는/.test(await page.locator('#next-gate').innerText().catch(() => '')));
  await page.waitForSelector('.gate-final .info-box.synced', { timeout: 90_000 });
  const syncedText = await page.locator('.gate-final .info-box.synced').innerText();
  check('충돌을 도른이 해결하고 시험·감정을 다시 거쳐 최종 결재로', /충돌 파일 1개를 도른이 해결/.test(syncedText) && (await page.locator('.gate-final .warn-box.drift').count()) === 0, syncedText.replace(/\n/g, ' / '));
  await shot(page, 'final-synced');
  await withdraw();

  // 가짜 상황 2: 오류 반복 → 길드장 호출 → 같은 단계 다시 → 최종 결재에서 철회
  await page.click('.run-card:has-text("망치가 부러지는")');
  await page.waitForSelector('.gate-design', { timeout: 60_000 });
  await page.click('.gate-design button:has-text("승인 도장")');
  await page.waitForSelector('.gate-escalation', { timeout: 60_000 });
  const escText = await page.locator('.gate-escalation').innerText();
  await shot(page, 'escalation');
  check('길드장 호출 패널', /단계 오류/.test(escText) && (await page.locator('.gate-escalation button:has-text("같은 단계 다시")').count()) === 1, escText.split(/\n/)[1] ?? '');
  const advice = await page.locator('.gate-escalation .advice').innerText();
  check(
    '길드장 호출: 쉬운 말 풀이와 권하는 행동, 길드원 상태 보기',
    /로그인/.test(advice) &&
      /같은 단계 다시/.test(await page.locator('.gate-escalation .option.recommended').innerText()) &&
      (await page.locator('.gate-escalation .advice button:has-text("길드원 상태 보기")').count()) === 1,
    advice.replace(/\s+/g, ' '),
  );
  await page.click('.gate-escalation button:has-text("같은 단계 다시")');
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  check('같은 단계 다시 → 최종 결재까지', true);
  await withdraw();

  // 가짜 상황 3: 감정 불합격(구현 결함) → 다시 구현 → 2회차 합격
  await newRun('[불합격] 내용을 빠뜨리는 의뢰');
  await page.waitForSelector('.stamp.show.fail', { timeout: 60_000 });
  await page.waitForTimeout(300);
  await shot(page, 'verify-fail');
  // 없어야 할 것: 길드원 이름표와 하는 일(파일, 명령)이 아래층 방의 명패에 가리는 것
  await page.waitForFunction(() => [...document.querySelectorAll('.agent-detail')].some((e) => e.textContent), null, { timeout: 10_000 }).catch(() => {});
  const covered = await page.evaluate(() => {
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const plates = [...document.querySelectorAll('.room-label')].map((e) => e.getBoundingClientRect());
    const tags = [...document.querySelectorAll('.agent-detail, .agent-name')].filter((e) => e.textContent);
    return { details: tags.filter((e) => e.classList.contains('agent-detail')).length, covered: tags.filter((e) => plates.some((p) => hit(e.getBoundingClientRect(), p))).map((e) => e.textContent) };
  });
  check('길드원 이름표와 하는 일이 방 명패에 가리지 않음', covered.details > 0 && covered.covered.length === 0, JSON.stringify(covered));
  check('감정 불합격 도장',/AC|불합격/.test(await page.locator('.stamp.show.fail').innerText()));
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  check('다시 구현해 2회차 감정에서 합격', /2회차/.test(await page.locator('.gate-final').innerText()) && (await page.locator('.stamp.show.pass').count()) === 1);
  await withdraw();

  // 가짜 상황 4: 감정에서 명세 결함 → 설계 복귀 → 2회차 설계 결재(바뀐 기준) → 합격
  await newRun('[복귀] 의뢰서가 모호한 의뢰');
  await page.waitForSelector('.gate-design h3:has-text("2회차")', { timeout: 60_000 });
  await page.waitForTimeout(300);
  check('설계 복귀: 2회차 설계 결재에 바뀐 기준 1개', (await page.locator('.gate-design li.crit-changed').count()) === 1);
  check('설계 복귀: 돌아온 이유(명세 결함 AC-2)를 보여 줌', /AC-2/.test(await page.locator('.gate-design .warn-box.returned').innerText()));
  await shot(page, 'design-return');
  await page.click('.gate-design button:has-text("승인 도장")');
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  check('설계 복귀 뒤 최종 결재까지', true);
  await withdraw();
  check('의뢰 게시판에 5건', (await page.locator('.run-card').count()) === 5);

  // 다시 붙이기: 철회한 의뢰의 내용으로 새 의뢰 창이 열린다
  await page.click('#repost');
  await page.waitForSelector('dialog >> text=새 의뢰');
  check('다시 붙이기: 철회한 의뢰 내용이 채워진 새 의뢰 창', (await page.locator('dialog textarea').inputValue()) === '[복귀] 의뢰서가 모호한 의뢰');
  await page.click('dialog >> button:has-text("닫기")');
  await page.waitForSelector('dialog', { state: 'detached' });

  // 가짜 상황 5: 단계로 나눈 의뢰 (설계 3.3절) → 설계 결재에 단계별 기준 → 단계마다 구현·감정 → 최종 결재에 단계별 감정서
  await page.click('#new-run');
  await page.fill('dialog textarea', '[단계] 둘로 나눌 의뢰');
  await page.click('dialog >> text=게시판에 붙이기');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.waitForSelector('.gate-design', { timeout: 60_000 });
  await page.waitForTimeout(300);
  const planText = await page.locator('.gate-design .step-plan').innerText();
  const stepHeads = await page.locator('.gate-design .step-head').allInnerTexts();
  check(
    '단계: 설계 결재에 나눈 이유와 단계별 기준',
    /2단계로 나눔/.test(planText) && /따로 검증하려고/.test(planText) && stepHeads.length === 2 && /^단계 1\. 파일 만들기/.test(stepHeads[0] ?? '') && (await page.locator('.gate-design .step-block >> nth=1').locator('li').count()) === 1,
    `${planText.replace(/\s+/g, ' ')} // ${stepHeads.join(' | ')}`,
  );
  await shot(page, 'design-steps');
  await page.click('.gate-design button:has-text("승인 도장")');
  await page.waitForFunction(() => document.querySelector('.run-card.selected .chip.step')?.textContent === '단계 2/2', null, { timeout: 60_000 });
  check('단계: 단계 1이 합격하면 카드의 단계 칩이 2/2로', true);
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  await page.waitForTimeout(300);
  const stepReports = await page.locator('.gate-final .step-report > summary').allInnerTexts();
  check(
    '단계: 최종 결재에 단계마다 감정서, 머리에 단계 칩',
    stepReports.length === 2 && /단계 1\. 파일 만들기 감정서.*합격/.test(stepReports[0] ?? '') && /단계 2\. 내용 채우기 감정서.*합격/.test(stepReports[1] ?? '') && (await page.locator('.detail-head .chip.step').innerText()) === '단계 2/2',
    stepReports.join(' | '),
  );
  await shot(page, 'final-steps');
  await withdraw();

  // 여러 건 한 번에: "---" 줄로 나누면 차례로 접수해 함께 진행한다
  await page.click('#new-run');
  await page.fill('dialog textarea', '안내 파일 첫째\n---\n안내 파일 둘째\n---\n안내 파일 셋째');
  check(
    '여러 건: 미리보기 3건과 버튼 글자',
    (await page.locator('dialog .goal-list li').count()) === 3 && /3건 붙이기/.test(await page.locator('dialog button.primary').innerText()),
  );
  await shot(page, 'many-dialog');
  await page.click('dialog button.primary');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('.run-card').length === 9, null, { timeout: 10_000 });
  check('여러 건: 9건 접수', true);
  const openOrder = await page.locator('.run-list > .run-card .run-goal').allInnerTexts();
  check('여러 건: 진행 중인 의뢰는 붙인 순서대로 (처리 순서)', openOrder.join('|') === '안내 파일 첫째|안내 파일 둘째|안내 파일 셋째', openOrder.join(' | '));
  await page.waitForFunction(() => document.querySelectorAll('.run-list > .run-card .gate-dot').length === 3, null, { timeout: 60_000 });
  check('여러 건: 셋 다 서로 기다리지 않고 설계 결재까지', true);
  await shot(page, 'many-board');
  // 게시판 찾기: Ctrl+F, 낱말로 거르기(끝난 의뢰도 접지 않고), 상태 글씨로도, Esc로 지우면 원래대로
  await page.keyboard.press('Control+f');
  const searchFocused = await page.evaluate(() => document.activeElement?.classList.contains('run-search'));
  await page.keyboard.type('둘째');
  const found1 = await page.locator('.run-list .run-card').allInnerTexts();
  await page.fill('.run-search', '철회 단계');
  const found2 = await page.locator('.run-list .run-card').allInnerTexts();
  await page.fill('.run-search', '없는낱말');
  const none = await page.locator('.run-list .search-note').innerText();
  await page.keyboard.press('Escape');
  const restored = [await page.inputValue('.run-search'), await page.locator('.run-list > .run-finished').count()];
  check(
    '게시판 찾기 (Ctrl+F, 끝난 의뢰도, 상태 글씨로, Esc로 지움)',
    searchFocused && found1.length === 1 && /안내 파일 둘째/.test(found1[0]) && found2.length === 1 && /둘로 나눌 의뢰/.test(found2[0]) && /맞는 의뢰가 없습니다/.test(none) && restored.join() === ',1',
    `${found1.length}건, ${found2.length}건, ${none}, ${restored}`,
  );
  // 접수하자마자 연 의뢰의 기록: 불러오는 동안 온 이벤트도 빠지지 않는다 (다른 의뢰를 열었다 돌아와도 줄 수가 같다)
  const logOf = async (goal) => {
    await page.locator('.run-list > .run-card', { hasText: goal }).click();
    await page.waitForFunction((g) => document.querySelector('.run-card.selected')?.textContent?.includes(g) && document.querySelector('.detail-head .goal')?.textContent?.includes(g), goal, { timeout: 5_000 });
    await page.click('.tab[data-tab="log"]');
    await page.waitForSelector('.tab-body .log');
    return page.locator('.tab-body .log .log-line').allInnerTexts();
  };
  await page.click('.tab[data-tab="log"]');
  await page.waitForSelector('.tab-body .log');
  const logFirst = await page.locator('.tab-body .log .log-line').allInnerTexts();
  const firstSelected = /안내 파일 첫째/.test(await page.locator('.run-card.selected').innerText());
  await logOf('안내 파일 둘째');
  const logAgain = await logOf('안내 파일 첫째');
  check('접수하자마자 연 의뢰의 기록에 빠진 줄이 없음 (다시 열어도 같음)', firstSelected && logFirst.length > 3 && logFirst.join('\n') === logAgain.join('\n'), `${logFirst.length}줄 → ${logAgain.length}줄`);
  // 찾는 중에 결과에 없는 의뢰를 다른 길(결재 대기 버튼)로 고르면 찾기를 지워 그 카드가 보인다
  await page.fill('.run-search', '없는낱말');
  await page.click('#inbox');
  await page.waitForFunction(() => document.querySelector('.run-search')?.value === '' && document.querySelector('.run-card.selected'), null, { timeout: 5_000 }).catch(() => {});
  check('게시판 찾기: 결과에 없는 의뢰를 결재 대기로 고르면 찾기를 지워 그 카드가 보임', (await page.inputValue('.run-search')) === '' && (await page.locator('.run-card.selected').count()) === 1);

  // 장부: 의뢰마다 결과·회차·결재 수. 줄을 누르면 그 의뢰로 간다
  await page.click('#ledger');
  await page.waitForSelector('dialog.wide .ledger-row');
  const ledgerText = await page.locator('dialog .ledger-summary').innerText();
  const firstRow = await page.locator('dialog .ledger-row >> nth=0').innerText();
  check(
    '장부: 9건, 첫 줄은 처음 의뢰(완료, 최종 결재에서 고쳐 오게 해서 구현·감정 2회), 불합격 의뢰는 구현 2회',
    /의뢰 9건/.test(ledgerText) && /완료 1/.test(ledgerText) && /재작업 없이 합격 0\/1건/.test(ledgerText) && /의뢰 완료/.test(firstRow) && /·2·2/.test(firstRow) && (await page.locator('dialog .ledger-row.first-try').count()) === 0 && /1·2·2/.test(await page.locator('dialog .ledger-row:has-text("내용을 빠뜨리는")').innerText()),
    `${ledgerText.replace(/\n/g, ' / ')} // 첫 줄: ${firstRow.replace(/\s+/g, ' ')}`,
  );
  const syncedRow = await page.locator('dialog .ledger-row:has-text("여관에서 쉬었다가")').innerText();
  check('장부: 기본 브랜치와 합치다 푼 충돌은 구현 횟수에 넣지 않고 ⇄로 표시', /1·1·2 ⇄/.test(syncedRow), syncedRow.replace(/\s+/g, ' '));
  const stepRow = page.locator('dialog .ledger-row:has-text("둘로 나눌")');
  const stepTitle = (await stepRow.locator('td[title*="단계를 합한"]').getAttribute('title').catch(() => null)) ?? '';
  check('장부: 나눈 의뢰의 회차는 단계를 합한 값', /1·2·2/.test(await stepRow.innerText()) && /2단계를 합한 값/.test(stepTitle), stepTitle);
  // 모든 거래처를 볼 때만 거래처 칸 (한 거래처만 볼 때는 제목에 있으니 뺀다)
  const oneProject = (await page.locator('dialog .ledger-project').count()) === 0;
  await shot(page, 'ledger');
  await page.click('dialog .ledger-row:has-text("내용을 빠뜨리는")');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.run-card.selected')?.textContent?.includes('내용을 빠뜨리는'));
  check('장부: 줄을 누르면 그 의뢰로 감', true);
  // 나눈 의뢰의 단계 탭: 구현·시험·감정 회차가 몇째 단계의 것인지 (회차 2는 다시 한 것이 아니라 둘째 단계)
  await page.fill('.run-search', '둘로 나눌');
  await page.locator('.run-list .run-card', { hasText: '둘로 나눌' }).click();
  await page.waitForFunction(() => document.querySelector('.detail-head .goal')?.textContent?.includes('둘로 나눌'), null, { timeout: 5_000 });
  await page.click('.tab[data-tab="stages"]');
  await page.waitForSelector('.tab-body table.grid th');
  const stepCol = await page.evaluate(() => {
    const table = document.querySelector('.tab-body table.grid');
    const heads = [...table.querySelectorAll('th')].map((th) => th.textContent);
    const at = heads.indexOf('나눈 단계');
    return [...table.querySelectorAll('tbody tr')].map((tr) => `${tr.children[0]?.textContent}:${at < 0 ? '?' : tr.children[at]?.textContent}`);
  });
  const headImpl = await page.locator('.detail-head').innerText();
  check(
    '단계 탭: 나눈 의뢰는 구현·시험·감정이 몇째 단계의 것인지, 머리의 회차는 단계를 이어 셈',
    stepCol.includes('구현:1/2') && stepCol.includes('구현:2/2') && stepCol.some((x) => x.startsWith('설계:') && x.endsWith(':')) && /2회차 \(2단계를 이어 셈 · 재시도/.test(headImpl),
    stepCol.join(' '),
  );
  await page.focus('.run-search');
  await page.keyboard.press('Escape');
  // 모든 거래처로 바꿔 열면 줄마다 거래처 이름 (한 거래처만 볼 때는 제목에 있으니 칸을 빼 둠)
  await page.selectOption('.side-filter select', '');
  await page.click('#ledger');
  await page.waitForSelector('dialog.wide .ledger-project');
  const projectCells = await page.locator('dialog .ledger-project').allInnerTexts();
  check('장부: 모든 거래처를 볼 때만 줄마다 거래처 이름', oneProject && projectCells.length === 9 && projectCells.every((t) => t === '샘플 저장소') && /장부 · 모든 거래처/.test(await page.locator('dialog.wide').innerText()), `한 거래처일 때 칸 없음=${oneProject} · ${projectCells.length}칸`);
  await page.click('dialog.wide button:has-text("닫기")');

  // 키보드로 게시판 카드 옮기기: ↓(마지막 카드면 ↑)로 옮기고 Enter로 고름. 목록을 다시 그려도 그 카드에 머문다
  const kbBefore = await page.locator('.run-card.selected').getAttribute('data-run');
  await page.locator('.run-card.selected').focus();
  await page.keyboard.press('ArrowDown');
  if ((await page.evaluate(() => document.activeElement?.dataset?.run)) === kbBefore) await page.keyboard.press('ArrowUp');
  const kbTarget = await page.evaluate(() => document.activeElement?.dataset?.run ?? null);
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => document.querySelector('.run-card.selected')?.dataset.run === id, kbTarget, { timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(500);
  const kbSelected = await page.locator('.run-card.selected').getAttribute('data-run');
  const kbFocused = await page.evaluate(() => document.activeElement?.dataset?.run ?? null);
  check('게시판 카드: 키보드로 옮기고 Enter로 고름, 다시 그려도 그 카드에 머묾', !!kbTarget && kbTarget !== kbBefore && kbSelected === kbTarget && kbFocused === kbTarget, `${kbBefore} → ${kbTarget}`);
  await page.click(`.run-card[data-run="${kbBefore}"]`);

  log('앱을 닫습니다');
  const closing = Date.now();
  await app.close();
  check('앱이 15초 안에 닫힘', Date.now() - closing < 15_000, `${Date.now() - closing}ms`);

  // 다시 열기: 저장된 이벤트로 장면 복원
  const again = await launch();
  await again.page.waitForSelector('.run-card', { timeout: 20_000 });
  await again.page.click('.run-card >> nth=-1');
  await again.page.waitForSelector('.room-vault.celebrate', { timeout: 20_000 });
  await shot(again.page, 'reopened');
  check('다시 열면 완료 장면 복원', true);
  await again.page.waitForFunction(() => document.querySelectorAll('.run-list > .run-card .gate-dot').length === 3, null, { timeout: 20_000 });
  check('다시 열어도 설계 결재를 기다리는 의뢰 3건', true);

  // 거래처 지우기: 끝나지 않은 의뢰가 있으면 거절, 모두 철회한 뒤에는 앱에서 지운다 (저장소와 브랜치는 그대로)
  const p2 = again.page;
  const branchesBefore = gitRaw(t.repo, ['branch', '--list']).stdout.trim();
  await p2.click('#edit-project');
  await p2.waitForSelector('dialog >> text=거래처 설정');
  await p2.click('#remove-project');
  const blockedToast = await p2.locator('.toast.error').last().innerText({ timeout: 5_000 }).catch(() => '');
  check('거래처 지우기: 결재를 기다리는 의뢰가 있으면 거절', /끝나지 않은 의뢰 3건/.test(blockedToast), blockedToast);
  await p2.click('dialog >> button:has-text("닫기")');
  await p2.waitForSelector('dialog', { state: 'detached' });
  for (let i = 0; i < 3; i++) {
    await p2.click('.run-list > .run-card:has(.gate-dot) >> nth=0');
    await p2.waitForSelector('.gate-design');
    await p2.click('.gate-design button:has-text("의뢰 철회")');
    await p2.click('dialog.ask [data-role=ok]');
    await p2.waitForFunction((n) => document.querySelectorAll('.run-list > .run-card .gate-dot').length === n, 2 - i, { timeout: 30_000 });
  }
  await p2.click('#edit-project');
  await p2.waitForSelector('dialog >> text=거래처 설정');
  await p2.click('#remove-project');
  await p2.waitForSelector('dialog.ask');
  const askText = await p2.locator('dialog.ask').innerText();
  await shot(p2, 'remove-project');
  await p2.click('dialog.ask [data-role=ok]');
  await p2.waitForFunction(() => !document.querySelector('dialog'), null, { timeout: 15_000 });
  await p2.waitForFunction(() => document.querySelector('.run-list .empty')?.textContent?.includes('먼저 거래처'), null, { timeout: 10_000 }).catch(() => {});
  check(
    '거래처 지우기: 모두 철회한 뒤에는 거래처와 의뢰 기록이 앱에서 사라지고 저장소 브랜치는 그대로',
    /의뢰 기록 9건/.test(askText) && (await p2.locator('.run-card').count()) === 0 && (await p2.locator('.side-filter select option').count()) === 1 && gitRaw(t.repo, ['branch', '--list']).stdout.trim() === branchesBefore,
    askText.replace(/\s+/g, ' '),
  );
  await again.app.close();
  check('화면 오류 없음', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (e) {
  console.error(e);
  exitCode = 1;
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length || exitCode ? '✗ 점검 실패' : '✓ 데스크톱 점검 통과'} (${results.length - failed.length}/${results.length}, ${Math.round((Date.now() - t0) / 1000)}초)`);
console.log(`스크린샷: ${out}`);
if (failed.length || exitCode) {
  const log2 = path.join(t.hqHome, 'hq.db');
  console.log(`기록: ${existsSync(log2) ? t.hqHome : '(없음)'}`);
  process.exit(1);
}
// 통과하면 임시 저장소를 지운다 (--out이면 스크린샷은 그 폴더에 남음). 실패하거나 --keep이면 남긴다
if (!values.keep) t.cleanup();
void readFileSync;
void os;
