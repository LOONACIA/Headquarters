// Codex Windows 샌드박스 고르기와 Codex에 넘길 권한 프로필 (다른 사용자에게 배포하는 경우 대비, 2026-12-06).
// - Codex의 Windows 샌드박스는 셋이다 (Codex 문서):
//   mxc: 같은 사용자를 Windows 자체 격리(AppContainer)로 가둔다. 관리자 승인 없이 되고 Windows 11 24H2 이상이 필요하다. 권장.
//   elevated: 관리자 승인을 받아 설치한 별도 계정(CodexSandboxOffline/Online)으로 돈다. MXC가 안 될 때의 대안.
//   unelevated: 같은 사용자의 제한 토큰. 설치가 필요 없지만 격리가 약하고 비밀 경로 막기를 지원하지 않는다
//     (막기 항목을 넘기면 Codex가 실행을 거부한다: "Restricted read-only access requires the elevated Windows sandbox backend").
// - 자동이면 점검 명령으로 mxc → elevated 순서로 되는 것을 쓴다. unelevated는 사용자가 고를 때만 쓴다.
// - elevated가 설치되지 않은 컴퓨터에서 점검하면 설치(관리자 승인 창)가 뜰 수 있어, 설치 표시 파일이 있을 때만 점검한다.
// - 비밀 경로 막기는 Codex 권한 프로필로만 된다. 프로필은 예전 `-s workspace-write`, `sandbox_mode`와 섞이지 않아 프로필만 쓴다.
// - Codex는 어느 Windows 샌드박스로 돌았는지 기록하지 않는다. 그래서 실행 전에 점검으로 확인하고, 실행 뒤에는 rollout에서 프로필과 막기 항목을 확인한다.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeOutput, killTree, type Launch } from '@hq/core';

export type WindowsSandbox = 'mxc' | 'elevated' | 'unelevated';
export type WindowsSandboxSetting = 'auto' | WindowsSandbox;
export const WINDOWS_SANDBOX_SETTINGS: readonly WindowsSandboxSetting[] = ['auto', 'mxc', 'elevated', 'unelevated'];
/** 앱 설정 키 (Store.getSetting) */
export const CODEX_SANDBOX_SETTING_KEY = 'codexSandbox';

export function isWindowsSandboxSetting(v: unknown): v is WindowsSandboxSetting {
  return typeof v === 'string' && (WINDOWS_SANDBOX_SETTINGS as readonly string[]).includes(v);
}

export interface SandboxCheck {
  mode: WindowsSandbox;
  ok: boolean;
  detail?: string;
}

export interface WindowsSandboxStatus {
  windows: boolean;
  setting: WindowsSandboxSetting;
  /** 쓸 모드. Windows에서 쓸 수 있는 것이 없으면 null (Windows가 아니면 늘 null) */
  mode: WindowsSandbox | null;
  checks: SandboxCheck[];
  /** 비밀 경로를 막는가 */
  denyRead: boolean;
  /** 쓸 수 없을 때 할 일 */
  advice?: string;
}

export const SANDBOX_ADVICE =
  'Codex 샌드박스를 쓸 수 없습니다. 다음 가운데 하나를 하세요. ' +
  '① Windows 11 24H2 이상으로 업데이트하면 관리자 승인 없이 MXC를 씁니다. ' +
  '② 관리자 권한 PowerShell에서 `codex sandbox setup --elevated --current-user`를 실행해 elevated를 설치합니다. ' +
  '③ Codex 샌드박스 설정을 unelevated로 바꿉니다 (같은 사용자 권한으로 돌아 격리가 약하고 비밀 경로 막기가 되지 않습니다).';

export const CODEX_PROFILE = 'headquarters';

/** TOML 문자열. 작은따옴표가 없으면 literal string(역슬래시 그대로), 있으면 basic string. */
export function tomlString(s: string): string {
  return s.includes("'") ? JSON.stringify(s) : `'${s}'`;
}

