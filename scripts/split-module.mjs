// 큰 TS 파일 하나를 줄 범위로 여러 모듈로 나눈다. 본문은 한 글자도 바꾸지 않고 옮기고, import만 쓰는 이름으로 새로 짓는다.
// 다른 모듈이 쓰는 이름에는 export를 붙이고, 원래 파일은 원래 내보내던 이름만 다시 내보내는 파일이 된다.
// 쓰는 법: node scripts/split-module.mjs <spec.json>   (저장소 맨 위에서)
// spec: { src, dir, skip: [줄], barrel: { header: [글] }, modules: [{ name, header: [글], ranges: [[from, to], ...] }] }
//   줄 번호는 1부터, 양끝 포함. skip은 버릴 줄(구분 주석). 맨 위 주석·import 뒤의 빈 줄이 아닌 줄은 모두 어느 모듈에 들어가야 한다.
// 나눈 뒤 확인: 화면 tsc(쓰지 않는 이름 검사), 옮긴 본문 줄을 원본과 정렬해 비교.
// 예 (panels.ts, 2026-12-08 refactor/split-panels):
//   { "src": "packages/desktop/src/renderer/panels.ts", "dir": "panels", "skip": [71, 142, 375, 615, 840],
//     "barrel": { "header": ["..."] },
//     "modules": [{ "name": "common", "header": ["..."], "ranges": [[15, 70]] }, { "name": "head", ..., "ranges": [[72, 141]] },
//                 { "name": "gates", ..., "ranges": [[143, 374], [459, 614]] }, { "name": "tryout", ..., "ranges": [[376, 458]] },
//                 { "name": "report", ..., "ranges": [[616, 839]] }, { "name": "tabs", ..., "ranges": [[841, 1084]] }] }
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const spec = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const src = readFileSync(spec.src, 'utf8').replace(/\r\n/g, '\n');
const lines = src.split('\n');
const srcDir = path.dirname(spec.src);
const outDir = path.join(srcDir, spec.dir);
mkdirSync(outDir, { recursive: true });

// 1) 원래 import 블록 (맨 위의 주석·import 줄)
let i = 0;
const head = [];
while (i < lines.length && (lines[i].startsWith('//') || lines[i].startsWith('import ') || lines[i].trim() === '')) {
  head.push(lines[i]);
  i++;
}
const importLines = head.filter((l) => l.startsWith('import '));
const sideEffect = importLines.filter((l) => /^import '[^']+';/.test(l));
/** 이름 → { spec(원래 경로), type(type 전용인지), text(원래 지정자 그대로) } */
const imported = new Map();
for (const l of importLines) {
  const m = /^import (type )?\{([^}]*)\} from '([^']+)';$/.exec(l);
  if (!m) {
    if (!/^import '[^']+';/.test(l)) throw new Error(`모르는 import 모양: ${l}`);
    continue;
  }
  const allType = !!m[1];
  for (const raw of m[2].split(',').map((s) => s.trim()).filter(Boolean)) {
    const isType = allType || raw.startsWith('type ');
    const bare = raw.replace(/^type /, '');
    const local = bare.includes(' as ') ? bare.split(' as ')[1].trim() : bare;
    imported.set(local, { from: m[3], type: isType, text: bare });
  }
}

const rel = (from) => {
  if (!from.startsWith('.')) return from;
  const abs = path.resolve(srcDir, from);
  let r = path.relative(outDir, abs).replace(/\\/g, '/');
  if (!r.startsWith('.')) r = './' + r;
  return r;
};

