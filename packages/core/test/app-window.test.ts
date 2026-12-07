// 데스크톱 앱 첫 화면: 엔진 흐름(가짜 찍기)과 진짜 창 찍기(Windows, 느림, HQ_SLOW=1)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppWindowError, captureAppWindow, git, retryOnVisible, type AppWindowDriver, type CaptureAppWindowOptions } from '@hq/core';
import { harness } from './harness.js';

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fakeWindow(result: 'ok' | Error): AppWindowDriver & { calls: CaptureAppWindowOptions[] } {
  const calls: CaptureAppWindowOptions[] = [];
  return {
    calls,
    capture: async (o) => {
      calls.push(o);
      if (result instanceof Error) throw result;
      mkdirSync(path.dirname(o.outFile), { recursive: true });
      writeFileSync(o.outFile, PNG_HEAD);
      return { file: o.outFile, title: '독서 노트', width: 806, height: 513, readyMs: 840, blank: false };
    },
  };
}

describe('데스크톱 앱 첫 화면 (엔진)', () => {
  it('감정 전에 작업 사본에서 앱을 띄워 찍고, 감정사와 감정서에 그림을 넘긴다', async () => {
    const win = fakeWindow('ok');
    const h = harness({}, { desktopApp: { command: 'dotnet run --project src/App --no-build' } }, undefined, { appWindow: win });
    const run = h.engine.createRun('sample', '장바구니에 전체 수량을 세는 itemCount를 추가해 줘');
    await h.engine.advance(run.id);
    // 설계자에게: 첫 화면은 review 기준으로 쓰라고 알린다
    expect(h.claude.requests[0]?.prompt).toContain('첫 화면 스크린샷');
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    expect(await h.engine.advance(run.id)).toMatchObject({ gate: 'final' });

    const r = h.store.getRun(run.id)!;
    expect(win.calls).toHaveLength(1);
    expect(win.calls[0]).toMatchObject({ command: 'dotnet run --project src/App --no-build', cwd: r.worktreePath, timeoutMs: 60_000 });
    const shot = win.calls[0]!.outFile;
    expect(shot.startsWith(h.engine.paths.run(run.id).root)).toBe(true);
    // 앱 데이터 폴더 환경 변수는 run 폴더 안의 빈 폴더 (환경 변수를 직접 읽는 앱만 따른다)
    const env = win.calls[0]!.env ?? {};
    for (const key of ['APPDATA', 'LOCALAPPDATA']) {
      expect(env[key]?.startsWith(h.engine.paths.run(run.id).root)).toBe(true);
      expect(existsSync(env[key] as string)).toBe(true);
    }

    const prompt = h.agy.requests[0]?.prompt ?? '';
    expect(prompt).toContain('## 앱 첫 화면');
    expect(prompt).toContain(shot);
    expect(prompt).toContain('창 제목 "독서 노트", 806×513');

    const report = JSON.parse(git(r.worktreePath as string, 'show', `HEAD:${r.runDir}/report-1.json`));
    expect(report.window).toMatchObject({ command: 'dotnet run --project src/App --no-build', title: '독서 노트', width: 806, height: 513, blank: false });
    // 감정서는 저장소에 커밋되므로 run 폴더 기준 상대 경로
    expect(report.window.screenshot).toMatch(/^e2e\/round-1\/window-s\d+\.png$/);
    expect(existsSync(path.join(h.engine.paths.run(run.id).root, report.window.screenshot))).toBe(true);

    const states = h.events.flatMap((e) => (e.type === 'app.window' ? [e.state] : []));
    expect(states).toEqual(['starting', 'captured']);
  }, 60_000);

  it('창을 찍지 못하면 이유를 감정사에게 넘기고 감정은 계속한다', async () => {
    const win = fakeWindow(new AppWindowError('앱이 창을 띄우기 전에 끝났습니다 (종료 코드 3)\n--- 앱 출력 끝부분 ---\nUnhandled exception. System.IO.FileNotFoundException'));
    const h = harness({}, { desktopApp: { command: 'App.exe' } }, undefined, { appWindow: win });
    const run = h.engine.createRun('sample', '장바구니에 전체 수량을 세는 itemCount를 추가해 줘');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    expect(await h.engine.advance(run.id)).toMatchObject({ gate: 'final' });

    const prompt = h.agy.requests[0]?.prompt ?? '';
    expect(prompt).toContain('## 앱 첫 화면 (찍지 못함)');
    expect(prompt).toContain('FileNotFoundException');
    const r = h.store.getRun(run.id)!;
    const report = JSON.parse(git(r.worktreePath as string, 'show', `HEAD:${r.runDir}/report-1.json`));
    expect(report.window.error).toContain('종료 코드 3');
    expect(report.window.screenshot).toBeUndefined();
    expect(h.events.some((e) => e.type === 'app.window' && e.state === 'failed' && e.detail?.includes('종료 코드 3'))).toBe(true);
  }, 60_000);
});

