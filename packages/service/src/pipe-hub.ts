// 엔진 파이프(docs/engine-detach.md 3.1절)의 연결들. 파이프는 Everyone이 읽을 수 있어서 이것이 보안 경계다:
// 첫 줄이 engine.json의 토큰 인사가 아니면 끊고, 인사를 마친 연결만 요청을 보내고 알림을 받는다.
// 엔진(@hq/core) 없이 테스트할 수 있게 서버(server.ts)와 나눴다.
import { timingSafeEqual } from 'node:crypto';
import type net from 'node:net';
import { createInterface } from 'node:readline';

/** 인사를 마친 연결 하나 */
export interface PipeConn {
  write: (m: unknown) => void;
  /** 이 연결만 끊는다 */
  detach: () => void;
  /** 화면(Electron 주 프로세스)이면 인사에서 준 그 pid. 화면이 아닌 연결(점검 스크립트 등)은 null */
  screen: number | null;
  /** 엔진의 트레이 도우미면 인사에서 준 그 pid (설계 결정 60). 화면으로 세지 않는다. screen을 함께 주면 화면으로 본다 */
  tray: number | null;
}

export interface PipeHub {
  /** 인사를 마친 연결 모두에게 */
  broadcast: (m: unknown) => void;
  /** 붙은 화면의 pid (engine-detach.md 3.6절: 살아 있다는 표시의 ui, 스스로 끝나기·알림은 화면이 없을 때) */
  screens: () => number[];
  /** 붙은 트레이 도우미의 pid (설계 결정 60: 트레이가 있는 엔진은 끄기를 누를 때까지 산다) */
  trays: () => number[];
  /**
   * 엔진이 끝나기 전에: 연결을 모두 닫고 닫힐 때까지 (늦어도 timeoutMs). 파이프 쓰기는 비동기라 바로 process.exit하면
   * 막 보낸 알림(다시 켜는 중, 끄라는 요청)이 화면에 닿지 않는다
   */
  close: (timeoutMs: number) => Promise<void>;
}

export interface PipeHubOptions {
  token: string;
  version: string;
  /** 인사를 마친 연결이 보낸 요청 (인사 줄은 빼고) */
  onMessage: (conn: PipeConn, msg: Record<string, unknown>) => void;
  /** 화면이 붙거나 떨어짐 */
  onScreens?: (screens: number[]) => void;
  log: (message: string) => void;
}

const sameToken = (given: unknown, token: string): boolean => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** 인사의 screen·tray: 양의 정수 pid만 (아니면 화면도 트레이도 아닌 연결) */
const screenPid = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null);

export function servePipe(server: net.Server, o: PipeHubOptions): PipeHub {
  const greeted = new Set<PipeConn>();
  const sockets = new Set<net.Socket>();
  const screens = () => [...greeted].flatMap((c) => (c.screen === null ? [] : [c.screen]));
  const trays = () => [...greeted].flatMap((c) => (c.tray === null ? [] : [c.tray]));
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.on('error', () => {}); // 화면이 갑자기 끊김: close에서 치운다
    let state: 'new' | 'greeted' | 'rejected' = 'new';
    const conn: PipeConn = {
      // 닫는 중(end 뒤, 엔진이 끝나는 중이거나 화면을 뗌)인 연결에는 쓰지 않는다: 쓰면 오류가 나 엔진이 죽는다
      write: (m) => {
        if (socket.writable) socket.write(`${JSON.stringify(m)}\n`);
      },
      detach: () => socket.end(),
      screen: null,
      tray: null,
    };
    const reject = (why: string) => {
      state = 'rejected';
      o.log(why);
      socket.end();
    };
    const rl = createInterface({ input: socket });
    // readline은 소켓 오류를 자기 오류로 다시 낸다: 받는 쪽이 없으면 엔진이 죽는다 (소켓의 오류는 close에서 치움)
    rl.on('error', () => {});
    rl.on('line', (line) => {
      if (state === 'rejected' || !line.trim()) return;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        msg = undefined;
      }
      if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
        if (state === 'new') reject(`인사가 아닌 첫 줄이라 끊었습니다: ${line.slice(0, 200)}`);
        else o.log(`잘못된 요청: ${line.slice(0, 200)}`);
        return;
      }
      const m = msg as Record<string, unknown>;
      if (state === 'new') {
        const hello = typeof m.hello === 'object' && m.hello !== null ? (m.hello as Record<string, unknown>) : null;
        if (!hello || !sameToken(hello.token, o.token)) {
          reject('토큰이 맞지 않는 연결을 끊었습니다');
          return;
        }
        state = 'greeted';
        conn.screen = screenPid(hello.screen);
        conn.tray = conn.screen === null ? screenPid(hello.tray) : null;
        greeted.add(conn);
        if (hello.version !== o.version) o.log(`화면(${String(hello.version)})과 엔진(${o.version})의 판이 다릅니다`);
        conn.write({ ready: true });
        if (conn.screen !== null) o.onScreens?.(screens());
        return;
      }
      if ('hello' in m) return;
      o.onMessage(conn, m);
    });
    socket.on('close', () => {
      sockets.delete(socket);
      if (greeted.delete(conn) && conn.screen !== null) o.onScreens?.(screens());
    });
  });
  return {
    broadcast: (m) => {
      for (const c of greeted) c.write(m);
    },
    screens,
    trays,
    close: async (timeoutMs) => {
      const closed = [...sockets].map((s) => new Promise<void>((r) => (s.destroyed ? r() : (s.once('close', () => r()), s.end()))));
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(closed), new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)))]);
      clearTimeout(timer);
    },
  };
}
