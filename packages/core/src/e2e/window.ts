// 데스크톱 앱 첫 화면 찍기 (감정용).
// - 프로젝트 설정의 실행 명령을 worktree에서 띄우고, 그 프로세스들이 띄운 가장 큰 창이 나타나면
//   잠시 기다렸다가(로딩) PrintWindow로 찍은 뒤 모두 끈다.
// - 명령은 Windows 작업 개체 안에서 띄운다(win-job.ts). 실행기(Update.exe --processStart)가 앱을 띄우고 곧바로 끝나도
//   앱이 작업 개체에 들어 그 창을 찾고, 끝나면 함께 끈다. 도우미를 준비하지 못하면 전처럼 부모·자식 연결로 찾는다.
// - 앱은 숨은 데스크톱(win-job.ts HQ_JOB_DESKTOP)에서 띄운다. 길드장 화면에 창이 뜨지 않고 포커스도 가져가지 않는다.
//   PrintWindow(PW_RENDERFULLCONTENT)는 다른 데스크톱의 창도 찍는다 (WinForms·Win32·Electron으로 확인).
//   WPF는 입력을 받는 데스크톱이 아니면 그리지 않아 내용 칸이 한 색으로 나온다: WPF 창(창 클래스 HwndWrapper[)이고 내용 칸의 모든 점이
//   한 색이면 보이는 화면에서 다시 띄워 찍는다. 숨긴 실행(점검)에서는 다시 띄우지 않는다(fallBack: false).
//   다른 앱은 첫 화면이 정말 한 색일 수 있어(빈 폼, 로딩 화면) 다시 띄우지 않고 그대로 둔다(기록에 "내용 칸이 한 색").
//   도우미가 없으면 처음부터 보이는 화면에서 띄운다.
// - 웹 앱의 E2E와 달리 조작은 하지 않는다. 감정사가 화면 배치·문구·잘림을 볼 수 있게 첫 화면만 준다.
// - 창을 띄우기 전에 앱이 끝나면 출력 끝부분을 오류에 담는다 (시작하자마자 죽는 것도 결함이다).
// - Windows 전용이다 (user32 PrintWindow). 다른 OS에서는 오류로 알린다.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cleanEnv, killTree } from '../proc.js';
import { decodeOutput, LineDecoder } from '../text.js';
import { type AppExit, type JobLauncher, jobLauncher, spawnAppCommand } from '../win-job.js';

export class AppWindowError extends Error {
  override name = 'AppWindowError';
}

export interface AppWindowShot {
  /** 찍은 PNG */
  file: string;
  title: string;
  width: number;
  height: number;
  /** 실행부터 창이 나타날 때까지 */
  readyMs: number;
  /** 화면이 한 가지 색뿐 (찍기가 안 됐을 수 있음) */
  blank: boolean;
  /** 찍은 곳: hidden은 화면에 보이지 않는 새 데스크톱, visible은 사람이 보는 화면 (가짜 찍기는 없음) */
  desktop?: 'hidden' | 'visible';
  /** 숨은 데스크톱에서 내용이 그려지지 않아 보이는 화면에서 다시 찍었다 */
  fellBack?: boolean;
  /**
   * 내용 칸(제목 줄·테두리 안)이 한 가지 색이다: 첫 화면이 정말 비었거나, 숨은 데스크톱에서 그리지 않는 앱(하드웨어로 그리는 WPF).
   * 숨은 데스크톱의 WPF 유리 틀 창(WindowChrome의 GlassFrameThickness)은 DWM이 그린 창 단추 띠 아래만 본다
   */
  contentBlank?: boolean;
}

