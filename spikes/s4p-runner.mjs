// S4-P 러너: 검증자가 작성한 Playwright 테스트 본문을 별도 프로세스에서 실행한다.
// stdin: {"url": "...", "shotsDir": "...", "tests": [{"id": "...", "code": "<async function (page, assert) 본문>"}]}
// stdout: [{"id", "pass", "error", "ms", "screenshot", "consoleErrors"}]
// 설치된 Chrome을 headless로 쓴다(브라우저 다운로드 없음).
import path from 'node:path';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const TEST_TIMEOUT_MS = 30_000;
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
mkdirSync(input.shotsDir, { recursive: true });

const AsyncFunction = (async () => {}).constructor;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
for (const t of input.tests) {
  const context = await browser.newContext({ locale: 'ko-KR' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  const t0 = Date.now();
  let pass = false;
  let error = null;
  try {
    await page.goto(input.url, { waitUntil: 'load' });
    const fn = new AsyncFunction('page', 'assert', t.code); // 문법 오류면 여기서 SyntaxError
    let timer;
    await Promise.race([
      fn(page, assert),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`test timeout ${TEST_TIMEOUT_MS}ms`)), TEST_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    pass = true;
  } catch (e) {
    error = { name: e?.name ?? 'Error', message: String(e?.message ?? e).slice(0, 1500) };
  }
  const screenshot = path.join(input.shotsDir, `${t.id}.png`);
  try { await page.screenshot({ path: screenshot, fullPage: true }); } catch { /* 스크린샷 실패는 결과에 영향 없음 */ }
  results.push({ id: t.id, pass, error, ms: Date.now() - t0, screenshot, consoleErrors });
  await context.close();
}
await browser.close();
process.stdout.write(JSON.stringify(results));
