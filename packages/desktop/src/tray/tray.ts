// 엔진의 트레이 도우미 (설계 결정 60, docs/engine-detach.md 5절): 떼어 돈 엔진이 자식으로 띄우는 창 없는 Electron.
// 엔진 파이프에 tray로 인사해 붙어 있는 동안 트레이 아이콘을 둔다. 연결이 끊기면(엔진이 끝나거나 죽음) 아이콘을 치우고 끝난다.
// 아이콘을 누르거나 "길드 본부 열기"를 고르면 앱(창)을 띄운다(이미 떠 있으면 그 앱이 창을 앞으로, main.ts의 second-instance).
// "끄기"는 엔진에 알려(engine.quitAll) 붙은 화면과 엔진이 함께 끝난다. 엔진이 15초 안에 답하지 않거나(멎음) 답하고도 60초 안에
// 끝나지 않으면 아이콘을 먼저 치우고 엔진을 나무째(에이전트·검사·이 도우미까지) 강제로 끈다.
// 엔진은 이 도우미를 자기 작업 개체 밖에서 띄운다(engine-tray.ts): 엔진이 끝나도 함께 강제로 꺼지지 않고, 연결이 끊긴 것을 보고 아이콘을 치운다.
// 엔진이 넘긴 값(engine-tray.ts): HQ_TRAY_PIPE·HQ_TRAY_TOKEN(붙을 파이프와 인사), HQ_TRAY_VERSION, HQ_TRAY_APP(열 앱 폴더),
// HQ_TRAY_DATA(이 도우미의 Electron 데이터 폴더), HQ_TRAY_ENGINE_PID
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { app, Menu, nativeImage, Tray } from 'electron';
import type { WaitingGate } from '@hq/service/protocol';
import { trayTooltip } from '../shared/attention.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ICON = path.resolve(here, '../../assets/icon.png');
const { HQ_TRAY_PIPE: PIPE, HQ_TRAY_TOKEN: TOKEN, HQ_TRAY_APP: APP_DIR, HQ_TRAY_DATA: DATA } = process.env;
const VERSION = process.env.HQ_TRAY_VERSION ?? '';
const ENGINE_PID = Number(process.env.HQ_TRAY_ENGINE_PID);
/** 끄기를 골랐는데 엔진이 이만큼 답하지 않으면 엔진을 강제로 끈다 (엔진이 멎음) */
const QUIT_NO_ANSWER_MS = 15_000;
/** 답한 엔진이라도 이만큼 지나도 끝나지 않으면 강제로 끈다 (진행 중인 일을 멈추고 정리하는 데 수십 초 걸릴 수 있음) */
const QUIT_MAX_MS = 60_000;

const log = (m: string) => process.stderr.write(`[트레이 ${new Date().toISOString()}] ${m}\n`);

if (!PIPE || !TOKEN || !APP_DIR) {
  log('엔진이 넘긴 값(HQ_TRAY_PIPE·HQ_TRAY_TOKEN·HQ_TRAY_APP)이 없어 끝냅니다');
  app.exit(2);
}
// 앱(창)과 데이터 폴더·단일 실행 잠금이 겹치지 않게
if (DATA) app.setPath('userData', DATA);

let tray: Tray | null = null;
let socket: net.Socket | null = null;
let nextId = 1;
let quitting = false;
/** 끄기 요청의 id와 엔진이 답했는지 */
let quitId = -1;
let quitAnswered = false;

function exit(code: number): void {
  tray?.destroy();
  tray = null;
  app.exit(code);
}

/** 앱(창)을 띄운다. 떼기 모드로 (붙을 엔진은 이 엔진). 도우미에게만 넘긴 값은 빼고 */
function openApp(): void {
  if (!APP_DIR) return;
  const env: NodeJS.ProcessEnv = { ...process.env, HQ_ENGINE_DETACHED: '1' };
  for (const k of Object.keys(env)) if (k.startsWith('HQ_TRAY_')) delete env[k];
  try {
    const child = spawn(process.execPath, [APP_DIR], { detached: true, stdio: 'ignore', env });
    child.on('error', (e) => log(`앱을 띄우지 못했습니다: ${e.message}`));
    child.unref();
  } catch (e) {
    log(`앱을 띄우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function send(method: string): number {
  const id = nextId++;
  socket?.write(`${JSON.stringify({ id, method, params: {} })}\n`);
  return id;
}

/** 끄기: 엔진이 붙은 화면에 끄라고 알리고 끝난다 (연결이 닫히면 이 도우미도 끝남) */
function quitAll(): void {
  if (quitting) return;
  quitting = true;
  tray?.setToolTip('Headquarters 엔진 — 끄는 중');
  quitId = send('engine.quitAll');
  setTimeout(() => {
    if (!quitAnswered) forceQuit(`${QUIT_NO_ANSWER_MS / 1000}초 안에 답하지 않아`);
  }, QUIT_NO_ANSWER_MS).unref();
  setTimeout(() => forceQuit(`${QUIT_MAX_MS / 1000}초 안에 끝나지 않아`), QUIT_MAX_MS).unref();
}

/** 엔진을 나무째 강제로 끈다. 이 도우미도 그 나무 안이라 함께 꺼지므로 아이콘을 먼저 치운다 */
function forceQuit(why: string): void {
  if (!Number.isSafeInteger(ENGINE_PID) || ENGINE_PID <= 0) return exit(1);
  log(`엔진(pid ${ENGINE_PID})이 ${why} 강제로 끕니다`);
  tray?.destroy();
  tray = null;
  const k = spawn('taskkill', ['/PID', String(ENGINE_PID), '/T', '/F'], { windowsHide: true });
  k.on('error', () => exit(1));
  k.on('exit', () => exit(0));
}

function showWaiting(waiting: readonly WaitingGate[]): void {
  if (!quitting) tray?.setToolTip(trayTooltip(waiting, { engine: true }));
}

function connect(): void {
  const s = net.connect(PIPE as string);
  socket = s;
  s.setEncoding('utf8');
  s.on('error', (e) => log(`엔진 연결 오류: ${e.message}`));
  // 엔진이 끝나거나 죽으면 아이콘을 치우고 끝난다
  s.on('close', () => exit(0));
  s.on('connect', () => {
    s.write(`${JSON.stringify({ hello: { token: TOKEN, version: VERSION, tray: process.pid } })}\n`);
  });
  createInterface({ input: s }).on('line', (line) => {
    let m: { ready?: boolean; id?: number; result?: unknown; push?: { type?: string; waiting?: WaitingGate[] } };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      return;
    }
    if (m.ready) {
      // 지금 결재 대기 (다음부터는 attention 알림으로)
      s.write(`${JSON.stringify({ id: 0, method: 'runs.attention', params: {} })}\n`);
      return;
    }
    if (m.id === 0 && Array.isArray(m.result)) showWaiting(m.result as WaitingGate[]);
    if (m.id === quitId && m.result) quitAnswered = true;
    if (m.push?.type === 'attention' && Array.isArray(m.push.waiting)) showWaiting(m.push.waiting);
  });
}

app.whenReady().then(() => {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON));
  } catch (e) {
    log(`트레이 아이콘을 만들지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    exit(1);
    return;
  }
  tray.setToolTip(trayTooltip([], { engine: true }));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '길드 본부 열기', click: openApp },
      { type: 'separator' },
      { label: '끄기 (엔진과 앱, 진행 중인 의뢰는 다음에 이어 감)', click: quitAll },
    ]),
  );
  tray.on('click', openApp);
  connect();
});
