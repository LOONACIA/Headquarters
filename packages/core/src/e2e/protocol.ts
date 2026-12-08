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
  /** 데스크톱 앱의 WPF 창: 숨은 데스크톱에서는 그림이 비어 테스트가 끝난 직후의 UIA 트리 글을 대신 남긴다 */
  uiTree?: string;
}

/** 러너 stdout의 마지막 결과 줄 머리 */
export const RESULT_MARKER = 'HQ_RESULT ';

// ---------- 데스크톱 앱 E2E (uia-runner.ts) ----------

/** 앱이 띄운 앱 하나: 작업 개체(win-job.ts)와 숨은 데스크톱 이름. UIA 도우미가 이것으로 앱 창을 찾는다 */
export interface DesktopAppHandle {
  job: string;
  desktop: string | null;
  /** 작업 개체 도우미(hq-job) 프로세스 번호. 작업 개체가 비면 끝나므로 앱이 창 없이 끝난 것을 바로 안다 */
  launcherPid: number;
}

export type DesktopRunnerInput =
  | { mode: 'snapshot'; helper: string; app: DesktopAppHandle; windowTimeoutMs: number; maxChars: number; shotFile: string }
  | { mode: 'run'; helper: string; app: DesktopAppHandle; windowTimeoutMs: number; shotsDir: string; testTimeoutMs: number; test: { id: string; code: string } };

/** 띄운 앱의 첫 화면: UIA 트리 글과 창 그림 */
export interface DesktopSnapshotOutput {
  title: string;
  width: number;
  height: number;
  /** 실행부터 창(Chromium은 웹 내용까지)이 나타날 때까지 */
  readyMs: number;
  /** 감정사가 선택자를 고르는 UIA 트리 (창마다 요소 종류, "이름", #AutomationId) */
  tree: string;
  truncated: boolean;
  /** 찍은 PNG (못 찍었으면 null) */
  screenshot: string | null;
  /** WPF 창이다: 숨은 데스크톱에서는 내용을 그리지 않아 그림이 비지만 UIA 트리와 조작은 된다 */
  wpf: boolean;
}

/** 데스크톱 러너가 앱 창을 잡지 못했다 (러너 결과의 error 머리). 앱이 창을 띄우지 못한 것이라 테스트 실패와 구별한다 */
export const ATTACH_FAILED = '앱 창을 잡지 못했습니다: ';
