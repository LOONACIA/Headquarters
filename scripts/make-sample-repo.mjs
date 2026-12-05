// 실제 실행 확인용 샘플 저장소(장바구니 모듈)를 만든다. 한글 경로 처리도 함께 확인한다.
// usage: node scripts/make-sample-repo.mjs <만들 폴더> [--known-failure]
//   --known-failure  처음부터 실패하는 테스트를 하나 넣는다 (기준선 비교 확인용)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'known-failure': { type: 'boolean' } } });
const target = positionals[0];
if (!target) {
  console.error('usage: node scripts/make-sample-repo.mjs <만들 폴더> [--known-failure]');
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

/** 기준선에서 이미 실패하는 테스트: 아직 없는 쿠폰 기능 */
const KNOWN_FAILURE = 'coupon: 10% 할인 쿠폰 (아직 구현 안 됨)';
if (values['known-failure']) {
  files['test/coupon.test.js'] = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cart from '../src/cart.js';

// 쿠폰은 다음 분기 작업이다. 지금은 실패하는 게 맞다.
test('${KNOWN_FAILURE}', () => {
  assert.equal(typeof cart.applyCoupon, 'function', 'applyCoupon이 아직 없음');
});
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
