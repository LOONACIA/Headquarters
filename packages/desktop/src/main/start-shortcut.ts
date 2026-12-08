// Windows 시작 메뉴 바로 가기. 작업 표시줄 단추와 Windows 알림은 앱 ID(AppUserModelID)가 같은 시작 메뉴 바로 가기에서 아이콘과 이름을 가져온다.
// Electron은 알림을 처음 보낼 때 시작 메뉴에 "<exe 제품 이름>.lnk"(electron.exe면 Electron.lnk)를 만든다. 대상, 작업 폴더, 앱 ID, 알림 CLSID 가운데
// 하나라도 지금 것과 다르면 아이콘 없이 다시 쓴다. 아이콘과 인자는 보지 않는다 (electron v45 windows_toast_activator.cc의 EnsureShortcut).
// 그래서 이 바로 가기가 생긴 뒤로는 개발 실행(npm run desktop, hq app)이 Electron 아이콘으로 보였다.
// 앱을 켤 때 그 바로 가기에 Electron이 보는 값을 그대로 넣고 HQ 아이콘과 실행 인자를 더해 둔다. 그러면 Electron은 바로 가기를 다시 쓰지 않는다.
import path from 'node:path';
import { shell, type ShortcutDetails } from 'electron';

/** Electron이 쓰는 바로 가기 이름: electron.exe의 제품 이름 */
export const ELECTRON_SHORTCUT = 'Electron.lnk';

/** 바로 가기에 둘 값. exe: electron.exe, appDir: 데스크톱 앱 폴더 (바로 가기로 열면 HQ가 뜨게) */
export function startShortcut(o: { exe: string; appDir: string; appId: string; toastClsid: string; icon: string }): ShortcutDetails {
  return {
    target: o.exe,
    // Electron이 바로 가기를 맞는 것으로 보려면 작업 폴더가 exe 폴더여야 한다
    cwd: path.dirname(o.exe),
    args: `"${o.appDir}"`,
    description: 'Headquarters — 길드 본부',
    icon: o.icon,
    iconIndex: 0,
    appUserModelId: o.appId,
    toastActivatorClsid: o.toastClsid,
  };
}

const samePath = (a: string | undefined, b: string | undefined) => path.normalize(a ?? '').toLowerCase() === path.normalize(b ?? '').toLowerCase();
const sameClsid = (a: string | undefined, b: string | undefined) => (a ?? '').replace(/[{}]/g, '').toLowerCase() === (b ?? '').replace(/[{}]/g, '').toLowerCase();

/** 바로 가기를 want로 맞춘다. 이미 같으면 쓰지 않는다 (켤 때마다 시작 메뉴를 건드리지 않게) */
export function ensureStartShortcut(lnk: string, want: ShortcutDetails): 'created' | 'updated' | 'unchanged' | 'failed' {
  let cur: ShortcutDetails | null = null;
  try {
    cur = shell.readShortcutLink(lnk);
  } catch {
    // 없거나 읽지 못함: 새로 쓴다
  }
  const same =
    cur &&
    samePath(cur.target, want.target) &&
    samePath(cur.cwd, want.cwd) &&
    (cur.args ?? '') === want.args &&
    (cur.description ?? '') === want.description &&
    samePath(cur.icon, want.icon) &&
    (cur.iconIndex ?? 0) === (want.iconIndex ?? 0) &&
    (cur.appUserModelId ?? '').toLowerCase() === (want.appUserModelId ?? '').toLowerCase() &&
    sameClsid(cur.toastActivatorClsid, want.toastActivatorClsid);
  if (same) return 'unchanged';
  try {
    return shell.writeShortcutLink(lnk, cur ? 'replace' : 'create', want) ? (cur ? 'updated' : 'created') : 'failed';
  } catch {
    return 'failed';
  }
}
