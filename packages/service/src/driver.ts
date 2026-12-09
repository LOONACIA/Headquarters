// 실행 진행기: 화면 앱에서 의뢰 여러 건의 진행 차례를 맡는다.
// 의뢰 하나를 진행하는 규칙은 엔진의 driveRun이다 (개발용 CLI의 hq run/resume과 같음).
// - 게이트에 닿으면 멈추고 화면의 결정을 기다린다 (결정이 오면 다시 ensure).
// - 사용 한도로 멈추면 재개 시각까지 기다렸다가 이어 간다 (시각을 모르면 멈춤).
// - 동시에 진행하는 실행 수는 기본으로 제한이 없고, 설정에서 제한할 수 있다 (에이전트 사용 한도를 아낄 때).
//   제한을 넘는 실행은 순서를 기다린다. 결재를 기다리는 실행은 자리를 차지하지 않는다.
//   같은 거래처의 의뢰도 서로 기다리지 않는다: 각자 시작할 때의 최신 기본 브랜치에서 갈라지고,
//   합칠 때의 충돌은 최종 결재(기본 브랜치 변화 표시)와 머지 단계에서 다룬다.
import { driveRun, LeaseError, NewerSchemaError, type Engine } from '@hq/core';

export type DrivingState = 'running' | 'queued' | null;

export interface DriverOptions {
  /** 동시에 진행하는 실행 수. null이면 제한 없음 */
  concurrency: number | null;
  onChange: (runId: string, state: DrivingState) => void;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  /** 사용 한도 재개 시각 뒤에 더 기다리는 시간 (테스트용) */
  resumeMarginMs?: number;
}

export class Driver {
  readonly #active = new Map<string, AbortController>();
  readonly #queue: string[] = [];
  /** 이번에 열린 동안 한 번이라도 맡은 실행 (밖에서 붙인 의뢰 맡기가 같은 실행을 다시 맡지 않게) */
  readonly #seen = new Set<string>();
  readonly #idle = new Set<() => void>();
  /** 쉬는 틈에 멈추기 (drain): 도는 단계는 끝까지 두고 다음 단계를 시작하지 않는다 */
  readonly #pause = new AbortController();
  /** 쉬는 틈에 멈추며 놓은 실행: 다음 엔진이 이어 가므로 진행 중으로 센다 (hq wait가 '아무도 진행하지 않음'으로 보지 않게) */
  readonly #handedOver = new Set<string>();
  #limit: number;

  constructor(
    private readonly engine: Engine,
    private readonly options: DriverOptions,
  ) {
    this.#limit = options.concurrency ?? Number.POSITIVE_INFINITY;
  }

  /** 동시 진행 제한을 바꾼다. 늘리면 기다리던 실행이 바로 시작하고, 줄여도 진행 중인 실행은 끝까지 간다 */
  setConcurrency(limit: number | null): void {
    this.#limit = limit ?? Number.POSITIVE_INFINITY;
    this.#pump();
  }

  state(runId: string): DrivingState {
    return this.#active.has(runId) ? 'running' : this.#queue.includes(runId) ? 'queued' : null;
  }

  /** 진행 중이거나 차례를 기다리는 실행 (사용 한도 휴식 중은 진행 중에 듦). 쉬는 틈에 멈추는 중이면 다음 엔진에 넘길 실행도 */
  held(): string[] {
    return [...new Set([...this.#active.keys(), ...this.#queue, ...this.#handedOver])];
  }

  /** 이번에 열린 동안 맡은 적이 있는지 */
  seen(runId: string): boolean {
    return this.#seen.has(runId);
  }

  /** 실행을 진행 목록에 넣는다 (이미 있으면 그대로). 쉬는 틈에 멈추는 중이면 넣지 않는다 (다음 엔진이 시작할 때 이어 감) */
  ensure(runId: string): void {
    this.#seen.add(runId);
    if (this.#pause.signal.aborted) {
      if (!this.#active.has(runId)) this.#handedOver.add(runId);
      return;
    }
    if (this.#active.has(runId) || this.#queue.includes(runId)) return;
    this.#queue.push(runId);
    this.options.onChange(runId, 'queued');
    this.#pump();
  }

  /** 차례를 기다리던 실행을 뺀다 (반영할 결정이 없어짐). 진행 중이면 그대로 두고 false */
  dequeue(runId: string): boolean {
    const i = this.#queue.indexOf(runId);
    if (i < 0) return false;
    this.#queue.splice(i, 1);
    this.options.onChange(runId, null);
    this.#notifyIdle();
    return true;
  }

  /** 앱을 끌 때: 진행 중인 실행을 중단한다 (다음에 열면 이어 감) */
  async stopAll(): Promise<void> {
    this.#queue.splice(0);
    for (const ac of this.#active.values()) ac.abort();
    await this.whenIdle();
  }

  /**
   * 쉬는 틈에 멈춘다 (엔진을 다시 켤 때, docs/engine-detach.md 3.8절): 새 단계를 시작하지 않고, 도는 단계는 끝까지 둔다.
   * 차례를 기다리던 실행과 사용 한도 재개를 기다리던 실행은 바로 놓는다. 모두 멈추면 끝난다. 놓은 실행은 다음 엔진이 이어 간다 (resumeUnfinished)
   */
  async drain(): Promise<void> {
    this.#pause.abort();
    for (const runId of this.#queue.splice(0)) {
      this.#handedOver.add(runId);
      this.options.onChange(runId, null);
    }
    this.#notifyIdle();
    await this.whenIdle();
  }

  /** 쉬는 틈에 멈추는 중 */
  get draining(): boolean {
    return this.#pause.signal.aborted;
  }

  /** 진행 중인 실행과 대기열이 모두 빌 때까지 */
  whenIdle(): Promise<void> {
    if (this.#settled()) return Promise.resolve();
    return new Promise((resolve) => this.#idle.add(resolve));
  }

  #settled(): boolean {
    return this.#active.size === 0 && this.#queue.length === 0;
  }

  #pump(): void {
    while (this.#active.size < this.#limit && this.#queue.length > 0) {
      const runId = this.#queue.shift() as string;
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

  /** 결재, 끝, 중단, 재개 시각을 모르는 사용 한도에서 멈춘다. 결재는 결정이 오면 다시 ensure */
  async #loop(runId: string, signal: AbortSignal): Promise<void> {
    try {
      const stop = await driveRun(this.engine, runId, { signal, pause: this.#pause.signal, ...(this.options.resumeMarginMs !== undefined ? { resumeMarginMs: this.options.resumeMarginMs } : {}) });
      // 쉬는 틈에 멈춘 실행은 다음 엔진이 이어 간다 (결재·끝·시각을 모르는 멈춤은 넘기지 않음)
      if (stop.kind === 'interrupted' && this.#pause.signal.aborted && !signal.aborted) this.#handedOver.add(runId);
    } catch (e) {
      if (e instanceof LeaseError) this.options.log('warn', `${runId}: 다른 프로세스가 진행 중이라 이어 가지 않습니다 (${e.message})`);
      // DB가 새 판으로 올라감 (설계 결정 63): 새 단계를 시작하지 않고 놓는다. 새 빌드의 엔진이 이어 간다
      else if (e instanceof NewerSchemaError) this.options.log('warn', `${runId}: 이어 가지 않습니다 — ${e.message}`);
      else this.options.log('error', `${runId}: 진행 중 오류 — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
