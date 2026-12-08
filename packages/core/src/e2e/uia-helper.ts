// 데스크톱 앱 E2E의 손: UI Automation 도우미 (설계 7.2절 "데스크톱 앱").
// - 앱은 작업 개체 도우미(win-job.ts)가 숨은 데스크톱에 띄우고, 이 도우미가 기본 데스크톱에서 창 핸들로 그 앱을 잡아 읽고 조작한다.
//   같은 숨은 데스크톱 안에서 돌면 조작마다 약 2초씩 걸렸고, 밖에서 창 핸들로 잡으면 수십 ms였다 (2026-12-08 시험).
// - UI Automation은 COM 인터페이스(UIA3, CUIAutomation8)로 쓴다. .NET의 System.Windows.Automation(UIA2 관리형)은
//   WinForms 컨트롤을 패턴 없는 Pane으로만 보여 조작할 수 없었다. COM 형식은 Windows에 든 UIAutomationCore.dll의 형식 라이브러리에서
//   .NET Framework의 TypeLibConverter로 만든다(tlbimp·SDK 없이). 만든 형식은 도우미 실행 파일에 넣는다(-link).
// - 실제 키보드·마우스 입력(SendInput)은 쓰지 않는다: 그것은 사람이 보는 화면으로 간다. 조작은 UIA 패턴과 창 메시지(PostMessage)로만 한다.
// - 작업 개체 도우미처럼 .NET Framework에 딸린 csc.exe로 한 번 컴파일해 임시 폴더에 둔다(소스 해시로 이름).
// - 요청과 응답은 JSON 한 줄씩이다 (uia-runner.ts가 쓴다). 요청 종류는 아래 C# 소스의 Handle에 있다.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { killTree } from '../proc.js';
import { decodeOutput } from '../text.js';