export interface CaptureAppWindowOptions {
  command: string;
  cwd: string;
  /** 찍은 그림을 둘 PNG 경로 */
  outFile: string;
  /** 앱 출력 로그 */
  logFile: string;
  /** 창이 나타나기를 기다리는 시간 */
  timeoutMs: number;
  /** 창이 나타난 뒤 내용이 그려지기를 기다리는 시간 */
  settleMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  /** 처음부터 보이는 화면에서 띄운다 (기본은 숨은 데스크톱) */
  visible?: boolean;
  /**
   * 숨은 데스크톱에서 그려지지 않은 WPF 창을 보이는 화면에서 다시 띄워 찍는다 (기본 true).
   * false는 숨긴 실행이다: 다시 띄우지 않고, 숨은 데스크톱에서 띄울 수 없으면(도우미가 없거나 데스크톱을 만들지 못함) 앱을 띄우지 않고 실패한다
   */
  fallBack?: boolean;
}

export interface AppWindowDriver {
  capture(o: CaptureAppWindowOptions): Promise<AppWindowShot>;
}

const TAIL = 4000;

// 작업 개체(-Job) 안의 프로세스, 작업 개체가 없으면 루트 프로세스의 자손(만든 시각이 루트 뒤인 것만: PID 재사용 방지)이
// 띄운 창 가운데 보이고, 최소화되지 않고, 다른 창에 딸리지 않은 가장 큰 창. DPI를 인식해야 배율을 쓰는 화면에서 창이 잘리지 않는다.
// 작업 개체면 루트는 작업 개체 도우미이고, 도우미는 작업 개체가 빌 때 끝난다. 작업 개체는 띄운 쪽(Node)이 끈다.
// 작업 개체가 없으면 끝날 때 같은 트리의 살아 있는 프로세스를 끈다 (start로 띄워 부모가 먼저 끝난 앱도).
// Desktop이 있으면 그 숨은 데스크톱도 찾는다 (도우미가 아직 만들지 않았으면 다음 바퀴에 다시 연다). 찍은 창이 어디 있었는지(hidden)와
// 내용 칸(제목 줄·테두리 밖)이 한 가지 색인지(contentBlank, 모든 점. 숨은 데스크톱의 WPF 유리 틀 창은 DWM 창 단추 띠 아래만), WPF 창인지(wpf, 레이어 창 빼고)를
// 함께 돌려준다: 숨은 데스크톱에서 그리지 않는 앱을 알아보려고.
// 점 몇 개만 보면 얇은 글씨 획을 놓쳐 글씨만 있는 폼도 한 색으로 판정됐다 (2026-12-08 검토).
const SCRIPT = `param([int]$RootPid, [int]$TimeoutMs, [int]$SettleMs, [string]$Out, [string]$Job = '', [string]$Desktop = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public static class HqWindow {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desk, EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenDesktopW(string name, uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int cls, IntPtr info, int size, IntPtr ret);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  // 이름 있는 작업 개체 안의 프로세스 (JobObjectBasicProcessIdList). 핸들은 바로 닫는다: 쥐고 있으면 도우미가 죽어도 작업 개체가 닫히지 않는다
  public static HashSet<uint> JobPids(string name) {
    var set = new HashSet<uint>();
    IntPtr job = OpenJobObjectW(4, false, name);
    if (job == IntPtr.Zero) return set;
    int size = 8 + 4096 * IntPtr.Size;
    IntPtr buf = Marshal.AllocHGlobal(size);
    try {
      if (QueryInformationJobObject(job, 3, buf, size, IntPtr.Zero)) {
        int n = Marshal.ReadInt32(buf, 4);
        for (int i = 0; i < n; i++) set.Add((uint)Marshal.ReadIntPtr(buf, 8 + i * IntPtr.Size).ToInt64());
      }
    } finally {
      Marshal.FreeHGlobal(buf);
      CloseHandle(job);
    }
    return set;
  }
  // 숨은 데스크톱 (DESKTOP_READOBJECTS | DESKTOP_ENUMERATE). 핸들은 이 프로세스가 끝날 때 닫힌다
  public static IntPtr Desk = IntPtr.Zero;
  public static void OpenDesk(string name) { if (Desk == IntPtr.Zero) Desk = OpenDesktopW(name, 0, false, 0x41); }
  public static IntPtr Largest(HashSet<uint> pids) {
    IntPtr best = IntPtr.Zero; long bestArea = 0;
    EnumProc look = delegate (IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (!pids.Contains(p) || !IsWindowVisible(h) || IsIconic(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      RECT r; GetWindowRect(h, out r);
      long w = r.Right - r.Left, hh = r.Bottom - r.Top;
      if (w < 80 || hh < 60) return true;
      if (w * hh > bestArea) { best = h; bestArea = w * hh; }
      return true;
    };
    EnumWindows(look, IntPtr.Zero);
    if (Desk != IntPtr.Zero) EnumDesktopWindows(Desk, look, IntPtr.Zero);
    return best;
  }
  public static bool OnDesk(IntPtr target) {
    bool found = false;
    if (Desk != IntPtr.Zero) EnumDesktopWindows(Desk, delegate (IntPtr h, IntPtr l) { if (h == target) { found = true; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  // 내용 칸 (창 왼쪽 위 기준)
  public static RECT Client(IntPtr h) {
    RECT w; GetWindowRect(h, out w);
    RECT c; GetClientRect(h, out c);
    POINT o; o.X = 0; o.Y = 0; ClientToScreen(h, ref o);
    RECT r; r.Left = o.X - w.Left; r.Top = o.Y - w.Top; r.Right = r.Left + c.Right; r.Bottom = r.Top + c.Bottom;
    return r;
  }
  public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  // DWM이 그리는 창 단추 칸 (DWMWA_CAPTION_BUTTON_BOUNDS, 창 왼쪽 위 기준). 못 읽으면 빈 칸
  public static RECT Buttons(IntPtr h) {
    RECT r;
    if (DwmGetWindowAttribute(h, 5, out r, Marshal.SizeOf(typeof(RECT))) != 0) r = new RECT();
    return r;
  }
  // WPF 최상위 창(클래스 이름 HwndWrapper[앱;;GUID])이고 레이어 창(AllowsTransparency, WS_EX_LAYERED)이 아니다.
  // 이런 창은 숨은 데스크톱에서 하드웨어로 그리면 내용을 그리지 않는다. 레이어 창과 소프트웨어 렌더링(RenderOptions.ProcessRenderMode)은 그린다 (2026-12-08 확인)
  public static bool Wpf(IntPtr h) {
    var s = new StringBuilder(256); GetClassNameW(h, s, 256);
    return s.ToString().StartsWith("HwndWrapper[") && (GetWindowLongW(h, -20) & 0x80000) == 0;
  }
  // 칸 안의 모든 점이 같은 색인가 (알파는 보지 않음)
  public static bool Uniform(Bitmap bmp, int x, int y, int w, int h) {
    if (w < 1 || h < 1) return false;
    BitmapData d = bmp.LockBits(new Rectangle(x, y, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      int[] row = new int[w];
      int first = Marshal.ReadInt32(d.Scan0) & 0xFFFFFF;
      for (int j = 0; j < h; j++) {
        Marshal.Copy(new IntPtr(d.Scan0.ToInt64() + (long)j * d.Stride), row, 0, w);
        for (int i = 0; i < w; i++) if ((row[i] & 0xFFFFFF) != first) return false;
      }
      return true;
    } finally {
      bmp.UnlockBits(d);
    }
  }
  // 칸의 맨 아래 줄부터 위로, 맨 아래 왼쪽 점과 같은 색인 줄이 이어지는 가장 위 줄 (칸 기준). 칸 전체가 그 색이면 0
  public static int UniformTop(Bitmap bmp, int x, int y, int w, int h) {
    if (w < 1 || h < 1) return h;
    BitmapData d = bmp.LockBits(new Rectangle(x, y, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      int[] row = new int[w];
      int first = Marshal.ReadInt32(new IntPtr(d.Scan0.ToInt64() + (long)(h - 1) * d.Stride)) & 0xFFFFFF;
      for (int j = h - 1; j >= 0; j--) {
        Marshal.Copy(new IntPtr(d.Scan0.ToInt64() + (long)j * d.Stride), row, 0, w);
        for (int i = 0; i < w; i++) if ((row[i] & 0xFFFFFF) != first) return j + 1;
      }
      return 0;
    } finally {
      bmp.UnlockBits(d);
    }
  }
  // 그림자와 크기 조절 테두리를 뺀 창 영역 (창 왼쪽 위 기준)
  public static RECT Frame(IntPtr h) {
    RECT w; GetWindowRect(h, out w);
    RECT e;
    if (DwmGetWindowAttribute(h, 9, out e, Marshal.SizeOf(typeof(RECT))) != 0) e = w;
    RECT r; r.Left = e.Left - w.Left; r.Top = e.Top - w.Top; r.Right = e.Right - w.Left; r.Bottom = e.Bottom - w.Top;
    return r;
  }
}
'@
[void][HqWindow]::SetProcessDPIAware()
$started = Get-Date
$root = Get-CimInstance Win32_Process -Filter "ProcessId = $RootPid"
$since = if ($root) { $root.CreationDate } else { $started.AddMinutes(-1) }
function Get-Tree {
  if ($Job) {
    # 도우미가 살아 있는 동안은 작업 개체가 비지 않았다 (막 띄워 작업 개체가 아직 없을 때도)
    $alive = @(Get-Process -Id $RootPid -ErrorAction SilentlyContinue | Where-Object { $_.StartTime -le $started })
    return @{ Pids = [HqWindow]::JobPids($Job); Alive = $alive }
  }
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate)
  $set = New-Object 'System.Collections.Generic.HashSet[uint32]'
  [void]$set.Add([uint32]$RootPid)
  do {
    $added = $false
    foreach ($p in $all) {
      if ($p.CreationDate -ge $since -and $set.Contains([uint32]$p.ParentProcessId) -and $set.Add([uint32]$p.ProcessId)) { $added = $true }
    }
  } while ($added)
  $alive = @($all | Where-Object { $set.Contains([uint32]$_.ProcessId) })
  return @{ Pids = $set; Alive = $alive }
}
function Finish($result) {
  if (-not $Job) {
    try {
      foreach ($p in (Get-Tree).Alive) { if ($p.ProcessId -ne $RootPid) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } }
    } catch {}
  }
  $result | ConvertTo-Json -Compress
  exit 0
}
try {
  $deadline = $started.AddMilliseconds($TimeoutMs)
  while ($true) {
    if ($Desktop) { [HqWindow]::OpenDesk($Desktop) }
    $t = Get-Tree
    $hwnd = [HqWindow]::Largest($t.Pids)
    if ($hwnd -ne [IntPtr]::Zero) { break }
    if ($t.Alive.Count -eq 0) { Finish @{ ok = $false; reason = 'exited' } }
    if ((Get-Date) -gt $deadline) { Finish @{ ok = $false; reason = 'timeout' } }
    Start-Sleep -Milliseconds 500
  }
  $readyMs = [int]((Get-Date) - $started).TotalMilliseconds
  Start-Sleep -Milliseconds $SettleMs
  $t = Get-Tree
  $again = [HqWindow]::Largest($t.Pids)
  if ($again -ne [IntPtr]::Zero) { $hwnd = $again } elseif ($t.Alive.Count -eq 0) { Finish @{ ok = $false; reason = 'exited' } }
  $title = [HqWindow]::Title($hwnd)
  $r = New-Object HqWindow+RECT
  [void][HqWindow]::GetWindowRect($hwnd, [ref]$r)
  $w = $r.Right - $r.Left
  $h = $r.Bottom - $r.Top
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  [void][HqWindow]::PrintWindow($hwnd, $hdc, 2)
  $g.ReleaseHdc($hdc)
  $g.Dispose()
  $f = [HqWindow]::Frame($hwnd)
  $x = [Math]::Max($f.Left, 0)
  $y = [Math]::Max($f.Top, 0)
  $cw = [Math]::Min($f.Right, $w) - $x
  $ch = [Math]::Min($f.Bottom, $h) - $y
  if ($cw -gt 0 -and $ch -gt 0 -and ($cw -lt $w -or $ch -lt $h)) {
    $crop = $bmp.Clone((New-Object System.Drawing.Rectangle $x, $y, $cw, $ch), $bmp.PixelFormat)
    $bmp.Dispose()
    $bmp = $crop
  }
  $blank = [HqWindow]::Uniform($bmp, 0, 0, $bmp.Width, $bmp.Height)
  # 내용 칸만: 숨은 데스크톱에서 그리지 않는 앱도 제목 줄과 테두리는 그려져 blank로는 알 수 없다
  $c = [HqWindow]::Client($hwnd)
  $cx = [Math]::Max($c.Left - $x, 0)
  $cy = [Math]::Max($c.Top - $y, 0)
  $cw2 = [Math]::Min($c.Right - $x, $bmp.Width) - $cx
  $ch2 = [Math]::Min($c.Bottom - $y, $bmp.Height) - $cy
  $contentBlank = [HqWindow]::Uniform($bmp, $cx, $cy, $cw2, $ch2)
  $hidden = [HqWindow]::OnDesk($hwnd)
  $wpf = [HqWindow]::Wpf($hwnd)
  # 유리 틀(WindowChrome의 GlassFrameThickness)인 WPF 창은 DWM이 창 단추와 유리 띠를 내용 칸 위쪽에 그린다.
  # 숨은 데스크톱에서 WPF가 그리지 않으면 그 띠 아래는 흰색이나 검정 한 가지다. 띠는 단추 칸보다 조금 클 수 있어 단추 높이의 1.5배까지 본다.
  # 그린 앱이 위쪽에만 무언가 있는 경우와 헷갈리지 않게 색도 본다 (흰색·검정이 아니면 그린 것)
  if (-not $contentBlank -and $hidden -and $wpf) {
    $b = [HqWindow]::Buttons($hwnd)
    $band = $b.Bottom - $y - $cy
    if ($b.Bottom -gt $b.Top -and $band -gt 0 -and $cw2 -gt 0 -and $ch2 -gt 0) {
      $top = [HqWindow]::UniformTop($bmp, $cx, $cy, $cw2, $ch2)
      $color = $bmp.GetPixel($cx, $cy + $ch2 - 1).ToArgb() -band 0xFFFFFF
      $contentBlank = $top -le $band * 1.5 -and $top -lt $ch2 / 2 -and ($color -eq 0 -or $color -eq 0xFFFFFF)
    }
  }
  $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  Finish @{ ok = $true; title = $title; width = $bmp.Width; height = $bmp.Height; readyMs = $readyMs; blank = $blank; contentBlank = $contentBlank; hidden = $hidden; wpf = $wpf }
} catch {
  Finish @{ ok = $false; reason = 'error'; message = $_.Exception.Message }
}
`;

