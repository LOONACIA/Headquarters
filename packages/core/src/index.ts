export { appDataRoot, appPaths, type AppPaths, type RunPaths } from './paths.js';
export { ATTACHMENT_LIMITS, AttachmentError, attachmentsSection, copyAttachments, listAttachments, planAttachments, removeTree, type AttachmentEntry } from './attachments.js';
export { AsyncQueue } from './async-queue.js';
export {
  appEnv,
  cleanEnv,
  killChildTree,
  killTree,
  spawnLines,
  SCRUBBED_ENV_KEYS,
  SCRUBBED_ENV_PREFIXES,
  type Launch,
  type LineProcess,
  type ProcExit,
  type SpawnLinesOptions,
} from './proc.js';
export * from './agent.js';
export * from './events.js';
export * from './schemas.js';
export * from './git.js';
export * from './branch-name.js';
export { branchProblem, detectUserName, repoBranchPrefixes, uniqueBranch, type BranchProblem, type BranchProblemKind, type DetectedUserName } from './branch-git.js';
export { runShellCommand, shellEnv, type ShellResult } from './shell.js';
export { decodeOutput, legacyDecoder, LineDecoder } from './text.js';
export { riskyFiles } from './risky.js';
export { NewerSchemaError, parseCrew, parseLimitMarks, SCHEMA_VERSION, Store, TransitionConflict, type Attempt, type Decision, type DecisionBy, type EscalationInfo, type ImplementInput, type LimitMark, type PrState, type Project, type Run, type RunCrew, type RunPatch, type Stage, type StageInput, type StageStatus, type StepProgress, type SucceededStage } from './store.js';
export type { ArtifactsReport, ImplementStageOutput, StageOutputs, VerifyReport } from './stage-output.js';
export { assertTransition, canTransition, gateOf, isTerminal, STATUS_LABEL } from './engine/machine.js';
export { countVerdicts, normalizeResults, route, routeChecksFailure, type RouteDecision, type RouteInput } from './engine/route.js';
export * from './engine/prompts.js';
export { ChromeE2e, E2eRunnerError, type E2eCallOptions, type E2eDriver, type RunnerTestResult, type SnapshotOutput } from './e2e/driver.js';
export { DesktopE2eError, UiaE2e, type DesktopE2eApp, type DesktopE2eCallOptions, type DesktopE2eDriver, type DesktopSnapshotOutput } from './e2e/desktop.js';
export { uiaHelper, type UiaHelper } from './e2e/uia-helper.js';
export { jobLauncher, type JobLauncher } from './win-job.js';
export { AppWindowError, captureAppWindow, hiddenOnlyAppCapture, retryOnVisible, windowsAppCapture, type AppWindowDriver, type AppWindowShot, type CaptureAppWindowOptions } from './e2e/window.js';
export { acquireDevServerPort, DevServerError, portInUse, startDevServer, type DevServerHandle, type StartDevServerOptions } from './e2e/devserver.js';
export { DescendantWatch, descendantsOf, killProcesses, listProcesses, type ProcInfo } from './orphans.js';
export { suggestProjectConfig, type ProjectSuggestionResult, type SuggestOptions, type SuggestOutcome } from './project-suggest.js';
export { DETECT_DEV_PORT, detectProjectConfig, type ProjectDetection } from './project-detect.js';
export { GhCli, githubRepoOf, parsePrView, PrError, prBody, prTitle, type PrBodyInput, type PrCallOptions, type PrCreateRequest, type PrDriver, type PrView } from './engine/pr.js';
export { Engine, CANCEL_REASON, LEASE_STALE_MS, LeaseError } from './engine/engine.js';
export { AFTER_BROKEN_TEXT, afterState, type AfterBroken, type AfterState } from './engine/after.js';
export { type PrFollowResult } from './engine/pr-follow.js';
export * from './pr-outcome.js';
export {
  type ApprovedSpec,
  type DesignGateLock,
  type StepGateInfo,
  type CancelResult,
  type ResumeWait,
  type ResumeChoices,
  ESCALATION_ACTIONS,
  type EscalationAction,
  type AdvanceResult,
  type DesignDecision,
  type EngineDeps,
  type EscalationDecision,
  type EscalationGateInfo,
  type FinalDecision,
  type DesignGateBranch,
  type FinalGateInfo,
  type GateDecision,
} from './engine/types.js';
export { approvedSpecOf, MAX_DESIGN_RETURNS, readSpec, splitTrailingJson } from './engine/util.js';
export { baseDrift, PR_REMOTE } from './engine/stage-complete.js';
export { driveRun, type DriveRunOptions, type DriveStop } from './engine/drive.js';
export { DEFAULT_LIMIT_HANDOVER, handoverCandidates, LIMIT_HANDOVER_SETTING_KEY, OWNER_USAGE_CAP, parseLimitHandover, returnRoles, stillLimited, surelyReleased, UNKNOWN_LIMIT_MS, type HandoverRole, type LimitHandoverSettings } from './engine/limit-handover.js';
export { TRY_OUT_MAX_MS, tryOutKind, TryOuts, type TryOutReason, type TryOutsOptions, type TryOutState } from './tryout.js';
export { checksConfigHash, COMMIT_HOOK_CHECK, extractFailures, judgeCheck, normalizeFailure, type CheckOutcome, type CheckVerdict } from './checks.js';
export { runMetrics, type AgentUsageSummary, type CriteriaScore, type RunMetrics } from './metrics.js';
export { PROJECT_ID_PATTERN, projectIdFrom } from './project-id.js';
export { checkProjectConfig, inspectRepo, ProjectInputError, projectIdProblem, registerProject, updateProjectSettings, type ProjectDraft, type ProjectInput } from './project-register.js';
export { localPathMasker, repoPathMasker, type LocalPathMask, type PathMasker } from './redact.js';
export * from './commit-message.js';
export * from './steps.js';
export * from './handoff.js';
export { completionBlockers, type CompletionFacts, delegableActions, type DelegatedCompletion, delegateHandles, type DelegatedInput, delegatedReturnsLeft, isReturnAction, MAX_DELEGATED_RETURNS } from './engine/delegate.js';
export * from './hq-skill.js';
export { planPrune, removeRunWorktree, type PrunePlan, type PruneTarget, type PruneSkip, type PruneRemoval } from './prune.js';
export { projectRemovalBlockers, removeProject, type ProjectRemoval } from './project-remove.js';
