// 앱과 E2E 러너 자식 프로세스 사이의 약속 (runner.ts는 실행 전용이라 타입과 상수는 여기에 둔다)

export type RunnerInput =
  | { mode: 'snapshot'; url: string; maxChars: number }
  | { mode: 'run'; url: string; shotsDir: string; testTimeoutMs: number; tests: { id: string; code: string }[] };

export interface SnapshotOutput {
  title: string;
  html: string;
  truncated: boolean;
  consoleErrors: string[];
}

export interface RunnerTestResult {
  id: string;
  pass: boolean;
  error: string | null;
  durationMs: number;
  /** 앱 데이터 폴더의 절대 경로 */
  screenshot: string | null;
  consoleErrors: string[];
  /** 테스트 안의 console.log */
  logs: string[];
}

/** 러너 stdout의 마지막 결과 줄 머리 */
export const RESULT_MARKER = 'HQ_RESULT ';
