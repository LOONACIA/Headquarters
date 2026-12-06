// Electron 주 프로세스: 창, 알림, 트레이, 백엔드 프로세스와 화면 사이 중계.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, Notification, protocol, shell, Tray } from 'electron';
import { trayTooltip, type WaitingGate } from '../shared/attention.js';
import type { MethodName, Push } from '../shared/rpc.js';
import { Backend } from './backend.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(here, '../renderer');
const PRELOAD = path.resolve(here, '../preload/preload.cjs');
const ICON = path.resolve(here, '../../assets/icon.png');
/** 자동 점검용: 트레이와 Windows 알림을 쓰지 않는다 */
const QUIET = process.env.HQ_QUIET === '1';

protocol.registerSchemesAsPrivileged([{ scheme: 'hq', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// HQ_HOME(점검·실험용 데이터 폴더)을 쓰면 화면 저장소(localStorage: 필터, 본부 높이, 새 의뢰 초안 등)와
// 단일 실행 잠금도 그 아래로 둔다. 점검이 길드장 앱의 화면 설정을 바꾸지 않고, 앱을 켜 둔 채로도 점검을 돌릴 수 있게
if (process.env.HQ_HOME) app.setPath('userData', path.join(path.resolve(process.env.HQ_HOME), 'electron'));

if (!app.requestSingleInstanceLock()) app.exit(0);

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let backend: Backend | null = null;
let quitting = false;
const stderrTail: string[] = [];

function send(p: Push): void {
  win?.webContents.send('hq:push', p);
}

/** 결재 시작, 의뢰 완료·실패: 창을 보고 있지 않을 때만 Windows 알림. 누르면 그 의뢰를 연다 */
function notify(p: Push): void {
  if (p.type !== 'notice') return;
  if (QUIET || win?.isFocused()) return;
  const { notice } = p;
  // 결재가 생기면 작업 표시줄 단추도 깜빡인다 (창을 열면 멈춤)
  if (notice.kind === 'gate') win?.flashFrame(true);
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: notice.title, body: notice.body, silent: notice.kind !== 'gate' });
  n.on('click', () => {
    win?.show();
    win?.focus();
    send({ type: 'log', level: 'info', message: `focus:${notice.runId}` });
  });
  n.show();
}

/** 작업 표시줄 단추에 얹는 작은 표시 (결재 대기가 있을 때): 16×16 붉은 원 */
let badge: Electron.NativeImage | null = null;
function badgeImage(): Electron.NativeImage {
  if (badge) return badge;
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      if (d > 7.5) continue;
      const i = (y * size + x) * 4;
      const edge = d > 6;
      // BGRA
      buf[i] = edge ? 0x36 : 0x5b;
      buf[i + 1] = edge ? 0x2a : 0x45;
      buf[i + 2] = edge ? 0x8a : 0xd6;
      buf[i + 3] = 0xff;
    }
  }
  badge = nativeImage.createFromBitmap(buf, { width: size, height: size });
  return badge;
}

/** 결재 대기 수를 트레이 글과 작업 표시줄 표시로 */
function showAttention(waiting: readonly WaitingGate[]): void {
  tray?.setToolTip(trayTooltip(waiting));
  if (process.platform === 'win32' && win && !QUIET) win.setOverlayIcon(waiting.length ? badgeImage() : null, waiting.length ? `결재 대기 ${waiting.length}건` : '');
}

function startBackend(): Backend {
  const b = new Backend({
    onPush: (p) => {
      send(p);
      notify(p);
      if (p.type === 'attention') showAttention(p.waiting);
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

/**
 * 제목 표시줄: 창 틀의 제목 띠는 숨기고 화면이 길드 본부의 제목 띠를 그린다.
 * 최소화·최대화·닫기는 운영체제 단추를 그대로 쓴다 (Windows 11 스냅 레이아웃, 닫기 단추의 빨간색 등).
 * 색과 높이는 style.css의 .titlebar와 맞춘다.
 */
const TITLE_BAR_OVERLAY = { color: '#3b2418', symbolColor: '#e8d6b4', height: 34 };

function createWindow(): void {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: 'Headquarters — 길드 본부',
    backgroundColor: '#1d1a24',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : { titleBarStyle: 'hidden' as const, titleBarOverlay: TITLE_BAR_OVERLAY }),
    show: false,
    ...(process.platform === 'win32' ? { icon: ICON } : {}),
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.removeMenu();
  win.on('focus', () => win?.flashFrame(false));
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
    if (!/^https?:\/\//.test(url)) return;
    // 자동 점검은 길드장 PC의 브라우저를 열지 않고 알림으로만 남긴다
    if (QUIET) send({ type: 'log', level: 'info', message: `(점검) 브라우저로 열기: ${url}` });
    else await shell.openExternal(url);
  });
  ipcMain.handle('hq:restartBackend', async () => {
    if (backend && !backend.exited) return;
    backend = startBackend();
    await backend.ready;
    showAttention(await backend.call('runs.attention', {}));
  });
  backend = startBackend();
  createWindow();
  createTray();
  try {
    await backend.ready;
    send({ type: 'log', level: 'info', message: 'backend:ready' });
    showAttention(await backend.call('runs.attention', {}));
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

