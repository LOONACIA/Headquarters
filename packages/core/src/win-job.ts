// 앱 명령(직접 써 보기, 감정의 앱 창 찍기)을 Windows 작업 개체(Job Object) 안에서 띄운다.
// - 실행기형 명령(Squirrel `Update.exe --processStart app.exe` 등)은 중간 실행기가 앱을 분리해 띄우고 수 ms 만에 끝난다.
//   그러면 부모·자식 연결(orphans.ts)로는 앱을 찾지 못한다. 작업 개체 안에서 띄우면 그 아래에서 생긴 프로세스가 모두 작업 개체에 든다.
// - 작은 C# 도우미를 .NET Framework에 딸린 csc.exe로 한 번 컴파일해 임시 폴더에 둔다(소스 해시로 이름).
//   PowerShell Add-Type은 느리고 PSModulePath를 바꿔 자식에게 물려준다.
//   도우미를 준비하지 못하면 전처럼 cmd로 띄운다 (그때 실행기가 남긴 앱은 부르는 쪽이 자손 기록으로 찾는다).
// - 도우미가 끝남 = 작업 개체가 빔 = 띄운 프로세스가 모두 끝남. 도우미의 종료 코드는 명령(cmd)의 종료 코드다.
// - 끄기: 도우미의 표준 입력을 닫으면 작업 개체 안을 모두 끄고, 빌 때까지 기다렸다가 끝난다.
//   이 Node 프로세스가 죽어도 libuv가 자식인 도우미를 끄고(libuv의 작업 개체), 도우미의 작업 개체 핸들이 닫혀 안의 프로세스가 모두 끝난다.
// - 작업 개체를 명시적으로 벗어나려는 프로세스(CREATE_BREAKAWAY_FROM_JOB)는 막지 않는다(그런 프로그램이 실패하지 않게).
//   그렇게 벗어난 프로세스와, 다른 프로세스(탐색기, 서비스)를 시켜 띄운 앱은 잡지 못한다.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { killTree } from './proc.js';
import { decodeOutput } from './text.js';

/** 도우미가 명령을 띄우기 전에 실패했을 때의 종료 코드 (명령의 종료 코드와 겹치지 않게 고른 값) */
const SETUP_FAILED = 0xc0de4851;

