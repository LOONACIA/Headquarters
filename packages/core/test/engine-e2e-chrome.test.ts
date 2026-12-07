// M4 느린 테스트 (HQ_SLOW=1): 진짜 Chrome, 진짜 개발 서버, 진짜 화면. 에이전트만 가짜.
// "쿠폰 제거 뒤 다시 그리지 않음" 결함 → 1회차 E2E fail/implementation → 구현 재시도 → 2회차 pass를 결정적으로 확인한다.
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, portInUse, type DesignOutput, type ImplementOutput, type VerifyOutput, type VerifyResult } from '@hq/core';
import type { FakeHandler } from '@hq/core/testing';
import { harness } from './harness.js';

const WEB: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'web-cart', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2),
  'serve.mjs': `import http from 'node:http';
import { readFileSync } from 'node:fs';
const port = Number(process.argv[2]);
const types = { '.html': 'text/html', '.js': 'text/javascript' };
http.createServer((req, res) => {
  const p = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  try {
    const body = readFileSync('.' + p);
    res.writeHead(200, { 'content-type': (types[p.slice(p.lastIndexOf('.'))] ?? 'text/plain') + '; charset=utf-8' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1');
`,
  'index.html': `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>장바구니</title></head><body>
<button id="add-a">상품 A 담기 (10,000원)</button>
<button id="add-b">상품 B 담기 (5,000원)</button>
<button id="apply">10% 쿠폰 적용</button>
<button id="remove">쿠폰 제거</button>
<p>할인: <span id="discount">0</span>원</p>
<p>총액: <strong id="total">0</strong>원</p>
<script type="module" src="/src/app.js"></script>
</body></html>
`,
  'src/cart.js': `export const createCart = () => ({ items: [], coupon: null });
export function addItem(cart, item) { cart.items.push(item); }
export function applyCoupon(cart, rate) { cart.coupon = { rate }; }
export function removeCoupon(cart) { cart.coupon = null; }
export const subtotal = (cart) => cart.items.reduce((s, i) => s + i.price, 0);
export const discount = (cart) => (cart.coupon ? Math.floor((subtotal(cart) * cart.coupon.rate) / 100) : 0);
export const total = (cart) => subtotal(cart) - discount(cart);
`,
  'src/app.js': `import { createCart, addItem, applyCoupon, removeCoupon, discount, total } from './cart.js';
const cart = createCart();
const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString('ko-KR');
function render() {
  $('discount').textContent = fmt(discount(cart));
  $('total').textContent = fmt(total(cart));
}
$('add-a').onclick = () => { addItem(cart, { sku: 'A', price: 10000 }); render(); };
$('add-b').onclick = () => { addItem(cart, { sku: 'B', price: 5000 }); render(); };
$('apply').onclick = () => { applyCoupon(cart, 10); render(); };
// 쿠폰 제거: 아직 없음
render();
`,
};

const DESIGN: DesignOutput = {
  slug: 'remove-coupon',
  branchPrefix: null,
  specMarkdown: '# 쿠폰 제거\n\n쿠폰 제거 버튼을 누르면 쿠폰이 빠지고 화면의 할인과 총액이 다시 계산되어 보인다.\n',
  criteria: [{ id: 'AC-1', desc: '상품 A, B를 담고 10% 쿠폰을 적용한 뒤 쿠폰 제거를 누르면 총액이 15,000원으로 보인다', verify: 'e2e', step: 1 }],
  steps: [],
  splitReason: '',
  openQuestions: [],
  commit: null,
};

const IMPLEMENTED: ImplementOutput = {
  summary: '쿠폰 제거 버튼 연결',
  commitTitle: '',
  commitBody: '',
  filesChanged: ['src/app.js'],
  testsAdded: [],
  commandsRun: [],
  criteria: [{ id: 'AC-1', status: 'done', note: '' }],
  concerns: [],
};

