// 거래처 설정 칸의 도우미: 개발 서버 명령에서 포트 읽기, 검사 줄 읽기
import { describe, expect, it } from 'vitest';
import { portOfCommand, readCheckRows } from '../src/shared/project-form.js';

describe('portOfCommand', () => {
  it('명령에 적힌 포트를 찾는다', () => {
    expect(portOfCommand('npm run dev -- --port 5199 --strictPort')).toBe(5199);
    expect(portOfCommand('vite --port=4173')).toBe(4173);
    expect(portOfCommand('next dev -p 3001')).toBe(3001);
    expect(portOfCommand('set PORT=8080&& npm start')).toBe(8080);
    expect(portOfCommand('npx serve -l 5000 dist')).toBe(5000);
    expect(portOfCommand('node serve.mjs 5199')).toBe(5199);
    expect(portOfCommand('python -m http.server 8000')).toBe(8000);
  });

  it('포트가 없거나 범위를 넘으면 null', () => {
    expect(portOfCommand('npm run dev')).toBeNull();
    expect(portOfCommand('node serve.mjs --port 99999')).toBeNull();
    expect(portOfCommand('')).toBeNull();
  });
});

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
