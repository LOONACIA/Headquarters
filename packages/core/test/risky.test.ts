import { describe, expect, it } from 'vitest';
import { riskyFiles } from '@hq/core';

describe('최종 결재에서 경고할 파일', () => {
  it('비밀 값, 키, Node와 .NET 빌드 결과물, Visual Studio 파일', () => {
    const files = [
      '.env',
      'apps/web/.env.local',
      'certs/dev.pfx',
      'src/App/App.snk',
      'dist/index.js',
      'node_modules/a/index.js',
      'src/ReadingLog.App/bin/Debug/net10.0/ReadingLog.App.dll',
      'tests/T/obj/Release/net10.0/T.dll',
      'src/Core/obj/project.assets.json',
      '.vs/ReadingLog/v17/.suo',
      'tests/T/TestResults/run.trx',
      'src/App/App.csproj.user',
    ];
    expect(riskyFiles(files)).toEqual(files);
  });

  it('Python, Java·Rust, C++·CMake, Unity, 도구 캐시', () => {
    const files = [
      'app/__pycache__/cart.cpython-312.pyc',
      'tools/old.pyc',
      '.venv/Lib/site-packages/a.py',
      'cart.egg-info/PKG-INFO',
      '.pytest_cache/v/cache/lastfailed',
      '.mypy_cache/3.12/cart.json',
      '.uv-cache/archive-v0/x',
      '.gradle/8.5/checksums/checksums.lock',
      'target/debug/cart.exe',
      'target/classes/com/example/Cart.class',
      'target/cart-1.0.jar',
      'build/CMakeFiles/cart.dir/cart.cpp.obj',
      'CMakeCache.txt',
      'x64/Debug/Cart.pdb',
      'Library/ScriptAssemblies/Assembly-CSharp.dll',
      '.idea/workspace.xml',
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
