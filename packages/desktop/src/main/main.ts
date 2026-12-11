// Electron 주 프로세스: 창, 알림, 트레이, 백엔드 프로세스와 화면 사이 중계.
// 엔진을 떼어 돌리면(설계 결정 59·60) 트레이는 엔진의 것이라(tray/tray.ts) 이 앱은 트레이를 만들지 않고, 창을 닫으면 설정대로
// 앱만 끝나거나(트레이로, 기본: 엔진은 트레이에 남음) 앱과 엔진이 함께 끝난다(종료).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, Notification, protocol, shell, Tray } from 'electron';
import { NOTICE_TEMPLATES, noticeText, trayTooltip } from '../shared/attention.js';
import { noticeKey, type MethodName, type Push, type WaitingGate } from '@hq/service/protocol';
import { Backend, wantsDetached } from './backend.js';
import { ELECTRON_SHORTCUT, ensureStartShortcut, startShortcut } from './start-shortcut.js';
import { ensureShortcutName } from './shortcut-name.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(here, '../renderer');
const PRELOAD = path.resolve(here, '../preload/preload.cjs');
const ICON = path.resolve(here, '../../assets/icon.png');
/** 떼어 돈 엔진이 띄울 트레이 도우미 (설계 결정 60) */
const TRAY_SCRIPT = path.resolve(here, '../tray/tray.js');
/** 시작 메뉴 바로 가기용 (Windows 바로 가기는 .ico나 exe만 아이콘으로 받는다) */
const ICON_ICO = path.resolve(here, '../../assets/icon.ico');
/**
 * Windows 앱 ID와 알림 활성기 CLSID. 정하지 않으면 electron.exe를 쓰는 다른 앱과 같은 electron.app.Electron이 되어
 * 작업 표시줄에서 함께 묶이고 시작 메뉴의 Electron 바로 가기(Electron 아이콘)를 따른다 (start-shortcut.ts)
 */
const APP_ID = 'Headquarters.GuildHall';
/** 작업 표시줄 우클릭 메뉴·시작 메뉴·알림에 보일 앱 이름 */
const APP_NAME = 'Headquarters';
const TOAST_CLSID = '{45776D5D-20A5-4677-ACFC-1F04D9CB8080}';
/**
 * 엔진을 떼어 돌릴 때 화면이 없으면 엔진이 Windows 알림을 띄운다(docs/engine-detach.md 3.5절). 누르면 이 주소(뒤에 실행 id)로 앱을 연다.
 * 알림의 기본 활성화는 Electron이 등록한 활성기가 앱 폴더 없이 electron.exe만 띄워 HQ가 열리지 않는다
 */
const PROTOCOL = 'hq-guildhall';
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
  app.setToastActivatorCLSID(TOAST_CLSID);
}
/**
 * 점검·에이전트용 숨김 실행: 창을 한 번도 보이지 않고 포커스도 가져가지 않는다. 화면은 CDP 스크린샷으로 본다.
 * Windows는 한 번도 보인 적 없는 창을 초당 1프레임으로 묶는다 (장면의 걷기가 10배 느려지고 스크린샷 한 장에 3~4초).
 * 프레임 제한 해제로 풀린다. 배경 스로틀링 해제, 가림 계산 끄기, 프레임 펌프로는 풀리지 않았다.
 */
const HIDDEN = process.env.HQ_HIDDEN === '1';
if (HIDDEN) app.commandLine.appendSwitch('disable-frame-rate-limit');
/** 자동 점검용: 트레이, Windows 알림, 외부 브라우저를 쓰지 않는다. 숨김 실행은 늘 조용하다 (주 프로세스에서 창이 늘 포커스 없음이라 알림이 뜬다) */
const QUIET = HIDDEN || process.env.HQ_QUIET === '1';