// 실행기형 명령: 실행기가 앱을 떼어 띄우고 곧바로 끝난다 (Squirrel `Update.exe --processStart`처럼).
// 앱은 창 없는 콘솔 프로세스라 화면에 창이 뜨지 않는다 (npm test에서 돈다)
describe.runIf(process.platform === 'win32')('데스크톱 앱 첫 화면: 실행기형 명령 (Windows)', () => {
  it('실행기가 끝나도 앱이 끝난 것으로 보지 않고, 찍기가 끝나면 그 앱을 끈다', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-창-'));
    const appPid = () => (existsSync(path.join(dir, 'app.pid')) ? Number(readFileSync(path.join(dir, 'app.pid'), 'utf8')) : 0);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    writeFileSync(path.join(dir, 'launch.mjs'), `import { spawn } from 'node:child_process';\nspawn(process.execPath, ['app.mjs'], { detached: true, stdio: 'ignore' }).unref();\n`);
    writeFileSync(path.join(dir, 'app.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync('app.pid', String(process.pid));\nsetTimeout(() => {}, 60000);\n`);
    try {
      // 창이 없는 앱이라 시간 초과가 맞다 ("창을 띄우기 전에 끝났습니다"가 아니라)
      const o = { command: 'node launch.mjs', cwd: dir, outFile: path.join(dir, 'shot.png'), logFile: path.join(dir, 'app.log'), timeoutMs: 3_000, settleMs: 200 };
      await expect(captureAppWindow(o)).rejects.toThrow(/3초 안에 앱 창이 나타나지 않았습니다/);
      expect(appPid()).toBeGreaterThan(0);
      expect(alive(appPid())).toBe(false);
    } finally {
      // 실패해서 앱이 남았으면 끄고, 끝나기를 기다린 뒤 폴더를 지운다
      const pid = appPid();
      if (pid && alive(pid)) process.kill(pid);
      for (let i = 0; i < 50 && pid && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 60_000);
});

// 숨은 데스크톱에서 찍은 것을 보이는 화면에서 다시 찍는 것은 WPF 창일 때만이다. 다른 앱을 다시 찍으면 길드장 화면에 창이 뜨고 앱이 두 번 돈다.
// WPF는 그림과 상관없이 다시 찍는다 (하드웨어로 그리는 WPF는 숨은 데스크톱에서 그리지 않는데, 유리 틀이면 화소로 가릴 수 없다)
describe('보이는 화면에서 다시 찍기 (retryOnVisible)', () => {
  it('숨은 데스크톱의 WPF 창이고 숨긴 실행이 아닐 때만, 내용 칸과 상관없이', () => {
    const base = { file: 'x.png', title: '', width: 400, height: 300, readyMs: 0, blank: false };
    for (const desktop of ['hidden', 'visible', undefined] as const) {
      for (const wpf of [true, undefined]) {
        for (const contentBlank of [true, undefined]) {
          for (const fallBack of [undefined, true, false]) {
            const shot = { ...base, ...(desktop ? { desktop } : {}), ...(wpf ? { wpf } : {}), ...(contentBlank ? { contentBlank } : {}) };
            expect(retryOnVisible(shot, fallBack), JSON.stringify({ desktop, wpf, contentBlank, fallBack })).toBe(desktop === 'hidden' && wpf === true && fallBack !== false);
          }
        }
      }
    }
  });
});

// 진짜 창: PowerShell WinForms 창을 띄워 찍는다. 띄운 프로세스가 남지 않는지도 본다
// 느려서(PowerShell, 처음엔 도우미 컴파일) npm test에서는 돌지 않는다 (HQ_SLOW=1일 때만).
// 창은 숨은 데스크톱에서 찍혀 화면에 뜨지 않는다. WPF를 보이는 화면에서 다시 찍는 시험만 창을 띄워서 HQ_SLOW_VISIBLE=1일 때만 돈다
describe.runIf(process.platform === 'win32' && !!process.env.HQ_SLOW)('데스크톱 앱 첫 화면 (진짜 창, HQ_SLOW=1)', () => {
  // 건너뛸 때도 describe 본문은 돌므로 폴더는 beforeAll에서 만든다
  let dir = '';
  beforeAll(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'hq-창-'))));
  afterAll(() => void (dir && rmSync(dir, { recursive: true, force: true })));
  const opts = (name: string, command: string, timeoutMs = 30_000): CaptureAppWindowOptions => ({
    command,
    cwd: dir,
    outFile: path.join(dir, `${name}.png`),
    logFile: path.join(dir, `${name}.log`),
    timeoutMs,
    settleMs: 500,
  });

  it('창이 뜨면 찍고 프로세스 트리를 끈다', async () => {
    const pidFile = path.join(dir, 'pid.txt');
    const form = `powershell -NoProfile -Command "Set-Content -Path '${pidFile}' -Value $PID; Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = 'HQ 시험 창'; $f.Width = 420; $f.Height = 300; $d = New-Object System.Windows.Forms.Panel; $d.BackColor = 'Black'; $d.Width = 2; $d.Height = 2; $d.Left = 11; $d.Top = 7; $f.Controls.Add($d); [System.Windows.Forms.Application]::Run($f)"`;
    const shot = await captureAppWindow(opts('form', form));
    expect(shot.title).toBe('HQ 시험 창');
    expect(shot.width).toBeGreaterThan(300);
    expect(shot.height).toBeGreaterThan(200);
    expect(shot.blank).toBe(false);
    // 길드장 화면이 아니라 숨은 데스크톱에서 찍었다 (도우미가 데스크톱을 못 만들면 보이는 화면에서 찍혀 이것만 실패한다)
    expect(shot.desktop).toBe('hidden');
    expect(shot.fellBack).toBeUndefined();
    // 내용 칸에 2×2 점 하나뿐인 폼도 그려진 것으로 본다. 격자 점 몇 개만 보던 판정은 글씨 획을 놓쳐 글씨만 있는 폼을 한 색으로 봤다
    // (점은 그 격자 사이에 둔다: 판정을 격자로 되돌리면 이 시험이 실패한다)
    expect(shot.contentBlank).toBeUndefined();
    expect(readFileSync(shot.file).subarray(0, 8).equals(PNG_HEAD)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(() => process.kill(pid, 0)).toThrow();
  }, 60_000);

  // before: 창을 만들기 전 (렌더링 방식), setup: 창을 만든 뒤 내용 전 (유리 틀 등)
  const wpfWith = (title: string, setup = '', before = '') =>
    `powershell -NoProfile -Command "Add-Type -AssemblyName PresentationFramework; ${before} $w = New-Object System.Windows.Window; $w.Title = '${title}'; $w.Width = 420; $w.Height = 300; ${setup} $t = New-Object System.Windows.Controls.TextBlock; $t.Text = '첫 화면'; $t.FontSize = 32; $t.Background = 'Orange'; $w.Content = $t; [void]$w.ShowDialog()"`;
  const wpf = wpfWith('HQ WPF 창');

  // 아래는 모두 숨긴 실행(fallBack: false)으로 찍는다: 판정이 틀려도 보이는 화면에서 다시 띄우지 않는다. 다시 띄울지는 retryOnVisible 시험이 지킨다
  it('숨긴 실행이면 WPF 창도 다시 띄우지 않는다. WPF 창인지는 그림과 상관없이 알린다 (유리 틀, 소프트웨어 렌더링)', async () => {
    const shot = await captureAppWindow({ ...opts('wpf-hidden', wpf), settleMs: 1_500, fallBack: false });
    expect(shot.title).toBe('HQ WPF 창');
    expect(shot.desktop).toBe('hidden');
    expect(shot.wpf).toBe(true);
    // 하드웨어로 그리는 WPF는 숨은 데스크톱에서 그리지 않는다
    expect(shot.contentBlank).toBe(true);
    expect(shot.fellBack).toBeUndefined();
    const glass = '$c = New-Object System.Windows.Shell.WindowChrome; $c.CaptionHeight = 32; $c.GlassFrameThickness = New-Object System.Windows.Thickness -1; [System.Windows.Shell.WindowChrome]::SetWindowChrome($w, $c);';
    const software = "[System.Windows.Media.RenderOptions]::ProcessRenderMode = 'SoftwareOnly';";
    // 유리 틀: DWM이 창 단추를 내용 칸에 그려 한 색이 아니다. 소프트웨어 렌더링: 숨은 데스크톱에서도 그린다. 둘 다 WPF로 알린다
    for (const [name, command] of [
      ['wpf-glass', wpfWith('HQ WPF 유리', glass)],
      ['wpf-software', wpfWith('HQ WPF 소프트웨어', '', software)],
    ] as const) {
      const g = await captureAppWindow({ ...opts(name, command), settleMs: 1_500, fallBack: false });
      expect(g.desktop, name).toBe('hidden');
      expect(g.wpf, name).toBe(true);
    }
  }, 90_000);

  it('WPF가 아닌 창: 빈 WinForms 폼은 내용 칸이 한 색, 레이어 WPF 창(숨은 데스크톱에서도 그림)은 WPF로 치지 않는다', async () => {
    const empty = `powershell -NoProfile -Command "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = 'HQ 빈 폼'; $f.Width = 420; $f.Height = 300; [System.Windows.Forms.Application]::Run($f)"`;
    const form = await captureAppWindow({ ...opts('form-empty', empty), fallBack: false });
    expect(form.contentBlank).toBe(true);
    expect(form.wpf).toBeUndefined();
    const layered = await captureAppWindow({ ...opts('wpf-layered', wpfWith('HQ WPF 레이어', "$w.WindowStyle = 'None'; $w.AllowsTransparency = $true;")), settleMs: 1_500, fallBack: false });
    expect(layered.wpf).toBeUndefined();
    expect(layered.contentBlank).toBeUndefined();
  }, 60_000);

  it.runIf(!!process.env.HQ_SLOW_VISIBLE)('숨은 데스크톱에서 그리지 않는 WPF 창은 보이는 화면에서 다시 찍는다 (창이 뜸)', async () => {
    const shot = await captureAppWindow({ ...opts('wpf', wpf), settleMs: 1_500 });
    expect(shot.title).toBe('HQ WPF 창');
    expect(shot.desktop).toBe('visible');
    expect(shot.fellBack).toBe(true);
    expect(readFileSync(path.join(dir, 'wpf.log'), 'utf8')).toContain('보이는 화면에서 다시 띄웁니다');
  }, 90_000);

  it('창을 띄우기 전에 끝나면 종료 코드와 출력을 알린다', async () => {
    await expect(captureAppWindow(opts('exit', 'echo missing config & exit 3'))).rejects.toThrow(/창을 띄우기 전에 끝났습니다 \(종료 코드 3\)[\s\S]*missing config/);
  }, 60_000);

  // Store판 Python처럼 작업 개체를 빠져나간 앱은 작업 개체를 끄는 것으로 끝나지 않는다. 숨은 데스크톱에 남으면 길드장이 보지도 닫지도 못한다.
  // 흉내: 부모가 자식 PowerShell을 CREATE_BREAKAWAY_FROM_JOB으로 띄우고, 자식의 폼이 뜨면(PID를 적음) 부모는 끝난다
  it('작업 개체를 빠져나간 앱도 숨은 데스크톱에 창이 있으면 끝날 때 끈다', async () => {
    const pidFile = path.join(dir, 'escaped.txt');
    const form = ['param([string]$PidFile)', 'Add-Type -AssemblyName System.Windows.Forms', '$f = New-Object System.Windows.Forms.Form', "$f.Text = 'HQ escaped'", '$f.Add_Shown({ Set-Content -Path $PidFile -Value $PID })', '[System.Windows.Forms.Application]::Run($f)'];
    const escape = [
      'param([string]$PidFile)',
      "Add-Type -TypeDefinition @'",
      'using System;',
      'using System.Runtime.InteropServices;',
      'public static class Escape {',
      '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]',
      '  struct StartupInfo { public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }',
      '  [StructLayout(LayoutKind.Sequential)]',
      '  struct ProcessInfo { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }',
      '  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
      '  static extern bool CreateProcessW(string app, System.Text.StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref StartupInfo si, out ProcessInfo pi);',
      '  public static int Start(string cmd) {',
      '    StartupInfo si = new StartupInfo();',
      '    si.cb = Marshal.SizeOf(typeof(StartupInfo));',
      '    ProcessInfo pi;',
      '    if (!CreateProcessW(null, new System.Text.StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, 0x01000000 | 0x08000000, IntPtr.Zero, null, ref si, out pi)) return 0;',
      '    return pi.dwProcessId;',
      '  }',
      '}',
      "'@",
      `if (-not [Escape]::Start('powershell -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $PSScriptRoot 'form.ps1') + '" -PidFile "' + $PidFile + '"')) { exit 2 }`,
      'for ($i = 0; $i -lt 150 -and -not (Test-Path $PidFile); $i++) { Start-Sleep -Milliseconds 100 }',
    ];
    writeFileSync(path.join(dir, 'form.ps1'), form.join('\r\n'));
    writeFileSync(path.join(dir, 'escape.ps1'), escape.join('\r\n'));
    const escaped = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : 0);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      const command = `powershell -NoProfile -ExecutionPolicy Bypass -File "${path.join(dir, 'escape.ps1')}" -PidFile "${pidFile}"`;
      await expect(captureAppWindow({ ...opts('escape', command), settleMs: 300, fallBack: false })).rejects.toThrow(/창을 띄우기 전에 끝났습니다 \(종료 코드 0\)/);
      // 빠져나가서 폼을 띄웠다 (흉내가 됐는지)
      expect(escaped()).toBeGreaterThan(0);
      for (let i = 0; i < 30 && alive(escaped()); i++) await new Promise((r) => setTimeout(r, 100));
      expect(alive(escaped())).toBe(false);
    } finally {
      if (escaped() && alive(escaped())) process.kill(escaped());
    }
  }, 60_000);

  it('시간 안에 창이 나타나지 않으면 끄고 알린다', async () => {
    await expect(captureAppWindow(opts('slow', 'ping -n 30 127.0.0.1 >nul', 3_000))).rejects.toThrow(/3초 안에 앱 창이 나타나지 않았습니다/);
  }, 60_000);
});
