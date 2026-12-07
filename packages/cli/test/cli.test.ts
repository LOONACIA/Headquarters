import { describe, expect, it } from 'vitest';
import { projectIdFrom } from '../src/commands/project.js';

describe('프로젝트 ID', () => {
  it('폴더 이름에서 영어 소문자 ID를 만든다', () => {
    expect(projectIdFrom('C:\\work\\My_Shop.Web', () => false)).toBe('my-shop-web');
    expect(projectIdFrom('C:\\작업\\샘플', () => false)).toBe('project');
    expect(projectIdFrom('/x/repo', (id) => id === 'repo' || id === 'repo-2')).toBe('repo-3');
  });
});
