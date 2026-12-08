// 데스크톱 앱 화면 자동 점검 (③ U0~U3): 가짜 에이전트(HQ_FAKE_AGENTS=1)와 임시 저장소로
// 거래처 등록 → 새 의뢰 → 설계 결재(수정 요청 1번 → 승인) → 최종 결재(머지) → 완료를 화면에서 끝까지 하고, 거래처 설정을 고친 뒤
// 가짜 상황 두 가지(사용 한도 → 여관 → 자동 재개, 오류 반복 → 길드장 호출 → 같은 작업 다시)를 거친 뒤
// (그 사이에 같은 거래처의 다음 의뢰가 앞 의뢰를 기다리지 않는지, 기본 브랜치가 앞으로 가면 최종 결재에 알리는지도 본다)
// 앱을 다시 열어 장면이 복원되는지 본다. 단계마다 스크린샷을 남긴다.
// 깨지면 앱을 못 쓰는 흐름과 데이터·안전 확인만 둔다. 글귀·배치·단추 상태 같은 화면 세부는 스크린샷으로 한 번 보고 끝낸다. 이미 있는 세부 항목은 손댈 때 정리한다.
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
import { gitRaw } from '@hq/core';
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
// 스킬 설치 버튼이 길드장의 ~/.claude·~/.agents를 건드리지 않게 (앱을 열 때 "이전 스킬" 알림도 뜨지 않게)
const claudeConfig = path.join(t.root, 'claude-config');
const agentsSkills = path.join(t.root, 'agents-skills');
const env = { ...process.env, HQ_HOME: t.hqHome, HQ_FAKE_AGENTS: '1', HQ_FAKE_DELAY_MS: values.delay, HQ_QUIET: '1', GH_CONFIG_DIR: ghDir, GIT_CONFIG_GLOBAL: gitGlobal, CLAUDE_CONFIG_DIR: claudeConfig, HQ_AGENTS_SKILLS_DIR: agentsSkills };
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

