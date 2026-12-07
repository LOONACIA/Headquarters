// 거래처 등록의 즉시 추정: 저장소 파일만 보고 설치 명령·검사·개발 서버를 정한다 (에이전트를 부르지 않음)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CheckSchema, detectProjectConfig, DevServerSchema } from '@hq/core';

const root = mkdtempSync(path.join(os.tmpdir(), 'hq-추정-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function repo(files: Record<string, string | object>): string {
  const dir = path.join(root, `r${++n}`);
  for (const [f, body] of Object.entries(files)) {
    const p = path.join(dir, f);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 추정한 설정이 실제 설정 규칙에 맞는지 */
function valid(d: ReturnType<typeof detectProjectConfig>): void {
  for (const c of d.checks) expect(CheckSchema.safeParse(c).success, c.name).toBe(true);
  if (d.devServer) expect(DevServerSchema.safeParse(d.devServer).success).toBe(true);
  expect(new Set(d.checks.map((c) => c.name)).size).toBe(d.checks.length);
}

describe('detectProjectConfig: Node', () => {
  it('npm + Vite: 잠금 파일 그대로 설치, 스크립트로 검사, 개발 서버는 5199에 고정', () => {
    const d = detectProjectConfig(
      repo({
        'package.json': {
          scripts: { dev: 'vite', build: 'vite build', test: 'vitest', lint: 'eslint .', preview: 'vite preview' },
          devDependencies: { vite: '^7', vitest: '^4', typescript: '^5' },
        },
        'package-lock.json': '{}',
        'tsconfig.json': '{ "compilerOptions": {} }',
      }),
    );
    valid(d);
    expect(d.kind).toBe('Node (npm)');
    expect(d.setupCommand).toBe('npm ci');
    expect(d.checks.map((c) => `${c.name}=${c.command}`)).toEqual(['typecheck=npx tsc --noEmit', 'lint=npm run lint', 'test=npm test', 'build=npm run build']);
    expect(d.checks.find((c) => c.name === 'test')?.why).toContain('vitest');
    expect(d.devServer).toEqual({ command: 'npm run dev -- --port 5199 --strictPort', url: 'http://localhost:5199/' });
    expect(d.devServerWhy).toContain('Vite');
    expect(d.desktopApp).toBeNull();
    expect(d.basis).toEqual(['package.json', 'package-lock.json', 'tsconfig.json']);
  });

  it('pnpm(packageManager 칸) + Next.js: --를 붙이지 않고 포트를 넘긴다', () => {
    const d = detectProjectConfig(
      repo({
        'package.json': { packageManager: 'pnpm@9.1.0', scripts: { dev: 'next dev', build: 'next build', typecheck: 'tsc --noEmit' }, dependencies: { next: '15' } },
        'pnpm-lock.yaml': '',
      }),
    );
    valid(d);
    expect(d.kind).toBe('Node (pnpm)');
    expect(d.setupCommand).toBe('pnpm install --frozen-lockfile');
    expect(d.checks.map((c) => c.command)).toEqual(['pnpm run typecheck', 'pnpm run build']);
    expect(d.devServer?.command).toBe('pnpm run dev --port 5199');
  });

  it('Yarn 2 이상은 --immutable, 잠금 파일이 없으면 기본 설치', () => {
    const berry = detectProjectConfig(repo({ 'package.json': { scripts: { test: 'jest --ci' }, devDependencies: { jest: '1' } }, 'yarn.lock': '', '.yarnrc.yml': '' }));
    expect(berry.setupCommand).toBe('yarn install --immutable');
    expect(berry.checks[0]?.command).toBe('yarn run test');
    const loose = detectProjectConfig(repo({ 'package.json': { dependencies: { lodash: '4' } } }));
    expect(loose.setupCommand).toBe('npm install');
    expect(loose.setupWhy).toContain('잠금 파일이 없어');
  });

  it('의존성이 없으면 설치 명령을 비우고, 포트를 모르는 서버는 넣지 않는다 (웹 샘플 모양)', () => {
    const d = detectProjectConfig(repo({ 'package.json': { scripts: { test: 'node --test', start: 'node serve.mjs 5199' } } }));
    valid(d);
    expect(d.setupCommand).toBeNull();
    expect(d.setupWhy).toContain('의존성이 없어');
    expect(d.checks.map((c) => c.command)).toEqual(['npm test']);
    expect(d.devServer).toBeNull();
    expect(d.notes).toEqual([]);
  });

  it('npm init 기본 test, 감시 모드, 설치 파일 만들기는 검사에서 빼고 이유를 남긴다', () => {
    const d = detectProjectConfig(
      repo({
        'package.json': { scripts: { test: 'echo "Error: no test specified" && exit 1', lint: 'eslint . --watch', build: 'tsc && electron-builder', dev: 'node tools/dev.js' }, devDependencies: { electron: '33' } },
      }),
    );
    expect(d.checks).toEqual([]);
    expect(d.notes.join('\n')).toMatch(/"lint" 스크립트는 감시 모드[\s\S]*"build" 스크립트는 설치 파일/);
    // 데스크톱 앱(Electron): 개발 서버를 찾지 않고, 앱 실행 명령은 엘린에게
    expect(d.devServer).toBeNull();
    expect(d.desktop).toBe('Electron');
    expect(d.kind).toBe('Node (npm) · Electron');
    expect(d.notes[0]).toMatch(/데스크톱 앱\(Electron\).*엘린에게/);
  });

  it('create-react-app 테스트는 감시를 끄고, 스크립트에 포트가 있으면 그 포트를 쓴다', () => {
    const cra = detectProjectConfig(repo({ 'package.json': { scripts: { test: 'react-scripts test', start: 'react-scripts start' }, dependencies: { 'react-scripts': '5' } } }));
    expect(cra.checks[0]?.command).toBe('npm test -- --watchAll=false');
    expect(cra.devServer).toBeNull();
    expect(cra.notes.join('\n')).toContain('create-react-app');
    const fixed = detectProjectConfig(repo({ 'package.json': { scripts: { dev: 'vite --port 3001' }, devDependencies: { vite: '7' } } }));
    expect(fixed.devServer).toEqual({ command: 'npm run dev', url: 'http://localhost:3001/' });
  });

  it('dev 스크립트의 도구를 모르면 비워 두고 알린다, electron-vite는 웹 서버로 보지 않는다', () => {
    const d = detectProjectConfig(repo({ 'package.json': { scripts: { dev: 'node server.js' } } }));
    expect(d.devServer).toBeNull();
    expect(d.notes.join('\n')).toContain('"dev" 스크립트의 포트를 정하는 방법을 몰라');
    const ev = detectProjectConfig(repo({ 'package.json': { scripts: { dev: 'electron-vite dev' }, devDependencies: { 'electron-vite': '2' } } }));
    expect(ev.devServer).toBeNull();
  });
});

describe('detectProjectConfig: .NET', () => {
  const WPF = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>WinExe</OutputType><UseWPF>true</UseWPF></PropertyGroup></Project>';
  const TESTS = '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17" /></ItemGroup></Project>';

  it('맨 위 솔루션 하나: restore, build, test (--no-build), WPF 앱이면 실행 명령은 비우고 알린다', () => {
    const d = detectProjectConfig(repo({ 'ReadingLog.sln': '', 'src/ReadingLog.App/ReadingLog.App.csproj': WPF, 'tests/ReadingLog.Tests/ReadingLog.Tests.csproj': TESTS }));
    valid(d);
    expect(d.kind).toBe('.NET');
    expect(d.setupCommand).toBe('dotnet restore');
    expect(d.checks.map((c) => `${c.name}=${c.command}`)).toEqual(['build=dotnet build', 'test=dotnet test --no-build']);
    expect(d.desktop).toBe('WPF (src/ReadingLog.App/ReadingLog.App.csproj)');
    expect(d.desktopApp).toBeNull();
    expect(d.notes[0]).toMatch(/데스크톱 앱\(WPF.*엘린에게/);
  });

  it('솔루션이 하위 폴더에 하나면 경로를 넘기고, 빈칸이 있으면 따옴표로', () => {
    const d = detectProjectConfig(repo({ 'src/My App.sln': '', 'src/App/App.csproj': '<Project />' }));
    expect(d.setupCommand).toBe('dotnet restore "src/My App.sln"');
    expect(d.checks[0]?.command).toBe('dotnet build "src/My App.sln"');
  });

  it('맨 위에 솔루션이 여럿이면 정하지 않고 알린다', () => {
    const d = detectProjectConfig(repo({ 'A.sln': '', 'B.sln': '' }));
    expect(d.setupCommand).toBeNull();
    expect(d.checks).toEqual([]);
    expect(d.notes.join('\n')).toContain('여럿이라');
  });

  it('도구용 package.json만 있는 .NET 저장소는 .NET으로 정하고 다른 것도 보였다고 알린다', () => {
    const d = detectProjectConfig(repo({ 'package.json': { devDependencies: { husky: '9' } }, 'App.sln': '', 'App/App.csproj': '<Project />' }));
    expect(d.kind).toBe('.NET');
    expect(d.notes.join('\n')).toContain('Node (npm)도 보이지만 .NET 기준으로만');
  });
});

describe('detectProjectConfig: 그 밖', () => {
  it('Rust, Go', () => {
    expect(detectProjectConfig(repo({ 'Cargo.toml': '[package]' })).checks.map((c) => c.command)).toEqual(['cargo build', 'cargo test']);
    const go = detectProjectConfig(repo({ 'go.mod': 'module x' }));
    expect(go.setupCommand).toBe('go mod download');
    expect(go.checks.map((c) => c.command)).toEqual(['go build ./...', 'go test ./...']);
  });

  it('Python: uv면 uv sync와 uv run pytest, 설치 방법을 모르면 비우고 알린다', () => {
    const uv = detectProjectConfig(repo({ 'pyproject.toml': '[project]\ndependencies=[]\n[dependency-groups]\ndev=["pytest"]', 'uv.lock': '' }));
    expect(uv.setupCommand).toBe('uv sync');
    expect(uv.checks.map((c) => c.command)).toEqual(['uv run pytest']);
    const plain = detectProjectConfig(repo({ 'requirements.txt': 'flask', 'tests/test_app.py': '' }));
    expect(plain.setupCommand).toBeNull();
    expect(plain.checks.map((c) => c.command)).toEqual(['python -m unittest discover -s tests']);
    expect(plain.notes.join('\n')).toContain('가상 환경');
  });

  it('알아볼 파일이 없으면 비어 있고 알린다', () => {
    const d = detectProjectConfig(repo({ 'README.md': '# 샘플' }));
    expect(d).toMatchObject({ kind: null, setupCommand: null, checks: [], devServer: null, desktopApp: null });
    expect(d.notes[0]).toContain('엘린에게 제안을 받거나');
  });
});
