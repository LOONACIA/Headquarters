// 엔진이 발행하는 화면용 이벤트 (docs/ui-concept.md 8절).
// ②에서는 hq run과 hq log --follow가 출력하고, ③에서는 길드 본부 화면이 그린다.
import type { AgentActivity, AgentRole } from './agent.js';

export const RUN_STATUSES = [
  'queued',
  'designing',
  'awaiting_design_approval',
  'implementing',
  'checking',
  'verifying',
  'awaiting_final_approval',
  'completing',
  'done',
  'paused_usage_limit',
  'escalated',
  'failed',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export type StageKind = 'prepare' | 'design' | 'setup' | 'implement' | 'checks' | 'verify' | 'complete';
export type GateKind = 'design' | 'final' | 'escalation';
export type ArtifactKind = 'spec' | 'build' | 'check_result' | 'e2e_tests' | 'report';

export type HqEvent =
  | { type: 'run.status'; status: RunStatus; from?: RunStatus; reason?: string }
  | { type: 'stage.started'; stage: StageKind; round: number; role?: AgentRole; agent?: string }
  | { type: 'stage.ended'; stage: StageKind; round: number; outcome: string; role?: AgentRole; agent?: string; detail?: string }
  | { type: 'agent.activity'; agent: string; activity: AgentActivity; detail?: string }
  | { type: 'agent.message'; agent: string; text: string }
  | { type: 'artifact.handoff'; from: string; to: string; artifact: ArtifactKind; ref?: string }
  | { type: 'gate.waiting'; gate: GateKind; round: number; reason?: string }
  | { type: 'gate.decided'; gate: GateKind; round: number; action: string }
  | { type: 'check.result'; name: string; passed: boolean; exitCode: number | null; durationMs: number }
  | { type: 'verify.result'; round: number; pass: number; fail: number; blocked: number }
  | { type: 'limit.paused'; agent: string; resetAt?: number }
  | { type: 'limit.resumed'; agent?: string }
  | { type: 'integrity.violation'; kind: string; detail: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string };

export interface StoredEvent {
  id: number;
  runId: string;
  ts: number;
  event: HqEvent;
}

export const TERMINAL_STATUSES: readonly RunStatus[] = ['done', 'failed', 'cancelled'];
