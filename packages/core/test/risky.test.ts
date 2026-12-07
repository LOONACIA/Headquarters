import { describe, expect, it } from 'vitest';
import { riskyFiles } from '@hq/core';

describe('최종 결재에서 경고할 파일', () => {
  it('비밀 값과 키', () => {
    const files = ['.env', 'apps/web/.env.local', 'certs/dev.pfx', 'src/App/App.snk'];
    expect(riskyFiles(files)).toEqual(files);
  });

  it('빌드 결과물과 도구 캐시 (생태계마다 하나씩)', () => {
    const files = [
      'node_modules/a/index.js',
      'src/App/bin/Debug/net10.0/App.dll',
      '.vs/ReadingLog/v17/.suo',
      'app/__pycache__/cart.cpython-312.pyc',
      'target/debug/cart.exe',
      'build/CMakeFiles/cart.dir/cart.cpp.obj',
      'Library/ScriptAssemblies/Assembly-CSharp.dll',
    ];
    expect(riskyFiles(files)).toEqual(files);
  });

  it('소스는 경고하지 않는다: bin 스크립트 폴더, 이름에 env가 든 파일, 프로젝트 파일', () => {
    expect(riskyFiles(['bin/cli.js', 'src/environment.ts', 'src/App/App.csproj', 'ReadingLog.sln', 'src/Core/Library.cs', 'docs/build-notes.md', 'src/objects/a.ts'])).toEqual([]);
    expect(
      riskyFiles(['src/cart.py', 'pyproject.toml', 'src/main/java/Cart.java', 'Cargo.toml', 'src/target/aim.ts', 'CMakeLists.txt', 'src/cart.cpp', 'Assets/Scripts/Cart.cs', 'docs/cache-design.md', '.idea/codeStyles/Project.xml']),
    ).toEqual([]);
  });
});