interface ScriptResult {
  ok: boolean;
  reason?: 'exited' | 'timeout' | 'error';
  message?: string;
  title?: string;
  width?: number;
  height?: number;
  readyMs?: number;
  blank?: boolean;
  contentBlank?: boolean;
  hidden?: boolean;
  wpf?: boolean;
}

function abortError(): Error {
  const e = new Error('앱 화면 찍기 취소');
  e.name = 'AbortError';
  return e;
}

/** 명령을 띄워 첫 창을 찍고 끈다. 창을 못 찍으면 AppWindowError (메시지에 앱 출력 끝부분) */
export async function captureAppWindow(o: CaptureAppWindowOptions): Promise<AppWindowShot> {
  if (process.platform !== 'win32') throw new AppWindowError('앱 첫 화면 찍기는 Windows에서만 됩니다');
  // 작업 개체 도우미 (처음 한 번 컴파일). 숨은 데스크톱은 도우미가 만든다
  const launcher = await jobLauncher();
  if (o.signal?.aborted) throw abortError();
  // 숨긴 실행은 숨은 데스크톱에서만 띄운다. 도우미가 없으면 띄우지 않는다 (도우미가 데스크톱을 만들지 못해도 띄우지 않고 실패한다: 'only')
  const hiddenOnly = o.fallBack === false && !o.visible;
  if (hiddenOnly && !launcher.exe) throw new AppWindowError(`숨긴 실행이라 보이는 화면에는 앱을 띄우지 않습니다. 작업 개체 도우미를 준비하지 못했습니다: ${launcher.problem ?? '까닭 모름'}`);
  const first = await captureOnce(o, launcher, hiddenOnly ? 'only' : !o.visible && !!launcher.exe, false);
  // 숨은 데스크톱에서 WPF 창의 내용이 그려지지 않았다: 보이는 화면에서 다시 (WPF 앱이 정말 빈 화면이면 같은 결과를 한 번 더 기다린 셈이다).
  // 숨긴 실행이면 그대로 돌려준다 (감정 프롬프트가 contentBlank를 알린다)
  if (first.shot.desktop !== 'hidden' || !first.shot.contentBlank || !first.wpf || o.fallBack === false) return first.shot;
  if (o.signal?.aborted) throw abortError();
  return { ...(await captureOnce(o, launcher, false, true)).shot, fellBack: true };
}

