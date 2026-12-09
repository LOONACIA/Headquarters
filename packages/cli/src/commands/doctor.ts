// hq doctor: 실행 환경 점검 (설계 10절, docs/open.md 3절 리스크).
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  CODEX_SANDBOX_SETTING_KEY,
  defaultCodexHome,
  describeSandbox,
  isWindowsSandboxSetting,
  runCommand,
  VERIFIED_VERSIONS,
  WINDOWS_SANDBOX_SETTINGS,
  type WindowsSandboxSelector,
} from '@hq/adapters';
import { AGENT_IDS, appDataRoot, appPaths, Store, uiaHelper } from '@hq/core';
import { cliAdapters, cliSandboxSelector, CliError } from '../context.js';

type Level = 'ok' | 'warn' | 'fail';
interface Check {
  name: string;
  level: Level;
  summary: string;
  detail?: string;
}

const MARK: Record<Level, string> = { ok: '✓', warn: '!', fail: '✗' };

export function chromeCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const rel = path.join('Google', 'Chrome', 'Application', 'chrome.exe');
  // E2E 러너는 HQ_CHROME_PATH가 있으면 그 실행 파일을 쓴다
  const override = env.HQ_CHROME_PATH ? [env.HQ_CHROME_PATH] : [];
  return [...override, ...[env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((d): d is string => !!d).map((d) => path.join(d, rel))];
}

function nodeCheck(): Check {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const ok = major > 22 || (major === 22 && minor >= 12);
  return { name: 'Node.js', level: ok ? 'ok' : 'fail', summary: process.version, ...(ok ? {} : { detail: '22.12 이상이 필요합니다' }) };
}

async function gitCheck(): Promise<Check> {
  const r = await runCommand('git', ['--version']);
  if (r.error || r.code !== 0) return { name: 'git', level: 'fail', summary: '실행할 수 없음', detail: r.error ?? r.stderr.trim() };
  return { name: 'git', level: 'ok', summary: r.stdout.trim().replace(/^git version /, '') };
}

async function longPathsCheck(): Promise<Check> {
  const name = 'Windows 긴 경로';
  if (process.platform !== 'win32') return { name, level: 'ok', summary: '해당 없음' };
  const r = await runCommand('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled']);
  const on = /LongPathsEnabled\s+REG_DWORD\s+0x1\b/.test(r.stdout);
  return on
    ? { name, level: 'ok', summary: 'LongPathsEnabled=1 (git에는 앱이 core.longpaths=true를 넘김)' }
    : { name, level: 'warn', summary: 'LongPathsEnabled가 켜져 있지 않음', detail: 'worktree 안의 깊은 경로에서 일부 도구가 실패할 수 있습니다. git은 앱이 core.longpaths=true로 실행합니다.' };
}

async function agentChecks(sandbox: WindowsSandboxSelector): Promise<Check[]> {
  const adapters = cliAdapters(undefined, sandbox);
  return Promise.all(
    AGENT_IDS.map(async (id): Promise<Check> => {
      const a = adapters[id];
      const r = await a.checkReady();
      if (!r.ok) return { name: a.displayName, level: 'fail', summary: '실행할 수 없음', detail: [r.path, r.detail].filter(Boolean).join(' — ') };
      const verified = VERIFIED_VERSIONS[id];
      if (verified && r.version !== verified) {
        return { name: a.displayName, level: 'warn', summary: `${r.version} (검증한 버전 ${verified}과 다름)`, detail: '출력 형식과 개인 환경 격리가 그대로인지 hq agent-run으로 확인하세요.' };
      }
      return { name: a.displayName, level: 'ok', summary: r.version ?? '?', ...(r.path && r.path !== 'claude' ? { detail: r.path } : {}) };
    }),
  );
}

/** Codex 에이전트 점검(checkReady)에서 정해 둔 샌드박스를 보여 준다 */
async function codexSandboxCheck(sandbox: WindowsSandboxSelector): Promise<Check> {
  const name = 'Codex 샌드박스';
  const s = await sandbox.status();
  const tried = s.checks.map((c) => `${c.mode} ${c.ok ? '됨' : `안 됨 (${c.detail ?? '?'})`}`).join(', ');
  if (s.windows && !s.mode) return { name, level: 'fail', summary: describeSandbox(s), detail: `${s.advice ?? ''}${tried ? ` 점검: ${tried}` : ''}` };
  if (s.mode === 'unelevated') return { name, level: 'warn', summary: describeSandbox(s), detail: '같은 사용자 권한으로 돌아 격리가 약합니다. 길드 설정에서 자동으로 바꾸면 MXC나 elevated를 찾습니다.' };
  return { name, level: 'ok', summary: describeSandbox(s), ...(tried ? { detail: tried } : {}) };
}