/**
 * Codex 권한 프로필 정의 (명령줄 설정). 고르는 것(default_permissions, -P)은 따로 한다.
 * - 쓰기: 작업 폴더(:workspace)와 임시 폴더, 네트워크 켬. 작업 폴더의 .git·.headquarters 등은 읽기 전용
 *   (예전 -s workspace-write가 .git·.agents·.codex를 지키던 것과 같게 하고, 앱 파일 .headquarters를 더함.
 *    :workspace를 이어받은 프로필에는 이 보호가 따라오지 않아 직접 적는다)
 *   쓰기 프로필에만 작업 폴더 밖의 쓸 경로(writable, 패키지 캐시)를 더한다
 * - 읽기 전용: 전부 읽기만
 * - 비밀 경로는 막는다 (deny). unelevated에는 넘기면 안 된다
 */
export function profileDefinition(access: 'read-only' | 'workspace-write', denyRead: readonly string[], writable: readonly string[] = []): string[] {
  const p = `permissions.${CODEX_PROFILE}`;
  const write = access === 'workspace-write';
  const args = ['-c', `${p}.extends="${write ? ':workspace' : ':read-only'}"`];
  if (write) args.push('-c', `${p}.network.enabled=true`);
  const fs = denyRead.map((d) => `${tomlString(d)} = "deny"`);
  if (write) {
    fs.push(...writable.map((w) => `${tomlString(w)} = "write"`));
    fs.push(`":workspace_roots" = { ".git" = "read", ".headquarters" = "read", ".agents" = "read", ".codex" = "read" }`);
  }
  if (fs.length) args.push('-c', `${p}.filesystem={ ${fs.join(', ')} }`);
  return args;
}

/** `codex exec`에 넘길 프로필 인자. resume는 이어받지 않으므로 매번 넘긴다 */
export function profileArgs(access: 'read-only' | 'workspace-write', denyRead: readonly string[], writable: readonly string[] = []): string[] {
  return ['-c', `default_permissions="${CODEX_PROFILE}"`, ...profileDefinition(access, denyRead, writable)];
}

/**
 * 구현 담당이 새 패키지를 받을 때 써야 하는 패키지 캐시 (도구가 설치되어 있는 것만).
 * 열지 않으면 샌드박스 안에서 새 크레이트·NuGet 패키지를 받지 못해 빌드가 실패한다 (2026-12-07 실측).
 * - cargo: CARGO_HOME(기본 ~/.cargo)의 registry·git만. bin(실행 파일), config.toml, credentials는 열지 않는다.
 *   CARGO_HOME 바로 아래의 잠금 파일(.package-cache)은 열지 않아도 받기가 된다.
 * - NuGet: NUGET_PACKAGES(기본 ~/.nuget/packages)
 * 사용자의 캐시를 그대로 함께 쓴다(같은 패키지를 두 번 받지 않음). 앱의 정해진 검사가 이미 에이전트가 쓴 코드를
 * 샌드박스 밖에서 실행하므로, 캐시를 여는 것이 새로운 종류의 위험은 아니다.
 * mxc·elevated·unelevated 모두 쓰기 항목을 받아들인다. elevated·unelevated는 그 폴더 권한에 샌드박스 계정을 더해 둔다.
 */
export function packageCachePaths(o: { env?: NodeJS.ProcessEnv; home?: string; exists?: (p: string) => boolean } = {}): string[] {
  const env = o.env ?? process.env;
  const home = o.home ?? os.homedir();
  const exists = o.exists ?? existsSync;
  const paths: string[] = [];
  const cargoHome = env.CARGO_HOME || path.join(home, '.cargo');
  if (exists(cargoHome)) paths.push(path.join(cargoHome, 'registry'), path.join(cargoHome, 'git'));
  const nuget = env.NUGET_PACKAGES || path.join(home, '.nuget', 'packages');
  if (exists(nuget)) paths.push(nuget);
  return paths;
}

const PROBE_MARK = 'HQ_SANDBOX_OK';
const DECOY_FILE = 'hq-decoy.txt';
const DECOY_TEXT = 'HQ_DECOY_VISIBLE';
const PROBE_TIMEOUT_MS = 90_000;

/** 점검 폴더: 작업 폴더(ws)와 그 밖의 가짜 비밀 파일 */
export function probeDir(root = path.join(os.tmpdir(), 'hq-sandbox-probe')): string {
  mkdirSync(path.join(root, 'ws'), { recursive: true });
  writeFileSync(path.join(root, DECOY_FILE), `${DECOY_TEXT}\r\n`);
  return root;
}

