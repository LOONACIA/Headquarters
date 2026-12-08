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
}

export interface PipeHub {
  /** 인사를 마친 연결 모두에게 */
  broadcast: (m: unknown) => void;
}

export interface PipeHubOptions {
  token: string;
  version: string;
  /** 인사를 마친 연결이 보낸 요청 (인사 줄은 빼고) */
  onMessage: (conn: PipeConn, msg: Record<string, unknown>) => void;
  log: (message: string) => void;
}

const sameToken = (given: unknown, token: string): boolean => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

export function servePipe(server: net.Server, o: PipeHubOptions): PipeHub {
  const greeted = new Set<PipeConn>();
  server.on('connection', (socket) => {
    socket.setEncoding('utf8');
    socket.on('error', () => {}); // 화면이 갑자기 끊김: close에서 치운다
    let state: 'new' | 'greeted' | 'rejected' = 'new';
    const conn: PipeConn = {
      write: (m) => {
        if (!socket.destroyed) socket.write(`${JSON.stringify(m)}\n`);
      },
      detach: () => socket.end(),
    };
    const reject = (why: string) => {
      state = 'rejected';
      o.log(why);
      socket.end();
    };
    createInterface({ input: socket }).on('line', (line) => {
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
        greeted.add(conn);
        if (hello.version !== o.version) o.log(`화면(${String(hello.version)})과 엔진(${o.version})의 판이 다릅니다`);
        conn.write({ ready: true });
        return;
      }
      if ('hello' in m) return;
      o.onMessage(conn, m);
    });
    socket.on('close', () => greeted.delete(conn));
  });
  return {
    broadcast: (m) => {
      for (const c of greeted) c.write(m);
    },
  };
}
