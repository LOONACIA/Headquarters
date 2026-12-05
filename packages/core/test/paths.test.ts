import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appDataRoot, appPaths } from '@hq/core';

describe('appDataRoot', () => {
  it('HQ_HOME이 있으면 그 경로를 쓴다', () => {
    expect(appDataRoot({ HQ_HOME: 'C:\\tmp\\hq-test' })).toBe(path.resolve('C:\\tmp\\hq-test'));
  });

  it('없으면 %APPDATA%\\Headquarters', () => {
    expect(appDataRoot({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' })).toBe(
      path.join('C:\\Users\\u\\AppData\\Roaming', 'Headquarters'),
    );
  });
});

describe('appPaths', () => {
  const root = path.resolve('C:\\hq');

  it('실행 폴더 구성을 만든다', () => {
    const p = appPaths(root);
    expect(p.db).toBe(path.join(root, 'hq.db'));
    expect(p.agentHome('agy')).toBe(path.join(root, 'agent-home', 'agy'));
    expect(p.worktree('shop', 'r12')).toBe(path.join(root, 'worktrees', 'shop', 'r12'));
    expect(p.run('r12').e2e(2)).toBe(path.join(root, 'runs', 'r12', 'e2e', 'round-2'));
  });

  it('worktree 루트를 따로 지정할 수 있다 (긴 경로 회피)', () => {
    const p = appPaths(root, { worktreeRoot: 'L:\\hqwt' });
    expect(p.worktree('shop', 'r12')).toBe(path.join(path.resolve('L:\\hqwt'), 'shop', 'r12'));
  });
});