/** 1회차는 다시 그리지 않는 결함, 2회차에 고친다 */
const implement: FakeHandler = (_req, call) => ({
  structured: IMPLEMENTED,
  act: (req) => {
    const app = path.join(req.cwd, 'src', 'app.js');
    const handler = call === 1 ? "$('remove').onclick = () => { removeCoupon(cart); };" : "$('remove').onclick = () => { removeCoupon(cart); render(); };";
    const src = readFileSync(app, 'utf8').replace(/\/\/ 쿠폰 제거: 아직 없음|\$\('remove'\)\.onclick = .*\n?/, `${handler}\n`);
    writeFileSync(app, src);
  },
});

const TEST_CODE = `await page.click('#add-a');
await page.click('#add-b');
await page.click('#apply');
await page.waitForFunction(() => document.querySelector('#total').textContent === '13,500');
await page.click('#remove');
await page.waitForTimeout(300);
assert.equal(await page.textContent('#total'), '15,000');`;

const verify: FakeHandler = (req) => {
  if (req.prompt.includes('## E2E 테스트 작성 규칙')) {
    expect(req.prompt).toContain('<button id="remove">쿠폰 제거</button>');
    return { structured: { tests: [{ id: 'AC-1', code: TEST_CODE }], review: [], notes: '' } };
  }
  const m = /## 실행 결과\s+```json\n([\s\S]*?)\n```/.exec(req.prompt);
  const r = (JSON.parse(m?.[1] ?? '[]') as { id: string; pass: boolean; error: string | null; screenshot: string }[]).find((x) => x.id === 'AC-1');
  const result: VerifyResult = r?.pass
    ? { id: 'AC-1', verdict: 'pass', defect: 'none', reason: '총액 15,000원', evidence: [r.screenshot] }
    : { id: 'AC-1', verdict: 'fail', defect: 'implementation', reason: `쿠폰 제거 뒤 화면이 그대로: ${r?.error}`, evidence: r ? [r.screenshot] : [] };
  return { structured: { results: [result], notes: '' } satisfies VerifyOutput };
};

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

describe.skipIf(!process.env.HQ_SLOW)('E2E와 진짜 Chrome (HQ_SLOW=1)', () => {
  it('다시 그리지 않는 결함을 1회차에 잡아 구현을 재시도하고, 2회차에 통과해 머지한다', async () => {
    const port = await freePort();
    const url = `http://localhost:${port}/`;
    const h = harness({ design: () => ({ structured: DESIGN }), implement, verify }, { checks: [], devServer: { command: `node serve.mjs ${port}`, url } }, WEB);
    const run = h.engine.createRun('sample', '쿠폰 제거 버튼을 연결해 줘');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    const r = await h.engine.advance(run.id);
    expect(r.status).toBe('awaiting_final_approval');

    const e2e = h.events.filter((e) => e.type === 'e2e.result');
    expect(e2e.map((e) => (e.type === 'e2e.result' ? e.pass : null))).toEqual([false, true]);
    const first = e2e[0];
    expect(first?.type === 'e2e.result' && first.error).toMatch(/AssertionError.*'13,500'.*'15,000'/s);
    expect(h.codex.requests[1]?.prompt).toContain('쿠폰 제거 뒤 화면이 그대로');
    expect(await portInUse(url)).toBe(false);

    const paths = h.engine.paths.run(run.id);
    for (const round of [1, 2]) {
      const png = readFileSync(path.join(paths.e2e(round), 'AC-1.png'));
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      expect(png.length).toBeGreaterThan(2_000);
    }
    const wt = h.store.getRun(run.id)?.worktreePath as string;
    const report2 = JSON.parse(git(wt, 'show', `HEAD:${h.store.getRun(run.id)?.runDir}/report-2.json`));
    expect(report2.e2e.tests[0]).toMatchObject({ id: 'AC-1', pass: true, screenshot: 'e2e/round-2/AC-1.png' });

    h.engine.submitDecision(run.id, 'final', { action: 'merge' });
    expect((await h.engine.advance(run.id)).status).toBe('done');
  }, 240_000);
});
