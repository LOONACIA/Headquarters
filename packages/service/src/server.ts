#!/usr/bin/env node
// 서비스 서버: 시스템 Node에서 돌며 stdin/stdout JSON 줄로 화면 쪽(데스크톱 주 프로세스 등)과 주고받는다.
// 표준 출력은 프로토콜 전용이다. 다른 출력(console.log 등)은 표준 오류로 보낸다.
// HQ_ENGINE_LISTEN=1이면(시제품, docs/engine-detach.md) stdio 대신 앱 데이터 폴더마다 하나인 named pipe로 듣고, 화면이 떨어져도 계속 돈다.
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { CODEX_SANDBOX_SETTING_KEY, codexSandboxSelector, createAdapters } from '@hq/adapters';
import { appPaths, hiddenOnlyAppCapture, Store } from '@hq/core';
import type { MethodName, WireIn, WireOut } from './protocol/rpc.js';
import { clearEngineInfo, type EngineHello, type EngineInfo, enginePipeName, writeEngineInfo } from './engine-pipe.js';
import { createFakeAgents } from './fake-agents.js';
import { HqService } from './service.js';

const toErr = (...a: unknown[]) => process.stderr.write(`${a.map(String).join(' ')}\n`);
console.log = toErr;
console.info = toErr;
console.warn = toErr;

// 앱 버전은 띄운 쪽이 알려 준다 (없으면 이 패키지 버전)
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const version = process.env.HQ_APP_VERSION || pkg.version;

const paths = appPaths();
const listen = process.env.HQ_ENGINE_LISTEN === '1';

/** 붙은 화면 하나. stdio면 띄운 쪽 하나뿐이고, 파이프면 인사(토큰)를 마친 연결만 알림을 받는다 */
interface Conn {
  write: (m: WireOut) => void;
  greeted: boolean;
  /** 이 연결만 끊는다 (파이프). stdio에는 없음 */
  detach?: () => void;
}
const conns = new Set<Conn>();
const broadcast = (m: WireOut) => {
  for (const c of conns) if (c.greeted) c.write(m);
};

// 파이프 모드: 이 이름으로 듣는 것이 "엔진은 하나만" 잠금이다. 서비스(DB, 에이전트)를 열기 전에 잡는다
let pipeServer: net.Server | null = null;
let info: EngineInfo | null = null;
if (listen) {
  const pipe = enginePipeName(paths.root);
  pipeServer = net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      pipeServer?.once('error', reject);
      pipeServer?.listen(pipe, () => resolve());
    });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    toErr(code === 'EADDRINUSE' ? `이 앱 데이터 폴더의 엔진이 이미 돌고 있습니다 (${pipe})` : `엔진 파이프를 열지 못했습니다: ${String(e)}`);
    process.exit(code === 'EADDRINUSE' ? 3 : 1);
  }
  info = writeEngineInfo(paths.root, { pid: process.pid, pipe, version, started: Date.now() });
  toErr(`엔진이 ${pipe}에서 듣습니다 (pid ${process.pid})`);
}

const store = Store.open(paths.db);
const fake = process.env.HQ_FAKE_AGENTS === '1';
// 숨긴 앱(점검·화면 보기)이면 직접 써 보기의 앱도 보이지 않는 데스크톱에서 띄우고, 감정의 앱 창 찍기도 보이는 화면에서 다시 띄우지 않는다
// (길드장 화면에 창을 띄우지 않게). HQ_QUIET만 있으면(점검의 --show) 길드장이 보겠다고 한 실행이라 보이는 화면에서 띄운다
const hidden = process.env.HQ_HIDDEN === '1';
// Codex 샌드박스는 길드 설정을 따른다. 점검에 몇 초 걸려서 시작할 때 미리 해 둔다 (실행이 기다리지 않게)
const codexSandbox = fake ? undefined : codexSandboxSelector({ setting: () => store.getSetting(CODEX_SANDBOX_SETTING_KEY) });
const service = new HqService({
  store,
  paths,
  adapters: codexSandbox ? createAdapters({ codex: { sandbox: codexSandbox }, agy: { appHome: paths.agentHome('agy') } }) : createFakeAgents(),
  ...(codexSandbox ? { codexSandbox } : {}),
  version,
  fakeAgents: fake,
  ...(hidden ? { engine: { tryOut: { hidden: true }, appWindow: hiddenOnlyAppCapture } } : {}),
  push: (push) => broadcast({ push }),
});

