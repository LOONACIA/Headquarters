// preload가 노출한 window.hq를 타입이 있는 호출로 감싼다.
import type { MethodName, Params, Push, Result } from '@hq/service/protocol';

interface HqBridge {
  call(method: string, params: unknown): Promise<unknown>;
  onPush(fn: (p: unknown) => void): () => void;
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  restartBackend(): Promise<void>;
  restartEngineNow(): Promise<void>;
  windowPrefs(): Promise<WindowPrefs>;
  setCloseAction(v: CloseAction): Promise<void>;
}

/** 창을 닫으면 (떼어 돈 엔진일 때, 설계 결정 60): tray는 앱만 끝나고 엔진은 트레이에 남음(기본), quit은 앱과 엔진을 함께 끔 */
export type CloseAction = 'quit' | 'tray';
export interface WindowPrefs {
  closeAction: CloseAction;
  /** 떼어 돈 엔진에 붙었음 (아니면 창을 닫으면 앱의 트레이로 숨고 이 설정은 쓰지 않음) */
  detached: boolean;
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
  windowPrefs: (): Promise<WindowPrefs> => window.hq.windowPrefs(),
  setCloseAction: (v: CloseAction): Promise<void> => window.hq.setCloseAction(v),
};
