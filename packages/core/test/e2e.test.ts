// E2E 부품: 개발 서버 수명(빠름), 러너와 진짜 Chrome(느림, HQ_SLOW=1)
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChromeE2e, DevServerError, portInUse, startDevServer } from '@hq/core';

const dirs: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function tempDir(): string {
  const d = mkdtempSync(path.join(os.tmpdir(), 'hq-e2e-한글 '));
  dirs.push(d);
  return d;
}

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

/** 개발 서버 흉내: node server.mjs <port> [delayMs] [exitCode] */
const SERVER = `import http from 'node:http';
const [port, delay = '0', exit] = process.argv.slice(2);
console.log('서버 시작 중', port);
if (exit !== undefined) { console.error('설정 오류로 종료'); process.exit(Number(exit)); }
setTimeout(() => {
  http.createServer((req, res) => {
    if (req.url === '/missing.png') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>장바구니</title><style>.x{}</style></head><body><h1>장바구니</h1><img src="/missing.png" alt=""><button id="add">담기</button><strong id="total">0</strong><script>document.getElementById("add").onclick = () => { document.getElementById("total").textContent = "10,000"; }; console.error("콘솔 오류 예시");</script></body></html>');
  }).listen(Number(port), '127.0.0.1', () => console.log('준비됨'));
}, Number(delay));
`;

function serverDir(): string {
  const d = tempDir();
  writeFileSync(path.join(d, 'server.mjs'), SERVER);
  return d;
}

