// 엔진 테스트용 가짜 에이전트. 역할별 응답 함수로 동작을 정한다.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentAdapter, AgentEvent, AgentOutcome, AgentRunHandle, AgentRunRequest, AgentRunResult, SubscriptionUsage, LimitInfo } from '../agent.js';
import { AsyncQueue } from '../async-queue.js';

export interface FakeResponse {
  /** 실행 중에 보낼 이벤트 (started는 sessionId로 자동 발행) */
  events?: AgentEvent[];
  structured?: unknown;
  outcome?: AgentOutcome;
  error?: string;
  limit?: LimitInfo;
  /** 기본: `<agent>-session-<호출 번호>`. resume이면 요청한 ID */
  sessionId?: string;
  model?: string;
  /** worktree를 바꾸는 등 에이전트가 한 일 */
  act?: (req: AgentRunRequest) => void | Promise<void>;
  /** 끝나기 전 대기 (ms) */
  delayMs?: number;
  /** 취소될 때까지 끝나지 않음 */
  hang?: boolean;
}

export type FakeHandler = (req: AgentRunRequest, call: number) => FakeResponse | Promise<FakeResponse>;

export class FakeAdapter implements AgentAdapter {
  readonly displayName: string;
  readonly requests: AgentRunRequest[] = [];
  #handler: FakeHandler;
  #nextPid = 90_000;

  constructor(
    readonly id: string,
    handler: FakeHandler,
  ) {
    this.displayName = `가짜 ${id}`;
    this.#handler = handler;
  }

  /** 다음 호출부터 쓸 응답 함수를 바꾼다 */
  setHandler(handler: FakeHandler): void {
    this.#handler = handler;
  }

  checkReady() {
    return Promise.resolve({ ok: true, version: '0.0.0-fake' });
  }

  /** 구독 사용량 읽기를 흉내 낸다 (정해 두지 않으면 에이전트에게 읽을 방법이 없는 것과 같음) */
  readUsage?: () => Promise<SubscriptionUsage>;

  run(req: AgentRunRequest): AgentRunHandle {
    this.requests.push(req);
    const call = this.requests.length;
    const events = new AsyncQueue<AgentEvent>();
    const t0 = Date.now();
    let cancel: () => void = () => {};
    const cancelled = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    if (req.signal?.aborted) cancel();
    else req.signal?.addEventListener('abort', () => cancel(), { once: true });

    const files = {
      stdout: path.join(req.logDir, `${req.logName ?? this.id}.jsonl`),
      stderr: path.join(req.logDir, `${req.logName ?? this.id}.stderr.log`),
      command: path.join(req.logDir, `${req.logName ?? this.id}.cmd.json`),
    };
    const finish = (outcome: AgentOutcome, r: FakeResponse, sessionId: string | undefined): AgentRunResult => {
      events.close();
      const ok = outcome === 'ok';
      mkdirSync(req.logDir, { recursive: true });
      writeFileSync(files.command, JSON.stringify({ fake: this.id, call, resume: req.resumeSessionId ?? null }));
      return {
        ok,
        outcome,
        ...(sessionId ? { sessionId } : {}),
        ...(ok && r.structured !== undefined ? { structured: r.structured } : {}),
        ...(r.error ? { error: r.error } : outcome === 'cancelled' ? { error: '취소됨' } : {}),
        ...(r.limit ? { limit: r.limit } : {}),
        denials: [],
        warnings: [],
        meta: {
          agent: this.id,
          ...(r.model ? { model: r.model } : { model: `${this.id}-fake-model` }),
          isolation: req.isolation,
          exitCode: ok ? 0 : 1,
          durationMs: Date.now() - t0,
          files,
        },
      };
    };

    const result = (async (): Promise<AgentRunResult> => {
      const r = await this.#handler(req, call);
      const sessionId = req.resumeSessionId ?? r.sessionId ?? `${this.id}-session-${call}`;
      events.push({ type: 'started', sessionId, model: r.model ?? `${this.id}-fake-model` });
      for (const e of r.events ?? []) events.push(e);
      let timer: NodeJS.Timeout | undefined;
      const stop = await Promise.race([
        (async () => {
          if (r.delayMs) await new Promise((res) => setTimeout(res, r.delayMs));
          if (r.hang) await new Promise(() => {});
          return 'done' as const;
        })(),
        cancelled.then(() => 'cancelled' as const),
        // 진짜 어댑터처럼 시간 제한을 넘기면 timeout으로 끝난다
        new Promise<'timeout'>((res) => {
          timer = setTimeout(() => res('timeout'), req.timeoutMs);
          timer.unref();
        }),
      ]).finally(() => clearTimeout(timer));
      if (stop === 'cancelled') return finish('cancelled', r, sessionId);
      if (stop === 'timeout') return finish('timeout', { ...r, error: `시간 초과 (${Math.round(req.timeoutMs / 1000)}초)` }, sessionId);
      await r.act?.(req);
      return finish(r.outcome ?? 'ok', r, sessionId);
    })().catch((e: unknown) => finish('agent_error', { error: e instanceof Error ? e.message : String(e) }, undefined));

    return {
      pid: this.#nextPid++,
      events,
      result,
      cancel: async () => {
        cancel();
        await result;
      },
    };
  }
}
