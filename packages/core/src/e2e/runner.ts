// E2E 러너: 앱과 분리된 Node 프로세스에서 실행한다 (설계 7.2절, S4-P).
// 검증자(LLM)가 쓴 Playwright 테스트 본문을 실행하므로 앱 프로세스 밖에서, 시간 제한을 두고 돌린다.
//
// stdin: RunnerInput(JSON). stdout 마지막 줄: `HQ_RESULT <JSON>`.
// 설치된 Chrome을 headless로 쓴다 (브라우저 다운로드 없음). HQ_CHROME_PATH가 있으면 그 실행 파일을 쓴다.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { chromium, type Browser, type Page } from 'playwright-core';
// 타입만 가져온다: 테스트에서는 이 파일을 Node 타입 제거로 소스 그대로 실행한다 (상대 경로 .js를 .ts로 찾지 못함)
import type { RunnerInput, RunnerTestResult, SnapshotOutput } from './protocol.js';

/** protocol.ts의 RESULT_MARKER와 같아야 한다 */
const RESULT_MARKER = 'HQ_RESULT ';

const MAX_LIST = 20;
const MAX_TEXT = 1_500;

/**
 * 테스트 코드에 넘기는 assert. 테스트 코드는 vm 컨텍스트(다른 realm)에서 돌아서, 코드 안의 `[]`·`{}`와
 * Playwright가 돌려준 배열·객체는 프로토타입이 다르다. assert/strict의 깊은 비교가 이것을 불일치로 보므로
 * (U4 실제 실행에서 정상 테스트가 "same structure but are not reference-equal"로 실패) 두 값을 이 realm으로 복사한 뒤 비교한다.
 */
function realmSafeAssert(): typeof assert {
  const here = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    try {
      return structuredClone(v);
    } catch {
      return v;
    }
  };
  const safe = ((value: unknown, message?: string | Error) => assert(value, message)) as typeof assert;
  Object.assign(safe, assert);
  const target = safe as unknown as Record<string, unknown>;
  for (const k of ['deepEqual', 'deepStrictEqual', 'notDeepEqual', 'notDeepStrictEqual', 'partialDeepStrictEqual']) {
    const f = (assert as unknown as Record<string, unknown>)[k];
    if (typeof f === 'function') target[k] = (a: unknown, b: unknown, m?: unknown) => (f as (...x: unknown[]) => void)(here(a), here(b), m);
  }
  return safe;
}
const testAssert = realmSafeAssert();

/** 브라우저에서 실행: 스크립트·스타일 본문과 SVG 내용을 비운 DOM */
const STRIP_DOM_JS = `(() => {
  const doc = document.documentElement.cloneNode(true);
  doc.querySelectorAll('script, style, noscript, template').forEach((n) => { n.textContent = ''; });
  doc.querySelectorAll('svg').forEach((n) => { n.innerHTML = ''; });
  return '<!doctype html>\\n' + doc.outerHTML;
})()`;

