// 에이전트 구독 사용량: 읽어 두고 화면에 알린다. 보여 주기만 하고 진행을 막지는 않는다 (사용자 결정).
// 읽는 때: 화면이 처음 물을 때, 에이전트가 단계를 끝낸 뒤, 5분마다, 에이전트 상태 창의 "다시 확인".
// 토큰은 쓰지 않지만 읽을 때마다 에이전트 CLI를 띄운다 (Claude만 CPU 약 2.5초, 메모리 약 280MB). 그래서 1분마다 읽지 않는다.
import type { AgentAdapter, SubscriptionUsage } from '@hq/core';

export interface UsageTrackerOptions {
  adapters: Readonly<Record<string, AgentAdapter>>;
  onChange: (usage: SubscriptionUsage[]) => void;
  now?: () => number;
  /** 같은 에이전트를 이보다 자주 묻지 않는다 (다시 확인 버튼은 예외) */
  minIntervalMs?: number;
  /** 화면이 물을 때 이보다 오래된 값이면 다시 읽는다 */
  staleMs?: number;
  /** 단계가 끝나고 이만큼 기다렸다가 읽는다 (이어지는 단계들을 한 번으로 묶음) */
  afterStageMs?: number;
  /** 저절로 다시 읽는 간격 (0이면 끔) */
  periodMs?: number;
}

export class UsageTracker {
  readonly #o: Required<Omit<UsageTrackerOptions, 'adapters' | 'onChange'>> & Pick<UsageTrackerOptions, 'adapters' | 'onChange'>;
  readonly #cache = new Map<string, SubscriptionUsage>();
  readonly #attemptedAt = new Map<string, number>();
  readonly #inflight = new Map<string, Promise<void>>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #interval: ReturnType<typeof setInterval> | undefined;

  constructor(o: UsageTrackerOptions) {
    this.#o = { now: Date.now, minIntervalMs: 60_000, staleMs: 10 * 60_000, afterStageMs: 5_000, periodMs: 5 * 60_000, ...o };
  }

  /** 사용량을 읽을 수 있는 에이전트 */
  agents(): string[] {
    return Object.entries(this.#o.adapters)
      .filter(([, a]) => typeof a.readUsage === 'function')
      .map(([id]) => id);
  }

  /** 읽어 둔 값 (에이전트 순서) */
  list(): SubscriptionUsage[] {
    return this.agents().flatMap((id) => this.#cache.get(id) ?? []);
  }

  /** 오래됐거나 없는 값만 다시 읽고 돌려준다 */
  async current(): Promise<SubscriptionUsage[]> {
    const now = this.#o.now();
    const stale = this.agents().filter((id) => {
      const u = this.#cache.get(id);
      return !u || now - (this.#attemptedAt.get(id) ?? 0) >= this.#o.staleMs;
    });
    if (stale.length) await this.refresh({ agents: stale });
    return this.list();
  }

  /** 다시 읽는다. force가 아니면 최근에 물은 에이전트는 건너뛴다 */
  async refresh(o: { agents?: readonly string[]; force?: boolean } = {}): Promise<SubscriptionUsage[]> {
    const targets = (o.agents ?? this.agents()).filter((id) => this.agents().includes(id));
    const before = JSON.stringify(this.list());
    await Promise.all(targets.map((id) => this.#read(id, o.force === true)));
    const after = this.list();
    if (JSON.stringify(after) !== before) this.#o.onChange(after);
    return after;
  }

  /** 에이전트가 단계를 끝냈다: 잠시 뒤 그 에이전트만 다시 읽는다 */
  afterStage(agent: string): void {
    if (!this.agents().includes(agent)) return;
    clearTimeout(this.#timers.get(agent));
    const t = setTimeout(() => {
      this.#timers.delete(agent);
      void this.refresh({ agents: [agent] });
    }, this.#o.afterStageMs);
    t.unref?.();
    this.#timers.set(agent, t);
  }

  start(): void {
    if (this.#interval || this.#o.periodMs <= 0 || !this.agents().length) return;
    this.#interval = setInterval(() => void this.refresh(), this.#o.periodMs);
    this.#interval.unref?.();
  }

  stop(): void {
    clearInterval(this.#interval);
    this.#interval = undefined;
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
  }

  #read(id: string, force: boolean): Promise<void> {
    const running = this.#inflight.get(id);
    if (running) return running;
    const last = this.#attemptedAt.get(id);
    if (!force && last !== undefined && this.#o.now() - last < this.#o.minIntervalMs) return Promise.resolve();
    const adapter = this.#o.adapters[id];
    if (!adapter?.readUsage) return Promise.resolve();
    this.#attemptedAt.set(id, this.#o.now());
    const p = (async () => {
      let u: SubscriptionUsage;
      try {
        u = await adapter.readUsage!();
      } catch (e) {
        u = { agent: id, ok: false, windows: [], checkedAt: this.#o.now(), error: e instanceof Error ? e.message : String(e) };
      }
      const prev = this.#cache.get(id);
      // 읽지 못했으면 앞서 읽은 값은 남기고(언제 읽은 값인지와 함께) 오류만 붙인다
      this.#cache.set(id, !u.ok && prev?.windows.length ? { ...prev, ok: false, ...(u.error ? { error: u.error } : {}) } : u);
    })().finally(() => this.#inflight.delete(id));
    this.#inflight.set(id, p);
    return p;
  }
}