describe('개발 서버', () => {
  it('응답할 때까지 기다렸다가, 끄면 포트가 비고 로그가 남는다', async () => {
    const d = serverDir();
    const port = await freePort();
    const url = `http://localhost:${port}/`;
    const h = await startDevServer({ command: `node server.mjs ${port} 500`, url, cwd: d, logFile: path.join(d, 'logs', 'dev.log'), timeoutMs: 20_000 });
    expect(h.status).toBe(200);
    expect(h.readyMs).toBeGreaterThanOrEqual(400);
    expect(await portInUse(url)).toBe(true);
    await h.stop();
    expect(await portInUse(url)).toBe(false);
    expect(existsSync(h.logFile)).toBe(true);
  }, 30_000);

  it('포트를 이미 다른 프로그램이 쓰면 띄우지 않는다', async () => {
    const d = serverDir();
    const other = http.createServer((_q, s) => s.end('남의 서버'));
    servers.push(other);
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const port = (other.address() as AddressInfo).port;
    await expect(startDevServer({ command: `node server.mjs ${port}`, url: `http://localhost:${port}/`, cwd: d, logFile: path.join(d, 'dev.log'), timeoutMs: 5_000 })).rejects.toThrow(
      /이미 localhost:\d+를 쓰고 있어/,
    );
  });

  it('준비되기 전에 끝나면 출력 끝부분과 함께 실패한다', async () => {
    const d = serverDir();
    const port = await freePort();
    const p = startDevServer({ command: `node server.mjs ${port} 0 3`, url: `http://localhost:${port}/`, cwd: d, logFile: path.join(d, 'dev.log'), timeoutMs: 20_000 });
    await expect(p).rejects.toBeInstanceOf(DevServerError);
    await expect(p).rejects.toThrow(/준비되기 전에 끝났습니다 \(종료 코드 3\)[\s\S]*설정 오류로 종료/);
  }, 30_000);

  it('시간 안에 응답하지 않으면 끄고 실패한다', async () => {
    const d = serverDir();
    const port = await freePort();
    const url = `http://localhost:${port}/`;
    await expect(startDevServer({ command: `node server.mjs ${port} 60000`, url, cwd: d, logFile: path.join(d, 'dev.log'), timeoutMs: 1_500 })).rejects.toThrow(/1초 안에|2초 안에/);
    expect(await portInUse(url)).toBe(false);
  }, 30_000);

  it('취소하면 서버를 끄고 AbortError를 낸다', async () => {
    const d = serverDir();
    const port = await freePort();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    await expect(
      startDevServer({ command: `node server.mjs ${port} 60000`, url: `http://localhost:${port}/`, cwd: d, logFile: path.join(d, 'dev.log'), timeoutMs: 30_000, signal: ac.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  }, 30_000);
});

describe.skipIf(!process.env.HQ_SLOW)('러너와 진짜 Chrome (HQ_SLOW=1)', () => {
  it('DOM 스냅샷은 스크립트·스타일 본문을 빼고, 테스트는 결과·스크린샷·콘솔 오류를 남긴다', async () => {
    const d = serverDir();
    const port = await freePort();
    const url = `http://localhost:${port}/`;
    const h = await startDevServer({ command: `node server.mjs ${port}`, url, cwd: d, logFile: path.join(d, 'dev.log'), timeoutMs: 20_000 });
    try {
      const e2e = new ChromeE2e();
      const snap = await e2e.snapshot(url, { maxChars: 30_000, timeoutMs: 60_000 });
      expect(snap.title).toBe('장바구니');
      expect(snap.html).toContain('<button id="add">담기</button>');
      expect(snap.html).not.toContain('textContent');
      expect(snap.html).not.toContain('.x{}');
      // 어디서 난 오류인지 붙는다 (페이지 첫 줄의 인라인 스크립트)
      expect(snap.consoleErrors.some((e) => e.startsWith('콘솔 오류 예시 (http://localhost:') && /:1:\d+\)$/.test(e))).toBe(true);
      // 없는 파일(404)은 글에 주소가 없어 위치의 주소를 붙인다
      expect(snap.consoleErrors.some((e) => /404.*\(http:\/\/localhost:\d+\/missing\.png\)$/.test(e)), snap.consoleErrors.join(' | ')).toBe(true);

      const shots = path.join(d, 'shots 한글');
      const results = await e2e.run(
        url,
        [
          { id: 'AC-1', code: "await page.click('#add');\nawait assert.equal(await page.textContent('#total'), '10,000');" },
          { id: 'AC-2', code: "await page.click('#add');\nassert.equal(await page.textContent('#total'), '0');" },
          { id: 'AC-3', code: 'this is not javascript' },
          { id: 'AC-4', code: "console.log('process는', typeof process, typeof require);\nawait import('node:fs');" },
          { id: 'AC-5', code: 'await new Promise(() => {});' },
          // 테스트 코드의 배열·객체(vm realm)와 Playwright가 돌려준 값(러너 realm)을 깊은 비교 (U4에서 발견)
          {
            id: 'AC-6',
            code: "assert.deepEqual(await page.locator('h1').allTextContents(), ['장바구니']);\nassert.deepStrictEqual(await page.evaluate(() => ({ n: 1, a: [2] })), { n: 1, a: [2] });\nassert.notDeepEqual(await page.locator('h1').allTextContents(), []);\nassert.ok(true);",
          },
          { id: 'AC-7', code: "assert.deepEqual(await page.locator('h1').allTextContents(), ['다른 제목']);" },
          // 주소 다루기: 실제 시험에서 감정사가 new URL(page.url())을 썼다가 ReferenceError로 감정 불가가 됨
          {
            id: 'AC-8',
            code: "const u = new URL(page.url());\nassert.equal(u.pathname, '/');\nassert.equal(new URLSearchParams('q=%EB%8F%84&day=mon').get('q'), '도');\nlet n = 0;\nconst t = setInterval(() => n++, 10);\nawait new Promise((r) => setTimeout(r, 60));\nclearInterval(t);\nassert.ok(n > 0);",
          },
        ],
        { shotsDir: shots, testTimeoutMs: 2_000, timeoutMs: 120_000 },
      );
      const byId = Object.fromEntries(results.map((r) => [r.id, r]));
      expect(byId['AC-1']).toMatchObject({ pass: true, error: null });
      expect(byId['AC-2']?.pass).toBe(false);
      expect(byId['AC-2']?.error).toMatch(/AssertionError/);
      expect(byId['AC-3']?.error).toMatch(/SyntaxError/);
      expect(byId['AC-4']?.pass).toBe(false);
      expect(byId['AC-4']?.logs).toEqual(['process는 undefined undefined']);
      expect(byId['AC-5']?.error).toMatch(/테스트 시간 초과/);
      expect(byId['AC-6']).toMatchObject({ pass: true, error: null });
      expect(byId['AC-7']?.error).toMatch(/AssertionError/);
      expect(byId['AC-8']).toMatchObject({ pass: true, error: null });
      expect(byId['AC-1']?.consoleErrors.some((e) => e.startsWith('콘솔 오류 예시 ('))).toBe(true);
      for (const r of results) expect(r.screenshot && existsSync(r.screenshot)).toBe(true);
    } finally {
      await h.stop();
    }
  }, 180_000);
});
