// 시작 메뉴 바로 가기의 보이는 이름. 작업 표시줄 우클릭 메뉴, 시작 메뉴, 알림의 앱 이름은 창의 relaunchDisplayName이 아니라
// 앱 ID가 같은 시작 메뉴 바로 가기의 이름을 따른다. 그 바로 가기 파일 이름은 Electron이 exe 제품 이름(Electron.lnk)으로 정하고,
// 이름을 바꾸면 Electron이 Electron.lnk를 다시 만든다 (start-shortcut.ts). 그래서 파일은 두고 같은 폴더 desktop.ini의
// [LocalizedFileNames]에 보이는 이름을 둔다. Windows가 "File Explorer.lnk"를 "파일 탐색기"로 보이는 방법과 같다.
// electron을 import하지 않는다 (Node로 바로 돌려 볼 수 있게).
import fs from 'node:fs';
import path from 'node:path';

/** desktop.ini 글에서 [LocalizedFileNames]의 file을 name으로 둔다. 이미 그렇다면 null. 다른 줄은 그대로 둔다 */
export function withLocalizedName(text: string, file: string, name: string): string | null {
  const eol = text.includes('\r\n') || !text.includes('\n') ? '\r\n' : '\n';
  const entry = `${file}=${name}`;
  const lines = text.split(/\r?\n/);
  const head = lines.findIndex((l) => /^\s*\[LocalizedFileNames\]\s*$/i.test(l));
  if (head < 0) return `${text === '' || /\n$/.test(text) ? text : text + eol}[LocalizedFileNames]${eol}${entry}${eol}`;
  let end = lines.findIndex((l, i) => i > head && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  for (let i = head + 1; i < end; i++) {
    const line = lines[i]!;
    const eq = line.indexOf('=');
    if (eq < 0 || line.slice(0, eq).trim().toLowerCase() !== file.toLowerCase()) continue;
    if (line.slice(eq + 1).trim() === name) return null;
    lines[i] = entry;
    return lines.join(eol);
  }
  lines.splice(head + 1, 0, entry);
  return lines.join(eol);
}

/**
 * 바로 가기 lnk가 시작 메뉴·작업 표시줄에 name으로 보이게 한다. 바꿨으면 바로 가기의 수정 시각을 건드려 시작 메뉴가 다시 읽게 한다.
 * 시작 메뉴는 desktop.ini를 한동안 기억하므로 새 이름이 몇 분 늦게 보일 수 있다 (2026-12-08 시험: 줄을 빼고 바로 가기를 다시 만들어도 10초 넘게 예전 이름).
 * desktop.ini의 인코딩(Windows가 만든 것은 BOM 있는 UTF-16LE)과 다른 줄은 그대로 둔다. BOM 없는 파일은 ANSI로 보고 바이트를 그대로 둔다
 * (그래서 이때 name은 ASCII여야 한다).
 */
export function ensureShortcutName(lnk: string, name: string): 'updated' | 'unchanged' | 'failed' {
  const ini = path.join(path.dirname(lnk), 'desktop.ini');
  try {
    let raw: Buffer | null = null;
    try {
      raw = fs.readFileSync(ini);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const utf16 = !raw || (raw[0] === 0xff && raw[1] === 0xfe);
    const utf8 = !!raw && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
    const enc: BufferEncoding = utf16 ? 'utf16le' : utf8 ? 'utf8' : 'latin1';
    const bom = utf16 ? Buffer.from([0xff, 0xfe]) : utf8 ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0);
    const text = raw ? raw.subarray(bom.length).toString(enc) : '';
    const next = withLocalizedName(text, path.basename(lnk), name);
    if (next === null) return 'unchanged';
    const out = Buffer.concat([bom, Buffer.from(next, enc)]);
    // desktop.ini는 숨김·시스템 파일이라 새로 만들기(w)로 열면 Windows가 거부한다. 있는 파일은 r+로 열어 비우고 쓴다
    const fd = fs.openSync(ini, raw ? 'r+' : 'w');
    try {
      fs.ftruncateSync(fd, 0);
      fs.writeSync(fd, out, 0, out.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (fs.existsSync(lnk)) {
      const now = new Date();
      fs.utimesSync(lnk, now, now);
    }
    return 'updated';
  } catch {
    return 'failed';
  }
}