const SOURCE = String.raw`// hq-uia: 작업 개체 안의 앱 창을 UI Automation(COM, UIA3)으로 읽고 조작한다 (packages/core/src/e2e/uia-helper.ts).
// - 표준 입력의 JSON 한 줄이 요청 하나, 표준 출력의 JSON 한 줄이 응답 하나다. {"id":1,"op":"attach",...} -> {"id":1,"ok":true,...}
// - 앱은 작업 개체 도우미(hq-job)가 숨은 데스크톱에 띄운다. 이 프로세스는 기본 데스크톱에서 돌며 창 핸들로 앱을 잡는다
//   (같은 숨은 데스크톱에서 돌면 조작마다 약 2초씩 걸렸다. 2026-12-08 시험).
// - 실제 키보드·마우스 입력(SendInput)은 쓰지 않는다: 사람이 보는 화면으로 간다. 조작은 UIA 패턴과 창 메시지(PostMessage)로만 한다.
// - Win32·WinForms 단추의 UIA Invoke는 BM_CLICK을 SendMessage로 보내 모달 대화 상자가 닫힐 때까지 막히고, 그 뒤의 UIA 호출도 막힌다.
//   그래서 창 핸들이 있는 단추는 BM_CLICK을 다른 스레드에서 보내고, 처리기가 끝나거나 모달 대화 상자가 열릴 때까지만 기다린다.
//   그 밖의 패턴 호출도 따로 돌려 제한 시간이 지나면 기다리지 않는다.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Interop.UIAutomationClient;

static class HqUia {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize, flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenDesktopW(string name, uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desk, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RealGetWindowClassW(IntPtr h, StringBuilder s, uint n);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int index);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint f);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO info);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int cls, IntPtr info, int size, IntPtr ret);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);

  const int UIA_InvokePatternId = 10000, UIA_SelectionPatternId = 10001, UIA_ValuePatternId = 10002, UIA_ExpandCollapsePatternId = 10005, UIA_SelectionItemPatternId = 10010,
    UIA_TextPatternId = 10014, UIA_TogglePatternId = 10015, UIA_LegacyIAccessiblePatternId = 10018, UIA_RangeValuePatternId = 10003;
  const int UIA_ControlTypePropertyId = 30003, UIA_NamePropertyId = 30005, UIA_AutomationIdPropertyId = 30011;
  const int TextType = 50020, ButtonType = 50000;

  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
  static IUIAutomation U;
  static string Job = "";
  static string Desk = "";
  // 숨은 데스크톱 핸들은 끝날 때까지 쥔다: 닫으면 이 프로세스에서 그 데스크톱의 창 핸들을 쓸 수 없다 (2026-12-08 확인)
  static IntPtr DeskHandle = IntPtr.Zero;
  static IntPtr MainHwnd = IntPtr.Zero;

  static readonly string[] TypeNames = { "Button", "Calendar", "CheckBox", "ComboBox", "Edit", "Hyperlink", "Image", "ListItem", "List", "Menu", "MenuBar", "MenuItem", "ProgressBar", "RadioButton", "ScrollBar", "Slider", "Spinner", "StatusBar", "Tab", "TabItem", "Text", "ToolBar", "ToolTip", "Tree", "TreeItem", "Custom", "Group", "Thumb", "DataGrid", "DataItem", "Document", "SplitButton", "Window", "Pane", "Header", "HeaderItem", "Table", "TitleBar", "Separator", "SemanticZoom", "AppBar" };
  static string TypeName(int id) { int i = id - 50000; return i >= 0 && i < TypeNames.Length ? TypeNames[i] : id.ToString(); }
  static int TypeId(string name) {
    for (int i = 0; i < TypeNames.Length; i++) if (string.Equals(TypeNames[i], name, StringComparison.OrdinalIgnoreCase)) return 50000 + i;
    throw new UiaError("모르는 type입니다: " + name + " (예: Button, Edit, Text, CheckBox, ComboBox, ListItem, MenuItem, TabItem, RadioButton, DataItem)");
  }

  class UiaError : Exception { public UiaError(string m) : base(m) { } }

  [MTAThread]
  static int Main() {
    SetProcessDPIAware();
    var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    var output = Console.OpenStandardOutput();
    string line;
    while ((line = input.ReadLine()) != null) {
      if (line.Trim().Length == 0) continue;
      Dictionary<string, object> res;
      object id = null;
      try {
        var req = (Dictionary<string, object>)Json.DeserializeObject(line);
        req.TryGetValue("id", out id);
        res = Handle(req);
        res["ok"] = true;
      } catch (Exception e) {
        res = new Dictionary<string, object>();
        res["ok"] = false;
        res["error"] = e is UiaError ? e.Message : e.GetType().Name + ": " + e.Message;
      }
      res["id"] = id;
      var bytes = Encoding.UTF8.GetBytes(Json.Serialize(res) + "\n");
      output.Write(bytes, 0, bytes.Length);
      output.Flush();
    }
    return 0;
  }

  static string Str(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? Convert.ToString(v) : null; }
  static int Int(Dictionary<string, object> d, string k, int def) { object v; return d.TryGetValue(k, out v) && v != null ? Convert.ToInt32(v) : def; }
  static bool Bool(Dictionary<string, object> d, string k, bool def) { object v; return d.TryGetValue(k, out v) && v != null ? Convert.ToBoolean(v) : def; }
  static Dictionary<string, object> Sel(Dictionary<string, object> req) {
    object v;
    if (!req.TryGetValue("sel", out v) || v == null) throw new UiaError("sel이 필요합니다");
    var s = v as Dictionary<string, object>;
    if (s == null) { s = new Dictionary<string, object>(); s["id"] = Convert.ToString(v); }
    return s;
  }

  static Dictionary<string, object> Handle(Dictionary<string, object> req) {
    string op = Str(req, "op");
    if (U == null) U = new CUIAutomation8();
    if (op != "attach" && op != "ping") RefreshMain();
    var r = new Dictionary<string, object>();
    switch (op) {
      case "ping": return r;
      case "attach": {
        Job = Str(req, "job") ?? "";
        Desk = Str(req, "desktop") ?? "";
        int timeout = Int(req, "timeoutMs", 60000);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        bool seen = false, jobSeen = false;
        // 작업 개체 도우미(hq-job)는 작업 개체가 빌 때 끝난다. 곧바로 끝나는 앱은 작업 개체와 데스크톱이 이 도우미가 열기 전에 사라지므로 그 프로세스로 본다
        int launcherPid = Int(req, "launcherPid", 0);
        IntPtr launcher = launcherPid > 0 ? OpenProcess(0x00100000, false, (uint)launcherPid) : IntPtr.Zero;
        if (launcherPid > 0 && launcher == IntPtr.Zero) throw new UiaError("앱이 창을 띄우기 전에 끝났습니다");
        try {
        while (true) {
          if (launcher != IntPtr.Zero && WaitForSingleObject(launcher, 0) == 0) throw new UiaError("앱이 창을 띄우기 전에 끝났습니다");
          // 작업 개체와 데스크톱은 작업 개체 도우미가 앱을 띄우면서 만든다. 붙기가 더 빠를 수 있다
          if (Desk.Length > 0 && DeskHandle == IntPtr.Zero) DeskHandle = OpenDesktopW(Desk, 0, false, 0x41);
          var pids = JobPids();
          // 작업 개체는 안이 비면 도우미가 닫아 사라진다: 열렸다가 못 열면 끝난 것이다 (프로세스를 한 번도 보지 못했어도)
          if (JobOpen) jobSeen = true;
          else if (jobSeen) throw new UiaError("앱이 창을 띄우기 전에 끝났습니다");
          if (pids.Count > 0) seen = true;
          else if (seen) throw new UiaError("앱이 창을 띄우기 전에 끝났습니다");
          if (sw.ElapsedMilliseconds > timeout) {
            if (Desk.Length > 0 && DeskHandle == IntPtr.Zero) throw new UiaError("숨은 데스크톱을 열지 못했습니다: " + Desk);
            if (!jobSeen) throw new UiaError("작업 개체를 찾지 못했습니다: " + Job);
            if (!seen) throw new UiaError("앱 프로세스를 찾지 못했습니다 (작업 개체 " + Job + ")");
            throw new UiaError((timeout / 1000.0) + "초 안에 앱 창이 나타나지 않았습니다");
          }
          if (Desk.Length > 0 && DeskHandle == IntPtr.Zero) { Thread.Sleep(100); continue; }
          MainHwnd = FindMain(pids);
          if (MainHwnd != IntPtr.Zero) break;
          Thread.Sleep(250);
        }
        } finally {
          if (launcher != IntPtr.Zero) CloseHandle(launcher);
        }
        // Chromium(Electron, WebView2)은 UIA 클라이언트가 처음 물을 때 웹 내용의 접근성 트리를 만든다. 문서 요소가 생길 때까지 기다린다
        if (ClassOf(MainHwnd).StartsWith("Chrome_WidgetWin")) { r["chromium"] = true; WaitDocument(MainHwnd); }
        r["readyMs"] = sw.ElapsedMilliseconds;
        // 첫 화면 뜨기(settleMs): 창이 생긴 뒤 잠시 기다려 가장 큰 창을 다시 고른다 (시작 화면 뒤 주 창. window.ts와 같음)
        int settle = Int(req, "settleMs", 0);
        if (settle > 0) {
          Thread.Sleep(settle);
          var again = FindMain(JobPids());
          if (again != IntPtr.Zero && again != MainHwnd) {
            MainHwnd = again;
            if (ClassOf(MainHwnd).StartsWith("Chrome_WidgetWin")) { r["chromium"] = true; WaitDocument(MainHwnd); }
          }
          // 기다리는 동안 창이 모두 사라졌다 (창을 띄우고 곧 끝난 앱): 빈 첫 화면을 돌려주지 않는다
          if (again == IntPtr.Zero && !(IsWindow(MainHwnd) && IsWindowVisible(MainHwnd)))
            throw new UiaError(JobPids().Count == 0 ? "앱이 창을 띄운 뒤 곧 끝났습니다" : "앱 창이 띄운 뒤 곧 사라졌습니다 (숨었을 수 있음)");
        }
        var w = WindowInfo(MainHwnd);
        foreach (var kv in w) r[kv.Key] = kv.Value;
        return r;
      }
      case "windows": {
        var list = new List<object>();
        foreach (var h in AppWindows()) list.Add(WindowInfo(h));
        r["windows"] = list;
        return r;
      }
      case "tree": {
        bool truncated;
        r["text"] = Tree(Int(req, "maxChars", 30000), out truncated);
        r["truncated"] = truncated;
        return r;
      }
      case "find": return Info(Resolve(Sel(req), Int(req, "timeoutMs", 5000)));
      case "count": r["count"] = Matches(Sel(req)).Count; return r;
      case "gone": {
        var sel = Sel(req);
        int timeout = Int(req, "timeoutMs", 5000);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true) {
          int n = Matches(sel).Count;
          if (n == 0) return r;
          if (sw.ElapsedMilliseconds >= timeout) throw new UiaError("요소가 " + (timeout / 1000.0) + "초 안에 사라지지 않았습니다: " + Json.Serialize(sel) + " (" + n + "개 남음)");
          Thread.Sleep(100);
        }
      }
      case "close": {
        // 창 닫기 단추를 누른 것과 같다 (WM_CLOSE). 앱이 확인 대화 상자를 띄울 수 있다
        IntPtr h = MainHwnd;
        string title = Str(req, "window");
        if (!string.IsNullOrEmpty(title)) {
          h = IntPtr.Zero;
          foreach (var w in AppWindows()) if (TitleOf(w).IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) { h = w; break; }
          if (h == IntPtr.Zero) throw new UiaError("창을 찾지 못했습니다: " + title);
        }
        if (!InApp(h)) throw new UiaError("앱 창이 없습니다");
        NotBlocked(h, null);
        PostMessageW(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
        Thread.Sleep(100);
        return r;
      }
      case "text": r["text"] = TextOf(Resolve(Sel(req), Int(req, "timeoutMs", 5000))); return r;
      case "click": r["how"] = Click(Usable(Resolve(Sel(req), Int(req, "timeoutMs", 5000)))); return r;
      case "fill": {
        var el = Usable(Resolve(Sel(req), Int(req, "timeoutMs", 5000)));
        var vp = el.GetCurrentPattern(UIA_ValuePatternId) as IUIAutomationValuePattern;
        if (vp == null) throw new UiaError("값을 넣을 수 없는 요소입니다 (Value 패턴 없음): " + Describe(el));
        if (vp.CurrentIsReadOnly != 0) throw new UiaError("읽기 전용 요소입니다: " + Describe(el));
        string text = Str(req, "text") ?? "";
        Call(delegate { vp.SetValue(text); }, 3000);
        return r;
      }
      case "select": r["text"] = Select(Usable(Resolve(Sel(req), Int(req, "timeoutMs", 5000))), Str(req, "option") ?? ""); return r;
      case "check": r["state"] = Check(Usable(Resolve(Sel(req), Int(req, "timeoutMs", 5000))), Bool(req, "on", true)); return r;
      case "press": {
        object s;
        IUIAutomationElement el = req.TryGetValue("sel", out s) && s != null ? Usable(Resolve(Sel(req), Int(req, "timeoutMs", 5000))) : null;
        r["target"] = Press(el, Str(req, "key") ?? "");
        return r;
      }
      case "dialog": {
        int timeout = Int(req, "timeoutMs", 5000);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (true) {
          foreach (var h in AppWindows()) {
            // 알림 상자(#32770)는 다른 창이 없어 주 창이 됐어도 대화 상자다
            if (h == MainHwnd && ClassOf(h) != "#32770") continue;
            if (GetWindow(h, 4) == IntPtr.Zero && ClassOf(h) != "#32770") continue;
            var d = WindowInfo(h);
            var el = U.ElementFromHandle(h);
            var texts = new List<string>();
            var buttons = new List<string>();
            var all = el.FindAll(TreeScope.TreeScope_Descendants, U.CreateTrueCondition());
            for (int i = 0; i < all.Length; i++) {
              var k = all.GetElement(i);
              if (k.CurrentControlType == TextType && !string.IsNullOrEmpty(k.CurrentName)) texts.Add(k.CurrentName);
              else if (k.CurrentControlType == ButtonType && !string.IsNullOrEmpty(k.CurrentName) && !IsCaptionButton(k)) buttons.Add(k.CurrentName);
            }
            d["text"] = string.Join("\n", texts);
            d["buttons"] = buttons;
            return d;
          }
          if (sw.ElapsedMilliseconds > timeout) throw new UiaError((timeout / 1000.0) + "초 안에 대화 상자가 나타나지 않았습니다");
          Thread.Sleep(100);
        }
      }
      case "shot": {
        IntPtr h = MainHwnd;
        string title = Str(req, "window");
        if (!string.IsNullOrEmpty(title)) {
          h = IntPtr.Zero;
          foreach (var w in AppWindows()) if (TitleOf(w).IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) { h = w; break; }
          if (h == IntPtr.Zero) throw new UiaError("창을 찾지 못했습니다: " + title);
        }
        if (h == IntPtr.Zero || !IsWindow(h)) throw new UiaError("앱 창이 없습니다");
        return Shot(h, Str(req, "file"));
      }
      default: throw new UiaError("모르는 요청입니다: " + op);
    }
  }

  // ---------- 창 ----------
  // 마지막 JobPids에서 작업 개체를 열었는지
  static bool JobOpen = false;
  static HashSet<uint> JobPids() {
    var set = new HashSet<uint>();
    JobOpen = false;
    if (Job.Length == 0) return set;
    IntPtr job = OpenJobObjectW(4, false, Job);
    if (job == IntPtr.Zero) return set;
    JobOpen = true;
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
  static string ClassOf(IntPtr h) { var s = new StringBuilder(256); GetClassNameW(h, s, 256); return s.ToString(); }
  static string TitleOf(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  // 앱의 보이는 최상위 창 (Z 순서: 위에 있는 것부터). 입력기 표시기·도움말 풍선은 뺀다
  static List<IntPtr> AppWindows() { return AppWindows(JobPids()); }
  static List<IntPtr> AppWindows(HashSet<uint> pids) {
    var list = new List<IntPtr>();
    EnumProc look = delegate (IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (!pids.Contains(p) || !IsWindowVisible(h)) return true;
      string c = ClassOf(h);
      if (c.StartsWith("UAC") || c == "tooltips_class32" || c == "Touch Tooltip Window" || c == "IME" || c == "MSCTFIME UI") return true;
      RECT r; GetWindowRect(h, out r);
      if (r.Right - r.Left < 2 || r.Bottom - r.Top < 2) return true;
      if (!list.Contains(h)) list.Add(h);
      return true;
    };
    if (DeskHandle != IntPtr.Zero) EnumDesktopWindows(DeskHandle, look, IntPtr.Zero);
    else EnumWindows(look, IntPtr.Zero);
    return list;
  }
  static void WaitDocument(IntPtr h) {
    var doc = U.CreatePropertyCondition(UIA_ControlTypePropertyId, 50030);
    var root = U.ElementFromHandle(h);
    var dw = System.Diagnostics.Stopwatch.StartNew();
    while (dw.ElapsedMilliseconds < 5000 && root.FindFirst(TreeScope.TreeScope_Descendants, doc) == null) Thread.Sleep(100);
  }
  // 붙을 때 고른 주 창이 사라졌거나 숨었으면(시작 화면 뒤 주 창) 다시 고른다. 앱 창이 하나도 없으면 그대로 둔다 (쓰는 곳이 IsWindow로 거른다)
  static void RefreshMain() {
    if (Job.Length == 0) return;
    if (MainHwnd != IntPtr.Zero && IsWindow(MainHwnd) && IsWindowVisible(MainHwnd)) return;
    var m = FindMain(JobPids());
    if (m != IntPtr.Zero) MainHwnd = m;
  }
  // 앱(작업 개체)의 창인지. 창 핸들은 창이 없어진 뒤 다른 프로그램에 다시 쓰일 수 있다
  static bool InApp(IntPtr h) {
    if (h == IntPtr.Zero || !IsWindow(h)) return false;
    uint p; GetWindowThreadProcessId(h, out p);
    return p != 0 && JobPids().Contains(p);
  }
  // 요소가 든 최상위 창 (WPF·Chromium 요소는 자기 창 핸들이 없어 조상에서 찾는다)
  static IntPtr RootOf(IUIAutomationElement el) {
    var w = U.RawViewWalker;
    for (var e = el; e != null; e = w.GetParentElement(e)) {
      IntPtr h = e.CurrentNativeWindowHandle;
      if (h != IntPtr.Zero) return GetAncestor(h, 2);
    }
    return IntPtr.Zero;
  }
  // 주 창: 보이는 창에 딸리지 않은 가장 큰 창 (window.ts와 거의 같은 규칙. 최소화한 창도 조작은 되므로 빼지 않는다).
  // 알림 상자(#32770)는 다른 창이 없을 때만 주 창으로 본다 (주 창을 닫은 뒤나 Load에서 띄운 알림이 주 창이 되면 dialog가 못 찾음)
  static IntPtr FindMain(HashSet<uint> pids) {
    IntPtr best = IntPtr.Zero, box = IntPtr.Zero; long area = 0, boxArea = 0;
    foreach (var h in AppWindows(pids)) {
      // 다른 창에 딸린 창(대화 상자)은 빼되, 주인이 보이지 않는 창(WinForms·WPF ShowInTaskbar=false의 숨은 주인)은 주 창으로 본다
      IntPtr owner = GetWindow(h, 4);
      if (owner != IntPtr.Zero && IsWindowVisible(owner)) continue;
      RECT r; GetWindowRect(h, out r);
      long w = r.Right - r.Left, hh = r.Bottom - r.Top;
      if (w < 80 || hh < 60) continue;
      if (ClassOf(h) == "#32770") { if (w * hh > boxArea) { box = h; boxArea = w * hh; } continue; }
      if (w * hh > area) { best = h; area = w * hh; }
    }
    return best != IntPtr.Zero ? best : box;
  }
  static bool Wpf(IntPtr h) { return ClassOf(h).StartsWith("HwndWrapper[") && (GetWindowLongW(h, -20) & 0x80000) == 0; }
  static Dictionary<string, object> WindowInfo(IntPtr h) {
    var d = new Dictionary<string, object>();
    RECT r; GetWindowRect(h, out r);
    d["title"] = TitleOf(h);
    d["className"] = ClassOf(h);
    d["width"] = r.Right - r.Left;
    d["height"] = r.Bottom - r.Top;
    d["main"] = h == MainHwnd;
    if (Wpf(h)) d["wpf"] = true;
    return d;
  }

  // ---------- 찾기 ----------
  static IUIAutomationCondition Condition(Dictionary<string, object> sel) {
    var parts = new List<IUIAutomationCondition>();
    string id = Str(sel, "id"), name = Str(sel, "name"), type = Str(sel, "type");
    if (id != null) parts.Add(U.CreatePropertyCondition(UIA_AutomationIdPropertyId, id));
    if (name != null) parts.Add(U.CreatePropertyCondition(UIA_NamePropertyId, name));
    if (type != null) parts.Add(U.CreatePropertyCondition(UIA_ControlTypePropertyId, TypeId(type)));
    if (parts.Count == 0) return U.CreateTrueCondition();
    var c = parts[0];
    for (int i = 1; i < parts.Count; i++) c = U.CreateAndCondition(c, parts[i]);
    return c;
  }
  static List<IUIAutomationElement> Matches(Dictionary<string, object> sel) {
    if (Str(sel, "id") == null && Str(sel, "name") == null && Str(sel, "type") == null && Str(sel, "nameContains") == null)
      throw new UiaError("sel에 id, name, nameContains, type 가운데 하나는 있어야 합니다");
    var cond = Condition(sel);
    string window = Str(sel, "window"), contains = Str(sel, "nameContains");
    var found = new List<IUIAutomationElement>();
    foreach (var h in AppWindows()) {
      if (window != null && TitleOf(h).IndexOf(window, StringComparison.OrdinalIgnoreCase) < 0) continue;
      IUIAutomationElement root;
      try { root = U.ElementFromHandle(h); } catch { continue; }
      var all = root.FindAll(TreeScope.TreeScope_Subtree, cond);
      for (int i = 0; i < all.Length; i++) {
        var el = all.GetElement(i);
        if (contains != null && (el.CurrentName ?? "").IndexOf(contains, StringComparison.OrdinalIgnoreCase) < 0) continue;
        found.Add(el);
      }
    }
    return found;
  }
  static IUIAutomationElement Resolve(Dictionary<string, object> sel, int timeoutMs) {
    int index = Int(sel, "index", 0);
    var sw = System.Diagnostics.Stopwatch.StartNew();
    while (true) {
      var m = Matches(sel);
      if (m.Count > index) return m[index];
      if (sw.ElapsedMilliseconds >= timeoutMs) {
        var titles = new List<string>();
        foreach (var h in AppWindows()) titles.Add("\"" + TitleOf(h) + "\"");
        throw new UiaError("요소를 찾지 못했습니다 (" + (timeoutMs / 1000.0) + "초): " + Json.Serialize(sel) + (m.Count > 0 ? " (맞는 요소 " + m.Count + "개, index " + index + ")" : "") + ". 앱 창: " + (titles.Count > 0 ? string.Join(", ", titles) : "없음 (앱이 끝났을 수 있음)"));
      }
      Thread.Sleep(100);
    }
  }
  static IUIAutomationElement Usable(IUIAutomationElement el) {
    if (el.CurrentIsEnabled == 0) throw new UiaError("비활성 요소입니다: " + Describe(el));
    // 요소 설명은 막혔을 때만 읽는다 (속성 읽기는 앱 프로세스를 다녀오는 호출이라 조작마다 읽으면 느려짐)
    NotBlocked(RootOf(el), el);
    return el;
  }
  // 모달 대화 상자가 열려 있으면 주인 창이 꺼진다. 사람은 그 창을 누르거나 닫을 수 없으므로 창 메시지로도 하지 않는다.
  // 대화 상자를 닫은 직후면 처리기가 끝나 주인 창이 다시 켜질 때까지 1초 기다린다
  static void NotBlocked(IntPtr root, IUIAutomationElement el) {
    if (root == IntPtr.Zero || IsWindowEnabled(root)) return;
    var sw = System.Diagnostics.Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < 1000 && IsWindow(root) && !IsWindowEnabled(root)) Thread.Sleep(50);
    if (!IsWindow(root) || IsWindowEnabled(root)) return;
    var open = new List<string>();
    foreach (var h in AppWindows()) if (h != root && IsWindowEnabled(h)) open.Add("\"" + TitleOf(h) + "\"");
    throw new UiaError("모달 대화 상자에 막힌 창입니다 (" + (el != null ? Describe(el) : "닫기") + ", 창 \"" + TitleOf(root) + "\"). 열린 창: " + (open.Count > 0 ? string.Join(", ", open) : "없음") + ". 대화 상자를 먼저 닫으세요");
  }
  static string Describe(IUIAutomationElement el) {
    string s = TypeName(el.CurrentControlType);
    if (!string.IsNullOrEmpty(el.CurrentName)) s += " \"" + el.CurrentName + "\"";
    if (!string.IsNullOrEmpty(el.CurrentAutomationId)) s += " #" + el.CurrentAutomationId;
    return s;
  }
  static bool IsCaptionButton(IUIAutomationElement el) {
    string id = el.CurrentAutomationId ?? "";
    return id == "Close" || id == "Minimize-Restore" || id == "Maximize-Restore" || el.CurrentClassName == "WinCaptionButton";
  }

  // ---------- 읽기 ----------
  static string TextOf(IUIAutomationElement el) {
    int type = el.CurrentControlType;
    var vp = el.GetCurrentPattern(UIA_ValuePatternId) as IUIAutomationValuePattern;
    // 입력 칸은 값이 비어도 값이다 (이름표 글자를 값으로 착각하지 않게)
    if (vp != null && (type == 50004 || type == 50003 || type == 50030 || type == 50016)) return vp.CurrentValue ?? "";
    if (vp != null && !string.IsNullOrEmpty(vp.CurrentValue)) return vp.CurrentValue;
    // 고르는 요소(WPF 콤보 상자, 목록, 탭)는 고른 항목의 이름 (안의 글을 모두 이으면 모든 항목이 나온다)
    string picked = Selected(el);
    if (picked != null && (picked.Length > 0 || type == 50003)) return picked;
    if (!string.IsNullOrEmpty(el.CurrentName)) return el.CurrentName;
    var all = el.FindAll(TreeScope.TreeScope_Descendants, U.CreatePropertyCondition(UIA_ControlTypePropertyId, TextType));
    var sb = new StringBuilder();
    for (int i = 0; i < all.Length; i++) sb.Append(all.GetElement(i).CurrentName);
    if (sb.Length > 0) return sb.ToString();
    var tp = el.GetCurrentPattern(UIA_TextPatternId) as IUIAutomationTextPattern;
    return tp != null ? tp.DocumentRange.GetText(100000) : "";
  }
  static string Selected(IUIAutomationElement el) {
    var sel = el.GetCurrentPattern(UIA_SelectionPatternId) as IUIAutomationSelectionPattern;
    if (sel == null) return null;
    var arr = sel.GetCurrentSelection();
    var names = new List<string>();
    for (int i = 0; i < arr.Length; i++) names.Add(arr.GetElement(i).CurrentName ?? "");
    return string.Join(", ", names);
  }
  static Dictionary<string, object> Info(IUIAutomationElement el) {
    var d = new Dictionary<string, object>();
    d["type"] = TypeName(el.CurrentControlType);
    d["name"] = el.CurrentName ?? "";
    d["id"] = el.CurrentAutomationId ?? "";
    d["className"] = el.CurrentClassName ?? "";
    d["enabled"] = el.CurrentIsEnabled != 0;
    d["focused"] = el.CurrentHasKeyboardFocus != 0;
    d["offscreen"] = el.CurrentIsOffscreen != 0;
    var vp = el.GetCurrentPattern(UIA_ValuePatternId) as IUIAutomationValuePattern;
    if (vp != null) { d["value"] = vp.CurrentValue ?? ""; d["readOnly"] = vp.CurrentIsReadOnly != 0; }
    var tp = el.GetCurrentPattern(UIA_TogglePatternId) as IUIAutomationTogglePattern;
    if (tp != null) d["toggled"] = tp.CurrentToggleState == ToggleState.ToggleState_On ? "on" : tp.CurrentToggleState == ToggleState.ToggleState_Off ? "off" : "indeterminate";
    var sp = el.GetCurrentPattern(UIA_SelectionItemPatternId) as IUIAutomationSelectionItemPattern;
    if (sp != null) d["selected"] = sp.CurrentIsSelected != 0;
    var ep = el.GetCurrentPattern(UIA_ExpandCollapsePatternId) as IUIAutomationExpandCollapsePattern;
    if (ep != null) d["expanded"] = ep.CurrentExpandCollapseState == ExpandCollapseState.ExpandCollapseState_Expanded;
    var rp = el.GetCurrentPattern(UIA_RangeValuePatternId) as IUIAutomationRangeValuePattern;
    if (rp != null) { d["rangeValue"] = rp.CurrentValue; d["min"] = rp.CurrentMinimum; d["max"] = rp.CurrentMaximum; }
    var b = el.CurrentBoundingRectangle;
    d["rect"] = new int[] { b.left, b.top, b.right - b.left, b.bottom - b.top };
    return d;
  }
  // 감정사가 선택자를 고르는 글: 이름 없는 틀(Pane, Group, Custom)은 줄을 쓰지 않고 그 안만, 제목 줄(창 단추)은 뺀다
  static string Tree(int maxChars, out bool truncated) {
    var sb = new StringBuilder();
    truncated = false;
    var wins = AppWindows();
    if (MainHwnd != IntPtr.Zero && wins.Remove(MainHwnd)) wins.Insert(0, MainHwnd);
    foreach (var h in wins) {
      sb.Append("## 창 \"").Append(TitleOf(h)).Append("\"").Append(h == MainHwnd ? " (주 창)" : "").Append(Wpf(h) ? " (WPF)" : "").Append('\n');
      try { Walk(U.ElementFromHandle(h), 0, sb, maxChars, 0); } catch (Exception e) { sb.Append("(읽지 못함: ").Append(e.Message).Append(")\n"); }
      if (sb.Length > maxChars) { truncated = true; break; }
    }
    string s = sb.ToString();
    if (s.Length > maxChars) { truncated = true; s = s.Substring(0, maxChars); }
    return s;
  }
  static void Walk(IUIAutomationElement el, int depth, StringBuilder sb, int maxChars, int level) {
    if (sb.Length > maxChars || level > 40) return;
    int type = el.CurrentControlType;
    if (type == 50037) return;
    string name = el.CurrentName ?? "", id = el.CurrentAutomationId ?? "";
    bool frame = (type == 50033 || type == 50026 || type == 50025) && name.Length == 0 && id.Length == 0;
    int next = depth;
    if (!frame) {
      sb.Append(' ', depth * 2).Append(TypeName(type));
      if (name.Length > 0) sb.Append(" \"").Append(Clip(name, 120)).Append('"');
      if (id.Length > 0) sb.Append(" #").Append(id);
      var vp = el.GetCurrentPattern(UIA_ValuePatternId) as IUIAutomationValuePattern;
      if (vp != null && !string.IsNullOrEmpty(vp.CurrentValue) && vp.CurrentValue != name) sb.Append(" value=\"").Append(Clip(vp.CurrentValue, 120)).Append('"');
      else if (vp == null && type == 50003) { string picked = Selected(el); if (!string.IsNullOrEmpty(picked)) sb.Append(" value=\"").Append(Clip(picked, 120)).Append('"'); }
      var tp = el.GetCurrentPattern(UIA_TogglePatternId) as IUIAutomationTogglePattern;
      if (tp != null) sb.Append(tp.CurrentToggleState == ToggleState.ToggleState_On ? " (체크됨)" : " (체크 안 됨)");
      var sp = el.GetCurrentPattern(UIA_SelectionItemPatternId) as IUIAutomationSelectionItemPattern;
      if (sp != null && sp.CurrentIsSelected != 0) sb.Append(" (선택됨)");
      if (el.CurrentIsEnabled == 0) sb.Append(" (비활성)");
      sb.Append('\n');
      next = depth + 1;
      // 글자 요소의 안쪽(같은 글을 다시 쪼갠 것)은 쓰지 않는다
      if (type == TextType) return;
    }
    var w = U.ControlViewWalker;
    for (var c = w.GetFirstChildElement(el); c != null; c = w.GetNextSiblingElement(c)) {
      Walk(c, next, sb, maxChars, level + 1);
      if (sb.Length > maxChars) return;
    }
  }
  static string Clip(string s, int n) { s = s.Replace("\r", " ").Replace("\n", " "); return s.Length > n ? s.Substring(0, n) + "…" : s; }

  // ---------- 조작 ----------
  // 패턴 호출을 따로 돌린다. 모달 대화 상자를 띄우는 호출은 닫힐 때까지 돌아오지 않으므로, 제한 시간이 지나면 기다리지 않고 넘어간다
  static bool Call(ThreadStart f, int ms) {
    Exception err = null;
    var t = new Thread(delegate () { try { f(); } catch (Exception e) { err = e; } });
    t.IsBackground = true;
    t.Start();
    bool done = t.Join(ms);
    if (err != null) throw err;
    return done;
  }
  // 창 종류의 바탕 클래스 (WinForms의 WindowsForms10.BUTTON…도 button)
  static string NativeClass(IntPtr h) {
    var s = new StringBuilder(64);
    RealGetWindowClassW(h, s, 64);
    return s.ToString().ToLowerInvariant();
  }
  // 체크 상자·라디오 단추도 바탕이 button이다. BM_CLICK은 사람이 누른 것과 같다
  static bool IsWin32Button(IntPtr h) { return h != IntPtr.Zero && NativeClass(h) == "button"; }
  // BM_CLICK을 다른 스레드에서 SendMessage로 보내, 처리기가 끝나거나 모달 대화 상자가 열리거나(그 창이 꺼짐) 3초가 될 때까지 기다린다.
  // PostMessage로 보내고 바로 돌아오면, 처리기가 일을 한 뒤 띄운 대화 상자보다 다음 조작이 먼저 들어가 그 모달 루프 안에서 처리된다
  static void ClickButton(IntPtr h) {
    IntPtr root = GetAncestor(h, 2);
    var t = new Thread(delegate () { IntPtr res; SendMessageTimeoutW(h, 0x00F5, IntPtr.Zero, IntPtr.Zero, 0, 60000, out res); });
    t.IsBackground = true;
    t.Start();
    var sw = System.Diagnostics.Stopwatch.StartNew();
    while (!t.Join(20)) {
      if (root != IntPtr.Zero && (!IsWindow(root) || !IsWindowEnabled(root))) break;
      if (sw.ElapsedMilliseconds > 3000) break;
    }
  }
  static string Click(IUIAutomationElement el) {
    IntPtr h = el.CurrentNativeWindowHandle;
    if (IsWin32Button(h)) { ClickButton(h); return "BM_CLICK"; }
    var ip = el.GetCurrentPattern(UIA_InvokePatternId) as IUIAutomationInvokePattern;
    if (ip != null) return Call(delegate { ip.Invoke(); }, 2000) ? "Invoke" : "Invoke (돌아오지 않음: 모달 대화 상자가 떴을 수 있음)";
    var tp = el.GetCurrentPattern(UIA_TogglePatternId) as IUIAutomationTogglePattern;
    if (tp != null) { Call(delegate { tp.Toggle(); }, 2000); return "Toggle"; }
    var sp = el.GetCurrentPattern(UIA_SelectionItemPatternId) as IUIAutomationSelectionItemPattern;
    if (sp != null) { Call(delegate { sp.Select(); }, 2000); return "Select"; }
    var ep = el.GetCurrentPattern(UIA_ExpandCollapsePatternId) as IUIAutomationExpandCollapsePattern;
    if (ep != null) {
      bool open = ep.CurrentExpandCollapseState == ExpandCollapseState.ExpandCollapseState_Expanded;
      Call(delegate { if (open) ep.Collapse(); else ep.Expand(); }, 2000);
      return open ? "Collapse" : "Expand";
    }
    var lp = el.GetCurrentPattern(UIA_LegacyIAccessiblePatternId) as IUIAutomationLegacyIAccessiblePattern;
    if (lp != null && !string.IsNullOrEmpty(lp.CurrentDefaultAction)) return Call(delegate { lp.DoDefaultAction(); }, 2000) ? "DoDefaultAction" : "DoDefaultAction (돌아오지 않음)";
    throw new UiaError("누를 수 없는 요소입니다 (Invoke·Toggle·SelectionItem·ExpandCollapse 패턴 없음): " + Describe(el));
  }
  static string Select(IUIAutomationElement el, string option) {
    var cond = U.CreatePropertyCondition(UIA_NamePropertyId, option);
    var item = el.FindFirst(TreeScope.TreeScope_Descendants, cond);
    var ep = el.GetCurrentPattern(UIA_ExpandCollapsePatternId) as IUIAutomationExpandCollapsePattern;
    if (item == null || item.CurrentIsOffscreen != 0) {
      if (ep != null) Call(delegate { ep.Expand(); }, 2000);
      else {
        // WinForms 드롭다운: 펼치기 패턴 대신 '열기' 단추가 있다
        var open = el.FindFirst(TreeScope.TreeScope_Children, U.CreatePropertyCondition(UIA_ControlTypePropertyId, ButtonType));
        var ip = open == null ? null : open.GetCurrentPattern(UIA_InvokePatternId) as IUIAutomationInvokePattern;
        if (ip != null) Call(delegate { ip.Invoke(); }, 2000);
      }
      var sw = System.Diagnostics.Stopwatch.StartNew();
      item = null;
      while (item == null && sw.ElapsedMilliseconds < 3000) {
        item = el.FindFirst(TreeScope.TreeScope_Descendants, cond);
        // 펼친 목록이 따로 뜬 창일 수 있다
        if (item == null) foreach (var h in AppWindows()) { try { item = U.ElementFromHandle(h).FindFirst(TreeScope.TreeScope_Descendants, U.CreateAndCondition(cond, U.CreatePropertyCondition(UIA_ControlTypePropertyId, 50007))); } catch { } if (item != null) break; }
        if (item == null) Thread.Sleep(100);
      }
    }
    if (item == null) throw new UiaError("항목을 찾지 못했습니다: \"" + option + "\" (" + Describe(el) + ")");
    var sp = item.GetCurrentPattern(UIA_SelectionItemPatternId) as IUIAutomationSelectionItemPattern;
    if (sp != null) Call(delegate { sp.Select(); }, 2000);
    else Click(item);
    if (ep != null) { try { if (ep.CurrentExpandCollapseState == ExpandCollapseState.ExpandCollapseState_Expanded) Call(delegate { ep.Collapse(); }, 2000); } catch { } }
    // Win32·WinForms 드롭다운은 펼친 목록이 열린 채 남는다 (열린 동안 그 앱의 UIA 호출이 조작마다 약 1초씩 느려졌다).
    // 목록에서 고른 것은 Enter로 닫아야 확정된다 (CB_SHOWDROPDOWN으로 닫으면 처음 값으로 돌아갔다). 닫힌 뒤의 Enter는 폼의 기본 단추를 누르므로 열렸을 때만 보낸다
    IntPtr combo = el.CurrentNativeWindowHandle;
    if (combo != IntPtr.Zero && NativeClass(combo) == "combobox" && Dropped(combo)) {
      PostKey(combo, 0x0D);
      var sw = System.Diagnostics.Stopwatch.StartNew();
      while (sw.ElapsedMilliseconds < 1000 && Dropped(combo)) Thread.Sleep(50);
    }
    Thread.Sleep(100);
    return TextOf(el);
  }
  static string Check(IUIAutomationElement el, bool on) {
    var tp = el.GetCurrentPattern(UIA_TogglePatternId) as IUIAutomationTogglePattern;
    if (tp != null) {
      for (int i = 0; i < 3; i++) {
        bool now = tp.CurrentToggleState == ToggleState.ToggleState_On;
        if (now == on) return on ? "on" : "off";
        Call(delegate { tp.Toggle(); }, 2000);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < 1000 && (tp.CurrentToggleState == ToggleState.ToggleState_On) == now) Thread.Sleep(50);
      }
      throw new UiaError("체크 상태를 바꾸지 못했습니다: " + Describe(el));
    }
    var sp = el.GetCurrentPattern(UIA_SelectionItemPatternId) as IUIAutomationSelectionItemPattern;
    if (sp != null) {
      if (!on) throw new UiaError("라디오 단추는 끌 수 없습니다. 다른 항목을 고르세요: " + Describe(el));
      Call(delegate { sp.Select(); }, 2000);
      return "on";
    }
    throw new UiaError("체크할 수 없는 요소입니다 (Toggle·SelectionItem 패턴 없음): " + Describe(el));
  }
  static uint KeyCode(string key) {
    switch (key.ToLowerInvariant()) {
      case "enter": return 0x0D; case "escape": case "esc": return 0x1B; case "tab": return 0x09; case "space": return 0x20;
      case "backspace": return 0x08; case "delete": return 0x2E; case "insert": return 0x2D; case "home": return 0x24; case "end": return 0x23;
      case "pageup": return 0x21; case "pagedown": return 0x22; case "up": case "arrowup": return 0x26; case "down": case "arrowdown": return 0x28;
      case "left": case "arrowleft": return 0x25; case "right": case "arrowright": return 0x27;
    }
    if (key.Length >= 2 && key.Length <= 3 && (key[0] == 'F' || key[0] == 'f')) { int n; if (int.TryParse(key.Substring(1), out n) && n >= 1 && n <= 12) return (uint)(0x70 + n - 1); }
    if (key.Length == 1) { char c = char.ToUpperInvariant(key[0]); if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return c; }
    throw new UiaError("보낼 수 없는 키입니다: " + key + " (Enter, Escape, Tab, Space, Backspace, Delete, Home, End, PageUp, PageDown, Up, Down, Left, Right, F1~F12, 글자 하나. 조합키는 안 됩니다)");
  }
  static string Press(IUIAutomationElement el, string key) {
    uint vk = KeyCode(key);
    IntPtr target = IntPtr.Zero;
    if (el != null) {
      Call(delegate { el.SetFocus(); }, 2000);
      Thread.Sleep(100);
      target = el.CurrentNativeWindowHandle;
    }
    if (target == IntPtr.Zero) {
      // 초점을 가진 창 (WPF는 최상위 창, Chromium은 내용 창). 다른 데스크톱의 스레드도 읽힌다.
      // 기준 창이 없으면 멈춘다: 스레드 0의 GetGUIThreadInfo는 사용자 화면의 맨 앞 창을 돌려준다
      IntPtr basis = el != null ? RootOf(el) : MainHwnd;
      if (!InApp(basis)) throw new UiaError("키를 보낼 앱 창이 없습니다 (앱이 창을 닫았거나 끝났을 수 있음)");
      uint pid;
      uint tid = GetWindowThreadProcessId(basis, out pid);
      var gi = new GUITHREADINFO(); gi.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
      if (tid != 0 && GetGUIThreadInfo(tid, ref gi)) target = gi.hwndFocus != IntPtr.Zero ? gi.hwndFocus : gi.hwndActive;
      if (!InApp(target)) target = basis;
    }
    // 키는 앱의 창에만 보낸다 (사람이 보는 화면으로 가지 않게)
    if (!InApp(target)) throw new UiaError("키를 보낼 앱 창이 없습니다 (앱이 창을 닫았거나 끝났을 수 있음)");
    PostKey(target, vk);
    return ClassOf(target);
  }
  // 키 하나를 창 메시지로 보낸다 (받는 앱의 메시지 루프가 TranslateMessage로 WM_CHAR도 만든다)
  static void PostKey(IntPtr target, uint vk) {
    bool extended = vk >= 0x21 && vk <= 0x2E;
    uint scan = MapVirtualKeyW(vk, 0);
    long down = 1 | ((long)scan << 16) | (extended ? 1L << 24 : 0);
    long up = down | (1L << 30) | (1L << 31);
    PostMessageW(target, 0x100, (IntPtr)vk, (IntPtr)down);
    PostMessageW(target, 0x101, (IntPtr)vk, (IntPtr)(int)unchecked((uint)up));
    Thread.Sleep(50);
  }
  // CB_GETDROPPEDSTATE. 앱이 멈춰 있으면 기다리지 않는다
  static bool Dropped(IntPtr combo) {
    IntPtr res;
    return SendMessageTimeoutW(combo, 0x0157, IntPtr.Zero, IntPtr.Zero, 2, 1000, out res) != IntPtr.Zero && res != IntPtr.Zero;
  }

  // ---------- 그림 ----------
  static Dictionary<string, object> Shot(IntPtr h, string file) {
    if (string.IsNullOrEmpty(file)) throw new UiaError("file이 필요합니다");
    RECT r; GetWindowRect(h, out r);
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w < 1 || hh < 1) throw new UiaError("창 크기가 0입니다");
    var bmp = new Bitmap(w, hh);
    using (var g = Graphics.FromImage(bmp)) { IntPtr dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); }
    // 그림자와 크기 조절 테두리 빼기 (window.ts와 같음)
    RECT e;
    if (DwmGetWindowAttribute(h, 9, out e, Marshal.SizeOf(typeof(RECT))) == 0) {
      int x = Math.Max(e.Left - r.Left, 0), y = Math.Max(e.Top - r.Top, 0);
      int cw = Math.Min(e.Right - r.Left, w) - x, ch = Math.Min(e.Bottom - r.Top, hh) - y;
      if (cw > 0 && ch > 0 && (cw < w || ch < hh)) { var crop = bmp.Clone(new Rectangle(x, y, cw, ch), bmp.PixelFormat); bmp.Dispose(); bmp = crop; }
    }
    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
    bmp.Save(file, ImageFormat.Png);
    var d = WindowInfo(h);
    d["width"] = bmp.Width;
    d["height"] = bmp.Height;
    d["file"] = file;
    bmp.Dispose();
    return d;
  }
}
`;

