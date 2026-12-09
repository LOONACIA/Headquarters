#!/usr/bin/env node
// 서비스 서버(엔진): 시스템 Node에서 돌며 JSON 줄로 화면 쪽(데스크톱 주 프로세스 등)과 주고받는다.
// 기본은 stdin/stdout. 표준 출력은 프로토콜 전용이다. 다른 출력(console.log 등)은 표준 오류로 보낸다.
// HQ_ENGINE_LISTEN=1이면 화면과 떼어 돈다(docs/engine-detach.md, 설계 결정 59·60): stdio 대신 앱 데이터 폴더마다 하나인 named pipe로 듣고,
// 화면이 떨어져도 계속 돈다. 화면이 맡기면 트레이 도우미를 띄워 트레이 아이콘으로 보이고, 트레이의 끄기를 누를 때까지 산다(engine-tray.ts).
// 트레이가 없으면(점검·숨김 실행, 트레이가 죽음) 붙은 화면도 할 일도 없는 채로 5분이 지나면 스스로 끝난다. 화면이 없을 때는 Windows 알림을 직접 보낸다.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { CODEX_SANDBOX_SETTING_KEY, codexSandboxSelector, createAdapters } from '@hq/adapters';
import { appPaths, hiddenOnlyAppCapture, NewerSchemaError, Store } from '@hq/core';
import type { EngineMethods, MethodName, TrayHandover, WireIn, WireOut } from './protocol/rpc.js';
import { fillNotice, isNoticeTemplates, noticeKey, noticeSound, type Notice, type NoticeTemplateKey } from './protocol/attention.js';
import { clearEngineInfo, engineBuild, type EngineInfo, enginePipeName, readEngineInfo, writeEngineInfo } from './engine-pipe.js';
import { spawnTray, validTray } from './engine-tray.js';
import { createFakeAgents } from './fake-agents.js';
import { ENGINE_NOTICE_TEMPLATES, showToast } from './notify.js';
import { type PipeHub, servePipe } from './pipe-hub.js';
import { HqService } from './service.js';

const toErr = (...a: unknown[]) => process.stderr.write(`${a.map(String).join(' ')}\n`);
console.log = toErr;
console.info = toErr;
console.warn = toErr;

// 앱 판은 띄운 쪽이 알려 준다. 판 파일(데스크톱 package.json)을 알려 주면 디스크에서 읽는다
// (쉬는 틈에 다시 켜며 이 엔진이 다음 엔진을 띄울 때 옛 판을 물려주지 않게). 없으면 이 패키지 판
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
function appVersion(): string {
  const file = process.env.HQ_APP_VERSION_FILE;
  if (file) {
    try {
      const v = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
      if (typeof v === 'string' && v) return v;
    } catch {
      // 판 파일을 못 읽음: 알려 준 판으로
    }
  }
  return process.env.HQ_APP_VERSION || pkg.version;
}
const version = appVersion();

