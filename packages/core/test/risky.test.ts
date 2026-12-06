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

  it('소스는 경고하지 않는다: bin 스크립트 폴더, 이름에 env가 든 파일, 프로젝트 파일', () => {
    expect(riskyFiles(['bin/cli.js', 'src/environment.ts', 'src/App/App.csproj', 'ReadingLog.sln', 'src/Core/Library.cs', 'docs/build-notes.md', 'src/objects/a.ts'])).toEqual([]);
  });
});
