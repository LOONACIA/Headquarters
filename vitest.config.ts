import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// 테스트는 빌드 결과(dist)가 아니라 각 패키지의 소스를 직접 불러온다.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@hq\/core$/, replacement: here('./packages/core/src/index.ts') },
      { find: /^@hq\/core\/testing$/, replacement: here('./packages/core/src/testing/index.ts') },
      { find: /^@hq\/core\/agents$/, replacement: here('./packages/core/src/agent.ts') },
      { find: /^@hq\/adapters$/, replacement: here('./packages/adapters/src/index.ts') },
      { find: /^@hq\/service$/, replacement: here('./packages/service/src/index.ts') },
      { find: /^@hq\/service\/protocol$/, replacement: here('./packages/service/src/protocol/index.ts') },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    environment: 'node',
  },
});
