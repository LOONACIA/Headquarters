// 거래처 설정 칸의 도우미: 검사 줄 읽기
import { describe, expect, it } from 'vitest';
import { readCheckRows } from '../src/shared/project-form.js';

// 저장된 검사만 엔진이 돌리므로, 여기서 줄이 빠지면 등록과 머지가 성공해도 검사 하나가 조용히 빠진다
describe('readCheckRows', () => {
  it('빈 줄은 건너뛰고, 이름을 비우면 명령에서 짓는다 (적은 이름과 겹치지 않게)', () => {
    expect(
      readCheckRows([
        { name: '', command: ' npm test ' },
        { name: ' ', command: '' },
        { name: 'test', command: 'node --test' },
        { name: '', command: 'npm run build' },
      ]),
    ).toEqual([
      { name: 'test-2', command: 'npm test' },
      { name: 'test', command: 'node --test' },
      { name: 'build', command: 'npm run build' },
    ]);
  });
});
