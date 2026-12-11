import os from 'node:os';
import path from 'node:path';

/**
 * 앱 데이터 루트.
 * `HQ_HOME` 환경 변수가 있으면 그 값(테스트·실험용), 없으면 `%APPDATA%\Headquarters`.
 */
export function appDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HQ_HOME) return path.resolve(env.HQ_HOME);
  const appData = env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Headquarters');
}

/** 실행 1건의 앱 데이터 폴더 구성 (설계 5.2절). */
export interface RunPaths {
  root: string;
  /** 렌더링한 프롬프트 사본 */
  prompts: string;
  /** 에이전트 원본 로그(JSONL), stderr, 스키마, Codex `-o` 파일 */
  agents: string;
  /** 게이트 파일 (편집기로 답변을 받을 때) */
  gate: string;
  /** 정해진 검사 출력 */
  checks: string;
  /** E2E 회차별 DOM 스냅샷, 테스트 코드, 스크린샷 */
  e2e: (round: number) => string;
  /** 검증자가 worktree에 남긴 추적되지 않는 파일을 옮겨 두는 곳 */
  evidence: (round: number) => string;
  /** 정해진 검사(단계 하나)가 남긴 산출물 (설계 7.3절) */
  artifacts: (stageId: number) => string;
  /** 붙일 때 복사해 둔 참고 자료 (결정 65). 모든 담당이 읽기만 한다 */
  attachments: string;
}

export interface AppPaths {
  root: string;
  db: string;
  /** 에이전트 전용 홈 폴더 (설계 4.4절, 예: agy) */
  agentHome: (agent: string) => string;
  baselines: string;
  worktrees: string;
  worktree: (projectKey: string, runId: string) => string;
  run: (runId: string) => RunPaths;
}

/**
 * 앱 데이터 경로 모음.
 * worktree 경로는 Windows 긴 경로 문제를 줄이려고 짧은 프로젝트 키와 run ID만 쓴다.
 */
export function appPaths(root: string = appDataRoot(), options: { worktreeRoot?: string } = {}): AppPaths {
  const worktrees = options.worktreeRoot ? path.resolve(options.worktreeRoot) : path.join(root, 'worktrees');
  return {
    root,
    db: path.join(root, 'hq.db'),
    agentHome: (agent) => path.join(root, 'agent-home', agent),
    baselines: path.join(root, 'baselines'),
    worktrees,
    worktree: (projectKey, runId) => path.join(worktrees, projectKey, runId),
    run: (runId) => {
      const r = path.join(root, 'runs', runId);
      return {
        root: r,
        prompts: path.join(r, 'prompts'),
        agents: path.join(r, 'agents'),
        gate: path.join(r, 'gate'),
        checks: path.join(r, 'checks'),
        e2e: (round) => path.join(r, 'e2e', `round-${round}`),
        evidence: (round) => path.join(r, 'evidence', `round-${round}`),
        artifacts: (stageId) => path.join(r, 'artifacts', `checks-s${stageId}`),
        attachments: path.join(r, 'attachments'),
      };
    },
  };
}