const paths = appPaths();
const listen = process.env.HQ_ENGINE_LISTEN === '1';
/** 떼어 돌 때: 붙은 화면도 할 일도 없이 이만큼 지나면 끝난다 (engine-detach.md 3.4절. 점검은 짧게) */
const idleMs = Number(process.env.HQ_ENGINE_IDLE_MS) > 0 ? Number(process.env.HQ_ENGINE_IDLE_MS) : 5 * 60_000;
/** 다음 엔진을 스스로 띄울 때 넘길 값 (아래에서 지우므로 미리) */
const successorEnv: NodeJS.ProcessEnv = { HQ_ENGINE_LISTEN: '1', ...(process.env.HQ_ENGINE_IDLE_MS ? { HQ_ENGINE_IDLE_MS: process.env.HQ_ENGINE_IDLE_MS } : {}) };
/** 앞 엔진의 pid: 그 엔진이 끝난 뒤에 듣는다 (쉬는 틈에 다시 켜며 앞 엔진이 띄웠을 때) */
const after = Number(process.env.HQ_ENGINE_AFTER);
/** 앞 엔진이 화면에게서 받아 넘긴 알림 (화면이 붙기 전에도 같은 글·앱 ID·누르면 열 주소로 알리게) */
const handedNotices = process.env.HQ_ENGINE_NOTICES;
/** 앞 엔진이 넘긴 트레이 도우미 (화면 없이 다시 켜도 트레이로 보이게) */
const handedTray = process.env.HQ_ENGINE_TRAY;
// 엔진이 띄우는 검사·개발 서버·에이전트로 새지 않게 (HQ로 HQ를 개발할 때 에이전트의 점검이 엔진을 떼어 남기지 않게)
delete process.env.HQ_ENGINE_LISTEN;
delete process.env.HQ_ENGINE_DETACHED;
delete process.env.HQ_ENGINE_IDLE_MS;
delete process.env.HQ_ENGINE_AFTER;
delete process.env.HQ_ENGINE_NOTICES;
delete process.env.HQ_ENGINE_TRAY;
/** 점검·숨김 실행: 화면이 없어도 Windows 알림을 띄우지 않고 기록만 남긴다 */
const quiet = process.env.HQ_HIDDEN === '1' || process.env.HQ_QUIET === '1';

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
  if (Number.isSafeInteger(after) && after > 0) {
    // 앞 엔진이 파이프와 DB를 놓을 때까지 (늦어도 30초)
    const until = Date.now() + 30_000;
    while (processAlive(after) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  }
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
  // 빌드 지문: 화면이 붙을 때 지금 디스크의 것과 비교해 옛 빌드면 쉬는 틈에 다시 켜게 한다 (engine-detach.md 3.7절)
  let build: string | undefined;
  try {
    build = engineBuild();
  } catch (e) {
    toErr(`빌드 지문을 만들지 못했습니다: ${String(e)}`);
  }
  info = writeEngineInfo(paths.root, { pid: process.pid, pipe, version, ...(build ? { build } : {}), started: Date.now() });
  toErr(`엔진이 ${pipe}에서 듣습니다 (pid ${process.pid}, 빌드 ${build ?? '?'})`);
  // 화면이 붙는 길은 engine.json 하나뿐이다. 엔진이 떠 있는 동안 지워지거나 다른 것이 덮어쓰면 같은 토큰으로 다시 쓴다
  const own = info;
  setInterval(() => {
    if (readEngineInfo(paths.root)?.pid !== process.pid) writeEngineInfo(paths.root, own);
  }, 3_000).unref();
}

