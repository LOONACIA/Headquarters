// 엔진과 화면의 경계: 화면을 새 컨셉으로 갈아끼워도 엔진은 고치지 않는다.
// - 엔진(core, adapters)은 화면 쪽 패키지(데스크톱 앱, CLI)와 Electron을 가져오지 않는다. core는 어댑터 구현도 모른다.
// - 엔진이 내보내는 글(오류, 로그, 이벤트 설명, 커밋 제목, 에이전트 프롬프트)에는 화면 세계관 낱말을 쓰지 않는다.
//   용어는 엔진 용어(프로젝트, 목표, 실행, 명세, 검증, 취소, 사람)를 쓰고, 화면이 자기 컨셉으로 바꿔 보여 준다.
//   주석은 보지 않는다 (개발자가 읽는 설계 기록).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** 화면 컨셉(docs/ui-concept.md의 대응표)에만 있는 낱말 */
export const WORLD_WORDS = ['길드', '거래처', '감정', '철회', '보상', '여관', '주점', '게시판', '집무실', '납품', '영지', '장부'];

/** 엔진 쪽 패키지와 가져오면 안 되는 것 */
const ENGINE: { dir: string; forbidden: RegExp }[] = [
  { dir: 'packages/core/src', forbidden: /^(electron|@hq\/(desktop|cli|adapters))(\/|$)/ },
  { dir: 'packages/adapters/src', forbidden: /^(electron|@hq\/(desktop|cli))(\/|$)/ },
];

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
});
