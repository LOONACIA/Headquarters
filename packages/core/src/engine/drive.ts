// 한 의뢰를 사람이 손대야 하는 곳까지 진행한다 (설계 11절의 사용 한도 자동 재개 포함).
// 개발용 CLI(hq run/resume)와 앱 서비스(@hq/service)의 진행기가 이 규칙 하나를 함께 쓴다.
// - advance()가 결재(게이트)에서 멈추면 돌려준다. 결정을 저장한 뒤 다시 부르면 이어 간다.
// - 사용 한도로 멈추면 재개 시각(+여유)까지 기다렸다가 다시 advance()한다.
//   재개 시각을 모르면 기다리지 않고 돌려준다 (사람이 다시 부르면 재개).
// - 중단 신호가 오면 진행 중이든 기다리는 중이든 돌려준다. 상태는 그대로라 다시 부르면 이어 간다.
// - 앞 실행을 기다리면(차례 잇기, 설계 결정 62) 기다리지 않고 돌려준다. 앞 실행이 머지되면 다시 부른다 (앱의 진행기가 함).
// - 끝났거나(완료·실패·취소) 그 밖의 상태로 멈추면 돌려준다.
// 다른 프로세스가 진행 중이면 advance()의 LeaseError를 그대로 던진다.
import type { GateKind } from '../events.js';
import type { Run } from '../store.js';
import type { Engine } from './engine.js';

/** driveRun이 멈춘 이유 */
export type DriveStop =
  /** 사람의 결정을 기다린다. engine.submitDecision() 뒤에 다시 부르면 이어 간다 */
  | { kind: 'gate'; gate: GateKind; run: Run }
  /** 중단 신호로 멈췄다. waiting이면 사용 한도 재개를 기다리던 중이었다 */
  | { kind: 'interrupted'; run: Run; waiting: boolean }
  /** 사용 한도로 멈췄는데 재개 시각을 몰라 자동으로 이어 가지 않는다 */
  | { kind: 'paused'; run: Run }
  /** 앞 실행(after)이 머지되기를 기다린다 (접수 상태 그대로). 앞 실행이 머지되거나 머지되지 않고 끝나면 다시 부른다 */
  | { kind: 'after'; run: Run; after: string }
  /** 끝났거나(완료·실패·취소) 그 밖의 상태로 멈췄다 */
  | { kind: 'ended'; run: Run };

export interface DriveRunOptions {
  /** 중단: 도는 단계도 멈춘다 (다음에 그 단계를 다시 함) */
  signal?: AbortSignal;
  /**
   * 쉬는 틈에 멈추기: 도는 단계는 끝까지 두고 다음 단계를 시작하기 전에, 사용 한도 재개를 기다리는 중이면 바로 멈춘다.
   * interrupted로 돌려준다 (엔진을 다시 켤 때, docs/engine-detach.md 3.8절)
   */
  pause?: AbortSignal;
  /** 사용 한도 재개 시각 뒤에 더 기다리는 시간 (기본은 엔진 값, 테스트용) */
  resumeMarginMs?: number;
  /** 사용 한도로 멈춰 재개 시각까지 기다리기 시작할 때 */
  onWaitResume?: (run: Run, resumeAt: number) => void;
}

export async function driveRun(engine: Engine, runId: string, o: DriveRunOptions = {}): Promise<DriveStop> {
  const signal = o.signal ? { signal: o.signal } : {};
  const current = (): Run => {
    const run = engine.store.getRun(runId);
    if (!run) throw new Error(`실행 ${runId}이(가) 없습니다`);
    return run;
  };
  // 재개 기다리기는 둘 중 하나만 와도 멈춘다
  const stops = [o.signal, o.pause].filter((s): s is AbortSignal => s !== undefined);
  const waitSignal = stops.length ? { signal: stops.length > 1 ? AbortSignal.any(stops) : (stops[0] as AbortSignal) } : {};
  for (;;) {
    const r = await engine.advance(runId, { ...signal, ...(o.pause ? { pause: o.pause } : {}) });
    const run = current();
    if (r.interrupted) return { kind: 'interrupted', run, waiting: false };
    if (r.after) return { kind: 'after', run, after: r.after };
    if (r.gate) return { kind: 'gate', gate: r.gate, run };
    if (run.status !== 'paused_usage_limit') return { kind: 'ended', run };
    if (!run.pausedUntil) return { kind: 'paused', run };
    o.onWaitResume?.(run, run.pausedUntil);
    const w = await engine.waitForResume(runId, { ...waitSignal, ...(o.resumeMarginMs !== undefined ? { marginMs: o.resumeMarginMs } : {}) });
    if (w === 'aborted') return { kind: 'interrupted', run: current(), waiting: true };
    // 기다리는 사이 재개 시각이 지워졌으면 시각을 모르는 멈춤과 같다
    if (w === 'manual') return { kind: 'paused', run: current() };
    // ready(재개 시각이 지남), changed(다른 곳에서 재개·취소함): 다시 advance()가 판단한다
  }
}