/** DB가 이 빌드보다 새 판이라 열지 않고 끝날 때의 종료 코드 (설계 결정 63) */
const EXIT_NEWER_SCHEMA = 5;
let store: Store;
try {
  store = Store.open(paths.db);
} catch (e) {
  // 화면은 표준 오류의 끝 줄(자식 엔진)이나 engine.log(떼어 돈 엔진)를 보인다: 스택 대신 까닭 한 줄로
  toErr(e instanceof NewerSchemaError ? e.message : `앱 데이터(DB)를 열지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
  if (info) clearEngineInfo(paths.root, process.pid);
  process.exit(e instanceof NewerSchemaError ? EXIT_NEWER_SCHEMA : 1);
}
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
  // 떼어 돌면 붙은 화면을 살아 있다는 표시에 적고, hq app --quit은 화면만 끈다 (--engine이면 엔진까지)
  ...(listen ? { screens: () => hub?.screens() ?? [] } : {}),
  onNewerSchema: (e) => void outdated(e),
  push: (push) => {
    if (push.type !== 'notice' || !screenNoticeKeys || screenNoticeKeys.has(noticeKey(push.notice))) broadcast({ push });
    if (!listen) return;
    // 밖에서 엔진까지 끄라고 함(hq app --quit --engine): 화면에 알린 뒤 끝낸다 (끄라고 한 쪽이 앱 데이터 폴더를 놓아주기를 기다림)
    if (push.type === 'quit' && push.engine) void shutdown(0);
    if (push.type === 'notice') notifyWithoutScreen(push.notice);
  },
});

let closing = false;
/** handover: 쉬는 틈에 다시 켜며 다음 엔진에 넘김 (살아 있다는 표시를 남김, service.close) */
async function shutdown(code = 0, o: { handover?: boolean } = {}): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    await service.close(o);
  } finally {
    store.close();
    if (pipeServer) {
      clearEngineInfo(paths.root, process.pid);
      pipeServer.close();
      // 막 보낸 알림(다시 켜는 중, 끄라는 요청)이 화면에 닿게 연결을 닫고 끝낸다
      await hub?.close(2_000);
    }
    process.exit(code);
  }
}

const NOTICE_KEYS = Object.keys(ENGINE_NOTICE_TEMPLATES) as NoticeTemplateKey[];
type Notices = EngineMethods['ui.notices']['params'];
/**
 * 화면이 맡긴 알림의 모양을 본다 (화면의 ui.notices, 앞 엔진이 넘긴 값).
 * 이 엔진보다 옛 화면·엔진이 맡긴 틀에는 새 알림의 자리가 없다: 그 자리는 엔진 글로 채운다 (틀 전체를 버리면 알림을 띄우지 못함)
 */
function validNotices(v: unknown): Notices | null {
  const p = v as Partial<Notices> | null;
  if (!p || typeof p !== 'object' || typeof p.appId !== 'string' || !(p.launch === null || typeof p.launch === 'string') || typeof p.templates !== 'object' || p.templates === null) return null;
  const templates = { ...ENGINE_NOTICE_TEMPLATES, ...p.templates };
  if (!isNoticeTemplates(templates, NOTICE_KEYS)) return null;
  return { appId: p.appId, launch: p.launch, templates };
}
/** 화면이 맡긴 알림 (ui.notices). 화면이 없을 때 이것으로 짓는다 */
let notices: Notices | null = null;
/**
 * 붙은 화면이 맡긴 틀에 있던 알림 자리 (엔진 글로 채우기 전). 이 엔진보다 옛 화면은 새 알림 종류를 모르고, 받으면 주 프로세스가 틀을 못 찾아 던진다:
 * 여기 없는 종류는 화면에 보내지 않는다. null이면(아직 맡기지 않음, 같은 빌드의 자식 엔진) 모두 보낸다. 다음 엔진에도 넘긴다
 */
let screenNoticeKeys: Set<string> | null = null;
const templateKeys = (v: unknown): Set<string> | null => {
  const t = (v as { templates?: unknown } | null)?.templates;
  return typeof t === 'object' && t !== null ? new Set(Object.keys(t)) : null;
};
if (handedNotices) {
  try {
    const handed = JSON.parse(handedNotices) as { screenKeys?: unknown };
    notices = validNotices(handed);
    screenNoticeKeys = Array.isArray(handed.screenKeys) ? new Set(handed.screenKeys.filter((k): k is string => typeof k === 'string')) : null;
  } catch {
    notices = null;
  }
}

/** 화면이 맡긴 트레이 도우미 (ui.tray, 앞 엔진이 넘긴 값) */
let tray: TrayHandover | null = null;
if (handedTray) {
  try {
    tray = validTray(JSON.parse(handedTray));
  } catch {
    tray = null;
  }
}
let trayProc: ChildProcess | null = null;
/** 트레이 도우미가 없으면 띄운다 (이미 붙은 트레이가 있거나 띄운 도우미가 살아 있으면 그대로) */
function ensureTray(): void {
  if (!tray || !info || !hub || closing || draining) return;
  if (hub.trays().length > 0 || (trayProc && trayProc.exitCode === null && trayProc.signalCode === null)) return;
  const proc = spawnTray({ tray, pipe: info.pipe, token: info.token, version, root: paths.root, log: toErr });
  if (!proc) return;
  trayProc = proc;
  toErr(`트레이를 띄웠습니다 (pid ${proc.pid})`);
  proc.on('exit', (code) => {
    if (trayProc === proc) trayProc = null;
    // 트레이가 없으면 붙은 화면도 할 일도 없을 때 스스로 끝난다 (길드장이 보지도 끄지도 못하는 엔진이 남지 않게)
    if (!closing) toErr(`트레이가 끝났습니다 (종료 코드 ${code})`);
  });
}

/** 붙은 화면이 없을 때만 엔진이 알린다 (화면이 있으면 화면이 창을 보고 있는지 보고 띄움). 점검이거나 누르면 열 주소가 없으면 기록만 */
function notifyWithoutScreen(n: Notice): void {
  if (!hub || hub.screens().length > 0) return;
  const text = fillNotice(notices?.templates ?? ENGINE_NOTICE_TEMPLATES, n);
  const show = !quiet && process.platform === 'win32' && !!notices?.launch;
  toErr(`(알림${show ? '' : ', 띄우지 않음'}) ${text.title} — ${text.body}`);
  if (!show || !notices?.launch) return;
  showToast({ appId: notices.appId, ...text, launch: `${notices.launch}${encodeURIComponent(n.runId)}`, silent: !noticeSound(n) }).catch((e: unknown) =>
    toErr(`알림을 띄우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`),
  );
}

let draining = false;
/**
 * 쉬는 틈에 다시 켜기 (engine-detach.md 3.8절): 새 단계를 시작하지 않고, 도는 단계가 모두 끝나면 끝난다.
 * 붙은 화면이 있으면 화면이 새 엔진을 띄워 붙고, 그사이 화면이 모두 꺼졌으면 다음 엔진을 스스로 띄운다 (이어 갈 쪽이 없어 의뢰가 멈추지 않게)
 */
async function restartWhenIdle(): Promise<void> {
  if (draining || closing) return;
  draining = true;
  toErr('쉬는 틈에 다시 켭니다: 새 단계를 시작하지 않고, 도는 단계가 끝나면 끝냅니다');
  broadcast({ push: { type: 'engine', state: 'draining' } });
  await service.drain();
  // 그사이 엔진까지 끄라고 했으면 그대로 끝난다
  if (closing) return;
  const alone = (hub?.screens().length ?? 0) === 0;
  toErr(`도는 단계가 모두 끝나 엔진을 끝냅니다 (다음 엔진이 이어 감${alone ? ', 붙은 화면이 없어 이 엔진이 띄움' : ''})`);
  if (alone) spawnSuccessor();
  await shutdown(0, { handover: true });
}

/**
 * 다른 프로세스(새로 빌드한 hq·앱)가 DB를 이 빌드보다 새 판으로 올림 (설계 결정 63). 엔진은 이미 새 단계를 시작하지 않는다(advance).
 * 떼어 돌면 쉬는 틈에 다시 켠다: 디스크의 지금 빌드로 다음 엔진이 뜨고, 그것도 옛 판이면 DB를 열지 못한 까닭을 남기고 끝난다.
 * 자식 엔진이면 도는 단계를 끝내고 끝난다 (화면이 까닭을 보이고, 다시 시작하면 디스크의 빌드로 띄움)
 */
async function outdated(e: NewerSchemaError): Promise<void> {
  if (closing || draining) return;
  toErr(e.message);
  broadcast({ push: { type: 'log', level: 'error', message: `${e.message}. 도는 단계가 끝나면 이 엔진을 끝냅니다` } });
  if (listen) return restartWhenIdle();
  draining = true;
  await service.drain();
  await shutdown(EXIT_NEWER_SCHEMA);
}

/** 이 엔진이 띄운 다음 엔진 (넘기는 틈에 트레이의 끄기를 누르면 함께 끈다) */
let successor: ChildProcess | null = null;
/** 다음 엔진을 띄운다: 디스크의 지금 빌드로, 이 엔진이 끝난 뒤에 듣게 (같은 기록 파일, 현재 폴더는 앱 데이터 폴더) */
function spawnSuccessor(): void {
  const entry = process.argv[1];
  if (!entry) return;
  try {
    const logs = path.join(paths.root, 'logs');
    mkdirSync(logs, { recursive: true });
    const out = openSync(path.join(logs, 'engine.log'), 'a');
    const env = {
      ...process.env,
      ...successorEnv,
      HQ_ENGINE_AFTER: String(process.pid),
      ...(notices ? { HQ_ENGINE_NOTICES: JSON.stringify({ ...notices, ...(screenNoticeKeys ? { screenKeys: [...screenNoticeKeys] } : {}) }) } : {}),
      ...(tray ? { HQ_ENGINE_TRAY: JSON.stringify(tray) } : {}),
    };
    const child = spawn(process.execPath, [entry], { cwd: paths.root, env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    child.on('error', (e) => toErr(`다음 엔진을 띄우지 못했습니다: ${e.message}`));
    child.unref();
    successor = child;
  } catch (e) {
    toErr(`다음 엔진을 띄우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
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
  const ok = () => conn.write({ id: msg.id, result: { ok: true } });
  // 엔진까지 끈다 (진행 중인 의뢰는 중단, 다음 엔진이 이어 감). stdio의 app.shutdown은 화면과 함께 끝나는 것
  if (msg.method === 'engine.stop' || (msg.method === 'app.shutdown' && !conn.detach)) {
    ok();
    void shutdown(0);
    return;
  }
  // 파이프의 app.shutdown: 앱 끝내기는 화면만 뗀다 (engine-detach.md 3.4절)
  if (msg.method === 'app.shutdown') {
    ok();
    conn.detach?.();
    return;
  }
  if (msg.method === 'engine.restartWhenIdle') {
    if (!listen) return conn.write({ id: msg.id, error: '화면과 떼어 돈 엔진이 아닙니다' });
    ok();
    void restartWhenIdle();
    return;
  }
  // 트레이의 끄기: 붙은 화면도 끄고 엔진도 끝난다 (설계 결정 60)
  if (msg.method === 'engine.quitAll') {
    if (!listen) return conn.write({ id: msg.id, error: '화면과 떼어 돈 엔진이 아닙니다' });
    ok();
    broadcast({ push: { type: 'quit', engine: true } });
    // 넘기는 틈(다음 엔진을 이미 띄우고 끝나는 중)이면 다음 엔진도 끈다. 다음 엔진은 이 엔진이 끝나기를 기다리며 아직 파이프도 DB도 잡지 않았다
    if (successor && successor.exitCode === null && successor.signalCode === null) {
      toErr(`넘기는 중에 끄라고 해 다음 엔진(pid ${successor.pid})도 끕니다`);
      successor.kill();
    }
    void shutdown(0);
    return;
  }
  if (msg.method === 'ui.tray') {
    if (!listen) return conn.write({ id: msg.id, error: '화면과 떼어 돈 엔진이 아닙니다' });
    const p = validTray(msg.params);
    if (!p) return conn.write({ id: msg.id, error: '트레이 도우미가 없거나 모양이 맞지 않습니다' });
    tray = p;
    ok();
    ensureTray();
    return;
  }
  if (msg.method === 'ui.notices') {
    const p = validNotices(msg.params);
    if (!p) return conn.write({ id: msg.id, error: '알림 글 틀의 모양이 맞지 않습니다' });
    notices = p;
    screenNoticeKeys = templateKeys(msg.params);
    ok();
    return;
  }
  service.call(msg.method as MethodName, msg.params as never).then(
    (result) => conn.write({ id: msg.id, result: result ?? null }),
    (e: unknown) => conn.write({ id: msg.id, error: e instanceof Error ? e.message : String(e) }),
  );
}

if (pipeServer && info) {
  hub = servePipe(pipeServer, {
    token: info.token,
    version,
    log: toErr,
    onMessage: (conn, msg) => onRequest(conn, msg as unknown as WireIn),
    onScreens: () => {
      // 붙은 화면 목록을 바로 적는다 (hq app·hq app --quit이 3초 차례를 기다리지 않게)
      service.screensChanged();
      // 다시 켜는 중에 붙은 화면도 알게 (엔진이 끝나면 오류가 아니라 새 엔진에 붙도록)
      if (draining) broadcast({ push: { type: 'engine', state: 'draining' } });
    },
  });
  // 앞 엔진이 넘긴 트레이 (화면 없이 다시 켰을 때)
  ensureTray();
  // 트레이가 붙어 있으면 트레이의 끄기를 누를 때까지 산다 (설계 결정 60).
  // 트레이가 없으면 붙은 화면도 할 일(에이전트·검사·개발 서버가 도는 단계, 차례·사용 한도 재개를 기다리는 의뢰)도 없이 idleMs가 지나면 끝난다.
  // 결재 대기만 있는 의뢰는 할 일이 아니다 (사람이 화면을 열어야 진행). 화면이 다시 붙거나 할 일이 생기면 시계를 처음부터 (engine-detach.md 3.4절)
  let idleSince: number | null = null;
  setInterval(
    () => {
      if (closing || draining) return;
      if ((hub?.screens().length ?? 0) > 0 || (hub?.trays().length ?? 0) > 0 || service.busy()) {
        idleSince = null;
        return;
      }
      idleSince ??= Date.now();
      if (Date.now() - idleSince < idleMs) return;
      toErr(`붙은 화면도 할 일도 없이 ${Math.round(idleMs / 1000)}초가 지나 엔진을 끝냅니다`);
      void shutdown(0);
    },
    Math.min(10_000, Math.max(250, Math.floor(idleMs / 5))),
  ).unref();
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
    if (closing || draining) return;
    const resumed = service.resumeUnfinished();
    if (resumed.length) broadcast({ push: { type: 'log', level: 'info', message: `끝나지 않은 실행 ${resumed.length}건을 이어 갑니다: ${resumed.join(', ')}` } });
    // 밖(hq submit)에서 붙인 의뢰 맡기
    service.watchHandoffs();
    service.watchPrs();
  });
