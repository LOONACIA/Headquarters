export { appDataRoot, appPaths, type AppPaths, type RunPaths } from './paths.js';
export { AsyncQueue } from './async-queue.js';
export {
  cleanEnv,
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
export { runShellCommand, type ShellResult } from './shell.js';
export { Store, TransitionConflict, type Attempt, type Decision, type Project, type Run, type RunPatch, type Stage, type StageStatus } from './store.js';
export { assertTransition, canTransition, gateOf, isTerminal, STATUS_LABEL } from './engine/machine.js';
export { countVerdicts, normalizeResults, route, routeChecksFailure, type RouteDecision, type RouteInput } from './engine/route.js';
export * from './engine/prompts.js';
export {
  Engine,
  LEASE_STALE_MS,
  LeaseError,
  type AdvanceResult,
  type DesignDecision,
  type EngineDeps,
  type EscalationDecision,
  type FinalDecision,
  type GateDecision,
} from './engine/engine.js';