const GEN_SOURCE = String.raw`// hq-uia-gen: UIAutomationCore.dll에 든 형식 라이브러리(UIAutomationClient)로 COM 상호 운용 어셈블리를 만든다 (tlbimp 없이)
using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

class Sink : ITypeLibImporterNotifySink {
  public void ReportEvent(ImporterEventKind kind, int code, string message) { }
  public Assembly ResolveRef(object typeLib) { return null; }
}

static class Gen {
  [DllImport("oleaut32.dll", CharSet = CharSet.Unicode, PreserveSig = false)] static extern void LoadTypeLibEx(string file, int kind, out ITypeLib lib);
  static int Main(string[] args) {
    string dir = Path.GetFullPath(args[0]);
    const string name = "Interop.UIAutomationClient.dll";
    ITypeLib lib;
    LoadTypeLibEx(Path.Combine(Environment.SystemDirectory, "UIAutomationCore.dll"), 2, out lib);
    Directory.SetCurrentDirectory(dir);
    var ab = new TypeLibConverter().ConvertTypeLibToAssembly(lib, Path.Combine(dir, name), TypeLibImporterFlags.None, new Sink(), null, null, "Interop.UIAutomationClient", null);
    ab.Save(name);
    return 0;
  }
}
`;

/** csc 옵션. 상호 운용 형식은 실행 파일에 넣는다(-link): 생성한 DLL 없이 혼자 돈다 */
const CSC_ARGS = ['-nologo', '-codepage:65001', '-target:exe', '-platform:anycpu', '-optimize+'];
const HELPER_REFS = ['-r:System.Web.Extensions.dll', '-r:System.Drawing.dll'];
const INTEROP = 'Interop.UIAutomationClient.dll';

