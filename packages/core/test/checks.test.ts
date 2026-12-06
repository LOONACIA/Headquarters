import { describe, expect, it } from 'vitest';
import { checksConfigHash, extractFailures, judgeCheck, normalizeFailure, type CheckOutcome } from '@hq/core';

const TAP = `TAP version 13
# Subtest: 잘 됨
ok 1 - 잘 됨
  ---
  duration_ms: 0.4
  ...
# Subtest: known bug: 할인 반올림
not ok 2 - known bug: 할인 반올림
  ---
  duration_ms: 0.59
  location: 'C:\\work\\wt\\test\\a.test.js:4:1'
  ...
# Subtest: 묶음
    # Subtest: 안쪽 실패
    not ok 1 - 안쪽 실패
      ---
    ...
not ok 3 - 묶음
# fail 2`;

const SPEC = `✔ 잘 됨 (0.4ms)
✖ known bug: 할인 반올림 (0.594ms)
▶ 묶음
  ✖ 안쪽 실패 (0.6169ms)
✖ 묶음 (0.7945ms)
ℹ tests 3
✖ failing tests:

test at test\\a.test.js:4:1
✖ known bug: 할인 반올림 (0.594ms)`;

describe('실패 항목 뽑기', () => {
  it('node --test TAP', () => {
    expect(extractFailures(TAP)).toEqual({ parsed: true, failures: ['test: known bug: 할인 반올림', 'test: 묶음', 'test: 안쪽 실패'] });
  });

  it('node --test spec: 시간과 "failing tests:" 제목은 뺀다', () => {
    expect(extractFailures(SPEC)).toEqual({ parsed: true, failures: ['test: known bug: 할인 반올림', 'test: 묶음', 'test: 안쪽 실패'] });
  });

  it('jest, vitest, pytest, go, cargo', () => {
    const out = [
      'FAIL src/cart.test.ts',
      '  ✕ adds item (5 ms)',
      ' × total > rounds 12ms',
      'FAILED tests/test_cart.py::test_total - AssertionError',
      '--- FAIL: TestTotal (0.00s)',
      'test cart::tests::total ... FAILED',
    ].join('\n');
    expect(extractFailures(out).failures).toEqual([
      'file: src/cart.test.ts',
      'test: TestTotal',
      'test: adds item',
      'test: cart::tests::total',
      'test: tests/test_cart.py::test_total',
      'test: total > rounds',
    ]);
  });

  it('tsc와 eslint는 위치를 빼고 파일·코드·메시지로 비교한다', () => {
    const tsc = "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/b.ts:10:2 - error TS2304: Cannot find name 'x'.";
    expect(extractFailures(tsc).failures).toEqual([
      "tsc: src/a.ts TS2322 Type 'string' is not assignable to type 'number'.",
      "tsc: src/b.ts TS2304 Cannot find name 'x'.",
    ]);
    const eslint = 'C:\\wt\\src\\a.js\n  3:7  error  \'x\' is assigned a value but never used  no-unused-vars\n  4:1  warning  Unexpected console statement  no-console\n';
    expect(extractFailures(eslint, 'C:\\wt').failures).toEqual(["eslint: src/a.js no-unused-vars 'x' is assigned a value but never used"]);
  });

  it('dotnet test와 MSBuild 오류: 영어·한국어 SDK, 프로젝트 경로와 위치는 뺀다', () => {
    const wt = 'C:\\hq\\wt\\run1';
    const en = [
      '  Failed ReadingLog.Tests.Broken.Theory_fails(n: 3) [28 ms]',
      '  Error Message:',
      '   Assert.True() Failure',
      '  Failed ReadingLog.Tests.Broken.Fails_on_purpose [< 1 ms]',
      'Failed!  - Failed:     2, Passed:     5, Skipped:     0, Total:     7, Duration: 80 ms - ReadingLog.Tests.dll (net10.0)',
    ].join('\r\n');
    expect(extractFailures(en, wt)).toEqual({ parsed: true, failures: ['test: ReadingLog.Tests.Broken.Fails_on_purpose', 'test: ReadingLog.Tests.Broken.Theory_fails(n: 3)'] });
    const ko = '  실패 ReadingLog.Tests.Broken.Fails_on_purpose [2 ms]\n  오류 메시지:\n실패!  - 실패:     1, 통과:     5, 건너뜀:     0, 전체:     6, 기간: 136 ms - ReadingLog.Tests.dll (net10.0)';
    expect(extractFailures(ko, wt).failures).toEqual(['test: ReadingLog.Tests.Broken.Fails_on_purpose']);
    const build = [
      `${wt}\\src\\Core\\Library.cs(25,20): error CS0103: 'bookx' 이름이 현재 컨텍스트에 없습니다. [${wt}\\src\\Core\\Core.csproj]`,
      `${wt}\\src\\Core\\Library.cs(25,20): error CS0103: 'bookx' 이름이 현재 컨텍스트에 없습니다. [${wt}\\src\\Core\\Core.csproj]`,
      `${wt}\\src\\App\\App.csproj : error NU1101: Unable to find package Foo. [${wt}\\ReadingLog.sln]`,
      `${wt}\\src\\Core\\Library.cs(3,1): warning CS8618: 경고는 실패가 아님 [${wt}\\src\\Core\\Core.csproj]`,
      '    오류 1개',
    ].join('\r\n');
    expect(extractFailures(build, wt).failures).toEqual([
      "build: src/App/App.csproj NU1101 Unable to find package Foo.",
      "build: src/Core/Library.cs CS0103 'bookx' 이름이 현재 컨텍스트에 없습니다.",
    ]);
    // 테스트 실패가 아닌 "Failed ..." 줄은 시간 표시가 없으면 잡지 않는다
    expect(extractFailures('  Failed to connect to the test host').parsed).toBe(false);
    // Microsoft.Testing.Platform 실행기: 요약 줄("  failed: 1", "실패: 1")은 잡지 않는다
    const mtpEn = 'failed Fails_on_purpose (13ms)\n  Assert.AreEqual failed.\nTest run summary: Failed!\n  failed: 1\n  succeeded: 1';
    expect(extractFailures(mtpEn).failures).toEqual(['test: Fails_on_purpose']);
    const mtpKo = '실패 Fails_on_purpose (16ms)\n실패 Slow_one (1s 015ms)\n테스트 실행 요약: 실패!\n  실패: 2\n  성공: 1';
    expect(extractFailures(mtpKo).failures).toEqual(['test: Fails_on_purpose', 'test: Slow_one']);
  });

  it('알아볼 수 없는 출력', () => {
    expect(extractFailures('Error: something broke\n    at foo (a.js:1:1)')).toEqual({ failures: [], parsed: false });
  });

  it('정규화: worktree 경로, 위치, 시간', () => {
    expect(normalizeFailure('test: C:\\hq\\wt\\run1\\test\\a.test.js:4:1 실패 (12.5ms)', 'C:\\hq\\wt\\run1')).toBe('test: test/a.test.js 실패');
  });
});

