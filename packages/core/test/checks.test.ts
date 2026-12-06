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

  it('Python unittest: 실패 줄의 테스트 이름으로 비교하고 요약 줄 "FAILED (failures=N)"은 잡지 않는다', () => {
    // Python 3.12에서 받은 출력 (한글 이름)
    const out = [
      'F.',
      '======================================================================',
      'FAIL: test_합계 (tests.test_cart.장바구니Test.test_합계)',
      '----------------------------------------------------------------------',
      'AssertionError: 2 != 3 : 합계가 틀림',
      '======================================================================',
      'ERROR: tests.test_missing (unittest.loader._FailedTest.tests.test_missing)',
      'ERROR: test_old (tests.test_cart.OldStyle)',
      'FAILED (failures=1, errors=2)',
    ].join('\r\n');
    expect(extractFailures(out).failures).toEqual([
      'test: tests.test_cart.OldStyle.test_old',
      'test: tests.test_cart.장바구니Test.test_합계',
      'test: unittest.loader._FailedTest.tests.test_missing',
    ]);
  });

  it('Gradle, Maven Surefire, CTest, Pester', () => {
    const out = [
      'CartTest > adds() FAILED',
      '    org.opentest4j.AssertionFailedError at CartTest.java:12',
      '> Task :test FAILED',
      '[ERROR] com.example.CartTest.total -- Time elapsed: 0.012 s <<< FAILURE!',
      '[ERROR] Tests run: 2, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.05 s <<< FAILURE! -- in com.example.CartTest',
      'rounds(com.example.CartTest)  Time elapsed: 0.01 sec  <<< ERROR!',
      'The following tests FAILED:',
      '\t  2 - cart_tests (Failed)',
      '\t  3 - slow_tests (Timeout)',
      '[-] Cart.합계를 계산한다 12ms (10ms|2ms)',
      '[+] Cart.비었을 때 3ms (2ms|1ms)',
    ].join('\n');
    expect(extractFailures(out).failures).toEqual([
      'test: Cart.합계를 계산한다',
      'test: CartTest > adds()',
      'test: cart_tests',
      'test: com.example.CartTest.total',
      'test: rounds(com.example.CartTest)',
      'test: slow_tests',
    ]);
  });

  it('컴파일·정적 검사 오류: gcc, javac, mypy, Maven, go, rustc, MSVC, ruff (위치는 뺀다)', () => {
    const wt = 'C:/hq/wt';
    const out = [
      'src/cart.c:12:5: error: use of undeclared identifier \'x\'',
      'src/Cart.java:12: error: cannot find symbol',
      'app/cart.py:3: error: Incompatible return value type (got "str", expected "int")  [return-value]',
      `[ERROR] /${wt}/src/main/java/App.java:[12,5] cannot find symbol`,
      './cart.go:12:5: undefined: total',
      '    cart_test.go:20: got 2, want 3',
      'error[E0425]: cannot find value `x` in this scope',
      ' --> src/main.rs:2:5',
      'error: could not compile `cart` (bin "cart") due to 1 previous error',
      'src\\cart.cpp(12): error C2065: \'x\': undeclared identifier',
      'app/cart.py:1:8: F401 [*] `os` imported but unused',
      'src/cart.c:3:1: warning: unused variable',
    ].join('\n');
    expect(extractFailures(out, wt).failures).toEqual([
      'build: ./cart.go undefined: total',
      'build: app/cart.py Incompatible return value type (got "str", expected "int") [return-value]',
      'build: rust[E0425] cannot find value `x` in this scope',
      'build: src/Cart.java cannot find symbol',
      "build: src/cart.c use of undeclared identifier 'x'",
      "build: src/cart.cpp C2065 'x': undeclared identifier",
      'build: src/main/java/App.java cannot find symbol',
      'lint: app/cart.py F401 `os` imported but unused',
    ]);
  });

  it('기준선 비교: unittest에서 원래 실패하던 테스트가 고쳐지고 다른 테스트가 실패하면 새 실패로 본다 (개수가 같아도)', () => {
    const before = 'FAIL: test_a (t.T.test_a)\nFAILED (failures=1)';
    const after = 'FAIL: test_b (t.T.test_b)\nFAILED (failures=1)';
    const mk = (out: string): CheckOutcome => ({ name: 'test', command: 'python -m unittest', exitCode: 1, timedOut: false, ...extractFailures(out), tail: '', durationMs: 1, logFile: '' });
    expect(judgeCheck(mk(after), mk(before))).toMatchObject({ passed: false, newFailures: ['test: t.T.test_b'] });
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