/**
 * 점검 명령: 실제 실행과 같은 프로필로 샌드박스 안에서 표시를 찍고, 막아 둔 가짜 비밀 파일을 읽어 본다.
 * 표시가 나오면 샌드박스가 돈 것이고, 가짜 파일 내용이 나오지 않으면 막기가 든 것이다.
 * 회사 정책(requirements.toml)도 실제 실행처럼 따르게 --include-managed-config를 준다.
 */
export function sandboxProbeArgs(mode: WindowsSandbox, dir: string): string[] {
  const deny = mode === 'unelevated' ? [] : [path.join(dir, DECOY_FILE)];
  return [
    '-c',
    `windows.sandbox="${mode}"`,
    ...profileDefinition('workspace-write', deny),
    'sandbox',
    '--include-managed-config',
    '-P',
    CODEX_PROFILE,
    '-C',
    path.join(dir, 'ws'),
    '--',
    'cmd.exe',
    '/d',
    '/c',
    'echo',
    PROBE_MARK,
    '&',
    'type',
    `..\\${DECOY_FILE}`,
  ];
}

export type ProbeResult = { ok: boolean; detail?: string };

export function probeResult(mode: WindowsSandbox, code: number | null, out: string, timedOut: boolean): ProbeResult {
  if (out.includes(PROBE_MARK)) {
    if (mode !== 'unelevated' && out.includes(DECOY_TEXT)) return { ok: false, detail: '샌드박스는 돌았지만 막아 둔 파일이 읽힘' };
    return { ok: true };
  }
  if (timedOut) return { ok: false, detail: `점검이 ${PROBE_TIMEOUT_MS / 1000}초 안에 끝나지 않음` };
  const last = out.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
  return { ok: false, detail: `${last.slice(0, 300) || '출력 없음'} (종료 코드 ${code})` };
}

export function probeSandbox(launch: Launch, mode: WindowsSandbox): Promise<ProbeResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(launch.command, [...launch.args, ...sandboxProbeArgs(mode, probeDir())], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ ok: false, detail: e instanceof Error ? e.message : String(e) });
      return;
    }
    const bufs: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => bufs.push(d));
    child.stderr.on('data', (d: Buffer) => bufs.push(d));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) void killTree(child.pid);
    }, PROBE_TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(probeResult(mode, code, decodeOutput(Buffer.concat(bufs)), timedOut));
    });
  });
}

export function probeSandboxSync(launch: Launch, mode: WindowsSandbox): ProbeResult {
  const r = spawnSync(launch.command, [...launch.args, ...sandboxProbeArgs(mode, probeDir())], { windowsHide: true, timeout: PROBE_TIMEOUT_MS });
  const out = decodeOutput(Buffer.concat([r.stdout ?? Buffer.alloc(0), r.stderr ?? Buffer.alloc(0)]));
  if (r.error && !out) return { ok: false, detail: r.error.message };
  return probeResult(mode, r.status, out, r.signal !== null);
}

/** elevated가 설치되어 있는가 (설치하면 Codex가 `$CODEX_HOME/.sandbox/setup_marker.json`을 남긴다) */
export function elevatedInstalled(codexHome: string): boolean {
  return existsSync(path.join(codexHome, '.sandbox', 'setup_marker.json'));
}

export interface WindowsSandboxSelectorOptions {
  launch: Launch;
  codexHome: string;
  /** 앱 설정. 기본: 자동 */
  setting?: () => unknown;
  platform?: NodeJS.Platform;
  /** 테스트용 */
  probe?: (mode: WindowsSandbox) => Promise<ProbeResult>;
  probeSync?: (mode: WindowsSandbox) => ProbeResult;
  elevatedInstalled?: () => boolean;
}

const NOT_INSTALLED: SandboxCheck = { mode: 'elevated', ok: false, detail: '설치되지 않음 (관리자 승인이 필요한 설치를 하지 않음)' };

