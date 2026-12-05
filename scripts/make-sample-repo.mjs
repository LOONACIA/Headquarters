// 실제 실행 확인용 샘플 저장소(장바구니 모듈)를 만든다. 한글 경로 처리도 함께 확인한다.
// usage: node scripts/make-sample-repo.mjs <만들 폴더> [--known-failure] [--web]
//   --known-failure  처음부터 실패하는 테스트를 하나 넣는다 (기준선 비교 확인용)
//   --web            브라우저 화면(index.html, src/app.js)과 개발 서버(serve.mjs <포트>), 쿠폰 적용 기능을 넣는다 (E2E 확인용)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'known-failure': { type: 'boolean' }, web: { type: 'boolean' } } });
const target = positionals[0];
if (!target) {
  console.error('usage: node scripts/make-sample-repo.mjs <만들 폴더> [--known-failure] [--web]');
  process.exit(2);
}
const repo = path.resolve(target);
if (existsSync(repo)) {
  console.error(`이미 있음: ${repo}`);
  process.exit(1);
}

const files = {
  'package.json': `${JSON.stringify({ name: 'hq-sample', version: '0.0.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'README.md': '# hq-sample\n\n장바구니 모듈 샘플. 금액 단위는 원(정수)이다.\n',
  'AGENTS.md': '# 작업 지침\n\n- 테스트는 `node --test`(npm test)로 실행한다.\n- 외부 의존성을 추가하지 않는다.\n- 금액은 원 단위 정수로 다룬다.\n',
  'src/cart.js': `export function createCart() {
  return { items: [] };
}

export function addItem(cart, { sku, price, qty = 1 }) {
  if (!Number.isInteger(price) || price < 0 || !Number.isInteger(qty) || qty <= 0) {
    throw new Error('invalid item');
  }
  const existing = cart.items.find((i) => i.sku === sku);
  if (existing) existing.qty += qty;
  else cart.items.push({ sku, price, qty });
  return cart;
}

export function subtotal(cart) {
  return cart.items.reduce((sum, i) => sum + i.price * i.qty, 0);
}
`,
  'test/cart.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCart, addItem, subtotal } from '../src/cart.js';

test('subtotal sums items', () => {
  const c = createCart();
  addItem(c, { sku: 'a', price: 1000, qty: 2 });
  addItem(c, { sku: 'b', price: 500 });
  assert.equal(subtotal(c), 2500);
});

test('same sku merges qty', () => {
  const c = createCart();
  addItem(c, { sku: 'a', price: 1000 });
  addItem(c, { sku: 'a', price: 1000 });
  assert.equal(c.items.length, 1);
  assert.equal(c.items[0].qty, 2);
});
`,
};