protocol.registerSchemesAsPrivileged([{ scheme: 'hq', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// HQ_HOME(점검·실험용 데이터 폴더)을 쓰면 화면 저장소(localStorage: 필터, 본부 높이, 새 의뢰 초안 등)와
// 단일 실행 잠금도 그 아래로 둔다. 점검이 길드장 앱의 화면 설정을 바꾸지 않고, 앱을 켜 둔 채로도 점검을 돌릴 수 있게
if (process.env.HQ_HOME) app.setPath('userData', path.join(path.resolve(process.env.HQ_HOME), 'electron'));

// 숨김 실행이 잠금에 막히면, 먼저 떠 있던 앱(길드장 앱일 수 있음)이 창을 앞으로 가져오지 않게 알린다
if (!app.requestSingleInstanceLock({ hidden: HIDDEN })) app.exit(0);

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let backend: Backend | null = null;
let quitting = false;
/** 엔진이 쉬는 틈에 다시 켜려고 끝나는 중 (끝나면 새 엔진을 띄워 붙는다, engine-detach.md 3.8절) */
let restarting = false;
/** 알림을 눌러(hq-guildhall 주소) 열 실행: 화면이 준비되면 고른다 */
let focusAfterBoot: string | null = null;
const stderrTail: string[] = [];

function send(p: Push): void {
  win?.webContents.send('hq:push', p);
}

/** 결재 시작, 의뢰 완료·실패·납품, PR을 돌려보냄, 길드장이 이어 가야 하는 휴식: 창을 보고 있지 않을 때만 Windows 알림. 누르면 그 의뢰를 연다 */
function notify(p: Push): void {
  if (p.type !== 'notice') return;
  if (QUIET || win?.isFocused()) return;
  const { notice } = p;
  // 이 화면보다 새 엔진이 모르는 종류를 보내면 버린다 (틀이 없어 던지면 백엔드 줄 처리가 멈춤. 엔진도 맡긴 틀에 없는 종류는 보내지 않는다)
  if (!(noticeKey(notice) in NOTICE_TEMPLATES)) return;
  // 결재가 생기면 작업 표시줄 단추도 깜빡인다 (창을 열면 멈춤)
  if (notice.kind === 'gate') win?.flashFrame(true);
  if (!Notification.isSupported()) return;
  // 소리는 길드장이 할 일이 생겼을 때만 (결재, 돌려보낸 납품)
  const n = new Notification({ ...noticeText(notice), silent: notice.kind !== 'gate' && notice.kind !== 'returned' });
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

/** 마지막으로 받은 결재 대기 (트레이를 나중에 만들 때) */
let lastWaiting: readonly WaitingGate[] = [];
/** 결재 대기 수를 트레이 글과 작업 표시줄 표시로 */
function showAttention(waiting: readonly WaitingGate[]): void {
  lastWaiting = waiting;
  tray?.setToolTip(trayTooltip(waiting));
  if (process.platform === 'win32' && win && !QUIET) win.setOverlayIcon(waiting.length ? badgeImage() : null, waiting.length ? `결재 대기 ${waiting.length}건` : '');
}

function startBackend(): Backend {
  const b: Backend = new Backend({
    onPush: (p) => {
      // hq app --quit: 트레이의 끝내기와 같다 (자식 엔진이면 진행 중인 의뢰는 다음에 열 때 이어 감, 떼어 돈 엔진은 계속 돎)
      if (p.type === 'quit') return void quit();
      if (p.type === 'engine' && p.state === 'draining') restarting = true;
      send(p);
      notify(p);
      if (p.type === 'attention') showAttention(p.waiting);
    },
    onExit: (code) => {
      if (quitting || b !== backend) return;
      // 쉬는 틈에 다시 켜는 엔진이 끝남: 새 엔진을 띄워 붙는다 (지금 디스크의 빌드로)
      if (restarting) {
        restarting = false;
        void connectBackend();
        return;
      }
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

/** 엔진을 띄우거나(붙고) 화면에 알린다. 처음 열 때, 다시 시작 단추, 쉬는 틈에 다시 켠 뒤 */
async function connectBackend(): Promise<void> {
  const b = startBackend();
  backend = b;
  try {
    await b.ready;
    send({ type: 'log', level: 'info', message: 'backend:ready' });
    // 알림을 눌러 열었으면 그 의뢰를 고르게 (화면이 다 읽힌 뒤에. 화면은 첫 시작이 끝날 때까지 들고 있음)
    const focus = focusAfterBoot;
    focusAfterBoot = null;
    if (focus && win) {
      const go = () => send({ type: 'log', level: 'info', message: `focus:${focus}` });
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go);
      else go();
    }
    showAttention(await b.call('runs.attention', {}));
  } catch (e) {
    send({ type: 'log', level: 'error', message: `백엔드를 시작하지 못했습니다: ${e instanceof Error ? e.message : String(e)}` });
    return;
  }
  // 자식 엔진이면 이 앱의 트레이. 떼어 돈 엔진이면 트레이는 엔진이 띄운다 (설계 결정 60): 값 없이 열었는데 따로 도는 엔진에 붙었으면 미리 둔 트레이를 치운다
  if (!b.detached) {
    createTray();
    return;
  }
  tray?.destroy();
  tray = null;
  // 화면이 없을 때 엔진이 지을 알림의 글 틀과 누르면 열 주소를 맡긴다 (engine-detach.md 3.5절)
  void b.callEngine('ui.notices', { appId: APP_ID, launch: registerProtocol() ? `${PROTOCOL}://open/` : null, templates: NOTICE_TEMPLATES }).catch(() => {});
  // 엔진의 트레이 도우미: 이 앱의 Electron으로 띄우고, 트레이의 열기는 이 앱 폴더를 연다. 점검·숨김 실행은 트레이를 띄우지 않는다
  if (!QUIET) void b.callEngine('ui.tray', { exe: process.execPath, script: TRAY_SCRIPT, app: app.getAppPath() }).catch(() => {});
  // 화면을 고쳐 다시 켰는데 엔진은 옛 빌드: 도는 단계가 끝나면 새 엔진으로 바꾼다 (engine-detach.md 3.7·3.8절)
  if (b.stale) {
    send({ type: 'log', level: 'info', message: `엔진이 이전 빌드로 돌고 있습니다 (${b.stale})` });
    // 엔진이 끝나면 새 엔진을 띄운다. 엔진의 '다시 켜는 중' 알림을 기다리지 않는다 (도는 단계가 없으면 엔진이 곧바로 끝남)
    restarting = true;
    // 다시 켜기를 모르는 옛 엔진(시제품)이면: 트레이도 끄기도 모르므로 창 닫기 '종료'(engine.stop으로 대신)나 hq app --quit --engine으로 끈다
    void b.callEngine('engine.restartWhenIdle', {}).catch((e: unknown) => {
      // 답 전에 엔진이 끝났으면 새 엔진을 띄우는 중이다 (onExit)
      if (b !== backend || b.exited) return;
      restarting = false;
      send({ type: 'log', level: 'warn', message: `엔진을 쉬는 틈에 다시 켜지 못했습니다 (${e instanceof Error ? e.message : String(e)}). 길드 설정의 "창을 닫으면"을 "종료"로 두고 창을 닫아 엔진을 끈 뒤 다시 열면 새 엔진으로 바뀝니다` });
    });
  }
}

/**
 * 알림을 누르면 앱을 여는 주소를 등록한다 (HKCU의 hq-guildhall 프로토콜, 앱 폴더를 인자로). 점검·실험 실행(조용, HQ_HOME)은 하지 않는다.
 * 떼어 돈 엔진에 붙었을 때만 (엔진 알림에만 씀)
 */
function registerProtocol(): boolean {
  if (process.platform !== 'win32' || QUIET || process.env.HQ_HOME) return false;
  const args = [app.getAppPath()];
  if (app.isDefaultProtocolClient(PROTOCOL, process.execPath, args)) return true;
  return app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, args);
}

/** 실행 인자에서 알림이 연 주소의 실행 id */
function focusFromArgv(argv: readonly string[]): string | null {
  const arg = argv.find((a) => a.toLowerCase().startsWith(`${PROTOCOL}:`));
  if (!arg) return null;
  try {
    const id = decodeURIComponent(new URL(arg).pathname.replace(/^\/+/, ''));
    return /^[\w-]{1,80}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * 제목 표시줄: 창 틀의 제목 띠는 숨기고 화면이 길드 본부의 제목 띠를 그린다.
 * 최소화·최대화·닫기는 운영체제 단추를 그대로 쓴다 (Windows 11 스냅 레이아웃, 닫기 단추의 빨간색 등).
 * 색과 높이는 renderer/styles/board.css의 .titlebar와 맞춘다.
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
  // 작업 표시줄에 고정하면 electron.exe만이 아니라 HQ를 여는 바로 가기로 (HQ 아이콘)
  if (process.platform === 'win32')
    win.setAppDetails({ appId: APP_ID, appIconPath: ICON_ICO, relaunchCommand: `"${process.execPath}" "${app.getAppPath()}"`, relaunchDisplayName: APP_NAME });
  win.on('focus', () => win?.flashFrame(false));
  // 없어진 창은 놓는다: 끝내는 중에 창 닫기를 한 번 더 누르면 창이 먼저 없어지고, 그 뒤에 온 엔진 알림이
  // 없어진 창을 건드리면(send, isFocused, setOverlayIcon) 'Object has been destroyed'로 주 프로세스가 오류 창을 띄운다
  const own = win;
  win.on('closed', () => {
    if (win === own) win = null;
  });
  // 엔진을 다시 켜는 중이라는 알림이 화면이 읽히기 전에 왔으면 다시 보낸다 (이미 도는 엔진에 붙으면 화면보다 빠름)
  win.webContents.on('did-finish-load', () => {
    if (restarting) send({ type: 'engine', state: 'draining' });
  });
  win.once('ready-to-show', () => {
    if (!HIDDEN) win?.show();
  });
  win.on('close', (e) => {
    if (quitting) return;
    // 떼어 돈 엔진: 창을 닫으면 앱이 끝난다. 길드 설정의 "창을 닫으면"이 트레이로(기본)면 엔진은 트레이에 남고, 종료면 엔진도 끈다 (설계 결정 60)
    if (backend?.detached) {
      e.preventDefault();
      void quit({ engine: closeAction() === 'quit' });
      return;
    }
    // 자식 엔진: 진행 중인 의뢰가 있으면 창만 숨기고 트레이에 남는다
    if (tray) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  void win.loadURL('hq://app/index.html');
}

/** 창을 닫으면 (떼어 돈 엔진일 때): tray는 앱만 끝냄(엔진은 트레이에 남음, 기본), quit은 앱과 엔진을 함께 끔. Electron 데이터 폴더의 window.json */
type CloseAction = 'quit' | 'tray';
const closeFile = () => path.join(app.getPath('userData'), 'window.json');
let closeSetting: CloseAction | null = null;
function closeAction(): CloseAction {
  if (closeSetting) return closeSetting;
  try {
    const v = (JSON.parse(readFileSync(closeFile(), 'utf8')) as { closeAction?: unknown }).closeAction;
    closeSetting = v === 'quit' ? 'quit' : 'tray';
  } catch {
    closeSetting = 'tray';
  }
  return closeSetting;
}
function setCloseAction(v: CloseAction): void {
  writeFileSync(closeFile(), `${JSON.stringify({ closeAction: v })}\n`);
  closeSetting = v;
}

/** 자식 엔진일 때만 (떼어 돈 엔진이면 트레이는 엔진의 것) */
function createTray(): void {
  if (QUIET || tray) return;
  try {
    tray = new Tray(nativeImage.createFromPath(ICON));
  } catch {
    return;
  }
  tray.setToolTip(trayTooltip(lastWaiting));
  refreshTray();
  tray.on('click', () => (win?.show(), win?.focus()));
}

/** 트레이 메뉴 (자식 엔진일 때) */
function refreshTray(): void {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '길드 본부 열기', click: () => (win?.show(), win?.focus()) },
      { type: 'separator' },
      { label: '끝내기 (진행 중인 의뢰는 다음에 이어 감)', click: () => void quit() },
    ]),
  );
}

/**
 * 앱을 끝낸다. 떼어 돈 엔진이면 화면만 끈다 (엔진은 트레이에 남음). engine이면 엔진도 끈다(창 닫기 설정 '종료'): 엔진이 붙은 화면 모두에
 * 끄라고 알리고 끝난다. 엔진이 답하지 않으면 화면만. 자식 엔진은 늘 함께 끝난다 (진행 중인 의뢰는 다음에 열 때 이어 감)
 */
async function quit(o: { engine?: boolean } = {}): Promise<void> {
  if (quitting) return;
  quitting = true;
  // 엔진 연결을 닫는 동안(엔진이 바쁘면 몇 초) 창이 남아 닫기를 다시 누르게 되지 않게 먼저 숨긴다
  win?.hide();
  try {
    const b = backend;
    // 끄기(engine.quitAll)를 모르는 옛 엔진(시제품)이면 engine.stop으로 (붙은 다른 화면에는 알리지 못함)
    const stopEngine = (eb: Backend) => eb.callEngine('engine.quitAll', {}).catch(() => (eb.exited ? undefined : eb.callEngine('engine.stop', {}).catch(() => {})));
    if (o.engine && b?.detached && !b.exited) await Promise.race([stopEngine(b), new Promise((r) => setTimeout(r, 5_000))]);
    await b?.shutdown();
  } finally {
    tray?.destroy();
    app.exit(0);
  }
}

/** 자동 점검은 길드장 PC의 브라우저를 열지 않고 알림으로만 남긴다 */
async function openExternal(url: string): Promise<void> {
  if (QUIET) send({ type: 'log', level: 'info', message: `(점검) 브라우저로 열기: ${url}` });
  else await shell.openExternal(url);
}

app.on('second-instance', (_e, argv, _cwd, data) => {
  // 끝내는 중이면 숨긴 창을 다시 보이지 않는다 (곧 없어질 창)
  if (HIDDEN || quitting || (data as { hidden?: boolean } | null)?.hidden) return;
  win?.show();
  win?.focus();
  // 엔진의 알림을 눌러 열었으면 그 의뢰를 고른다
  const focus = focusFromArgv(argv);
  if (focus) send({ type: 'log', level: 'info', message: `focus:${focus}` });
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
  // 의뢰에 붙일 참고 자료 (결정 65). Windows 대화 상자는 파일과 폴더를 한 번에 고르지 못해 따로 부른다
  ipcMain.handle('hq:pickAttachments', async (_e, kind: 'file' | 'dir') => {
    const r = await dialog.showOpenDialog(win as BrowserWindow, {
      title: kind === 'dir' ? '붙일 폴더' : '붙일 파일',
      properties: [kind === 'dir' ? 'openDirectory' : 'openFile', 'multiSelections'],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('hq:openExternal', async (_e, url: string) => {
    if (!/^https?:\/\//.test(url)) return;
    await openExternal(url);
  });
  ipcMain.handle('hq:restartBackend', async () => {
    if (backend && !backend.exited) return;
    await connectBackend();
    if (!backend || backend.exited) throw new Error('백엔드를 시작하지 못했습니다');
  });
  // 쉬는 틈을 기다리지 않고 엔진을 지금 바꾼다: 도는 단계는 중단되고 새 엔진이 다시 한다
  ipcMain.handle('hq:restartEngineNow', async () => {
    if (!backend?.detached || backend.exited) return;
    restarting = true;
    await backend.callEngine('engine.stop', {});
  });
  focusAfterBoot = focusFromArgv(process.argv);
  // 점검·실험 실행(숨김, HQ_HOME)은 길드장의 시작 메뉴를 건드리지 않는다
  if (process.platform === 'win32' && !QUIET && !process.env.HQ_HOME) {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', ELECTRON_SHORTCUT);
    // 못 써도 앱은 그대로 연다 (작업 표시줄 아이콘만 Electron 것으로 보임)
    const r = ensureStartShortcut(lnk, startShortcut({ exe: process.execPath, appDir: app.getAppPath(), appId: APP_ID, toastClsid: TOAST_CLSID, icon: ICON_ICO }));
    if (r === 'failed') console.warn(`시작 메뉴 바로 가기를 쓰지 못했습니다: ${lnk}`);
    // 작업 표시줄 우클릭 메뉴와 알림의 앱 이름: 바로 가기 파일 이름(Electron) 대신 (shortcut-name.ts). 바로 가기를 쓴 뒤에 해야 시작 메뉴가 새 이름을 읽는다
    if (ensureShortcutName(lnk, APP_NAME) === 'failed') console.warn(`시작 메뉴 바로 가기 이름을 바꾸지 못했습니다: ${lnk}`);
  }
  ipcMain.handle('hq:windowPrefs', () => ({ closeAction: closeAction(), detached: backend?.detached === true }));
  ipcMain.handle('hq:setCloseAction', (_e, v: unknown) => {
    if (v !== 'quit' && v !== 'tray') throw new Error('창을 닫을 때의 동작은 quit, tray 중 하나입니다');
    setCloseAction(v);
  });
  createWindow();
  // 자식 엔진으로 열면 엔진을 기다리지 않고 이 앱의 트레이를 둔다 (엔진이 늦거나 뜨지 못해도 창을 닫으면 트레이로 숨게).
  // 엔진을 떼면 트레이는 엔진의 것이라 두지 않는다
  if (!wantsDetached(process.env)) createTray();
  await connectBackend();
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