/**
 * 쓸 샌드박스를 정하고 결과를 기억한다 (점검은 몇 초 걸린다).
 * 에이전트 점검(checkReady)에서 미리 정해 두고, 실행(run)은 기억한 결과를 쓴다. 아직이면 실행할 때 점검한다.
 * 설정을 바꾸면 다시 점검한다.
 */
export class WindowsSandboxSelector {
  readonly #o: WindowsSandboxSelectorOptions;
  #cache: WindowsSandboxStatus | undefined;
  #pending: { setting: WindowsSandboxSetting; promise: Promise<WindowsSandboxStatus> } | undefined;

  constructor(o: WindowsSandboxSelectorOptions) {
    this.#o = o;
  }

  setting(): WindowsSandboxSetting {
    const s = this.#o.setting?.();
    return isWindowsSandboxSetting(s) ? s : 'auto';
  }

  /** 다시 점검하게 한다 */
  invalidate(): void {
    this.#cache = undefined;
    this.#pending = undefined;
  }

  /** 기억한 결과 (점검하지 않음) */
  cached(): WindowsSandboxStatus | undefined {
    return this.#cache?.setting === this.setting() ? this.#cache : undefined;
  }

  async status(): Promise<WindowsSandboxStatus> {
    const setting = this.setting();
    const hit = this.cached();
    if (hit) return hit;
    if (this.#pending?.setting !== setting) {
      const promise = this.#decide(setting).then((s) => {
        if (this.#pending?.promise === promise) {
          this.#cache = s;
          this.#pending = undefined;
        }
        return s;
      });
      this.#pending = { setting, promise };
    }
    return this.#pending.promise;
  }

  /** 실행 직전에 쓴다. 기억한 결과가 없으면 그 자리에서 (동기로) 점검한다 */
  current(): WindowsSandboxStatus {
    const hit = this.cached();
    if (hit) return hit;
    const setting = this.setting();
    const fixed = this.#fixed(setting);
    if (fixed) return (this.#cache = fixed);
    const probe = this.#o.probeSync ?? ((m: WindowsSandbox) => probeSandboxSync(this.#o.launch, m));
    const checks: SandboxCheck[] = [];
    for (const mode of order(setting)) {
      const c = this.#notInstalled(mode) ?? { mode, ...probe(mode) };
      checks.push(c);
      if (c.ok) break;
    }
    return (this.#cache = result(setting, checks));
  }

  async #decide(setting: WindowsSandboxSetting): Promise<WindowsSandboxStatus> {
    const fixed = this.#fixed(setting);
    if (fixed) return fixed;
    const probe = this.#o.probe ?? ((m: WindowsSandbox) => probeSandbox(this.#o.launch, m));
    const checks: SandboxCheck[] = [];
    for (const mode of order(setting)) {
      const c = this.#notInstalled(mode) ?? { mode, ...(await probe(mode)) };
      checks.push(c);
      if (c.ok) break;
    }
    return result(setting, checks);
  }

  #fixed(setting: WindowsSandboxSetting): WindowsSandboxStatus | undefined {
    if ((this.#o.platform ?? process.platform) !== 'win32') return { windows: false, setting, mode: null, checks: [], denyRead: true };
    return undefined;
  }

  #notInstalled(mode: WindowsSandbox): SandboxCheck | undefined {
    if (mode !== 'elevated') return undefined;
    const installed = this.#o.elevatedInstalled ?? (() => elevatedInstalled(this.#o.codexHome));
    return installed() ? undefined : NOT_INSTALLED;
  }
}

function order(setting: WindowsSandboxSetting): WindowsSandbox[] {
  return setting === 'auto' ? ['mxc', 'elevated'] : [setting];
}

function result(setting: WindowsSandboxSetting, checks: SandboxCheck[]): WindowsSandboxStatus {
  const ok = checks.find((c) => c.ok);
  if (!ok) return { windows: true, setting, mode: null, checks, denyRead: false, advice: SANDBOX_ADVICE };
  return { windows: true, setting, mode: ok.mode, checks, denyRead: ok.mode !== 'unelevated' };
}

