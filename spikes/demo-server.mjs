// S4 계열에서 쓰는 장바구니 데모 서버. 앱이 개발 서버를 띄우는 역할을 흉내 낸다.
// 의도적 결함 1개: '쿠폰 제거' 핸들러가 render()를 호출하지 않는다 (화면이 할인된 값 그대로 남음).
// 결함 설명은 이 파일에만 두고, 브라우저로 내려가는 코드에는 넣지 않는다.
import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';

export const demoHtml = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>장바구니 데모</title></head>
<body>
<h1>장바구니</h1>
<div>
  <button id="add-a">상품 A 담기 (10,000원)</button>
  <button id="add-b">상품 B 담기 (5,000원)</button>
  <button id="add-c">상품 C 담기 (2,000원)</button>
</div>
<div>
  <select id="coupon"><option value="fixed3000">정액 3,000원 할인</option><option value="percent10">정률 10% 할인</option></select>
  <button id="apply">쿠폰 적용</button>
  <button id="remove">쿠폰 제거</button>
  <button id="reset">초기화</button>
</div>
<ul id="items"></ul>
<p>상품 합계: <span id="subtotal">0</span>원</p>
<p>할인: <span id="discount">0</span>원</p>
<p>총액: <strong id="total">0</strong>원</p>
<p id="error" style="color:red"></p>
<script type="module" src="/app.js"></script>
</body></html>`;

export const demoAppJs = `import { createCart, addItem, applyCoupon, removeCoupon, subtotal, discount, total } from '/src/cart.js';
let cart = createCart();
const fmt = (n) => n.toLocaleString('ko-KR');
const $ = (id) => document.getElementById(id);
function render() {
  $('items').innerHTML = cart.items.map((i) => '<li>' + i.sku + ' × ' + i.qty + '</li>').join('');
  $('subtotal').textContent = fmt(subtotal(cart));
  $('discount').textContent = fmt(discount(cart));
  $('total').textContent = fmt(total(cart));
}
const coupons = { fixed3000: { type: 'fixed', amount: 3000 }, percent10: { type: 'percent', rate: 10 } };
$('add-a').onclick = () => { addItem(cart, { sku: 'A', price: 10000 }); render(); };
$('add-b').onclick = () => { addItem(cart, { sku: 'B', price: 5000 }); render(); };
$('add-c').onclick = () => { addItem(cart, { sku: 'C', price: 2000 }); render(); };
$('apply').onclick = () => {
  try { applyCoupon(cart, coupons[$('coupon').value]); $('error').textContent = ''; }
  catch (e) { $('error').textContent = e.message; }
  render();
};
$('remove').onclick = () => { removeCoupon(cart); };
$('reset').onclick = () => { cart = createCart(); render(); };
render();
`;

export async function startDemoServer(wt, port) {
  const server = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (p === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(demoHtml); }
    if (p === '/app.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return res.end(demoAppJs); }
    if (p === '/src/cart.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return res.end(readFileSync(path.join(wt, 'src', 'cart.js'))); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { url: `http://localhost:${port}/`, close: () => new Promise((r) => server.close(r)) };
}