const SOURCE = String.raw`// hq-job: 명령을 Windows 작업 개체 안에서 띄우고, 작업 개체가 빌 때 명령(cmd)의 종료 코드로 끝난다 (packages/core/src/win-job.ts).
// - 환경 변수 HQ_JOB_NAME(작업 개체 이름)과 HQ_JOB_COMMAND(명령 줄)를 읽고 지운 뒤, 나머지 환경 변수와 현재 폴더를 물려준다.
// - 명령의 표준 출력·오류는 이 프로세스의 것, 표준 입력은 바로 끝나는(EOF) 파이프. 창은 숨김(SW_HIDE), 콘솔은 이 프로세스의 것을 같이 쓴다.
// - 이 프로세스의 표준 입력은 끄기 신호다: 닫히면(부모가 죽어도) 작업 개체 안을 모두 끄고 빌 때까지 기다린다.
// - 이 프로세스가 죽으면 작업 개체 핸들이 닫혀 KILL_ON_JOB_CLOSE로 안의 프로세스가 모두 끝난다.
// - HQ_JOB_DESKTOP(데스크톱 이름)이 있으면 그 이름으로 새 데스크톱을 만들어 그 위에서 띄운다. 화면에 보이지 않고 포커스도 가져가지 않는다.
//   명령이 띄운 앱도 그 데스크톱을 물려받는다. 만들지 못하면 지금 데스크톱에서 띄운다 (찍는 쪽이 두 데스크톱을 모두 찾는다).
//   HQ_JOB_DESKTOP_ONLY=1이면 만들지 못했을 때 띄우지 않고 실패한다 (숨긴 실행: 길드장 화면에 창을 띄우지 않는다).
//   데스크톱 핸들은 끝날 때까지 쥔다 (마지막 핸들이 닫히면 데스크톱이 사라진다).
//   작업 개체가 비면 그 데스크톱에 창이 남은 프로세스(작업 개체를 빠져나간 앱)도 끈다. 이 프로세스가 강제로 죽으면 하지 못한다.
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class HqJob {
  const int SetupFailed = unchecked((int)0xC0DE4851);
  const uint CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400;
  const int STARTF_USESHOWWINDOW = 0x1, STARTF_USESTDHANDLES = 0x100;
  const uint HANDLE_FLAG_INHERIT = 1;
  const uint JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x800, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
  const int JobObjectBasicAccountingInformation = 1, JobObjectAssociateCompletionPortInformation = 7, JobObjectExtendedLimitInformation = 9;
  const uint JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO = 4;
  const int ERROR_ALREADY_EXISTS = 183;
  const uint PROCESS_TERMINATE = 0x1;

  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimit {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimit {
    public BasicLimit Basic;
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct CompletionPort { public IntPtr Key, Port; }
  [StructLayout(LayoutKind.Sequential)]
  struct Accounting {
    public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
    public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct SecurityAttributes { public int Length; public IntPtr Descriptor; public int Inherit; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb;
    public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2;
    public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimit info, int size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref CompletionPort info, int size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out Accounting info, int size, IntPtr returned);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr existing, UIntPtr key, uint threads);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetQueuedCompletionStatus(IntPtr port, out uint bytes, out UIntPtr key, out IntPtr overlapped, uint ms);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string app, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupInfo startup, out ProcessInfo info);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CreatePipe(out IntPtr read, out IntPtr write, ref SecurityAttributes attributes, uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool ReadFile(IntPtr file, byte[] buffer, int toRead, out int read, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr devmode, uint flags, uint access, IntPtr attributes);
  delegate bool WindowProc(IntPtr window, IntPtr param);
  [DllImport("user32.dll")]
  static extern bool EnumDesktopWindows(IntPtr desktop, WindowProc proc, IntPtr param);
  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")]
  static extern uint GetCurrentProcessId();

  // 숨은 데스크톱에 창이 남은 프로세스를 끈다: 작업 개체를 빠져나간 앱(Store판 Python 등)은 보이지 않는 곳에 남아 길드장이 닫을 수 없다.
  // 이 데스크톱은 이 실행만의 것이라 창 주인은 명령이 띄운 앱뿐이다 (입력기 창도 그 앱의 프로세스에 있다. 2026-12-08 확인)
  static void KillDesktopApps(IntPtr desktop) {
    System.Collections.Generic.List<uint> pids = new System.Collections.Generic.List<uint>();
    uint self = GetCurrentProcessId();
    EnumDesktopWindows(desktop, delegate (IntPtr window, IntPtr param) {
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (pid != 0 && pid != self && !pids.Contains(pid)) pids.Add(pid);
      return true;
    }, IntPtr.Zero);
    foreach (uint pid in pids) {
      IntPtr p = OpenProcess(PROCESS_TERMINATE, false, pid);
      if (p == IntPtr.Zero) continue;
      TerminateProcess(p, 1);
      CloseHandle(p);
    }
  }

  // 콘솔 코드 페이지를 바꾸지 않고 UTF-8 바이트로 쓴다 (콘솔은 명령과 같이 쓴다)
  static int Fail(string what) {
    Note(what);
    return SetupFailed;
  }
  static void Note(string what) {
    byte[] b = Encoding.UTF8.GetBytes("hq-job: " + what + " (Win32 오류 " + Marshal.GetLastWin32Error() + ")\n");
    try { Console.OpenStandardError().Write(b, 0, b.Length); } catch { }
  }

  static int Main() {
    string name = Environment.GetEnvironmentVariable("HQ_JOB_NAME");
    string command = Environment.GetEnvironmentVariable("HQ_JOB_COMMAND");
    if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(command)) return Fail("HQ_JOB_NAME과 HQ_JOB_COMMAND가 필요합니다");
    string desktop = Environment.GetEnvironmentVariable("HQ_JOB_DESKTOP");
    bool desktopOnly = Environment.GetEnvironmentVariable("HQ_JOB_DESKTOP_ONLY") == "1";
    Environment.SetEnvironmentVariable("HQ_JOB_NAME", null);
    Environment.SetEnvironmentVariable("HQ_JOB_COMMAND", null);
    Environment.SetEnvironmentVariable("HQ_JOB_DESKTOP", null);
    Environment.SetEnvironmentVariable("HQ_JOB_DESKTOP_ONLY", null);

    IntPtr job = CreateJobObjectW(IntPtr.Zero, name);
    if (job == IntPtr.Zero) return Fail("작업 개체를 만들지 못했습니다");
    if (Marshal.GetLastWin32Error() == ERROR_ALREADY_EXISTS) return Fail("같은 이름의 작업 개체가 이미 있습니다");
    ExtendedLimit limit = new ExtendedLimit();
    limit.Basic.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref limit, Marshal.SizeOf(typeof(ExtendedLimit)))) return Fail("작업 개체를 설정하지 못했습니다");
    IntPtr port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 1);
    if (port == IntPtr.Zero) return Fail("완료 포트를 만들지 못했습니다");
    CompletionPort cp = new CompletionPort();
    cp.Key = job;
    cp.Port = port;
    if (!SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, ref cp, Marshal.SizeOf(typeof(CompletionPort)))) return Fail("완료 포트를 작업 개체에 잇지 못했습니다");

    SecurityAttributes sa = new SecurityAttributes();
    sa.Length = Marshal.SizeOf(typeof(SecurityAttributes));
    sa.Inherit = 1;
    IntPtr inRead, inWrite;
    if (!CreatePipe(out inRead, out inWrite, ref sa, 0)) return Fail("표준 입력 파이프를 만들지 못했습니다");
    CloseHandle(inWrite);
    IntPtr control = GetStdHandle(-10);
    IntPtr stdout = GetStdHandle(-11);
    IntPtr stderr = GetStdHandle(-12);
    SetHandleInformation(control, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(stdout, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    SetHandleInformation(stderr, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);

    StartupInfo si = new StartupInfo();
    si.cb = Marshal.SizeOf(typeof(StartupInfo));
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = 0;
    si.hStdInput = inRead;
    si.hStdOutput = stdout;
    si.hStdError = stderr;
    // 숨은 데스크톱 (GENERIC_ALL, 물려주지 않는 핸들). 이 프로세스가 끝날 때 닫힌다. 못 만들면 앱 출력에 한 줄 남기고 보이는 화면에서 띄운다 (DESKTOP_ONLY면 실패)
    IntPtr desk = IntPtr.Zero;
    if (!string.IsNullOrEmpty(desktop)) {
      desk = CreateDesktopW(desktop, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
      if (desk != IntPtr.Zero) si.lpDesktop = desktop;
      else if (desktopOnly) return Fail("숨은 데스크톱을 만들지 못했습니다. 숨긴 실행이라 보이는 화면에는 띄우지 않습니다");
      else Note("숨은 데스크톱을 만들지 못해 보이는 화면에서 띄웁니다");
    }
    ProcessInfo pi;
    if (!CreateProcessW(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, null, ref si, out pi)) return Fail("명령을 띄우지 못했습니다");
    CloseHandle(inRead);
    if (!AssignProcessToJobObject(job, pi.hProcess)) {
      int failed = Fail("명령을 작업 개체에 넣지 못했습니다");
      TerminateProcess(pi.hProcess, 1);
      return failed;
    }
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);

    Thread watch = new Thread(delegate () {
      byte[] buf = new byte[64];
      int n;
      while (ReadFile(control, buf, buf.Length, out n, IntPtr.Zero) && n > 0) { }
      TerminateJobObject(job, 1);
    });
    watch.IsBackground = true;
    watch.Start();

    // 작업 개체가 빌 때까지. 알림은 놓칠 수 있다고 문서에 있어 1초마다 수도 센다
    while (true) {
      uint msg;
      UIntPtr key;
      IntPtr ov;
      if (GetQueuedCompletionStatus(port, out msg, out key, out ov, 1000) && msg == JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO) break;
      Accounting acc;
      if (QueryInformationJobObject(job, JobObjectBasicAccountingInformation, out acc, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero) && acc.ActiveProcesses == 0) break;
    }
    // HQ가 지은 무작위 이름일 때만: 같은 이름의 데스크톱이 이미 있으면 CreateDesktop이 그것을 연다 (Default면 길드장의 프로세스를 모두 끈다)
    if (desk != IntPtr.Zero && desktop.StartsWith("hq-desk-", StringComparison.Ordinal)) KillDesktopApps(desk);
    uint code;
    if (!GetExitCodeProcess(pi.hProcess, out code)) code = 1;
    return unchecked((int)code);
  }
}
`;

