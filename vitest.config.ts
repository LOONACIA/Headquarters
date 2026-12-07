import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// 테스트는 빌드 결과(dist)가 아니라 각 패키지의 소스를 직접 불러온다.
// 별칭은 패키지마다 package.json의 exports에서 만든다: "./dist/x.js" → "src/x.ts".
// 손으로 적던 때는 새 하위 경로(@hq/core/pr)를 빠뜨려, 빌드하지 않은 작업 사본에서 그 테스트만 깨지고
// 빌드한 뒤에는 옛 dist를 읽어 소스를 고쳐도 테스트가 따라오지 않았다.
function sourceAliases() {
  const out: { find: RegExp; replacement: string }[] = [];
  for (const dir of readdirSync(here('./packages'))) {
    let pkg: { name?: string; exports?: Record<string, { default?: string }> };
    try {
      pkg = JSON.parse(readFileSync(here(`./packages/${dir}/package.json`), 'utf8'));
    } catch {
      continue;
    }
    if (!pkg.name || !pkg.exports) continue;
    for (const [sub, target] of Object.entries(pkg.exports)) {
      const m = /^\.\/dist\/(.+)\.js$/.exec(target.default ?? '');
      if (!m) throw new Error(`${dir}/package.json exports["${sub}"]: dist/*.js가 아님`);
      const spec = sub === '.' ? pkg.name : `${pkg.name}/${sub.slice(2)}`;
      out.push({
        find: new RegExp(`^${spec.replace(/[/.]/g, '\\$&')}$`),
        replacement: here(`./packages/${dir}/src/${m[1]}.ts`),
      });
    }
  }
  return out;
}

export default defineConfig({
  resolve: { alias: sourceAliases() },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    environment: 'node',
  },
});
