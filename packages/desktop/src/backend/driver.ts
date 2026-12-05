// 실행 진행기: 개발용 CLI의 drive와 같은 규칙으로 실행을 게이트, 종료, 중단까지 진행한다.
// - 게이트에 닿으면 멈추고 화면의 결정을 기다린다 (결정이 오면 다시 ensure).
// - 사용 한도로 멈추면 재개 시각까지 기다렸다가 이어 간다 (시각을 모르면 멈춤).
// - 동시에 진행하는 실행 수를 제한한다 (에이전트 사용 한도를 함께 쓰므로). 나머지는 순서를 기다린다.
// - 같은 프로젝트에서 앞 실행이 끝나지 않았으면 아직 시작하지 않은 실행은 기다린다 (waiting).
//   앞 실행이 머지되기 전에 시작하면 같은 base에서 갈라져, 두 변경이 함께 검사되지 않은 채 머지되기 때문이다.
import { LeaseError, type Engine, type Store } from '@hq/core';

export type DrivingState = 'running' | 'queued' | 'waiting' | null;

export interface DriverOptions {
  concurrency: number;
  /** waitingFor: 기다리는 앞 실행 (state가 waiting일 때) */
  onChange: (runId: string, state: DrivingState, waitingFor?: string) => void;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  /** 사용 한도 재개 시각 뒤에 더 기다리는 시간 (테스트용) */
  resumeMarginMs?: number;
}

export class Driver {
  readonly #active = new Map<string, AbortController>();
  readonly #queue: string[] = [];
  /** 대기열에 있지만 같은 프로젝트의 앞 실행을 기다리는 실행 → 앞 실행 ID */
  readonly #waiting = new Map<string, string>();
  readonly #idle = new Set<() => void>();

  constructor(
    private readonly engine: Engine,
    private readonly store: Store,
    private readonly options: DriverOptions,
  ) {}

  state(runId: string): DrivingState {
    return this.#active.has(runId) ? 'running' : this.#waiting.has(runId) ? 'waiting' : this.#queue.includes(runId) ? 'queued' : null;
  }

  /** 기다리는 앞 실행 */
  waitingFor(runId: string): string | undefined {
    return this.#waiting.get(runId);
  }

  /** 다른 실행이 끝났을 때 (결재에서 철회한 경우처럼 진행기 밖에서 끝난 것 포함): 기다리던 실행을 다시 살핀다 */
  kick(): void {
    if (this.#queue.length > 0) this.#pump();
  }

  /** 실행을 진행 목록에 넣는다 (이미 있으면 그대로) */
  ensure(runId: string): void {
    if (this.#active.has(runId) || this.#queue.includes(runId)) return;
    this.#queue.push(runId);
    this.options.onChange(runId, 'queued');
    this.#pump();
  }

  /** 앱을 끌 때: 진행 중인 실행을 중단한다 (다음에 열면 이어 감) */
  async stopAll(): Promise<void> {
    this.#queue.splice(0);
    this.#waiting.clear();
    for (const ac of this.#active.values()) ac.abort();
    await this.whenIdle();
  }

  /** 더 진행할 것이 없을 때까지: 진행 중인 실행이 없고, 대기열에는 앞 실행을 기다리는 것만 남음 */
  whenIdle(): Promise<void> {
    if (this.#settled()) return Promise.resolve();
    return new Promise((resolve) => this.#idle.add(resolve));
  }

  #settled(): boolean {
    return this.#active.size === 0 && this.#queue.every((id) => this.#waiting.has(id));
  }

  /** 아직 시작하지 않은 실행이면, 같은 프로젝트에서 먼저 올라와 끝나지 않은 실행 */
  #blocker(runId: string): string | undefined {
    const run = this.store.getRun(runId);
    if (!run || run.status !== 'queued' || run.kind !== 'pipeline') return undefined;
    return this.store.earlierUnfinishedRun(runId)?.id;
  }

  #pump(): void {
    for (let i = 0; i < this.#queue.length; ) {
      const runId = this.#queue[i] as string;
      const blocker = this.#blocker(runId);
      if (blocker) {
        if (this.#waiting.get(runId) !== blocker) {
          this.#waiting.set(runId, blocker);
          this.options.onChange(runId, 'waiting', blocker);
        }
        i++;
        continue;
      }
      if (this.#waiting.delete(runId)) this.options.onChange(runId, 'queued');
      if (this.#active.size >= this.options.concurrency) {
        i++;
        continue;
      }
      this.#queue.splice(i, 1);
      const ac = new AbortController();
      this.#active.set(runId, ac);
      this.options.onChange(runId, 'running');
      void this.#loop(runId, ac.signal).finally(() => {
        this.#active.delete(runId);
        this.options.onChange(runId, null);
        this.#pump();
        this.#notifyIdle();
      });
    }
    this.#notifyIdle();
  }

  #notifyIdle(): void {
    if (!this.#settled()) return;
    for (const r of this.#idle) r();
    this.#idle.clear();
  }

  async #loop(runId: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      let r;
      try {
        r = await this.engine.advance(runId, { signal });
      } catch (e) {
        if (e instanceof LeaseError) this.options.log('warn', `${runId}: 다른 프로세스가 진행 중이라 이어 가지 않습니다 (${e.message})`);
        else this.options.log('error', `${runId}: 진행 중 오류 — ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      if (r.interrupted || r.gate) return;
      const run = this.store.getRun(runId);
      if (run?.status !== 'paused_usage_limit' || !run.pausedUntil) return;
      const w = await this.engine.waitForResume(runId, { signal, ...(this.options.resumeMarginMs !== undefined ? { marginMs: this.options.resumeMarginMs } : {}) });
      if (w === 'aborted' || w === 'manual') return;
    }
  }
}
