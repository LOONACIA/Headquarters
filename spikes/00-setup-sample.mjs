// 샘플 대상 저장소(장바구니 모듈)와 실행용 worktree를 만든다.
// usage: node spikes/00-setup-sample.mjs <work-dir>
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { git, saveState, workArg } from './lib.mjs';

const work = workArg();
const base = path.join(work, 'hq-샘플'); // 한글 경로 처리도 함께 확인한다 (S8)
const repo = path.join(base, 'repo');
const wt = path.join(base, 'wt', 'run1');
const out = path.join(work, 'out');

if (existsSync(base)) {
  console.error(`이미 있음: ${base} — 지우고 다시 실행하세요.`);
  process.exit(1);
}

const files = {
  'package.json': JSON.stringify({ name: 'hq-sample', version: '0.0.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
  'README.md': '# hq-sample\n\n장바구니 모듈 샘플. 금액 단위는 원(정수)이다.\n',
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

mkdirSync(out, { recursive: true });
for (const [rel, content] of Object.entries(files)) {
  const p = path.join(repo, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, content);
}
git(repo, 'init', '-b', 'main');
git(repo, 'add', '.');
git(repo, 'commit', '-m', 'initial: 장바구니 모듈');
git(repo, 'worktree', 'add', wt, '-b', 'hq/20261205-coupon');

const goal = '장바구니에 할인 쿠폰 기능을 추가한다. 정액 쿠폰(예: 3000원 할인)과 정률 쿠폰(예: 10% 할인)을 지원하고, 쿠폰은 장바구니당 하나만 적용된다. 할인 후 총액은 0원 미만이 될 수 없다.';
saveState(work, { base, repo, wt, out, goal, runDir: '.headquarters/runs/20261205-coupon' });
console.log(JSON.stringify({ repo, wt, out }, null, 2));