let closing = false;
async function shutdown(code = 0): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    await service.close();
  } finally {
    store.close();
    if (pipeServer) {
      clearEngineInfo(paths.root, process.pid);
      pipeServer.close();
    }
    process.exit(code);
  }
}

function onLine(conn: Conn, line: string): void {
  if (!line.trim()) return;
  let msg: WireIn | EngineHello;
  try {
    msg = JSON.parse(line) as WireIn | EngineHello;
  } catch {
    toErr(`잘못된 요청: ${line.slice(0, 200)}`);
    return;
  }
  if (typeof msg !== 'object' || msg === null) {
    toErr(`잘못된 요청: ${line.slice(0, 200)}`);
    return;
  }
  // 파이프: 첫 줄은 engine.json의 토큰으로 인사해야 한다. 아니면 끊는다
  if (!conn.greeted) {
    if (!('hello' in msg) || msg.hello.token !== info?.token) {
      toErr('토큰이 맞지 않는 연결을 끊었습니다');
      conn.detach?.();
      return;
    }
    conn.greeted = true;
    if (msg.hello.version !== version) toErr(`화면(${msg.hello.version})과 엔진(${version})의 판이 다릅니다`);
    conn.write({ ready: true });
    return;
  }
  if ('hello' in msg) return;
  // 엔진까지 끈다 (진행 중인 의뢰는 중단, 다음 엔진이 이어 감)
  if ((msg.method as string) === 'engine.stop' || ((msg.method as string) === 'app.shutdown' && !conn.detach)) {
    conn.write({ id: msg.id, result: { ok: true } });
    void shutdown(0);
    return;
  }
  // 파이프의 app.shutdown: 앱 끝내기는 화면만 뗀다 (설계안 3.4절)
  if ((msg.method as string) === 'app.shutdown') {
    conn.write({ id: msg.id, result: { ok: true } });
    conn.detach?.();
    return;
  }
  service.call(msg.method as MethodName, msg.params as never).then(
    (result) => conn.write({ id: msg.id, result: result ?? null }),
    (e: unknown) => conn.write({ id: msg.id, error: e instanceof Error ? e.message : String(e) }),
  );
}

if (pipeServer) {
  pipeServer.on('connection', (socket) => {
    socket.setEncoding('utf8');
    socket.on('error', () => {}); // 화면이 갑자기 끊김: close에서 치운다
    const conn: Conn = {
      greeted: false,
      write: (m) => {
        if (!socket.destroyed) socket.write(`${JSON.stringify(m)}\n`);
      },
      detach: () => socket.end(),
    };
    conns.add(conn);
    createInterface({ input: socket }).on('line', (line) => onLine(conn, line));
    socket.on('close', () => conns.delete(conn));
  });
} else {
  const conn: Conn = { greeted: true, write: (m) => process.stdout.write(`${JSON.stringify(m)}\n`) };
  conns.add(conn);
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => onLine(conn, line));
  // 주 프로세스가 사라지면(파이프 닫힘) 진행 중인 실행을 중단하고 끝낸다. 다음에 열면 이어 간다
  rl.on('close', () => void shutdown(0));
  conn.write({ ready: true });
}
process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));

// 끝나지 않은 의뢰는 Codex 샌드박스를 정한 뒤에 이어 간다 (실행이 그 자리에서 점검하느라 백엔드를 붙잡지 않게)
void (codexSandbox?.status() ?? Promise.resolve())
  .catch((e: unknown) => toErr(`Codex 샌드박스 점검 실패: ${e instanceof Error ? e.message : String(e)}`))
  .then(() => {
    if (closing) return;
    const resumed = service.resumeUnfinished();
    if (resumed.length) broadcast({ push: { type: 'log', level: 'info', message: `끝나지 않은 실행 ${resumed.length}건을 이어 갑니다: ${resumed.join(', ')}` } });
    // 밖(hq submit)에서 붙인 의뢰 맡기
    service.watchHandoffs();
    service.watchPrs();
  });