const CSC_ARGS = ['-nologo', '-codepage:65001', '-target:exe', '-platform:anycpu', '-optimize+'];

export interface JobLauncher {
  /** 컴파일한 도우미. 쓸 수 없으면 null */
  exe: string | null;
  /** 쓸 수 없는 까닭 (Windows가 아니면 없음) */
  problem?: string;
}

let prepared: Promise<JobLauncher> | undefined;
let preparedExe: string | null = null;
let failedAt = 0;
/** 준비에 실패하면 이만큼 지난 뒤 다시 해 본다 (백신이 처음 실행을 붙잡는 것처럼 잠깐의 실패가 백엔드가 켜져 있는 내내 굳지 않게) */
const RETRY_MS = 60_000;

/** 작업 개체 도우미를 준비한다 (처음 한 번 컴파일, 이 프로세스에서 한 번 시험해 본다) */
export function jobLauncher(): Promise<JobLauncher> {
  if (process.platform !== 'win32') return Promise.resolve({ exe: null });
  // 앱이 오래 켜져 있는 동안 임시 폴더 정리로 지워졌거나, 지난번 준비가 실패한 지 오래면 다시 준비한다
  if ((preparedExe && !existsSync(preparedExe)) || (failedAt && Date.now() - failedAt >= RETRY_MS)) {
    prepared = undefined;
    preparedExe = null;
    failedAt = 0;
  }
  return (prepared ??= prepare().then(
    (r) => {
      if (r.exe) preparedExe = r.exe;
      else failedAt = Date.now();
      return r;
    },
    (e: unknown) => {
      failedAt = Date.now();
      return { exe: null, problem: e instanceof Error ? e.message : String(e) };
    },
  ));
}

