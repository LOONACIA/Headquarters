// 최종 결재에서 경고할 파일: 비밀 값, 인증서, 빌드 결과물과 도구가 만드는 파일.
// 에이전트가 무심코 커밋하기 쉬운 것들이다. 경고만 하고 막지는 않는다 (일부러 넣는 경우도 있다).
const RISKY = [
  /(^|\/)\.env($|\.)/i, // .env, .env.local
  /\.(pem|key|pfx|p12|snk)$/i, // 인증서, 개인 키, .NET 강력한 이름 키
  /(^|\/)(dist|build|out|node_modules|\.next|coverage)\//i, // Node 빌드 결과물
  /(^|\/)(bin|obj)\/(debug|release|x64|x86|arm64)\//i, // .NET 빌드 결과물 (bin/ 자체는 스크립트 폴더일 수 있어 구성 폴더까지 본다)
  /(^|\/)obj\/project\.assets\.json$/i, // .NET 복원 결과
  /(^|\/)(\.vs|TestResults)\//i, // Visual Studio 작업 파일, 테스트 결과
  /\.(csproj|vbproj|fsproj|sln)\.user$/i, // Visual Studio 사용자별 설정
];

export function riskyFiles(files: readonly string[]): string[] {
  return files.filter((f) => RISKY.some((re) => re.test(f.replaceAll('\\', '/'))));
}
