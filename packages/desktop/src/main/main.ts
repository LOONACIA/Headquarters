// Electron 주 프로세스: 창, 알림, 트레이, 백엔드 프로세스와 화면 사이 중계.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, Notification, protocol, shell, Tray } from 'electron';
import type { MethodName, Push } from '../shared/rpc.js';
import { Backend } from './backend.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(here, '../renderer');
const PRELOAD = path.resolve(here, '../preload/preload.cjs');
const ICON = path.resolve(here, '../../assets/icon.png');
const GATE_TEXT: Record<string, string> = { design: '설계 결재', final: '최종 결재', escalation: '길드장 호출' };
/** 자동 점검용: 트레이와 Windows 알림을 쓰지 않는다 */
const QUIET = process.env.HQ_QUIET === '1';

protocol.registerSchemesAsPrivileged([{ scheme: 'hq', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) app.exit(0);

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let backend: Backend | null = null;
let quitting = false;
const stderrTail: string[] = [];

function send(p: Push): void {
  win?.webContents.send('hq:push', p);
}

function notifyGate(p: Push): void {
  if (p.type !== 'event' || p.event.event.type !== 'gate.waiting') return;
  if (QUIET || win?.isFocused() || !Notification.isSupported()) return;
  const e = p.event.event;
  const n = new Notification({ title: `Headquarters — ${GATE_TEXT[e.gate] ?? '결재'}`, body: `의뢰 ${p.event.runId}${e.reason ? `: ${e.reason}` : '가 길드장을 기다립니다'}`, silent: false });
  n.on('click', () => {
    win?.show();
    win?.focus();
    send({ type: 'log', level: 'info', message: `focus:${p.event.runId}` });
  });
  n.show();
}

function startBackend(): Backend {
  const b = new Backend({
    onPush: (p) => {
      send(p);
      notifyGate(p);
    },
    onExit: (code) => {
      if (quitting) return;
      send({ type: 'log', level: 'error', message: `백엔드가 예기치 않게 끝났습니다 (종료 코드 ${code}). ${stderrTail.slice(-3).join(' | ')}` });
    },
    onStderr: (line) => {
      stderrTail.push(line);
      if (stderrTail.length > 50) stderrTail.shift();
      if (process.env.HQ_DEBUG) console.error(`[backend] ${line}`);
    },
  });
  return b;
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: 'Headquarters — 길드 본부',
    backgroundColor: '#1d1a24',
    show: false,
    ...(process.platform === 'win32' ? { icon: ICON } : {}),
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.removeMenu();
  win.once('ready-to-show', () => {
    if (process.env.HQ_HIDDEN !== '1') win?.show();
  });
  win.on('close', (e) => {
    // 진행 중인 의뢰가 있으면 창만 숨기고 트레이에 남는다
    if (!quitting && tray) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  void win.loadURL('hq://app/index.html');
}

function createTray(): void {
  if (QUIET) return;
  try {
    tray = new Tray(nativeImage.createFromPath(ICON));
  } catch {
    return;
  }
  tray.setToolTip('Headquarters — 길드 본부');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '길드 본부 열기', click: () => (win?.show(), win?.focus()) },
      { type: 'separator' },
      { label: '끝내기 (진행 중인 의뢰는 다음에 이어 감)', click: () => void quit() },
    ]),
  );
  tray.on('click', () => (win?.show(), win?.focus()));
}

async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  try {
    await backend?.shutdown();
  } finally {
    tray?.destroy();
    app.exit(0);
  }
}

app.on('second-instance', () => {
  win?.show();
  win?.focus();
});

app.whenReady().then(async () => {
  protocol.handle('hq', (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(RENDERER, rel);
    if (!file.startsWith(RENDERER + path.sep)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  ipcMain.handle('hq:call', async (_e, method: MethodName, params: unknown) => {
    if (!backend || backend.exited) throw new Error('백엔드가 실행 중이 아닙니다');
    return backend.call(method, params as never);
  });
  ipcMain.handle('hq:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win as BrowserWindow, { title: '대상 저장소 폴더', properties: ['openDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle('hq:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//.test(url)) await shell.openExternal(url);
  });
  ipcMain.handle('hq:restartBackend', async () => {
    if (backend && !backend.exited) return;
    backend = startBackend();
    await backend.ready;
  });
  backend = startBackend();
  createWindow();
  createTray();
  try {
    await backend.ready;
    send({ type: 'log', level: 'info', message: 'backend:ready' });
  } catch (e) {
    send({ type: 'log', level: 'error', message: `백엔드를 시작하지 못했습니다: ${e instanceof Error ? e.message : String(e)}` });
  }
});

app.on('window-all-closed', () => {
  if (!tray) void quit();
});
app.on('before-quit', (e) => {
  if (!quitting) {
    e.preventDefault();
    void quit();
  }
});