async function prepare(): Promise<JobLauncher> {
  const hash = createHash('sha256').update(SOURCE).update(CSC_ARGS.join(' ')).digest('hex').slice(0, 16);
  const dir = path.join(os.tmpdir(), 'hq-job');
  const exe = path.join(dir, `hq-job-${hash}.exe`);
  if (existsSync(exe) && (await probe(exe))) return { exe };
  const problem = await compile(dir, exe);
  if (problem) return { exe: null, problem };
  return (await probe(exe)) ? { exe } : { exe: null, problem: '작업 개체 도우미가 시험 명령의 종료 코드를 돌려주지 않았습니다' };
}

function run(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ code: number | null; out: Buffer }> {
  return new Promise((resolve) => {
    const bufs: Buffer[] = [];
    const p = spawn(file, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => p.pid !== undefined && void killTree(p.pid), timeoutMs);
    p.stdout.on('data', (d: Buffer) => bufs.push(d));
    p.stderr.on('data', (d: Buffer) => bufs.push(d));
    p.stdin.on('error', () => {});
    p.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: null, out: Buffer.from(e.message) });
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: Buffer.concat(bufs) });
    });
  });
}

/** 컴파일해 exe에 둔다. 실패하면 까닭 */
async function compile(dir: string, exe: string): Promise<string | null> {
  const windir = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  const csc = ['Framework64', 'Framework'].map((f) => path.join(windir, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find((f) => existsSync(f));
  if (!csc) return '.NET Framework의 csc.exe가 없습니다';
  mkdirSync(dir, { recursive: true });
  // 다른 프로세스가 같은 때 컴파일해도 서로의 반쯤 쓴 파일을 쓰지 않게, 제 이름으로 만들어 옮긴다
  const tmp = path.join(dir, `${path.basename(exe, '.exe')}-${process.pid}-${randomBytes(4).toString('hex')}`);
  try {
    writeFileSync(`${tmp}.cs`, SOURCE, 'utf8');
    const r = await run(csc, [...CSC_ARGS, `-out:${tmp}.exe`, `${tmp}.cs`], process.env, 60_000);
    if (r.code !== 0 || !existsSync(`${tmp}.exe`)) return `작업 개체 도우미를 컴파일하지 못했습니다: ${decodeOutput(r.out).trim().slice(-500)}`;
    try {
      renameSync(`${tmp}.exe`, exe);
    } catch (e) {
      // 다른 프로세스가 먼저 만들어 쓰는 중이면 그것을 쓴다
      if (!existsSync(exe)) throw e;
    }
    return null;
  } finally {
    rmSync(`${tmp}.cs`, { force: true });
    rmSync(`${tmp}.exe`, { force: true });
  }
}

/** 도우미가 명령을 작업 개체 안에서 띄워 그 종료 코드를 돌려주는지 */
async function probe(exe: string): Promise<boolean> {
  const r = await run(exe, [], { ...process.env, HQ_JOB_NAME: jobName(), HQ_JOB_COMMAND: cmdLine('exit 23'), HQ_JOB_DESKTOP: '', HQ_JOB_DESKTOP_ONLY: '' }, 15_000);
  return r.code === 23;
}

const jobName = () => `Local\\hq-job-${process.pid}-${randomBytes(8).toString('hex')}`;
const comspec = () => process.env.ComSpec ?? 'cmd.exe';
/** cmd 명령 줄 (Node가 cmd를 windowsVerbatimArguments로 띄울 때와 같다) */
const cmdLine = (command: string) => `"${comspec()}" /d /s /c "${command}"`;

export interface AppExit {
  /** 명령(cmd)의 종료 코드 */
  code: number | null;
  /** 띄우지 못한 까닭 */
  error?: string;
}

export interface AppProcess {
  /** 출력은 stdout·stderr로 읽는다. 표준 입력은 건드리지 않는다 (작업 개체 도우미에게는 끄기 신호) */
  readonly child: ChildProcess;
  /** 띄운 프로세스 (작업 개체 도우미, 아니면 cmd) */
  readonly pid: number | undefined;
  /** 작업 개체 이름. 작업 개체 없이 띄웠으면 null (그때 exited는 명령이 끝날 때라, 실행기가 띄운 앱은 따로 찾아야 한다) */
  readonly job: string | null;
  /** 숨은 데스크톱 이름 (hidden이고 작업 개체로 띄웠을 때). 도우미가 만들지 못했으면 앱은 지금 데스크톱에 있다 */
  readonly desktop: string | null;
  /** 작업 개체면 띄운 프로세스가 모두 끝났을 때, 아니면 명령이 끝났을 때 */
  readonly exited: Promise<AppExit>;
  /** 끄고 끝나기를 기다린다. 작업 개체면 안의 프로세스가 모두 끝날 때까지 */
  stop(): Promise<void>;
}

/**
 * 앱 명령을 띄운다. Windows는 cmd로, 도우미(jobLauncher)가 있으면 작업 개체 안에서.
 * 콘솔 창은 숨긴다. GUI 앱의 창은 숨김이 넘어가지 않는다 (cmd가 자식에게 STARTUPINFO를 물려주지 않음).
 * hidden이면 GUI 앱도 보이지 않는 새 데스크톱에서 띄운다 (도우미가 있을 때만. 데스크톱은 자식이 물려받는다).
 * hidden 'only'는 숨긴 실행용이다: 숨은 데스크톱에서 띄울 수 없으면(도우미가 없거나 데스크톱을 만들지 못함) 보이는 화면에서 띄우지 않고 실패한다
 */
export function spawnAppCommand(command: string, o: { cwd: string; env: Record<string, string>; launcher: string | null; hidden?: boolean | 'only' }): AppProcess {
  const job = process.platform === 'win32' && o.launcher ? jobName() : null;
  if (o.hidden === 'only' && process.platform === 'win32' && !job) throw new Error('작업 개체 도우미가 없어 숨은 화면에서 띄울 수 없습니다. 숨긴 실행이라 보이는 화면에는 띄우지 않습니다');
  // 도우미는 이 접두사의 데스크톱에서만 끝날 때 남은 창 주인을 끈다 (SOURCE의 KillDesktopApps)
  const desktop = job && o.hidden ? `hq-desk-${process.pid}-${randomBytes(6).toString('hex')}` : null;
  const child =
    process.platform !== 'win32'
      ? spawn('/bin/sh', ['-c', command], { cwd: o.cwd, env: o.env, detached: true })
      : job && o.launcher
        ? spawn(o.launcher, [], { cwd: o.cwd, env: { ...o.env, HQ_JOB_NAME: job, HQ_JOB_COMMAND: cmdLine(command), HQ_JOB_DESKTOP: desktop ?? '', HQ_JOB_DESKTOP_ONLY: desktop && o.hidden === 'only' ? '1' : '' }, windowsHide: true })
        : spawn(comspec(), ['/d', '/s', '/c', `"${command}"`], { cwd: o.cwd, env: o.env, windowsHide: true, windowsVerbatimArguments: true });
  // 도우미가 명령을 띄우기 전에 실패하면 그 까닭이 표준 오류의 앞부분에 있다. 실패 줄은 마지막 hq-job: 줄이다 (앞에 "숨은 데스크톱을 만들지 못해…" 알림 줄이 있을 수 있다)
  let head = Buffer.alloc(0);
  if (job) child.stderr?.on('data', (d: Buffer) => head.length < 2000 && (head = Buffer.concat([head, d])));
  let done = false;
  const exited = new Promise<AppExit>((resolve) => {
    child.once('error', (e) => resolve({ code: null, error: e.message }));
    child.once('exit', (code) => {
      if (job && code === SETUP_FAILED) resolve({ code: null, error: decodeOutput(head).trim().split(/\r?\n/).findLast((l) => l.startsWith('hq-job:')) ?? '작업 개체로 명령을 띄우지 못했습니다' });
      else resolve({ code });
    });
  }).finally(() => {
    done = true;
  });
  child.stdin?.on('error', () => {});
  // 명령의 표준 입력은 바로 끝난다 (도우미는 명령에게 끝난 파이프를 따로 준다)
  if (!job) child.stdin?.end();
  const within = (ms: number) => Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms).unref())]);
  return {
    child,
    pid: child.pid,
    job,
    desktop,
    exited,
    async stop() {
      if (done || child.pid === undefined) return;
      if (job) {
        child.stdin?.end();
        if (await within(10_000)) return;
      }
      // 도우미가 죽으면 작업 개체 핸들이 닫혀 안의 프로세스도 모두 끝난다
      await killTree(child.pid);
      if (job) await within(5_000);
    },
  };
}
