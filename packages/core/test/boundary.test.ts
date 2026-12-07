// 엔진과 화면의 경계: 화면을 새 컨셉으로 갈아끼워도 엔진은 고치지 않는다.
// - 엔진(core, adapters)과 앱 서비스(service)는 화면 쪽 패키지(데스크톱 앱, CLI)와 Electron을 가져오지 않는다.
//   core는 어댑터 구현도, 서비스도 모른다. 서비스의 규약(service/src/protocol)은 브라우저 번들에도 들어가므로
//   Node 모듈이나 엔진 실행 코드를 가져오지 않는다 (엔진에서는 타입만).
// - 엔진이 내보내는 글(오류, 로그, 이벤트 설명, 커밋 제목, 에이전트 프롬프트)에는 화면 세계관 낱말을 쓰지 않는다.
//   용어는 엔진 용어(프로젝트, 목표, 실행, 명세, 검증, 취소, 사람)를 쓰고, 화면이 자기 컨셉으로 바꿔 보여 준다.
//   주석은 보지 않는다 (개발자가 읽는 설계 기록).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WORLD_WORDS } from './world-words.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** 엔진 쪽 패키지와 가져오면 안 되는 것 */
const ENGINE: { dir: string; forbidden: RegExp }[] = [
  { dir: 'packages/core/src', forbidden: /^(electron|@hq\/(desktop|cli|adapters|service))(\/|$)/ },
  { dir: 'packages/adapters/src', forbidden: /^(electron|@hq\/(desktop|cli|service))(\/|$)/ },
  { dir: 'packages/service/src', forbidden: /^(electron|@hq\/(desktop|cli))(\/|$)/ },
];

const PROTOCOL = 'packages/service/src/protocol';

function sources(dir: string): string[] {
  return readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|mts|cts)$/.test(e.name) && !e.name.endsWith('.d.ts'))
    .map((e) => path.join(e.parentPath, e.name));
}

/** 주석을 뺀 코드 줄 (줄 주석, 블록 주석 줄, 줄 끝의 ` // ` 주석) */
function codeLines(text: string): { n: number; line: string }[] {
  const out: { n: number; line: string }[] = [];
  let inBlock = false;
  text.split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (inBlock) {
      if (t.includes('*/')) inBlock = false;
      return;
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true;
      return;
    }
    if (t.startsWith('//') || t.startsWith('*')) return;
    out.push({ n: i + 1, line: raw.replace(/\s\/\/\s.*$/, '') });
  });
  return out;
}

function importsOf(text: string): string[] {
  return [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
}

/** import·export 문과 그 모듈 이름 (side-effect import 포함) */
function moduleStatements(text: string): { stmt: string; spec: string }[] {
  const from = [...text.matchAll(/^(?:import|export)\s[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]/gm)].map((m) => ({ stmt: m[0], spec: m[1]! }));
  const bare = [...text.matchAll(/^import\s*['"]([^'"]+)['"]/gm)].map((m) => ({ stmt: m[0], spec: m[1]! }));
  return [...from, ...bare];
}

describe('엔진과 화면의 경계', () => {
  for (const { dir, forbidden } of ENGINE) {
    it(`${dir}는 화면 쪽을 가져오지 않는다`, () => {
      const bad = sources(dir).flatMap((f) => importsOf(readFileSync(f, 'utf8')).filter((s) => forbidden.test(s) || (s.startsWith('.') && !path.resolve(path.dirname(f), s).startsWith(path.join(root, dir)))).map((s) => `${path.relative(root, f)}: ${s}`));
      expect(bad).toEqual([]);
    });

    it(`${dir}의 글에 화면 세계관 낱말이 없다`, () => {
      const hits = sources(dir).flatMap((f) =>
        codeLines(readFileSync(f, 'utf8'))
          .filter(({ line }) => WORLD_WORDS.some((w) => line.includes(w)))
          .map(({ n, line }) => `${path.relative(root, f)}:${n}: ${line.trim().slice(0, 120)}`),
      );
      expect(hits).toEqual([]);
    });
  }

  it('서비스 규약은 브라우저에서도 돈다: 규약 안의 모듈과 엔진의 타입만 가져온다', () => {
    const files = sources(PROTOCOL);
    expect(files.length).toBeGreaterThan(0);
    const bad = files.flatMap((f) =>
      moduleStatements(readFileSync(f, 'utf8'))
        .filter(({ stmt, spec }) => (spec.startsWith('.') ? !path.resolve(path.dirname(f), spec).startsWith(path.join(root, PROTOCOL)) : !(spec === '@hq/core' && /^(?:import|export)\s+type\b/.test(stmt))))
        .map(({ spec }) => `${path.relative(root, f)}: ${spec}`),
    );
    expect(bad).toEqual([]);
  });

  it('다른 화면(plain-ui)은 서비스 규약과 엔진 타입만 가져오고, 길드 세계관 낱말을 쓰지 않는다', () => {
    const dir = 'packages/plain-ui/src';
    const files = sources(dir);
    expect(files.length).toBeGreaterThan(0);
    const badImports = files.flatMap((f) =>
      moduleStatements(readFileSync(f, 'utf8'))
        .filter(({ stmt, spec }) =>
          spec.startsWith('.') ? !path.resolve(path.dirname(f), spec).startsWith(path.join(root, dir)) : !(spec === '@hq/service/protocol' || (spec === '@hq/core' && /^(?:import|export)\s+type\b/.test(stmt))),
        )
        .map(({ spec }) => `${path.relative(root, f)}: ${spec}`),
    );
    expect(badImports).toEqual([]);
    const words = files.flatMap((f) =>
      codeLines(readFileSync(f, 'utf8'))
        .filter(({ line }) => WORLD_WORDS.some((w) => line.includes(w)))
        .map(({ n, line }) => `${path.relative(root, f)}:${n}: ${line.trim().slice(0, 120)}`),
    );
    expect(words).toEqual([]);
  });

  it('화면 번들이 가져오는 엔진 하위 경로(@hq/core/agents, @hq/core/branch)는 아무것도 가져오지 않는다', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'packages/core/package.json'), 'utf8')) as { exports: Record<string, { default: string }> };
    const files = ['./agents', './branch'].map((k) => path.join(root, 'packages/core/src', path.basename(pkg.exports[k]!.default).replace(/\.js$/, '.ts')));
    const bad = files.flatMap((f) => moduleStatements(readFileSync(f, 'utf8')).map(({ spec }) => `${path.relative(root, f)}: ${spec}`));
    expect(bad).toEqual([]);
  });
});
