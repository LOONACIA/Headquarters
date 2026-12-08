// 앱 아이콘(assets/icon.png, 256×256)을 코드로 그린다: 보라 바탕에 금색 방패와 깃발. 외부 그림을 쓰지 않는다.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const N = 256;
const SS = 4; // 가장자리를 부드럽게: 픽셀마다 4×4 표본
const px = new Float64Array(N * N * 4);

const inRoundRect = (x, y, r) => {
  const m = 8;
  const cx = Math.min(Math.max(x, m + r), N - m - r);
  const cy = Math.min(Math.max(y, m + r), N - m - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= m && x <= N - m && y >= m && y <= N - m;
};
// 방패: 위는 평평, 아래는 뾰족
const inShield = (x, y, k = 0) => {
  const top = 52 + k, bottom = 222 - k, left = 58 + k, right = 198 - k;
  if (y < top || y > bottom || x < left || x > right) return false;
  if (y < 150) return true;
  const t = (y - 150) / (bottom - 150);
  const half = ((right - left) / 2) * (1 - t * t);
  return Math.abs(x - 128) <= half;
};
const inFlag = (x, y) => {
  const pole = x >= 104 && x <= 112 && y >= 78 && y <= 190;
  const cloth = x >= 112 && x <= 164 && y >= 82 && y <= 122 && x - 112 <= 52 - Math.abs(y - 102) * 0.35;
  return pole || cloth;
};

function color(x, y) {
  if (!inRoundRect(x, y, 48)) return null;
  const g = y / N;
  let c = [42 + 20 * g, 34 + 10 * g, 56 + 30 * (1 - g), 255];
  if (inShield(x, y)) c = [110, 74, 22, 255];
  if (inShield(x, y, 8)) c = [233 - (y - 52) * 0.25, 196 - (y - 52) * 0.35, 106 - (y - 52) * 0.2, 255];
  if (inFlag(x, y)) c = x <= 112 ? [94, 62, 40, 255] : [178, 58, 72, 255];
  return c;
}

for (let y = 0; y < N; y++)
  for (let x = 0; x < N; x++) {
    const acc = [0, 0, 0, 0];
    for (let sy = 0; sy < SS; sy++)
      for (let sx = 0; sx < SS; sx++) {
        const c = color(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
        if (!c) continue;
        for (let i = 0; i < 3; i++) acc[i] += c[i] * c[3];
        acc[3] += c[3];
      }
    const a = acc[3] / (SS * SS);
    const o = (y * N + x) * 4;
    px[o] = acc[3] ? acc[0] / acc[3] : 0;
    px[o + 1] = acc[3] ? acc[1] / acc[3] : 0;
    px[o + 2] = acc[3] ? acc[2] / acc[3] : 0;
    px[o + 3] = a;
  }

const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) {
  raw[y * (N * 4 + 1)] = 0;
  for (let i = 0; i < N * 4; i++) raw[y * (N * 4 + 1) + 1 + i] = Math.round(Math.max(0, Math.min(255, px[y * N * 4 + i])));
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0);
ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
const out = new URL('../assets/icon.png', import.meta.url);
writeFileSync(out, png);
console.log(`아이콘: ${out.pathname} (${png.length} bytes)`);

// Windows 시작 메뉴 바로 가기용 .ico (작업 표시줄과 알림이 이 아이콘을 쓴다): 같은 PNG를 그대로 담는다 (Vista부터 PNG가 든 ICO를 읽음)
const dir = Buffer.alloc(22);
dir.writeUInt16LE(1, 2); // 종류: 아이콘
dir.writeUInt16LE(1, 4); // 그림 1개
dir[6] = N >= 256 ? 0 : N; // 0은 256
dir[7] = N >= 256 ? 0 : N;
dir.writeUInt16LE(1, 10); // 면
dir.writeUInt16LE(32, 12); // 화소당 비트
dir.writeUInt32LE(png.length, 14);
dir.writeUInt32LE(dir.length, 18);
const ico = new URL('../assets/icon.ico', import.meta.url);
writeFileSync(ico, Buffer.concat([dir, png]));
console.log(`아이콘: ${ico.pathname}`);