/** 기준선에서 이미 실패하는 테스트: 아직 없는 포인트 적립 기능 */
const KNOWN_FAILURE = 'points: 1% 포인트 적립 (아직 구현 안 됨)';
if (values['known-failure']) {
  files['test/points.test.js'] = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cart from '../src/cart.js';

// 포인트 적립은 다음 분기 작업이다. 지금은 실패하는 게 맞다.
test('${KNOWN_FAILURE}', () => {
  assert.equal(typeof cart.earnPoints, 'function', 'earnPoints가 아직 없음');
});
`;
}

if (values.web) {
  files['README.md'] += '\n## 화면\n\n`node serve.mjs <포트>`로 띄우고 브라우저에서 연다. 의존성 없이 ES 모듈을 그대로 내려준다.\n';
  files['src/cart.js'] += `
/** coupon: { type: 'fixed', amount } | { type: 'percent', rate } */
export function applyCoupon(cart, coupon) {
  cart.coupon = coupon;
  return cart;
}

export function discount(cart) {
  const c = cart.coupon;
  if (!c) return 0;
  const sub = subtotal(cart);
  return Math.min(sub, c.type === 'fixed' ? c.amount : Math.floor((sub * c.rate) / 100));
}

export function total(cart) {
  return subtotal(cart) - discount(cart);
}
`;
  files['test/coupon.test.js'] = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCart, addItem, applyCoupon, discount, total } from '../src/cart.js';

test('percent coupon', () => {
  const c = createCart();
  addItem(c, { sku: 'A', price: 10000 });
  addItem(c, { sku: 'B', price: 5000 });
  applyCoupon(c, { type: 'percent', rate: 10 });
  assert.equal(discount(c), 1500);
  assert.equal(total(c), 13500);
});

test('fixed coupon never goes below zero', () => {
  const c = createCart();
  addItem(c, { sku: 'C', price: 2000 });
  applyCoupon(c, { type: 'fixed', amount: 3000 });
  assert.equal(total(c), 0);
});
`;
  files['serve.mjs'] = `// 개발 서버: node serve.mjs <포트>. 저장소 파일을 그대로 내려준다.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = Number(process.argv[2] ?? process.env.PORT ?? 5199);
const root = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

http
  .createServer(async (req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]);
    const file = path.join(root, p === '/' ? 'index.html' : p);
    if (!file.startsWith(root)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': \`\${TYPES[path.extname(file)] ?? 'application/octet-stream'}; charset=utf-8\` });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  })
  .listen(port, '127.0.0.1', () => console.log(\`http://localhost:\${port}/\`));
`;
  files['index.html'] = `<!doctype html>
<html lang="ko">
<head><meta charset="utf-8"><title>장바구니</title></head>
<body>
  <h1>장바구니</h1>
  <div>
    <button id="add-a">상품 A 담기 (10,000원)</button>
    <button id="add-b">상품 B 담기 (5,000원)</button>
    <button id="add-c">상품 C 담기 (2,000원)</button>
  </div>
  <div>
    <select id="coupon">
      <option value="fixed3000">정액 3,000원 할인</option>
      <option value="percent10">정률 10% 할인</option>
    </select>
    <button id="apply">쿠폰 적용</button>
  </div>
  <ul id="items"></ul>
  <p>상품 합계: <span id="subtotal">0</span>원</p>
  <p>할인: <span id="discount">0</span>원</p>
  <p>총액: <strong id="total">0</strong>원</p>
  <script type="module" src="/src/app.js"></script>
</body>
</html>
`;
  files['src/app.js'] = `import { createCart, addItem, applyCoupon, subtotal, discount, total } from './cart.js';

const cart = createCart();
const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString('ko-KR');
const COUPONS = { fixed3000: { type: 'fixed', amount: 3000 }, percent10: { type: 'percent', rate: 10 } };

// 같은 상품 목록이면 다시 그리지 않는다 (목록이 길 때 깜빡임 방지)
let lastKey = null;
function render(force = false) {
  const key = cart.items.map((i) => \`\${i.sku}:\${i.qty}\`).join(',');
  if (!force && key === lastKey) return;
  lastKey = key;
  $('items').innerHTML = cart.items.map((i) => \`<li>\${i.sku} × \${i.qty}</li>\`).join('');
  $('subtotal').textContent = fmt(subtotal(cart));
  $('discount').textContent = fmt(discount(cart));
  $('total').textContent = fmt(total(cart));
}

$('add-a').onclick = () => { addItem(cart, { sku: 'A', price: 10000 }); render(); };
$('add-b').onclick = () => { addItem(cart, { sku: 'B', price: 5000 }); render(); };
$('add-c').onclick = () => { addItem(cart, { sku: 'C', price: 2000 }); render(); };
$('apply').onclick = () => { applyCoupon(cart, COUPONS[$('coupon').value]); render(true); };
render(true);
`;
}

const git = (...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

for (const [rel, content] of Object.entries(files)) {
  const p = path.join(repo, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
}
git('init', '-q', '-b', 'main');
git('add', '.');
git('commit', '-q', '-m', 'initial: 장바구니 모듈');
console.log(repo);