/** `--codex-sandbox auto|mxc|elevated|unelevated`: 길드 설정의 Codex 샌드박스를 바꾼다 */
function setCodexSandbox(args: string[]): void {
  const i = args.findIndex((a) => a === '--codex-sandbox' || a.startsWith('--codex-sandbox='));
  if (i < 0) return;
  const arg = args[i] as string;
  const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[i + 1];
  if (!isWindowsSandboxSetting(value)) throw new CliError(`--codex-sandbox는 ${WINDOWS_SANDBOX_SETTINGS.join(', ')} 가운데 하나: ${String(value)}`);
  const store = Store.open(appPaths().db);
  try {
    store.setSetting(CODEX_SANDBOX_SETTING_KEY, value);
  } finally {
    store.close();
  }
  console.log(`Codex 샌드박스 설정: ${value}\n`);
}

function codexSessionsCheck(): Check {
  const dir = path.join(defaultCodexHome(), 'sessions');
  return existsSync(dir)
    ? { name: 'Codex 실행 기록', level: 'ok', summary: dir }
    : { name: 'Codex 실행 기록', level: 'warn', summary: '아직 없음', detail: `${dir}에서 실제 샌드박스와 모델을 확인합니다. 첫 실행 뒤에 생깁니다.` };
}

function chromeCheck(): Check {
  const found = chromeCandidates().find((p) => existsSync(p));
  return found
    ? { name: 'Chrome', level: 'ok', summary: found }
    : { name: 'Chrome', level: 'warn', summary: '찾지 못함', detail: 'E2E 검증(Playwright, channel=chrome)에 필요합니다.' };
}

/** 데스크톱 앱 거래처의 e2e: UI Automation 도우미를 처음 한 번 컴파일하고 시험해 본다 (Windows만) */
async function uiaCheck(): Promise<Check[]> {
  if (process.platform !== 'win32') return [];
  const h = await uiaHelper();
  return [
    h.exe
      ? { name: '데스크톱 앱 조작', level: 'ok', summary: h.exe }
      : { name: '데스크톱 앱 조작', level: 'warn', summary: '준비하지 못함', detail: `데스크톱 앱 거래처의 e2e 검증(UI Automation)에 필요합니다. ${h.problem ?? ''}`.trim() },
  ];
}

async function ghCheck(): Promise<Check> {
  const v = await runCommand('gh', ['--version']);
  if (v.error || v.code !== 0) return { name: 'GitHub CLI', level: 'warn', summary: '없음', detail: '완료 방식이 PR일 때만 필요합니다.' };
  const version = /gh version (\S+)/.exec(v.stdout)?.[1] ?? '?';
  const auth = await runCommand('gh', ['auth', 'status']);
  const loggedIn = auth.code === 0;
  return {
    name: 'GitHub CLI',
    level: loggedIn ? 'ok' : 'warn',
    summary: loggedIn ? `${version}, 로그인됨` : `${version}, 로그인 안 됨`,
    ...(loggedIn ? {} : { detail: '완료 방식이 PR일 때만 필요합니다. gh auth login' }),
  };
}

function appDataCheck(): Check {
  const root = appDataRoot();
  try {
    mkdirSync(root, { recursive: true });
    accessSync(root, constants.W_OK);
    return { name: '앱 데이터', level: 'ok', summary: root };
  } catch (e) {
    return { name: '앱 데이터', level: 'fail', summary: root, detail: e instanceof Error ? e.message : String(e) };
  }
}

export async function doctor(args: string[]): Promise<number> {
  const json = args.includes('--json');
  setCodexSandbox(args);
  const sandbox = cliSandboxSelector();
  const checks: Check[] = [
    nodeCheck(),
    await gitCheck(),
    await longPathsCheck(),
    ...(await agentChecks(sandbox)),
    await codexSandboxCheck(sandbox),
    codexSessionsCheck(),
    chromeCheck(),
    ...(await uiaCheck()),
    await ghCheck(),
    appDataCheck(),
  ];
  const failed = checks.some((c) => c.level === 'fail');
  if (json) {
    console.log(JSON.stringify({ ok: !failed, checks }, null, 2));
    return failed ? 1 : 0;
  }
  const width = Math.max(...checks.map((c) => displayWidth(c.name)));
  console.log('Headquarters 환경 점검\n');
  for (const c of checks) {
    console.log(`  ${MARK[c.level]} ${padDisplay(c.name, width)}  ${c.summary}`);
    if (c.detail && c.level !== 'ok') console.log(`    ${' '.repeat(width)}  ${c.detail}`);
  }
  const warns = checks.filter((c) => c.level === 'warn').length;
  console.log(`\n${failed ? '✗ 필수 항목이 실패했습니다.' : warns ? `✓ 실행할 수 있습니다 (경고 ${warns}개).` : '✓ 모두 정상입니다.'}`);
  return failed ? 1 : 0;
}

/** 터미널 표시 폭 (한글 등 전각 문자는 2칸) */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return w;
}

export function padDisplay(s: string, width: number): string {
  return s + ' '.repeat(Math.max(0, width - displayWidth(s)));
}
