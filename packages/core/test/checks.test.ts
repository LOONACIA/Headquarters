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