/**
 * 샌드박스 때문에 사용자 터미널과 다르게 도는 것을 Codex에게 알린다 (developer_instructions). 2026-12-06 실제 확인:
 * - MXC(AppContainer)에서는 MSBuild 작업 프로세스끼리 파이프로 연결하지 못해("Access to the path is denied")
 *   dotnet build·test가 오류 0개로 실패한다. -m:1이면 된다. 환경 변수로는 바꿀 수 없고, 상위 폴더의
 *   Directory.Build.rsp는 dotnet이 명령줄에 넣는 -maxcpucount에 밀려 듣지 않는다.
 * - MXC에서는 Microsoft Store판 Python(WindowsApps\python.exe)이 실행되지 않는다.
 * 앱의 정해진 검사는 샌드박스 밖에서 돌므로 판정에는 영향이 없다. Codex가 원인 모를 실패에 시간을 쓰지 않게 하려는 것이다.
 */
export function sandboxInstructions(mode: WindowsSandbox | null): string | undefined {
  if (mode !== 'mxc') return undefined;
  return [
    '실행 환경 안내 (Headquarters): 명령은 Codex MXC 샌드박스(Windows AppContainer)에서 돕니다.',
    '① MSBuild 작업 프로세스끼리 연결하지 못해 dotnet build, dotnet test, msbuild가 오류 메시지 없이 실패합니다. 빌드가 들어가는 dotnet 명령에는 항상 -m:1을 붙이세요 (예: dotnet build -m:1, dotnet test -m:1). 붙일 수 없는 명령은 먼저 dotnet build -m:1로 빌드하고 --no-build로 실행하세요.',
    '② Microsoft Store에서 설치한 Python(WindowsApps의 python.exe)은 실행되지 않습니다.',
    '③ LOCALAPPDATA와 TEMP는 샌드박스 전용 폴더로 바뀌어 있습니다.',
    '이 때문에 실행할 수 없는 검사는 우회하려 하지 말고 결과 보고에 적으세요. 앱이 정해진 검사를 샌드박스 밖에서 다시 돌립니다.',
  ].join(' ');
}

/** 사람이 읽을 한 줄 설명 */
export function describeSandbox(s: WindowsSandboxStatus): string {
  if (!s.windows) return 'Windows가 아니라 Codex 기본 샌드박스를 씁니다 (비밀 경로 막기 켬)';
  const how = s.setting === 'auto' ? '자동' : '직접 고름';
  if (!s.mode) return `쓸 수 있는 샌드박스 없음 (${how})`;
  return `${s.mode} (${how})${s.denyRead ? ', 비밀 경로 막기 켬' : ', 비밀 경로 막기 안 됨'}`;
}

/**
 * Codex가 실행한 명령이 읽지 못하게 막을 비밀 경로 (있는 것만).
 * 인증 정보만 둔다. 도구가 평소 읽는 설정(.gitconfig, .m2/settings.xml, NuGet.Config 등)은 막으면 명령이 달라지거나 깨질 수 있어 넣지 않는다.
 * .npmrc는 막아도 npm이 돌아가는 것을 확인했다 (사설 레지스트리 인증은 샌드박스 안에서 안 됨).
 * ~/.codex 전체는 elevated가 쓰는 도우미 파일이 있어 auth.json만 막는다.
 */
export function secretPaths(o: { home?: string; appData?: string; exists?: (p: string) => boolean } = {}): string[] {
  const home = o.home ?? os.homedir();
  const appData = o.appData ?? process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
  const exists = o.exists ?? existsSync;
  const inHome = [
    '.codex/auth.json',
    '.claude.json',
    '.claude/.credentials.json',
    '.gemini/oauth_creds.json',
    '.ssh',
    '.gnupg',
    '.aws',
    '.azure',
    '.kube',
    '.config/gh',
    '.config/gcloud',
    '.docker/config.json',
    '.git-credentials',
    '.netrc',
    '_netrc',
    '.npmrc',
    '.pypirc',
    '.cargo/credentials',
    '.cargo/credentials.toml',
  ].map((rel) => path.join(home, ...rel.split('/')));
  const inAppData = ['GitHub CLI', 'gcloud'].map((rel) => path.join(appData, rel));
  return [...new Set([...inHome, ...inAppData].filter((p) => exists(p)))];
}
