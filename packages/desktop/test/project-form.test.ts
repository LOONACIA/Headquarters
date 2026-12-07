// 거래처 설정 칸의 도우미: 개발 서버 주소 맞추기, 검사 이름 짓기, 검사 줄 읽기
import { describe, expect, it } from 'vitest';
import { checkNameFor, portOfCommand, readCheckRows } from '../src/shared/project-form.js';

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

describe('checkNameFor', () => {
  it('명령에서 이름을 짓는다', () => {
    expect(checkNameFor('npm test')).toBe('test');
    expect(checkNameFor('pnpm run lint:fix')).toBe('lint-fix');
    expect(checkNameFor('yarn typecheck')).toBe('typecheck');
    expect(checkNameFor('npx tsc --noEmit')).toBe('typecheck');
    expect(checkNameFor('dotnet build --no-restore')).toBe('build');
    expect(checkNameFor('uv run pytest -q')).toBe('test');
    expect(checkNameFor('cargo clippy -- -D warnings')).toBe('lint');
    expect(checkNameFor('powershell -File check.ps1')).toBe('check');
  });

  it('이미 쓴 이름은 피한다', () => {
    expect(checkNameFor('npm test', new Set(['test']))).toBe('test-2');
    expect(checkNameFor('npm test', new Set(['test', 'test-2']))).toBe('test-3');
  });
});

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

  it('명령이 없거나 이름이 규칙에 맞지 않거나 겹치면 이유를 알린다', () => {
    expect(() => readCheckRows([{ name: 'lint', command: '' }])).toThrow('검사 lint: 실행할 명령을 적으세요');
    expect(() => readCheckRows([{ name: 'type check', command: 'tsc' }])).toThrow('영문, 숫자, -, _');
    expect(() => readCheckRows([{ name: 'a', command: 'x' }, { name: 'a', command: 'y' }])).toThrow('겹칩니다: a');
  });
});