export interface UiaHelper {
  /** 컴파일한 도우미. 쓸 수 없으면 null */
  exe: string | null;
  /** 쓸 수 없는 까닭 */
  problem?: string;
}

let prepared: Promise<UiaHelper> | undefined;
let preparedExe: string | null = null;
let failedAt = 0;
/** 준비에 실패하면 이만큼 지난 뒤 다시 해 본다 (win-job.ts와 같음) */
const RETRY_MS = 60_000;

/** UIA 도우미를 준비한다 (처음 한 번 컴파일, 이 프로세스에서 한 번 시험해 본다) */
export function uiaHelper(): Promise<UiaHelper> {
  if (process.platform !== 'win32') return Promise.resolve({ exe: null, problem: '데스크톱 앱 조작(UI Automation)은 Windows에서만 됩니다' });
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

async function prepare(): Promise<UiaHelper> {
  const hash = createHash('sha256').update(SOURCE).update(GEN_SOURCE).update([...CSC_ARGS, ...HELPER_REFS].join(' ')).digest('hex').slice(0, 16);
  const dir = path.join(os.tmpdir(), 'hq-uia');
  const exe = path.join(dir, `hq-uia-${hash}.exe`);
  if (existsSync(exe) && (await probe(exe))) return { exe };
  const problem = await compile(dir, exe);
  if (problem) return { exe: null, problem };
  return (await probe(exe)) ? { exe } : { exe: null, problem: 'UI Automation 도우미가 시험 요청에 답하지 않았습니다' };
}

function run(file: string, args: string[], input: string, timeoutMs: number): Promise<{ code: number | null; out: Buffer }> {
  return new Promise((resolve) => {
    const bufs: Buffer[] = [];
    const p = spawn(file, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => p.pid !== undefined && void killTree(p.pid), timeoutMs);
    p.stdout.on('data', (d: Buffer) => bufs.push(d));
    p.stderr.on('data', (d: Buffer) => bufs.push(d));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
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

/**
 * 컴파일해 exe에 둔다. 실패하면 까닭.
 * ① 생성기를 컴파일해 UIAutomationCore.dll의 형식 라이브러리로 상호 운용 어셈블리를 만들고 ② 그것을 넣어 도우미를 컴파일한다
 */
async function compile(dir: string, exe: string): Promise<string | null> {
  const windir = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  const csc = ['Framework64', 'Framework'].map((f) => path.join(windir, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find((f) => existsSync(f));
  if (!csc) return '.NET Framework의 csc.exe가 없습니다';
  // 다른 프로세스가 같은 때 컴파일해도 서로의 반쯤 쓴 파일을 쓰지 않게, 제 폴더에서 만들어 옮긴다
  const tmp = path.join(dir, `${path.basename(exe, '.exe')}-${process.pid}-${randomBytes(4).toString('hex')}`);
  mkdirSync(tmp, { recursive: true });
  try {
    writeFileSync(path.join(tmp, 'gen.cs'), GEN_SOURCE, 'utf8');
    const g = await run(csc, [...CSC_ARGS, `-out:${path.join(tmp, 'gen.exe')}`, path.join(tmp, 'gen.cs')], '', 60_000);
    if (g.code !== 0) return `UI Automation 형식 생성기를 컴파일하지 못했습니다: ${decodeOutput(g.out).trim().slice(-500)}`;
    const i = await run(path.join(tmp, 'gen.exe'), [tmp], '', 60_000);
    if (i.code !== 0 || !existsSync(path.join(tmp, INTEROP))) return `UI Automation 형식을 만들지 못했습니다: ${decodeOutput(i.out).trim().slice(-500)}`;
    writeFileSync(path.join(tmp, 'hq-uia.cs'), SOURCE, 'utf8');
    const out = path.join(tmp, 'hq-uia.exe');
    const c = await run(csc, [...CSC_ARGS, ...HELPER_REFS, `-link:${path.join(tmp, INTEROP)}`, `-out:${out}`, path.join(tmp, 'hq-uia.cs')], '', 60_000);
    if (c.code !== 0 || !existsSync(out)) return `UI Automation 도우미를 컴파일하지 못했습니다: ${decodeOutput(c.out).trim().slice(-500)}`;
    try {
      renameSync(out, exe);
    } catch (e) {
      // 다른 프로세스가 먼저 만들어 쓰는 중이면 그것을 쓴다
      if (!existsSync(exe)) throw e;
    }
    return null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** 도우미가 UI Automation을 만들어 요청에 답하는지 */
async function probe(exe: string): Promise<boolean> {
  const r = await run(exe, [], '{"id":1,"op":"ping"}\n', 15_000);
  return r.code === 0 && decodeOutput(r.out).includes('"ok":true');
}
