#!/usr/bin/env node
// 서비스 서버: 시스템 Node에서 돌며 stdin/stdout JSON 줄로 화면 쪽(데스크톱 주 프로세스 등)과 주고받는다.
// 표준 출력은 프로토콜 전용이다. 다른 출력(console.log 등)은 표준 오류로 보낸다.
// HQ_ENGINE_LISTEN=1이면(시제품, docs/engine-detach.md) stdio 대신 앱 데이터 폴더마다 하나인 named pipe로 듣고, 화면이 떨어져도 계속 돈다.
import { mkdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { CODEX_SANDBOX_SETTING_KEY, codexSandboxSelector, createAdapters } from '@hq/adapters';
import { appPaths, hiddenOnlyAppCapture, Store } from '@hq/core';
import type { MethodName, WireIn, WireOut } from './protocol/rpc.js';
import { clearEngineInfo, type EngineInfo, enginePipeName, readEngineInfo, writeEngineInfo } from './engine-pipe.js';
import { createFakeAgents } from './fake-agents.js';
import { type PipeHub, servePipe } from './pipe-hub.js';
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
// 엔진이 띄우는 검사·개발 서버·에이전트로 새지 않게 (HQ로 HQ를 개발할 때 에이전트의 점검이 엔진을 떼어 남기지 않게)
delete process.env.HQ_ENGINE_LISTEN;
delete process.env.HQ_ENGINE_DETACHED;

/** 붙은 화면 하나. stdio면 띄운 쪽 하나뿐이고, 파이프면 인사(토큰)를 마친 연결이다 (pipe-hub.ts) */
interface Conn {
  write: (m: WireOut) => void;
  /** 이 연결만 끊는다 (파이프). stdio에는 없음 */
  detach?: () => void;
}
let hub: PipeHub | null = null;
let stdio: Conn | null = null;
const broadcast = (m: WireOut) => {
  hub?.broadcast(m);
  stdio?.write(m);
};

// 파이프 모드: 이 이름으로 듣는 것이 "엔진은 하나만" 잠금이다. 서비스(DB, 에이전트)를 열기 전에 잡는다
let pipeServer: net.Server | null = null;
let info: EngineInfo | null = null;
if (listen) {
  // 앱 데이터 폴더가 아직 없을 수 있다 (stdio 모드에서는 Store.open이 만듦). 파이프 이름도 실제 경로로 정하려면 있어야 한다
  mkdirSync(paths.root, { recursive: true });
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
  // 화면이 붙는 길은 engine.json 하나뿐이다. 엔진이 떠 있는 동안 지워지거나 다른 것이 덮어쓰면 같은 토큰으로 다시 쓴다
  const own = info;
  setInterval(() => {
    if (readEngineInfo(paths.root)?.pid !== process.pid) writeEngineInfo(paths.root, own);
  }, 3_000).unref();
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
  push: (push) => {
    broadcast({ push });
    // 밖에서 앱을 끄라고 함(hq app --quit): 떼어 돈 엔진도 함께 끈다. 앞으로 붙일 의뢰를 맡지 않는 상태로 남지 않게,
    // 그리고 끄라고 한 쪽이 앱 데이터 폴더를 놓아주기를 기다리므로 (설계안 3.4절)
    if (listen && push.type === 'quit') void shutdown(0);
  },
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

/** stdio의 한 줄 (파이프는 pipe-hub.ts가 인사를 본 뒤 onRequest로 넘김) */
function onLine(conn: Conn, line: string): void {
  if (!line.trim()) return;
  let msg: WireIn;
  try {
    msg = JSON.parse(line) as WireIn;
  } catch {
    toErr(`잘못된 요청: ${line.slice(0, 200)}`);
    return;
  }
  if (typeof msg !== 'object' || msg === null) {
    toErr(`잘못된 요청: ${line.slice(0, 200)}`);
    return;
  }
  onRequest(conn, msg);
}

function onRequest(conn: Conn, msg: WireIn): void {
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

if (pipeServer && info) {
  hub = servePipe(pipeServer, { token: info.token, version, log: toErr, onMessage: (conn, msg) => onRequest(conn, msg as unknown as WireIn) });
} else {
  const conn: Conn = { write: (m) => process.stdout.write(`${JSON.stringify(m)}\n`) };
  stdio = conn;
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
