// 세 어댑터가 공유하는 실행 골격: 자식 프로세스 실행 → 줄마다 정규화 → 결과 판정.
// 성공 여부는 종료 코드가 아니라 결과 이벤트로 판정한다 (설계 4.3절).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  AsyncQueue,
  cleanEnv,
  GUILD_AGENT_ENV,
  spawnLines,
  type AgentEvent,
  type AgentOutcome,
  type AgentRunFiles,
  type AgentRunHandle,
  type AgentRunRequest,
  type AgentRunResult,
  type AgentUsage,
  type Launch,
  type LimitInfo,
  type PermissionDenial,
  type ProcExit,
} from '@hq/core';

/** 정규화하면서 모으는 상태. 어댑터마다 필드를 더한다. */
export interface BaseState {
  sessionId?: string;
  model?: string;
  usage?: AgentUsage;
  denials: PermissionDenial[];
  limit?: LimitInfo;
  /** 마지막 응답 텍스트 */
  text?: string;
  warnings: string[];
}

export function baseState(): BaseState {
  return { denials: [], warnings: [] };
}

/** 어댑터별 판정 결과 */
export interface Verdict {
  outcome: AgentOutcome;
  structured?: unknown;
  error?: string;
  model?: string;
  sandbox?: string;
  cliVersion?: string;
}

export interface ProcessRunSpec<S extends BaseState> {
  agent: string;
  req: AgentRunRequest;
  launch: Launch;
  args: readonly string[];
  /** cleanEnv() 위에 덮어쓸 환경 변수 */
  envOverrides?: Record<string, string>;
  /** 테스트용. 기본은 process.env */
  baseEnv?: NodeJS.ProcessEnv;
  stdin: string;
  files: AgentRunFiles;
  state: S;
  /** stdout JSON 한 줄을 정규화 이벤트로 바꾸고 상태를 갱신한다 */
  parse: (obj: unknown, state: S) => AgentEvent[];
  /** 취소·시간 초과·실행 실패·한도가 아닐 때 성공 여부를 정한다 */
  decide: (state: S, exit: ProcExit) => Promise<Verdict> | Verdict;
}

export function runFiles(req: AgentRunRequest, agent: string, extra: { last?: string } = {}): AgentRunFiles {
  const base = path.join(req.logDir, req.logName ?? agent);
  return {
    stdout: `${base}.jsonl`,
    stderr: `${base}.stderr.log`,
    command: `${base}.cmd.json`,
    ...(req.outputSchema ? { schema: `${base}.schema.json` } : {}),
    ...(extra.last ? { last: `${base}${extra.last}` } : {}),
  };
}

export function runProcess<S extends BaseState>(spec: ProcessRunSpec<S>): AgentRunHandle {
  const { req, files, state } = spec;
  const args = [...spec.launch.args, ...spec.args];
  mkdirSync(req.logDir, { recursive: true });
  writeFileSync(
    files.command,
    JSON.stringify(
      { command: spec.launch.command, args, cwd: req.cwd, envOverrides: spec.envOverrides ?? {}, role: req.role, access: req.access, isolation: req.isolation },
      null,
      2,
    ),
  );

  const queue = new AsyncQueue<AgentEvent>();
  const proc = spawnLines({
    command: spec.launch.command,
    args,
    cwd: req.cwd,
    // 에이전트 표시: 에이전트가 hq submit으로 의뢰를 또 붙이지 않게 (hq가 거절한다)
    env: cleanEnv(spec.baseEnv ?? process.env, { [GUILD_AGENT_ENV]: req.role, ...spec.envOverrides }),
    stdin: spec.stdin,
    stdoutFile: files.stdout,
    stderrFile: files.stderr,
    timeoutMs: req.timeoutMs,
    ...(req.signal ? { signal: req.signal } : {}),
    // Codex의 명령 실행기 등 에이전트가 남긴 프로세스가 worktree를 붙잡지 않게 (M7)
    reapOrphans: true,
    onLine: (line) => {
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        state.warnings.push(`JSON이 아닌 출력: ${line.slice(0, 200)}`);
        return;
      }
      for (const ev of spec.parse(obj, state)) queue.push(ev);
    },
  });

  const result = proc.exit
    .then(async (exit): Promise<AgentRunResult> => {
      let v: Verdict;
      if (exit.cancelled) v = { outcome: 'cancelled', error: '취소됨' };
      else if (exit.timedOut) v = { outcome: 'timeout', error: `시간 제한(${Math.round(req.timeoutMs / 1000)}초) 초과` };
      else if (exit.spawnError) v = { outcome: 'spawn_error', error: exit.spawnError };
      else if (state.limit) v = { outcome: 'limit', error: state.limit.detail };
      else {
        try {
          v = await spec.decide(state, exit);
        } catch (e) {
          v = { outcome: 'agent_error', error: `결과 처리 오류: ${e instanceof Error ? e.message : String(e)}` };
        }
      }
      return {
        ok: v.outcome === 'ok',
        outcome: v.outcome,
        sessionId: state.sessionId,
        structured: v.structured,
        text: state.text,
        usage: state.usage,
        denials: state.denials,
        limit: state.limit,
        error: v.error,
        warnings: [...state.warnings, ...exit.warnings],
        meta: {
          agent: spec.agent,
          model: v.model ?? state.model,
          sandbox: v.sandbox,
          cliVersion: v.cliVersion,
          isolation: req.isolation,
          exitCode: exit.code,
          durationMs: exit.durationMs,
          files,
        },
      };
    })
    .finally(() => queue.close());

  return {
    pid: proc.pid,
    events: queue,
    result,
    cancel: async () => {
      await proc.cancel();
    },
  };
}

/** 오류로 끝났을 때 사람이 읽을 설명: 에이전트 메시지 → stderr 끝부분 → 종료 코드 */
export function describeFailure(message: string | undefined, exit: ProcExit): string {
  if (message) return message;
  const tail = exit.stderrTail.trim().split('\n').slice(-5).join('\n');
  return tail ? `종료 코드 ${exit.code}: ${tail}` : `결과 이벤트 없이 종료 (종료 코드 ${exit.code})`;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
