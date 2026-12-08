// 단계마다 DB(stages.output_json)에 남기는 출력의 모양. 쓰는 곳(엔진)과 읽는 곳(엔진·서비스·화면)이 이 표 하나를 본다.
// 저장소의 Stage는 kind로 좁히면 output이 이 표의 모양이 된다 (store.ts). 칸을 바꾸면 읽는 곳이 컴파일 오류로 드러난다.
// 예전 판이 남긴 기록에는 나중에 더한 칸이 없을 수 있다. 그런 칸은 선택(?)으로 둔다.
import type { CheckOutcome, CheckVerdict } from './checks.js';
import type { AppWindowReport, CommitHookFailure, E2eReport } from './engine/types.js';
import type { RouteDecision } from './engine/route.js';
import type { DesignOutput, ImplementOutput, Verdict, VerifyResult } from './schemas.js';

/** 감정 보고서: verify 단계의 출력. 앱 데이터에만 둔다 (2026-12-08 전 의뢰는 대상 저장소에 경로를 가린 사본 report-N.json도 커밋함) */
export interface VerifyReport {
  runId: string;
  round: number;
  attempt: number;
  /** 단계로 나눈 의뢰만: 이 감정이 판정한 단계 (회차는 의뢰 전체로 이어 센다) */
  step?: number;
  verdict: Verdict;
  checks: {
    name: string;
    command: string;
    exitCode: number | null;
    newFailures: string[];
    baselineFailed?: boolean;
    /** 작업 전부터 실패하던 항목: 길드장이 무엇을 눈감아 줬는지 볼 수 있게 */
    knownFailures?: string[];
    warning?: string;
  }[];
  results: VerifyResult[];
  e2e?: E2eReport;
  window?: AppWindowReport;
  artifacts?: ArtifactsReport;
  notes: string;
  /** protectedFilesModified: 예전 감정서만, 구현 담당이 저장소의 기록 폴더(.headquarters)를 고쳐 앱이 되돌림 */
  integrity: { verifierModifiedFiles: boolean; protectedFilesModified?: boolean };
  verifier: { agent: string; model: string | null };
  next: RouteDecision['action'];
}

/** 감정서의 artifacts 절: 정해진 검사가 산출물 폴더에 남긴 파일 (경로는 run 폴더 기준) */
export interface ArtifactsReport {
  dir: string;
  images: { file: string; name: string; bytes: number }[];
  moreImages?: number;
  tooLarge?: string[];
  others?: string[];
}

/** 구현 단계의 출력: 구현 담당의 구조화 출력에 앱이 본 것을 더함 */
export type ImplementStageOutput = ImplementOutput & {
  /** protectedFilesModified: 예전 출력만 (저장소의 기록 폴더를 고쳐 되돌림) */
  integrity: { agentCommitted: boolean; protectedFilesModified?: boolean };
  /** 앱이 만든 커밋. 바뀐 파일이 없거나 커밋 훅이 막았으면 null */
  commit: string | null;
  /** 저장소의 커밋 훅이 커밋을 막음 (검사 실패처럼 다룸) */
  hook?: CommitHookFailure;
};

export interface StageOutputs {
  prepare: { worktree: string; base: string };
  design: DesignOutput;
  setup: { command: string; durationMs: number; excludes: string[] };
  /** 같은 base와 검사 설정의 기준선이 이미 있으면 cached */
  baseline: { cached: true } | Omit<CheckOutcome, 'tail'>[];
  implement: ImplementStageOutput;
  /** 실패한 검사가 있어도 출력은 남긴다 (status가 failed) */
  checks: CheckVerdict[];
  verify: VerifyReport;
  /** pr, merged, 기본 브랜치 합치기(synced, sync-conflict) */
  complete: { url: string; branch: string } | { mergeCommit: string; branch: string } | { target: string; behind: number; commits: string[]; conflicts?: string[] };
}