let exitCode = 0;
try {
  log(`작업 폴더 ${t.root}`);
  const { app, page } = await launch();
  await page.waitForSelector('.welcome');
  // 처음 뜨는 알림은 닫는다 (다른 것을 가리지 않게)
  for (const t of await page.locator('.toast').all()) await t.click().catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('.welcome-usage .usage-win').length === 6, null, { timeout: 15_000 }).catch(() => {});
  await shot(page, 'empty');

  // 거래처 등록: 폴더 고르기 창은 주 프로세스에서 바꿔 끼운다 (앱 코드는 그대로).
  // 폴더를 고르면 파일만 보고 채우고(project-detect 테스트), 설정 제안을 받은 뒤 검사 명령을 이 저장소에서 통과하는 것으로 바꾼다
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, t.repo);
  await page.click('#add-project');
  await page.waitForSelector('dialog [data-work-source]');
  await page.click('dialog >> text=저장소 폴더 고르기');
  await page.waitForFunction(() => document.querySelector('dialog .path')?.textContent?.includes('기본 브랜치'));
  await shot(page, 'add-project-detected');
  await page.click('dialog [data-work-edit] > summary');
  await page.click('dialog >> text=설정 제안 받기');
  await page.waitForSelector('dialog >> text=가짜 에이전트의 제안', { timeout: 30_000 });
  await page.fill('dialog [data-check-command] >> nth=0', 'node -e "process.exit(0)"');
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

  // 설계 결재: 질문에 답해 수정 요청 → 2회차 승인
  await page.waitForSelector('.gate-design', { timeout: 60_000 });
  await page.waitForSelector('.tab-body .criteria li', { timeout: 5_000 }).catch(() => {});
  await shot(page, 'design-gate');
  await page.fill('.gate-design .question textarea', '파일 이름은 hq-fake.md 그대로 좋아요. 내용에 날짜도 넣어 주세요');
  await page.click('.gate-design button:has-text("수정 요청")');
  await page.waitForSelector('.gate-design h3:has-text("2회차")', { timeout: 60_000 });
  check('수정 요청 → 2회차 설계', true);
  // 브랜치 이름을 결재에서 고치면 그 이름으로 일한다 (머지 뒤 확인). 이름 규칙은 branch-name 테스트
  await page.fill('#gate-branch', 'docs/hq-fake-guide');
  await page.waitForFunction(() => /고친 이름으로/.test(document.querySelector('.gate-design .branch-note')?.textContent ?? ''), null, { timeout: 5_000 }).catch(() => {});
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
  await shot(page, 'final-gate');

  // 최종 결재: 고칠 점을 적어 "고쳐 오게 하기" → 공방·시험장·감정소를 다시 거쳐 최종 결재로
  await page.fill('.gate-final textarea', '안내 파일 끝에 빈 줄을 하나 더 넣어 주세요');
  await page.click('.gate-final button:has-text("고쳐 오게 하기")');
  // 결재 패널이 내려갔다가(공방으로) 감정 2회차를 마치고 다시 올라와야 한다
  await page.waitForSelector('.gate-final', { state: 'detached', timeout: 30_000 });
  await page.waitForSelector('.gate-final', { timeout: 90_000 });
  const reworked = await page.locator('.detail .run-meta, .detail dl').first().innerText().catch(() => page.locator('.detail').innerText());
  await page.click('.tab[data-tab="log"]');
  const reworkLog = await page.locator('.tab-body').innerText().catch(() => '');
  check('고쳐 오게 한 의뢰가 시험·감정을 다시 거쳐 최종 결재로 돌아옴', /구현\s*2회차/.test(reworked) && /감정\s*2회차/.test(reworked) && /최종 결재: 고쳐 오게 함/.test(reworkLog), reworked.replace(/\s+/g, ' '));

  // 최종 결재: 머지 (확인 상자)
  await page.click('.gate-final button:has-text("보상 수령")');
  await page.click('dialog.ask [data-role=ok]');
  await page.waitForSelector('.room-vault.celebrate', { timeout: 60_000 });
  await page.waitForTimeout(1600);
  await shot(page, 'done');

  const tabChecks = {
    spec: ['의뢰서 탭에 완료 기준', '.tab-body .criteria li', 2],
    report: ['감정서 탭에 합격 기준', '.tab-body .results li.verdict-pass', 2],
    diff: ['변경 탭에 추가 줄', '.tab-body pre.diff .add', 1],
    stages: ['작업 탭에 에이전트 호출', '.tab-body table.grid tbody tr', 4],
  };
  for (const [tab, [name, sel, min]] of Object.entries(tabChecks)) {
    await page.click(`.tab[data-tab="${tab}"]`);
    await page.waitForFunction(() => !document.querySelector('.tab-body')?.textContent?.includes('읽는 중'));
    const count = await page.locator(sel).count();
    check(name, count >= min, `${count}개`);
    await shot(page, `tab-${tab}`);
  }
  // 에이전트 상태 창 (구독 사용량 표)
  await page.click('button:has-text("에이전트 상태")');
  await page.waitForSelector('dialog .usage-table tr', { timeout: 15_000 });
  await shot(page, 'agents-usage');
  await page.click('dialog button:has-text("닫기")');

  const merged = existsSync(path.join(t.repo, 'hq-fake.md')) && gitRaw(t.repo, ['log', '--merges', '--oneline']).stdout.trim() !== '';
  check('대상 저장소에 머지됨', merged);
  // 머지 커밋: 설계 담당이 정한 제목, 끝 표기에 의뢰 번호 (결정 47). 브랜치 이름은 앱에 남은 그 의뢰로 확인
  const mergeMsg = gitRaw(t.repo, ['log', '--merges', '-1', '--format=%s%n%(trailers:key=Headquarters-Run,valueonly)']).stdout.trim();
  const [mergeTitle, mergeRunId] = mergeMsg.split('\n');
  const mergedBranch = /^\d{8}-\w+$/.test(mergeRunId ?? '')
    ? await page.evaluate(async (runId) => (await window.hq.call('runs.get', { runId })).run.branch, mergeRunId).catch(() => null)
    : null;
  check(
    '결재에서 고친 브랜치 이름으로 일하고, 설계 담당이 정한 제목으로 머지함',
    /^(docs|feat): 가짜 의뢰 처리$/.test(mergeTitle ?? '') && mergedBranch === 'docs/hq-fake-guide',
    `${mergeMsg.replace('\n', ' / ')} / ${mergedBranch}`,
  );
  // 의뢰서와 감정 보고서는 앱 데이터에만 있다. 머지 본문에 승인한 완료 기준을 적는다 (2026-12-08 길드장 결정)
  const mergeBody = gitRaw(t.repo, ['log', '--merges', '-1', '--format=%b']).stdout;
  check(
    '대상 저장소에 의뢰 기록 폴더가 없고, 머지 본문에 완료 기준이 있음',
    gitRaw(t.repo, ['ls-tree', '--name-only', 'HEAD', '.headquarters']).stdout.trim() === '' && /\n완료 기준:\n- AC-1: /.test(mergeBody),
    mergeBody.trim().split('\n').slice(0, 8).join(' / '),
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
  // 고급 칸 (역할 배정·시간 제한)
  const advanced = page.locator('dialog details[data-advanced]');
  await advanced.locator('summary').click();
  await advanced.scrollIntoViewIfNeeded();
  await shot(page, 'project-advanced');
  await page.click('dialog [data-add-check]');
  await page.fill('dialog [data-check-name] >> nth=1', 'lint');
  await page.fill('dialog [data-check-command] >> nth=1', 'node -e "process.exit(0)"');
  // 데스크톱 앱 첫 화면: 다음 의뢰 하나만 창을 띄워 찍는다 (찍은 뒤 설정을 비워 창이 계속 뜨지 않게)
  const appCmd = page.locator('dialog input[placeholder^="예: dotnet run"]');
  const windowsApp = process.platform === 'win32';
  if (windowsApp) await appCmd.fill(`powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = '샘플 앱'; $f.Width = 480; $f.Height = 320; $l = New-Object System.Windows.Forms.Label; $l.Text = '샘플 앱 첫 화면'; $l.AutoSize = $true; $l.Left = 20; $l.Top = 20; $f.Controls.Add($l); [System.Windows.Forms.Application]::Run($f)"`);
  const designShown = await page.locator('dialog input[data-timeout="designSec"]').inputValue();
  await page.click('dialog >> button:has-text("저장")');
  await page.waitForSelector('dialog', { state: 'detached' });
  const designKept = await page.evaluate(async (id) => (await window.hq.call('projects.list', {})).find((x) => x.id === id).config.timeouts.designSec, pid);
  check('거래처 설정: 고급 칸이 건드리지 않은 시간 제한은 그대로 저장 (90초 → 1.5분으로 보이고 90초 유지)', designShown === '1.5' && designKept === 90, `${designShown}분 → ${designKept}초`);

  // 길드 설정: 브랜치 이름을 사용자 이름 접두사로(점검에서는 가짜 git 사용자 이름에서 찾음), 사용 한도 넘기기를 끈다.
  // 넘기기를 끄면 아래 [휴식] 의뢰가 다른 에이전트에게 넘어가지 않고 여관에서 쉰다 (넘기기는 엔진 테스트가 지킨다).
  // 저장한 설정이 다음 의뢰에 쓰이는지는 [휴식] 의뢰의 브랜치 이름과 여관으로 본다
  await page.click('#guild-settings');
  await page.waitForSelector('dialog >> text=길드 설정');
  await page.click('#guild-branch label[data-branch-mode="user"] input[type=radio]');
  await page.waitForFunction(() => document.querySelector('#guild-branch input[data-branch-value="user"]')?.value === 'hong-gildong', null, { timeout: 10_000 }).catch(() => {});
  await page.uncheck('#limit-handover');
  await shot(page, 'guild-settings');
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
  // 변경 탭: 여러 파일(한글·공백 경로, 접어 두는 잠금 파일)
  await page.click('.tab[data-tab="diff"]');
  await page.waitForSelector('.tab-body .diff-view', { timeout: 10_000 });
  await shot(page, 'tab-diff-files');
  await page.click('.tab[data-tab="report"]');
  if (windowsApp) {
    await page.waitForSelector('.gate-final .app-window img', { timeout: 15_000 }).catch(() => {});
    const appWindow = await page.locator('.gate-final .app-window').innerText().catch(() => '');
    check('데스크톱 앱: 최종 결재에 감정 전에 찍은 첫 화면', /"샘플 앱"/.test(appWindow) && (await page.locator('.gate-final .app-window img').count()) === 1, appWindow.replace(/\s+/g, ' ').slice(0, 120));
    // 길드장 화면에 창을 띄우지 않고 숨은 데스크톱에서 찍었는지, 글씨 한 줄뿐인 폼을 그려진 것으로 보는지 (기록의 찍기 줄)
    const appRun = await page.locator('.run-card.selected').getAttribute('data-run');
    const captured = (await page.evaluate((runId) => window.hq.call('runs.events', { runId }), appRun)).map((e) => e.event).find((e) => e.type === 'app.window' && e.state === 'captured');
    check('데스크톱 앱: 숨은 화면에서 찍고 내용 칸이 그려짐', /숨은 화면$/.test(captured?.detail ?? '') && !/한 가지 색/.test(captured?.detail ?? ''), captured?.detail ?? '찍기 기록 없음');
    await page.locator('.gate-final .app-window').scrollIntoViewIfNeeded();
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
  // 그사이 사용자가 main에 커밋하면 앞 의뢰의 최종 결재에 알린다
  gitRaw(t.repo, ['commit', '-q', '--allow-empty', '-m', '사용자가 그사이 커밋함']);
  // 키보드로: Ctrl+N으로 새 의뢰 창, Ctrl+Enter로 붙이기
  await page.keyboard.press('Control+n');
  await page.waitForSelector('dialog textarea');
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
  await shot(page, 'final-drift');

  // 같은 파일을 main에서 다르게 고침 → 머지를 누르면 기본 브랜치를 합치다 충돌 → 대장장이가 두 쪽을 살려 해결 → 시험·감정 → 최종 결재로 돌아옴.
  // 대장장이 이름은 그 의뢰를 맡은 파티의 것이다 (다른 의뢰와 함께 돌면 도른 대신 쉬는 대장장이). 오른쪽 길드원 카드에서 읽는다
  writeFileSync(path.join(t.repo, 'hq-fake.md'), '# 가짜 구현\n\n사용자가 main에서 고친 줄\n');
  gitRaw(t.repo, ['commit', '-q', '-am', '사용자가 같은 파일을 고침']);
  await page.click('.run-card:has-text("hq-fake.md를 만들어")');
  await page.click('.run-card:has-text("여관에서 쉬었다가")');
  await page.waitForFunction(() => /hq-fake\.md/.test(document.querySelector('.gate-final .warn-box.drift')?.textContent ?? ''), null, { timeout: 10_000 });
  const smithName = await page.locator('.crew-card[data-duty="implement"] .crew-name b').innerText();
  // 받침이 있으면 "이", 없으면 "가"
  const smith = `${smithName}${(smithName.charCodeAt(smithName.length - 1) - 0xac00) % 28 ? '이' : '가'}`;
  await page.click('.gate-final button:has-text("보상 수령")');
  await page.click('dialog.ask [data-role=ok]');
  // 결재를 하나 끝내면 기다리던 다음 결재(망치 의뢰)로 넘어가므로 합치는 의뢰로 돌아간다
  await page.waitForFunction(() => document.querySelector('.run-card.selected')?.textContent?.includes('망치가 부러지는'), null, { timeout: 10_000 }).catch(() => {});
  await shot(page, 'next-gate');
  await page.click('.run-card:has-text("여관에서 쉬었다가")');
  await page.waitForSelector('.gate-final .info-box.synced', { timeout: 90_000 });
  const syncedText = await page.locator('.gate-final .info-box.synced').innerText();
  check(`충돌을 ${smith} 해결하고 시험·감정을 다시 거쳐 최종 결재로`, syncedText.includes(`충돌 파일 1개를 ${smith} 해결`) && (await page.locator('.gate-final .warn-box.drift').count()) === 0, syncedText.replace(/\n/g, ' / '));
  await shot(page, 'final-synced');
  await withdraw();

  // 가짜 상황 2: 오류 반복 → 길드장 호출 → 같은 작업 다시 → 최종 결재에서 철회
  await page.click('.run-card:has-text("망치가 부러지는")');
  await page.waitForSelector('.gate-design', { timeout: 60_000 });
  await page.click('.gate-design button:has-text("승인 도장")');
  await page.waitForSelector('.gate-escalation', { timeout: 60_000 });
  const escText = await page.locator('.gate-escalation').innerText();
  await shot(page, 'escalation');
  check('길드장 호출 패널', /작업 오류/.test(escText) && (await page.locator('.gate-escalation button:has-text("같은 작업 다시")').count()) === 1, escText.split(/\n/)[1] ?? '');
  await page.click('.gate-escalation button:has-text("같은 작업 다시")');
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  check('같은 작업 다시 → 최종 결재까지', true);
  await withdraw();

  // 가짜 상황 3: 감정 불합격(구현 결함) → 다시 구현 → 2회차 합격
  await newRun('[불합격] 내용을 빠뜨리는 의뢰');
  await page.waitForSelector('.stamp.show.fail', { timeout: 60_000 });
  await page.waitForTimeout(300);
  await shot(page, 'verify-fail');
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  check('다시 구현해 2회차 감정에서 합격', /2회차/.test(await page.locator('.gate-final').innerText()) && (await page.locator('.stamp.show.pass').count()) === 1);
  await withdraw();

  // 가짜 상황 4: 감정에서 명세 결함 → 설계 복귀 → 2회차 설계 결재(바뀐 기준) → 합격
  await newRun('[복귀] 의뢰서가 모호한 의뢰');
  await page.waitForSelector('.gate-design h3:has-text("2회차")', { timeout: 60_000 });
  await page.waitForTimeout(300);
  await shot(page, 'design-return');
  await page.click('.gate-design button:has-text("승인 도장")');
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  check('설계 복귀 뒤 최종 결재까지', true);
  await withdraw();
  check('의뢰 게시판에 5건', (await page.locator('.run-card').count()) === 5);

  // 가짜 상황 5: 단계로 나눈 의뢰 (설계 3.3절) → 설계 결재에 단계별 기준 → 단계마다 구현·감정 → 최종 결재에 단계별 감정서
  await page.click('#new-run');
  await page.fill('dialog textarea', '[단계] 둘로 나눌 의뢰');
  await page.click('dialog >> text=게시판에 붙이기');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.waitForSelector('.gate-design', { timeout: 60_000 });
  await page.waitForTimeout(300);
  await shot(page, 'design-steps');
  await page.click('.gate-design button:has-text("승인 도장")');
  await page.waitForFunction(() => document.querySelector('.run-card.selected .chip.step')?.textContent === '단계 2/2', null, { timeout: 60_000 });
  check('단계: 단계 1이 합격하면 카드의 단계 칩이 2/2로', true);
  await page.waitForSelector('.gate-final', { timeout: 60_000 });
  await page.waitForTimeout(300);
  const stepReports = await page.locator('.gate-final .step-report > summary').allInnerTexts();
  const stepMeta = await page.locator('.detail-head dl.meta').innerText();
  check(
    '단계: 최종 결재에 단계마다 감정서, 머리 요약에 지금 단계와 합격한 단계',
    stepReports.length === 2 && /단계 1\. 파일 만들기 감정서.*합격/.test(stepReports[0] ?? '') && /단계 2\. 내용 채우기 감정서.*합격/.test(stepReports[1] ?? '') && /단계\s*2\/2 · 단계 1~2 합격/.test(stepMeta),
    `${stepReports.join(' | ')} · ${stepMeta.replace(/\s+/g, ' ')}`,
  );
  await shot(page, 'final-steps');
  await withdraw();

  // 여러 건 한 번에: "---" 줄로 나누면 차례로 접수해 함께 진행한다
  await page.click('#new-run');
  await page.fill('dialog textarea', '안내 파일 첫째\n---\n안내 파일 둘째\n---\n안내 파일 셋째');
  await shot(page, 'many-dialog');
  await page.click('dialog button.primary');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('.run-card').length === 9, null, { timeout: 10_000 });
  check('여러 건: 9건 접수', true);
  await page.waitForFunction(() => document.querySelectorAll('.run-list > .run-card .gate-dot').length === 3, null, { timeout: 60_000 });
  check('여러 건: 셋 다 서로 기다리지 않고 설계 결재까지', true);
  await shot(page, 'many-board');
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

  // 장부: 진짜로 돌린 의뢰들의 결과·회차를 센다 (셈 자체는 ledger 테스트)
  await page.click('#ledger');
  await page.waitForSelector('dialog.wide .ledger-row');
  const ledgerText = await page.locator('dialog .ledger-summary').innerText();
  const firstRow = await page.locator('dialog .ledger-row >> nth=0').innerText();
  check(
    '장부: 9건, 첫 줄은 처음 의뢰(완료, 최종 결재에서 고쳐 오게 해서 구현·감정 2회), 불합격 의뢰는 구현 2회',
    /의뢰 9건/.test(ledgerText) && /완료 1/.test(ledgerText) && /재작업 없이 합격 0\/1건/.test(ledgerText) && /의뢰 완료/.test(firstRow) && /·2·2/.test(firstRow) && (await page.locator('dialog .ledger-row.first-try').count()) === 0 && /1·2·2/.test(await page.locator('dialog .ledger-row:has-text("내용을 빠뜨리는")').innerText()),
    `${ledgerText.replace(/\n/g, ' / ')} // 첫 줄: ${firstRow.replace(/\s+/g, ' ')}`,
  );
  await shot(page, 'ledger');
  await page.click('dialog.wide button:has-text("닫기")');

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