// 2) 맨 위 선언 이름
const DECL = /^(export )?(?:async )?(?:function\*? |const |let |class |type |interface |enum )([A-Za-z_$][\w$]*)/;
const owner = new Map(); // 이름 → 모듈
const declLine = new Map(); // 이름 → 줄 번호(0부터)
const used = new Set((spec.skip ?? []).map((n) => n - 1));
for (const mod of spec.modules) {
  mod.body = [];
  for (const [a, b] of mod.ranges) {
    for (let k = a - 1; k <= b - 1; k++) {
      if (used.has(k)) throw new Error(`줄 ${k + 1}이 두 모듈에 들어감`);
      used.add(k);
      mod.body.push({ k, text: lines[k] });
      const m = DECL.exec(lines[k]);
      if (m) {
        owner.set(m[2], mod.name);
        declLine.set(m[2], k);
      }
    }
  }
}
for (let k = i; k < lines.length; k++) if (!used.has(k) && lines[k].trim() !== '') throw new Error(`줄 ${k + 1}이 어느 모듈에도 없음: ${lines[k]}`);

const originallyExported = new Set();
for (const [name, k] of declLine) if (lines[k].startsWith('export ')) originallyExported.add(name);

// 3) 모듈마다 쓰는 이름 찾기 (주석·문자열을 대충 빼고)
const strip = (t) =>
  t
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
const words = (t) => new Set(strip(t).match(/[A-Za-z_$][\w$]*/g) ?? []);
const needExport = new Set();
for (const mod of spec.modules) {
  const text = mod.body.map((b) => b.text).join('\n');
  const w = words(text);
  mod.imports = new Map(); // from → [{text,type}]
  const add = (from, text, type) => {
    const arr = mod.imports.get(from) ?? [];
    if (!arr.some((x) => x.text === text)) arr.push({ text, type });
    mod.imports.set(from, arr);
  };
  for (const [local, info] of imported) if (w.has(local)) add(rel(info.from), info.text, info.type);
  for (const [name, m] of owner) {
    if (m === mod.name || !w.has(name)) continue;
    needExport.add(name);
    const k = declLine.get(name);
    const isType = /^(export )?(type |interface )/.test(lines[k]);
    add(`./${m}.js`, name, isType);
  }
}

// 4) 쓰기
for (const mod of spec.modules) {
  const out = [];
  for (const h of mod.header) out.push(`// ${h}`);
  const froms = [...mod.imports.keys()];
  for (const from of froms) {
    const arr = mod.imports.get(from);
    const allType = arr.every((x) => x.type);
    const names = arr.map((x) => (allType || !x.type ? x.text : `type ${x.text}`)).join(', ');
    out.push(`import ${allType ? 'type ' : ''}{ ${names} } from '${from}';`);
  }
  if (mod.sideEffects) for (const l of sideEffect) out.push(l);
  out.push('');
  let body = mod.body.map(({ k, text }) => {
    const m = DECL.exec(text);
    if (m && !m[1] && needExport.has(m[2])) return 'export ' + text;
    return text;
  });
  while (body.length && body[0].trim() === '') body.shift();
  while (body.length && body[body.length - 1].trim() === '') body.pop();
  out.push(...body, '');
  writeFileSync(path.join(outDir, `${mod.name}.ts`), out.join('\n'));
  console.log(`${mod.name}.ts ${out.length}줄`);
}

if (spec.barrel) {
  const out = [];
  for (const h of spec.barrel.header) out.push(`// ${h}`);
  for (const mod of spec.modules) {
    const names = [...owner].filter(([n, m]) => m === mod.name && originallyExported.has(n)).map(([n]) => n);
    if (!names.length) continue;
    const vals = names.filter((n) => !/^(export )?(type |interface )/.test(lines[declLine.get(n)]));
    const types = names.filter((n) => /^(export )?(type |interface )/.test(lines[declLine.get(n)]));
    if (vals.length) out.push(`export { ${vals.join(', ')} } from './${spec.dir}/${mod.name}.js';`);
    if (types.length) out.push(`export type { ${types.join(', ')} } from './${spec.dir}/${mod.name}.js';`);
  }
  out.push('');
  writeFileSync(spec.src, out.join('\n'));
  console.log(`${path.basename(spec.src)} ${out.length}줄 (다시 내보내기)`);
}
console.log('새로 내보낸 이름:', [...needExport].filter((n) => !originallyExported.has(n)).join(', ') || '없음');