const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}…` : s);

async function launch(): Promise<Browser> {
  const executablePath = process.env.HQ_CHROME_PATH;
  return chromium.launch(executablePath ? { executablePath, headless: true } : { channel: 'chrome', headless: true });
}

/**
 * 콘솔 오류에 어디서 났는지 붙인다. Chrome의 "Failed to load resource: … 404"는 글에 주소가 없고 위치에만 있어서
 * 무엇이 없는지(favicon인지 앱 파일인지) 알 수 없었다. 자원 오류는 위치가 0:0이라 주소만, 스크립트 오류는 줄:칸까지(1부터).
 * 이 파일은 불러오기만 해도 돌아가므로 테스트는 진짜 Chrome 테스트(HQ_SLOW=1)로 한다
 */
function withSource(text: string, at: { url: string; lineNumber: number; columnNumber: number } | undefined): string {
  if (!at?.url || text.includes(at.url)) return text;
  const where = at.lineNumber || at.columnNumber ? `${at.url}:${at.lineNumber + 1}:${at.columnNumber + 1}` : at.url;
  return `${text} (${where})`;
}

function collectErrors(page: Page, into: string[]): void {
  page.on('pageerror', (e) => into.length < MAX_LIST && into.push(clip(String(e), 500)));
  page.on('console', (m) => {
    // 글을 먼저 줄이고 출처를 붙인다 (긴 글에서 출처가 잘려 나가지 않게)
    if (m.type() === 'error' && into.length < MAX_LIST) into.push(withSource(clip(m.text(), 400), m.location()));
  });
}

async function open(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'load' });
  // SPA는 load 뒤에 그리는 경우가 많다. 네트워크가 잠잠해질 때까지 잠깐 기다린다
  await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined);
}

async function snapshot(input: Extract<RunnerInput, { mode: 'snapshot' }>): Promise<SnapshotOutput> {
  const browser = await launch();
  try {
    const page = await browser.newPage({ locale: 'ko-KR' });
    const consoleErrors: string[] = [];
    collectErrors(page, consoleErrors);
    await open(page, input.url);
    // 스크립트·스타일 본문은 빼고 구조만 (검증자가 선택자를 고를 수 있게)
    const html = (await page.evaluate(STRIP_DOM_JS)) as string;
    const truncated = html.length > input.maxChars;
    return { title: await page.title(), html: truncated ? html.slice(0, input.maxChars) : html, truncated, consoleErrors };
  } finally {
    await browser.close();
  }
}

async function runTests(input: Extract<RunnerInput, { mode: 'run' }>): Promise<RunnerTestResult[]> {
  mkdirSync(input.shotsDir, { recursive: true });
  const browser = await launch();
  const results: RunnerTestResult[] = [];
  // 테스트가 await하지 않은 호출의 실패(page.click 등): 러너가 죽어 모든 결과를 잃지 않게 그때 돌던 테스트의 오류로 남긴다
  let stray: { e: unknown } | null = null;
  const onStray = (e: unknown) => {
    stray ??= { e };
  };
  process.on('unhandledRejection', onStray);
  process.on('uncaughtException', onStray);
  try {
    for (const t of input.tests) {
      stray = null;
      const context = await browser.newContext({ locale: 'ko-KR', viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const consoleErrors: string[] = [];
      const logs: string[] = [];
      collectErrors(page, consoleErrors);
      const t0 = Date.now();
      let error: string | null = null;
      // 테스트가 건 타이머는 테스트가 끝나면 모두 지운다: 남은 타이머의 실패가 다음 테스트의 실패로 잡히지 않게
      const timers = new Set<NodeJS.Timeout>();
      try {
        await open(page, input.url);
        // 테스트 코드에는 page, assert, 타이머, 주소 다루기(URL·URLSearchParams), console만 보인다 (process, require, import()는 없음).
        // URL은 감정사가 주소의 쿼리를 확인할 때 자연스럽게 쓰는데, 없으면 앱 결함이 아닌 이유로 테스트가 멈춰 감정 불가가 된다 (실제 시험에서 발견)
        const sandbox = vm.createContext({
          page,
          assert: testAssert,
          setTimeout: (fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
            const id = setTimeout(fn, ms, ...a);
            timers.add(id);
            return id;
          },
          clearTimeout,
          setInterval: (fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
            const id = setInterval(fn, ms, ...a);
            timers.add(id);
            return id;
          },
          clearInterval,
          URL,
          URLSearchParams,
          console: { log: (...a: unknown[]) => logs.length < MAX_LIST && logs.push(clip(a.map(String).join(' '), 300)) },
        });
        const fn = vm.runInContext(`(async function (page, assert) {\n${t.code}\n})`, sandbox, { filename: `${t.id}.js`, timeout: 1_000 }) as (p: Page, a: typeof assert) => Promise<void>;
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          fn(page, testAssert),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`테스트 시간 초과 (${input.testTimeoutMs}ms)`)), input.testTimeoutMs);
          }),
        ]).finally(() => clearTimeout(timer));
      } catch (e) {
        const err = e as { name?: string; message?: string };
        error = clip(`${err?.name ?? 'Error'}: ${String(err?.message ?? e)}`);
      }
      const durationMs = Date.now() - t0;
      const file = path.join(input.shotsDir, `${t.id}.png`);
      let screenshot: string | null = null;
      try {
        await page.screenshot({ path: file, fullPage: true, timeout: 10_000 });
        screenshot = file;
      } catch {
        // 스크린샷 실패는 결과에 영향 없음
      }
      // 컨텍스트를 닫을 때 끊기는 남은 호출도 이 테스트의 것이다. 남은 타이머는 다음 테스트로 넘어가지 않게 지운다 (clearTimeout은 setInterval 것도 지움)
      for (const id of timers) clearTimeout(id);
      await context.close().catch(() => undefined);
      await new Promise((r) => setImmediate(r));
      const left = stray as { e: unknown } | null;
      if (error === null && left) {
        const err = left.e as { name?: string; message?: string };
        error = clip(`${err?.name ?? 'Error'}: ${String(err?.message ?? left.e)} (await하지 않은 호출에서 남)`);
      }
      results.push({ id: t.id, pass: error === null, error, durationMs, screenshot, consoleErrors, logs });
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return results;
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RunnerInput;
  const out = input.mode === 'snapshot' ? await snapshot(input) : await runTests(input);
  process.stdout.write(`\n${RESULT_MARKER}${JSON.stringify(out)}\n`);
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  process.exit(1);
});
