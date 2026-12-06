// 정해진 검사 결과 해석 (설계 7.1절). 순수 함수만 둔다.
// - 기준선이 통과면 종료 코드만 본다.
// - 기준선이 실패면 실패 항목을 정규화해서 새로 생긴 것만 결함으로 본다. 해석하지 못하면 경고만 한다.
import { createHash } from 'node:crypto';
import type { CheckConfig } from './schemas.js';

export interface CheckOutcome {
  name: string;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  /** 출력에서 뽑은 실패 항목 (정규화) */
  failures: string[];
  /** 실패 항목을 하나라도 알아봤는가 */
  parsed: boolean;
  tail: string;
  durationMs: number;
  logFile: string;
}

export interface CheckVerdict extends CheckOutcome {
  /** 새 실패가 없으면 true */
  passed: boolean;
  /** 기준선에 없던 실패 (기준선이 통과였으면 실패 항목 전부, 못 알아보면 종료 코드 설명) */
  newFailures: string[];
  baselineFailed: boolean;
  warning?: string;
}

/** 기준선 캐시 키에 쓰는 검사 설정 해시 */
export function checksConfigHash(setupCommand: string | null, checks: readonly CheckConfig[]): string {
  return createHash('sha256')
    .update(JSON.stringify({ setupCommand, checks: checks.map((c) => [c.name, c.command]) }))
    .digest('hex')
    .slice(0, 16);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

interface Rule {
  re: RegExp;
  sig: (m: RegExpExecArray) => string;
}

/** 프레임워크별 실패 줄. 이름에서 시간과 위치는 normalize에서 지운다 */
const RULES: Rule[] = [
  // node --test (TAP): "not ok 3 - 이름", 하위 테스트는 들여쓰기
  { re: /^\s*not ok \d+ - (.+?)(?:\s+#.*)?$/, sig: (m) => `test: ${m[1]}` },
  // node --test (spec), jest, vitest: "✖ 이름 (1.2ms)", "✕ 이름", "× 이름"
  { re: /^\s*[✖✕×✗] (?!.*:\s*$)(.+)$/, sig: (m) => `test: ${m[1]}` },
  // jest, vitest 파일 단위
  { re: /^\s*FAIL\s+(\S.*)$/, sig: (m) => `file: ${m[1]}` },
  // pytest
  { re: /^(?:FAILED|ERROR) (\S+)/, sig: (m) => `test: ${m[1]}` },
  // go test
  { re: /^\s*--- FAIL: (\S+)/, sig: (m) => `test: ${m[1]}` },
  // cargo test
  { re: /^test (\S+) \.\.\. FAILED$/, sig: (m) => `test: ${m[1]}` },
  // tsc: "src/a.ts(3,5): error TS2322: 메시지" 또는 "src/a.ts:3:5 - error TS2322: 메시지"
  { re: /^(.+?)(?:\(\d+,\d+\)|:\d+:\d+)\s*[:-]\s*error (TS\d+): (.*)$/, sig: (m) => `tsc: ${m[1]} ${m[2]} ${m[3]}` },
  // dotnet test (VSTest: xUnit, NUnit, MSTest): "  Failed 이름 [12 ms]", 한국어 SDK는 "  실패 이름 [12 ms]"
  { re: /^\s+(?:Failed|실패) (\S.*?) \[[^\]]*\]\s*$/, sig: (m) => `test: ${m[1]}` },
  // dotnet test (Microsoft.Testing.Platform: MSTest·xUnit v3 등의 새 실행기): "failed 이름 (13ms)", 한국어 SDK는 "실패 이름 (16ms)"
  { re: /^\s*(?:failed|실패) (\S.*?) \((?:\d+(?:\.\d+)?\s*(?:h|m|s|ms)\s*)+\)\s*$/, sig: (m) => `test: ${m[1]}` },
  // MSBuild (C# 컴파일러, NuGet 등): "src/A.cs(25,20): error CS0103: 메시지 [C:\...\A.csproj]", "A.csproj : error NU1101: 메시지"
  // 메시지는 SDK 언어로 나온다. 끝의 [프로젝트 경로]는 같은 오류를 프로젝트마다 다시 적는 표시라 뺀다
  { re: /^(.+?)(?:\(\d+,\d+(?:,\d+,\d+)?\))?\s*:\s*(?:fatal )?error ([A-Z]{2,}\d{3,})\s*:\s*(.*?)(?:\s+\[[^\]]+\])?\s*$/, sig: (m) => `build: ${(m[1] ?? '').trim()} ${m[2]} ${m[3]}` },
];

/** eslint stylish 형식: 파일 줄 다음에 "  12:5  error  메시지  규칙" */
const ESLINT_FILE = /^(?:[A-Za-z]:)?[\\/]?[^\s:]+\.[A-Za-z0-9]+$/;
const ESLINT_ERROR = /^\s+\d+:\d+\s+error\s+(.+?)\s{2,}(\S+)\s*$/;

/** 비교용 정규화: 경로 앞부분, 위치, 시간, 공백 */
export function normalizeFailure(line: string, cwd?: string): string {
  let s = line.replace(ANSI, '').replace(/\\/g, '/');
  if (cwd) {
    const prefix = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    s = s.split(prefix + '/').join('').split(prefix).join('');
    s = s.replace(new RegExp(prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
  }
  return s
    .replace(/\s*\(\d+(?:\.\d+)?\s*m?s\)\s*$/, '') // (12ms)
    .replace(/\s+\d+(?:\.\d+)?\s*m?s\s*$/, '') // 12ms
    .replace(/:\d+:\d+\b/g, '') // :3:5
    .replace(/\(\d+,\d+\)/g, '') // (3,5)
    .replace(/\s+/g, ' ')
    .trim();
}

/** 출력에서 실패 항목을 뽑는다. 하나도 못 알아보면 parsed=false */
export function extractFailures(output: string, cwd?: string): { failures: string[]; parsed: boolean } {
  const found = new Set<string>();
  let eslintFile: string | undefined;
  for (const raw of output.replace(ANSI, '').split(/\r?\n/)) {
    if (ESLINT_FILE.test(raw.trim()) && !/^\s/.test(raw)) {
      eslintFile = raw.trim();
      continue;
    }
    const es = eslintFile ? ESLINT_ERROR.exec(raw) : null;
    if (es) {
      found.add(normalizeFailure(`eslint: ${eslintFile} ${es[2]} ${es[1]}`, cwd));
      continue;
    }
    for (const rule of RULES) {
      const m = rule.re.exec(raw);
      if (m) {
        found.add(normalizeFailure(rule.sig(m), cwd));
        break;
      }
    }
  }
  // TAP의 상위 테스트(파일)는 하위 실패와 같이 나오므로 그대로 두고, 빈 이름은 버린다
  const failures = [...found].filter((f) => !/^(test|file|tsc): ?$/.test(f)).sort();
  return { failures, parsed: failures.length > 0 };
}

/** 현재 결과를 기준선과 비교한다. 기준선이 없으면 통과였던 것으로 본다 */
export function judgeCheck(current: CheckOutcome, baseline: CheckOutcome | undefined): CheckVerdict {
  const ok = current.exitCode === 0 && !current.timedOut;
  const baselineFailed = baseline !== undefined && (baseline.exitCode !== 0 || baseline.timedOut);
  if (ok) return { ...current, passed: true, newFailures: [], baselineFailed };
  const exitText = current.timedOut ? '시간 초과' : `종료 코드 ${current.exitCode}`;
  if (!baselineFailed) {
    return { ...current, passed: false, newFailures: current.failures.length ? current.failures : [exitText], baselineFailed };
  }
  if (current.timedOut && !baseline.timedOut) {
    return { ...current, passed: false, newFailures: ['시간 초과 (기준선은 끝났음)'], baselineFailed };
  }
  if (!current.parsed || !baseline.parsed) {
    return {
      ...current,
      passed: true,
      newFailures: [],
      baselineFailed,
      warning: `기준선에서도 실패한 검사인데 출력을 해석하지 못해 새 실패인지 알 수 없습니다 (${exitText})`,
    };
  }
  const known = new Set(baseline.failures);
  const fresh = current.failures.filter((f) => !known.has(f));
  return { ...current, passed: fresh.length === 0, newFailures: fresh, baselineFailed };
}
