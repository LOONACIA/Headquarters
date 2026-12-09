// 화면이 없을 때 엔진이 띄우는 Windows 알림 (docs/engine-detach.md 3.5절, 설계 결정 59).
// Electron 없이 Windows PowerShell(5.1)의 WinRT로 ToastNotificationManager에 화면의 앱 ID로 보낸다.
// 앱 ID는 시작 메뉴 바로 가기가 갖고 있어(desktop/src/main/start-shortcut.ts) 알림에 HQ 이름과 아이콘이 붙는다.
// 누르면 화면이 등록한 프로토콜 주소를 연다(activationType protocol): 앱이 꺼져 있어도 HQ가 열린다.
// 기본 활성화(COM)는 Electron이 등록한 활성기가 앱 폴더 없이 electron.exe만 띄워 HQ가 아니라 빈 Electron이 열린다.
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { NoticeTemplates } from './protocol/attention.js';

/** 화면이 글 틀을 맡기지 않았을 때(한 번도 붙지 않음)의 엔진 말 */
export const ENGINE_NOTICE_TEMPLATES: NoticeTemplates = {
  'gate:design': { title: '설계 결재 대기 · {title}', body: '설계를 보고 승인하거나 수정을 요청하세요.' },
  'gate:final': { title: '최종 결재 대기 · {title}', body: '결과를 보고 머지하거나 PR을 만드세요.' },
  'gate:escalation': { title: '사람 호출 · {title}', body: '에이전트가 스스로 풀지 못했습니다. 다음에 할 일을 골라 주세요.', reasonBody: '{reason}' },
  done: { title: '완료 · {title}', body: '끝났습니다.', reasonBody: '{reason}' },
  delivered: { title: 'PR을 만듦 · {title}', body: 'PR이 머지되면 완료입니다.' },
  returned: { title: 'PR이 닫힘 · {title}', body: 'PR이 머지되지 않고 닫혔습니다.' },
  cancelled: { title: '세션이 취소함 · {title}', body: '결재를 위임받은 세션이 취소했습니다.', reasonBody: '근거: {reason}' },
  failed: { title: '실패 · {title}', body: '기록을 확인해 주세요.', reasonBody: '{reason}' },
  paused: { title: '사용 한도로 멈춤 · {title}', body: '언제 풀리는지 몰라 저절로 이어 가지 않습니다. 한도가 풀리면 이어 가세요. 맡을 수 있는 다른 에이전트가 있으면 지금 맡길 수도 있습니다.' },
};

const XML_ESC: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' };
/** XML 1.0에 못 쓰는 문자(탭·줄바꿈을 뺀 제어 문자, 짝 없는 서로게이트 등): 에이전트 오류 글의 ANSI 색 코드가 까닭에 들어오면 LoadXml이 알림째 거부한다 */
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const ANSI = /\u001B\[[0-9;?]*[ -\/]*[@-~]/g;
const xmlEscape = (s: string): string => s.replace(ANSI, '').replace(XML_INVALID, '').replace(/[<>&"']/g, (c) => XML_ESC[c] ?? c);

export interface Toast {
  /** 화면의 앱 ID (AppUserModelID) */
  appId: string;
  title: string;
  body: string;
  /** 누르면 열 주소 */
  launch: string;
  silent: boolean;
}

export function toastXml(t: Toast): string {
  return (
    `<toast activationType="protocol" launch="${xmlEscape(t.launch)}">` +
    `<visual><binding template="ToastGeneric"><text>${xmlEscape(t.title)}</text><text>${xmlEscape(t.body)}</text></binding></visual>` +
    `${t.silent ? '<audio silent="true"/>' : ''}</toast>`
  );
}

/**
 * PowerShell 명령. 글은 base64(UTF-8)로 넣어 따옴표·한글 문제를 피한다.
 * show가 false면 알림을 만들기만 하고 띄우지 않는다 (WinRT 형식과 XML을 길드장 화면에 띄우지 않고 확인할 때)
 */
export function toastScript(t: Toast, show = true): string {
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
  return [
    "$ErrorActionPreference = 'Stop'",
    // 진행 표시가 표준 오류에 CLIXML로 섞이지 않게. 오류는 글 한 줄로 (UTF-8)
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'try {',
    '$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
    '$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]',
    'function D($s) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }',
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
    `$x.LoadXml((D '${b64(toastXml(t))}'))`,
    '$t = New-Object Windows.UI.Notifications.ToastNotification $x',
    `$n = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier((D '${b64(t.appId)}'))`,
    show ? '$n.Show($t)' : "Write-Output 'built'",
    '} catch { [Console]::Out.WriteLine($_.Exception.Message); exit 1 }',
  ].join('\n');
}

/** Windows PowerShell 5.1 (pwsh 7은 WinRT 형식을 쓰지 못한다) */
const powershell = (): string => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** 알림을 띄운다 (show가 false면 만들기만). 실패하면 까닭과 함께 거부 */
export function showToast(t: Toast, show = true): Promise<string> {
  // -EncodedCommand는 UTF-16LE라 한글이 코드 페이지를 타지 않는다
  const encoded = Buffer.from(toastScript(t, show), 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const p = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`종료 코드 ${code}: ${(out || err).replace(/\s+/g, ' ').trim().slice(0, 300)}`))));
  });
}