const outcome = (o: Partial<CheckOutcome>): CheckOutcome => ({
  name: 'test',
  command: 'npm test',
  exitCode: 0,
  timedOut: false,
  failures: [],
  parsed: false,
  tail: '',
  durationMs: 1,
  logFile: 'x',
  ...o,
});

describe('기준선 비교', () => {
  it('기준선이 통과면 종료 코드만 본다', () => {
    expect(judgeCheck(outcome({}), outcome({}))).toMatchObject({ passed: true, newFailures: [], baselineFailed: false });
    expect(judgeCheck(outcome({ exitCode: 1, failures: ['test: a'], parsed: true }), outcome({}))).toMatchObject({ passed: false, newFailures: ['test: a'] });
    expect(judgeCheck(outcome({ exitCode: 2 }), undefined)).toMatchObject({ passed: false, newFailures: ['종료 코드 2'] });
  });

  it('기준선이 실패면 새로 생긴 실패만 결함', () => {
    const base = outcome({ exitCode: 1, failures: ['test: known'], parsed: true });
    expect(judgeCheck(outcome({ exitCode: 1, failures: ['test: known'], parsed: true }), base)).toMatchObject({ passed: true, newFailures: [], baselineFailed: true });
    expect(judgeCheck(outcome({ exitCode: 1, failures: ['test: known', 'test: new'], parsed: true }), base)).toMatchObject({ passed: false, newFailures: ['test: new'] });
    expect(judgeCheck(outcome({ exitCode: 0 }), base)).toMatchObject({ passed: true, baselineFailed: true });
  });

  it('기준선이 실패인데 해석할 수 없으면 경고만 한다', () => {
    const r = judgeCheck(outcome({ exitCode: 1 }), outcome({ exitCode: 1 }));
    expect(r.passed).toBe(true);
    expect(r.warning).toContain('해석하지 못해');
  });

  it('설정 해시는 설치 명령과 검사가 같으면 같다', () => {
    const a = checksConfigHash('npm ci', [{ name: 'test', command: 'npm test' }]);
    expect(checksConfigHash('npm ci', [{ name: 'test', command: 'npm test' }])).toBe(a);
    expect(checksConfigHash(null, [{ name: 'test', command: 'npm test' }])).not.toBe(a);
  });
});