async function captureOnce(o: CaptureAppWindowOptions, launcher: JobLauncher, hidden: boolean | 'only', again: boolean): Promise<{ shot: AppWindowShot; wpf: boolean }> {
  mkdirSync(path.dirname(o.outFile), { recursive: true });
  mkdirSync(path.dirname(o.logFile), { recursive: true });
  const script = path.join(path.dirname(o.outFile), 'capture-window.ps1');
  // Windows PowerShell 5.1은 BOM이 없으면 스크립트를 시스템 코드 페이지로 읽는다
  writeFileSync(script, `﻿${SCRIPT}`, 'utf8');
  const log = createWriteStream(o.logFile, { flags: again ? 'a' : 'w' });
  if (again) log.write('\n[숨은 화면에서 내용이 그려지지 않아 보이는 화면에서 다시 띄웁니다]\n');
  log.write(`$ ${o.command}\n`);
  if (launcher.problem) log.write(`[작업 개체 없이 띄웁니다: ${launcher.problem}]\n`);
  // 앱 출력은 시스템 코드 페이지일 수 있다 (cmd의 echo 등). 로그는 UTF-8로 남긴다
  let tail = '';
  const write = (text: string) => {
    if (!text) return;
    log.write(text);
    tail = (tail + text).slice(-TAIL);
  };
  const appOut = new LineDecoder();
  const appErr = new LineDecoder();
  const env = o.env ?? cleanEnv(process.env);
  const app = spawnAppCommand(o.command, { cwd: o.cwd, env, launcher: launcher.exe, hidden });
  app.child.stdout?.on('data', (d: Buffer) => write(appOut.push(d)));
  app.child.stderr?.on('data', (d: Buffer) => write(appErr.push(d)));
  let exited: AppExit | undefined;
  void app.exited.then((x) => (exited = x));
  // 띄우지도 못했으면(없는 폴더, 도우미가 그사이 지워짐) 창을 기다리지 않는다. 프로세스 번호 0은 Idle이라 스크립트가 살아 있다고 본다
  if (app.pid === undefined) {
    const x = await app.exited;
    await new Promise<void>((r) => log.end(`[띄우지 못함: ${x.error ?? `종료 코드 ${x.code}`}]\n`, () => r()));
    // 없는 작업 폴더도 Windows에서는 띄울 파일의 ENOENT로 나온다
    throw new AppWindowError(existsSync(o.cwd) ? `앱 명령을 띄우지 못했습니다${x.error ? `: ${x.error}` : ''}` : `작업 폴더가 없습니다: ${o.cwd}`);
  }

  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-RootPid', String(app.pid), '-TimeoutMs', String(o.timeoutMs), '-SettleMs', String(o.settleMs ?? 2_000), '-Out', o.outFile];
  const ps = spawn('powershell.exe', [...args, ...(app.job ? ['-Job', app.job] : []), ...(app.desktop ? ['-Desktop', app.desktop] : [])], { windowsHide: true });
  const outBufs: Buffer[] = [];
  const errBufs: Buffer[] = [];
  let spawnError = '';
  ps.stdout.on('data', (d: Buffer) => outBufs.push(d));
  ps.stderr.on('data', (d: Buffer) => errBufs.push(d));
  const onAbort = () => {
    if (ps.pid !== undefined) void killTree(ps.pid);
  };
  o.signal?.addEventListener('abort', onAbort, { once: true });
  // 스크립트가 멈추면 시간 제한에 여유를 더해 끊는다
  const hard = setTimeout(onAbort, o.timeoutMs + (o.settleMs ?? 2_000) + 60_000);
  const t0 = Date.now();
  try {
    await new Promise<void>((resolve) => {
      ps.on('error', (e) => {
        spawnError = e.message;
        resolve();
      });
      ps.on('close', () => resolve());
    });
  } finally {
    clearTimeout(hard);
    o.signal?.removeEventListener('abort', onAbort);
    // 작업 개체면 안의 프로세스가 모두 끝날 때까지 기다린다 (작업 폴더를 붙잡지 않게)
    if (!exited) await app.stop();
    write(appOut.end());
    write(appErr.end());
    await new Promise<void>((r) => log.end(`\n[앱 종료]\n`, () => r()));
  }
  if (o.signal?.aborted) throw abortError();
  const out = decodeOutput(Buffer.concat(outBufs));
  const err = decodeOutput(Buffer.concat(errBufs)) + spawnError;
  const line = out.trim().split(/\r?\n/).filter((l) => l.startsWith('{')).pop();
  let r: ScriptResult | undefined;
  try {
    r = line ? (JSON.parse(line) as ScriptResult) : undefined;
  } catch {
    r = undefined;
  }
  const withTail = (m: string) => `${m}${tail.trim() ? `\n--- 앱 출력 끝부분 ---\n${tail.trim().slice(-1500)}` : ''}`;
  if (!r) throw new AppWindowError(withTail(`창을 찍는 스크립트가 결과를 내지 못했습니다${err.trim() ? `: ${err.trim().slice(-500)}` : ''}`));
  if (!r.ok) {
    if (r.reason === 'exited') throw new AppWindowError(withTail(`앱이 창을 띄우기 전에 끝났습니다${exited?.error ? ` (${exited.error})` : exited ? ` (종료 코드 ${exited.code})` : ''}`));
    if (r.reason === 'timeout') throw new AppWindowError(withTail(`${Math.round(o.timeoutMs / 1000)}초 안에 앱 창이 나타나지 않았습니다`));
    throw new AppWindowError(withTail(`창을 찍지 못했습니다: ${r.message ?? '알 수 없는 오류'}`));
  }
  if (!existsSync(o.outFile)) throw new AppWindowError('찍은 그림 파일이 없습니다');
  const shot: AppWindowShot = {
    file: o.outFile,
    title: r.title ?? '',
    width: r.width ?? 0,
    height: r.height ?? 0,
    readyMs: r.readyMs ?? Date.now() - t0,
    blank: r.blank ?? false,
    desktop: r.hidden ? 'hidden' : 'visible',
    ...(r.contentBlank ? { contentBlank: true } : {}),
  };
  return { shot, wpf: r.wpf ?? false };
}

export const windowsAppCapture: AppWindowDriver = { capture: captureAppWindow };
/** 숨긴 실행(점검·화면 보기)용: 그려지지 않은 WPF 창도 보이는 화면에서 다시 띄우지 않는다 */
export const hiddenOnlyAppCapture: AppWindowDriver = { capture: (o) => captureAppWindow({ ...o, fallBack: false }) };
