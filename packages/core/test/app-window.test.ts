// 데스크톱 앱 첫 화면: 엔진 흐름(가짜 찍기)과 진짜 창 찍기(Windows)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppWindowError, captureAppWindow, git, type AppWindowDriver, type CaptureAppWindowOptions } from '@hq/core';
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

  it('설정하지 않은 거래처는 찍지 않고 프롬프트에도 없다', async () => {
    const win = fakeWindow('ok');
    const h = harness({}, {}, undefined, { appWindow: win });
    const run = h.engine.createRun('sample', '장바구니에 전체 수량을 세는 itemCount를 추가해 줘');
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    expect(win.calls).toHaveLength(0);
    expect(h.claude.requests[0]?.prompt).not.toContain('첫 화면 스크린샷');
    expect(h.agy.requests[0]?.prompt).not.toContain('앱 첫 화면');
  }, 60_000);
});

// 진짜 창: PowerShell WinForms 창을 띄워 찍는다. 띄운 프로세스가 남지 않는지도 본다
describe.runIf(process.platform === 'win32')('데스크톱 앱 첫 화면 (진짜 창)', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-창-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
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
    const form = `powershell -NoProfile -Command "Set-Content -Path '${pidFile}' -Value $PID; Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = 'HQ 시험 창'; $f.Width = 420; $f.Height = 300; [void]$f.ShowDialog()"`;
    const shot = await captureAppWindow(opts('form', form));
    expect(shot.title).toBe('HQ 시험 창');
    expect(shot.width).toBeGreaterThan(300);
    expect(shot.height).toBeGreaterThan(200);
    expect(shot.blank).toBe(false);
    expect(readFileSync(shot.file).subarray(0, 8).equals(PNG_HEAD)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(() => process.kill(pid, 0)).toThrow();
  }, 60_000);

  it('창을 띄우기 전에 끝나면 종료 코드와 출력을 알린다', async () => {
    await expect(captureAppWindow(opts('exit', 'echo missing config & exit 3'))).rejects.toThrow(/창을 띄우기 전에 끝났습니다 \(종료 코드 3\)[\s\S]*missing config/);
  }, 60_000);

  it('시간 안에 창이 나타나지 않으면 끄고 알린다', async () => {
    await expect(captureAppWindow(opts('slow', 'ping -n 30 127.0.0.1 >nul', 3_000))).rejects.toThrow(/3초 안에 앱 창이 나타나지 않았습니다/);
  }, 60_000);
});
