// preload가 노출한 window.hq를 타입이 있는 호출로 감싼다.
import type { MethodName, Params, Push, Result } from '@hq/service/protocol';

interface HqBridge {
  call(method: string, params: unknown): Promise<unknown>;
  onPush(fn: (p: unknown) => void): () => void;
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  restartBackend(): Promise<void>;
  restartEngineNow(): Promise<void>;
}

declare global {
  interface Window {
    hq: HqBridge;
  }
}

export const api = {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
    return window.hq.call(method, params) as Promise<Result<M>>;
  },
  onPush(fn: (p: Push) => void): () => void {
    return window.hq.onPush((p) => fn(p as Push));
  },
  pickFolder: (): Promise<string | null> => window.hq.pickFolder(),
  openExternal: (url: string): Promise<void> => window.hq.openExternal(url),
  restartBackend: (): Promise<void> => window.hq.restartBackend(),
  /** 떼어 돈 엔진을 쉬는 틈을 기다리지 않고 지금 바꾼다 (도는 단계는 중단되고 새 엔진이 다시 함) */
  restartEngineNow: (): Promise<void> => window.hq.restartEngineNow(),
};
