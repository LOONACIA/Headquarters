// Codex 어댑터 (설계 4.2절 구현 단계, 기술 검증 S3·S9·S9-B).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentEvent, AgentRunHandle, AgentRunRequest, Launch, LimitInfo, ProcExit, ReadyStatus } from '@hq/core';
import { commandActivity, unwrapShellCommand } from './activity.js';
import { CODEX_PROFILE, packageCachePaths, profileArgs, sandboxInstructions, secretPaths, tomlString, WindowsSandboxSelector, type WindowsSandbox } from './codex-sandbox.js';
import { detectLimitText } from './limits.js';
import { probeVersion } from './ready.js';
import { readCodexUsage } from './usage.js';
import { baseState, describeFailure, isRecord, num, runFiles, runProcess, str, type BaseState, type Verdict } from './runner.js';

export const CODEX_ID = 'codex';

/** npm 전역 설치 위치. `codex.cmd` 셈은 Node 20 이상에서 셸 없이 실행할 수 없어서 codex.js를 node로 직접 띄운다. */
export function defaultCodexJs(env: NodeJS.ProcessEnv = process.env): string {
  const appData = env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
}

export function defaultCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
}

/**
 * 사용자 전역 스킬의 SKILL.md 목록 (설계 4.4절).
 * `~/.agents/skills/*`와 `$CODEX_HOME/skills/*`를 훑고, Codex 기본 스킬(`.system`)은 뺀다.
 */
export function findUserSkillFiles(roots: readonly string[]): string[] {
  const files: string[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const f = path.join(root, d.name, 'SKILL.md');
      if (existsSync(f)) files.push(f);
    }
  }
  return files;
}

export interface CodexArgsContext {
  userSkillFiles: readonly string[];
  schemaFile?: string;
  lastFile: string;
  /** Windows 샌드박스 (Windows가 아니면 null) */
  windowsSandbox: WindowsSandbox | null;
  /** 샌드박스 안에서 읽지 못하게 막을 경로 */
  denyRead: readonly string[];
  /** 구현(쓰기)일 때 작업 폴더 밖에서 쓸 수 있게 열 경로 (패키지 캐시) */
  writable?: readonly string[];
  /** 샌드박스 때문에 달라지는 것 (developer_instructions) */
  instructions?: string;
}

export function codexArgs(req: AgentRunRequest, ctx: CodexArgsContext): string[] {
  const access = req.access === 'workspace-write' ? 'workspace-write' : 'read-only';
  const args = ['exec'];
  if (req.resumeSessionId) args.push('resume', req.resumeSessionId, '--json');
  else args.push('--json', '-C', req.cwd);
  // 권한은 프로필로 넘긴다 (codex-sandbox.ts). resume는 권한을 이어받지 않고 (S3),
  // 사용자 config.toml을 빼면 Windows 샌드박스 설정이 사라지므로 (S9-B) 둘 다 매번 명령줄로 넘긴다.
  args.push(...profileArgs(access, ctx.denyRead, ctx.writable));
  if (ctx.windowsSandbox) args.push('-c', `windows.sandbox="${ctx.windowsSandbox}"`);
  if (ctx.instructions) args.push('-c', `developer_instructions=${tomlString(ctx.instructions)}`);
  if (req.model) args.push('-m', req.model);
  if (!req.isolation.userConfig) args.push('--ignore-user-config', '--disable', 'plugins', '--disable', 'apps');
  if (!req.isolation.userSkills && ctx.userSkillFiles.length > 0) {
    args.push('-c', `skills.config=[${ctx.userSkillFiles.map((p) => `{path=${tomlString(p)},enabled=false}`).join(',')}]`);
  }
  if (ctx.schemaFile) args.push('--output-schema', ctx.schemaFile);
  args.push('-o', ctx.lastFile, '-');
  return args;
}

export interface CodexState extends BaseState {
  /** exec resume로 이어 간 스레드. turn.completed의 usage가 스레드 누계라 앞 호출의 몫이 들어 있다 */
  resumed: boolean;
  turnCompleted: boolean;
  failure?: string;
  /** 일시 오류 이벤트에 한도 문구가 있었음. 턴이 끝내 실패했을 때만 한도로 본다 */
  pendingLimit?: LimitInfo;
  seenItems: Set<string>;
}

export function codexState(o: { resumed?: boolean } = {}): CodexState {
  return { ...baseState(), resumed: o.resumed === true, turnCompleted: false, seenItems: new Set() };
}

const SANDBOX_BLOCK_RE = /blocked by policy|CreateProcess rejected/i;

export function parseCodex(obj: unknown, s: CodexState): AgentEvent[] {
  if (!isRecord(obj)) return [];
  const out: AgentEvent[] = [];
  const limitFrom = (text: string) => {
    const limit = detectLimitText(text);
    if (limit && !s.limit) {
      s.limit = limit;
      out.push({ type: 'limit_reached', ...(limit.resetAt ? { resetAt: limit.resetAt } : {}), detail: limit.detail });
    }
  };
  switch (obj.type) {
    case 'thread.started': {
      s.sessionId = str(obj.thread_id);
      if (s.sessionId) out.push({ type: 'started', sessionId: s.sessionId });
      break;
    }
    case 'item.started':
    case 'item.updated':
    case 'item.completed': {
      if (isRecord(obj.item)) out.push(...codexItem(obj.item, obj.type, s));
      break;
    }
    case 'turn.completed': {
      s.turnCompleted = true;
      const u = isRecord(obj.usage) ? obj.usage : {};
      s.usage = {
        inputTokens: num(u.input_tokens),
        outputTokens: num(u.output_tokens),
        cachedInputTokens: num(u.cached_input_tokens),
        reasoningTokens: num(u.reasoning_output_tokens),
        // 이어 간 스레드는 앞 호출까지 더한 누계를 준다 (녹화: 같은 일을 다시 시킨 resume의 출력 토큰이 두 배)
        ...(s.resumed ? { sessionTotal: true } : {}),
      };
      out.push({ type: 'usage', usage: s.usage });
      break;
    }
    case 'turn.failed': {
      const message = (isRecord(obj.error) ? str(obj.error.message) : undefined) ?? 'turn.failed';
      s.failure = message;
      limitFrom(message);
      out.push({ type: 'error', message });
      break;
    }
    case 'error': {
      // 재연결 시도 같은 일시 오류도 이 이벤트로 온다. 최종 실패는 turn.failed/turn.completed로 판단한다.
      const message = str(obj.message) ?? 'error';
      s.failure ??= message;
      s.pendingLimit ??= detectLimitText(message) ?? undefined;
      s.warnings.push(`Codex 오류 이벤트: ${message.slice(0, 300)}`);
      out.push({ type: 'warning', message });
      break;
    }
  }
  return out;
}

function codexItem(item: Record<string, unknown>, phase: string, s: CodexState): AgentEvent[] {
  const id = str(item.id);
  const key = id ?? '';
  const firstSight = !s.seenItems.has(key);
  s.seenItems.add(key);
  const completed = phase === 'item.completed';
  switch (item.type) {
    case 'agent_message': {
      const text = str(item.text);
      if (!completed || !text) return [];
      s.text = text;
      return [{ type: 'message', text }];
    }
    case 'reasoning':
    case 'todo_list':
      return firstSight ? [{ type: 'activity', activity: 'thinking' }] : [];
    case 'command_execution': {
      const command = unwrapShellCommand(str(item.command) ?? '');
      const activity = commandActivity(command);
      if (!completed) return firstSight ? [{ type: 'tool', ...(id ? { id } : {}), name: 'command', status: 'started', activity, detail: command }] : [];
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : null;
      const failed = item.status === 'failed' || (exitCode !== null && exitCode !== 0);
      const events: AgentEvent[] = [{ type: 'tool', ...(id ? { id } : {}), name: 'command', status: failed ? 'failed' : 'completed', activity, detail: command }];
      const output = str(item.aggregated_output) ?? '';
      if (SANDBOX_BLOCK_RE.test(output)) {
        const denial = { tool: 'command', detail: `${command.slice(0, 200)} → ${output.trim().slice(0, 200)}` };
        s.denials.push(denial);
        events.push({ type: 'permission_denied', ...denial });
      }
      return events;
    }
    case 'file_change': {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes.flatMap((c) => (isRecord(c) && typeof c.path === 'string' ? [c.path] : []));
      if (!completed) return firstSight ? [{ type: 'tool', ...(id ? { id } : {}), name: 'file_change', status: 'started', activity: 'editing', detail: paths.join(', ') }] : [];
      return [
        { type: 'tool', ...(id ? { id } : {}), name: 'file_change', status: item.status === 'failed' ? 'failed' : 'completed', activity: 'editing', detail: paths.join(', ') },
        { type: 'file_change', paths },
      ];
    }
    case 'web_search': {
      const detail = str(item.query);
      return [{ type: 'tool', ...(id ? { id } : {}), name: 'web_search', status: completed ? 'completed' : 'started', activity: 'browsing', ...(detail ? { detail } : {}) }];
    }
    case 'mcp_tool_call': {
      const name = `mcp:${str(item.server) ?? '?'}.${str(item.tool) ?? '?'}`;
      return [{ type: 'tool', ...(id ? { id } : {}), name, status: completed ? (item.status === 'failed' ? 'failed' : 'completed') : 'started', activity: 'running' }];
    }
    case 'error': {
      // 예: 개발 중 기능 경고. 실행을 멈추지 않는다.
      const message = str(item.message) ?? 'error';
      if (completed) s.warnings.push(`Codex 경고: ${message.slice(0, 300)}`);
      return completed ? [{ type: 'warning', message }] : [];
    }
    default:
      return [];
  }
}

/** rollout 파일에서 읽은 실제 실행 조건 (Codex는 이벤트로 알려 주지 않음) */
export interface RolloutInfo {
  file: string;
  model?: string;
  sandbox?: string;
  cliVersion?: string;
  /** 적용된 권한 프로필 이름 (active_permission_profile.id) */
  profile?: string;
  /** 막힌 경로 (permission_profile의 deny 항목). 프로필 기록이 없으면 undefined */
  denied?: string[];
}

/** `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*-<thread_id>.jsonl`. 최근 폴더부터 찾는다. */
export function findRollout(codexHome: string, threadId: string): string | undefined {
  const walk = (dir: string, depth: number): string | undefined => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 4) {
          const found = walk(p, depth + 1);
          if (found) return found;
        }
      } else if (e.name.startsWith('rollout-') && e.name.endsWith(`${threadId}.jsonl`)) {
        return p;
      }
    }
    return undefined;
  };
  return walk(path.join(codexHome, 'sessions'), 0);
}

export function readRollout(file: string): RolloutInfo {
  const info: RolloutInfo = { file };
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"session_meta"') && !line.includes('"turn_context"')) continue;
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(o) || !isRecord(o.payload)) continue;
    if (o.type === 'session_meta') info.cliVersion = str(o.payload.cli_version) ?? info.cliVersion;
    if (o.type === 'turn_context') {
      info.model = str(o.payload.model) ?? info.model;
      if (isRecord(o.payload.sandbox_policy)) info.sandbox = str(o.payload.sandbox_policy.type) ?? info.sandbox;
      if (isRecord(o.payload.active_permission_profile)) info.profile = str(o.payload.active_permission_profile.id) ?? info.profile;
      const pp = o.payload.permission_profile;
      if (isRecord(pp) && isRecord(pp.file_system)) {
        const entries = Array.isArray(pp.file_system.entries) ? pp.file_system.entries : [];
        info.denied = entries.flatMap((e) => (isRecord(e) && e.access === 'deny' && isRecord(e.path) ? (str(e.path.path) ?? []) : []));
      }
    }
  }
  return info;
}

function parseJson(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (!text?.trim()) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

export async function decideCodex(
  s: CodexState,
  exit: ProcExit,
  ctx: { req: AgentRunRequest; codexHome: string; lastFile: string; windowsSandbox?: WindowsSandbox | null; denyRead?: readonly string[] },
): Promise<Verdict> {
  let rollout: RolloutInfo | undefined;
  if (s.sessionId) {
    // 종료 직후에는 rollout 기록이 끝나지 않았을 수 있어 한 번 더 기다려 본다.
    for (let i = 0; i < 2 && !rollout?.sandbox; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 500));
      const file = findRollout(ctx.codexHome, s.sessionId);
      if (file) rollout = readRollout(file);
    }
  }
  // Codex는 어느 Windows 샌드박스로 돌았는지 기록하지 않아, 실행 전에 점검해 고른 것을 함께 적는다.
  const sandbox = rollout?.sandbox && ctx.windowsSandbox ? `${rollout.sandbox} · ${ctx.windowsSandbox}` : rollout?.sandbox;
  const meta = { ...(rollout?.model ? { model: rollout.model } : {}), ...(sandbox ? { sandbox } : {}), ...(rollout?.cliVersion ? { cliVersion: rollout.cliVersion } : {}) };
  if (!rollout?.sandbox) s.warnings.push('rollout 파일에서 실제 모델·샌드박스를 확인하지 못했습니다');

  if (!s.turnCompleted && s.pendingLimit) {
    s.limit = s.pendingLimit;
    return { outcome: 'limit', error: s.limit.detail, ...meta };
  }
  if (!s.turnCompleted) return { outcome: 'agent_error', error: describeFailure(s.failure, exit), ...meta };
  if (rollout?.sandbox && rollout.sandbox !== ctx.req.access) {
    return { outcome: 'sandbox_mismatch', error: `샌드박스가 ${rollout.sandbox}로 적용됨 (요청: ${ctx.req.access})`, ...meta };
  }
  if (rollout?.sandbox) {
    // 사용자 설정의 sandbox_mode가 있으면 프로필이 무시된다 (Codex 문서). 그러면 비밀 경로 막기도 빠진다.
    if (rollout.profile === undefined) s.warnings.push('rollout 파일에서 권한 프로필을 확인하지 못했습니다');
    else if (rollout.profile !== CODEX_PROFILE) {
      return { outcome: 'sandbox_mismatch', error: `권한 프로필이 ${rollout.profile}로 적용됨 (요청: ${CODEX_PROFILE})`, ...meta };
    }
    const deny = ctx.denyRead ?? [];
    if (deny.length && rollout.denied === undefined) s.warnings.push('rollout 파일에서 비밀 경로 막기를 확인하지 못했습니다');
    else if (rollout.denied) {
      const missing = deny.filter((p) => !rollout.denied?.some((d) => samePath(d, p)));
      if (missing.length) return { outcome: 'sandbox_mismatch', error: `비밀 경로 막기가 적용되지 않음: ${missing.join(', ')}`, ...meta };
    }
  }
  if (ctx.req.outputSchema) {
    const last = existsSync(ctx.lastFile) ? readFileSync(ctx.lastFile, 'utf8') : undefined;
    const parsed = [parseJson(last), parseJson(s.text)].find((p) => p.ok);
    if (!parsed?.ok) return { outcome: 'no_output', error: '마지막 응답을 JSON으로 읽을 수 없습니다', ...meta };
    return { outcome: 'ok', structured: parsed.value, ...meta };
  }
  return { outcome: 'ok', ...meta };
}

function samePath(a: string, b: string): boolean {
  const n = (p: string) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
}

const POLICIES = new Set(['restricted', 'allsigned', 'remotesigned', 'unrestricted', 'bypass']);

/**
 * 사용자에게 설정된 PowerShell 실행 정책 (CurrentUser, 없으면 LocalMachine). Windows가 아니거나 설정이 없으면 null.
 * 그룹 정책은 프로세스 범위보다 앞서므로 따로 볼 필요가 없다.
 */
export function userExecutionPolicy(): string | null {
  if (process.platform !== 'win32') return null;
  for (const hive of ['HKCU', 'HKLM']) {
    const r = spawnSync('reg', ['query', `${hive}\\SOFTWARE\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell`, '/v', 'ExecutionPolicy'], { encoding: 'utf8', windowsHide: true });
    const value = /ExecutionPolicy\s+REG_SZ\s+(\w+)/i.exec(r.stdout ?? '')?.[1];
    if (value && POLICIES.has(value.toLowerCase())) return value;
  }
  return null;
}

/**
 * Codex Windows 샌드박스 안의 명령이 사용자 터미널처럼 돌게 하는 환경 변수 (.NET 시험 뒤 확인).
 * - git: 샌드박스 계정은 작업 사본의 소유자가 아니라서 "dubious ownership"으로 멈춘다. 이 작업 사본만 safe.directory로 알린다.
 *   환경 변수 설정(GIT_CONFIG_*)은 명령줄 `-c`와 같은 범위라 safe.directory가 먹는다.
 * - PowerShell: 샌드박스 안에서는 실행 정책을 읽지 못해 Restricted가 되어 npm.ps1과 프로젝트의 .ps1 스크립트가 막힌다.
 *   사용자에게 설정된 정책을 그대로 넘긴다. 사용자가 이미 프로세스 정책을 정했으면 그것을 따른다.
 */
export function codexEnv(cwd: string, base: NodeJS.ProcessEnv, executionPolicy: string | null, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== 'win32') return {};
  const n = Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10) || 0;
  return {
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: 'safe.directory',
    [`GIT_CONFIG_VALUE_${n}`]: cwd.replaceAll('\\', '/'),
    ...(executionPolicy && !base.PSExecutionPolicyPreference ? { PSExecutionPolicyPreference: executionPolicy } : {}),
  };
}

export interface CodexAdapterOptions {
  /** 기본: node + `%APPDATA%\npm\node_modules\@openai\codex\bin\codex.js` */
  launch?: Launch;
  codexHome?: string;
  /** 사용자 스킬 폴더. 기본: `~/.agents/skills`, `$CODEX_HOME/skills` */
  userSkillRoots?: readonly string[];
  baseEnv?: NodeJS.ProcessEnv;
  /** 테스트용. 기본은 레지스트리에서 읽은 사용자 정책 */
  executionPolicy?: string | null;
  /** Windows 샌드박스 고르기. 앱이 설정 화면과 함께 쓰려면 codexSandboxSelector()로 만들어 넘긴다. 기본: 자동 */
  sandbox?: WindowsSandboxSelector;
  /** 막을 비밀 경로. 기본: secretPaths() */
  secretPaths?: () => string[];
  /** 구현 때 쓰기를 열 패키지 캐시. 기본: packageCachePaths() */
  packageCaches?: () => string[];
}

export function defaultCodexLaunch(): Launch {
  return { command: process.execPath, args: [defaultCodexJs()] };
}

/** 앱 설정(자동/mxc/elevated/unelevated)을 따르는 샌드박스 고르기 */
export function codexSandboxSelector(o: { launch?: Launch; codexHome?: string; setting?: () => unknown } = {}): WindowsSandboxSelector {
  return new WindowsSandboxSelector({ launch: o.launch ?? defaultCodexLaunch(), codexHome: o.codexHome ?? defaultCodexHome(), ...(o.setting ? { setting: o.setting } : {}) });
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): AgentAdapter {
  const launch = options.launch ?? defaultCodexLaunch();
  let policy = options.executionPolicy;
  const codexHome = options.codexHome ?? defaultCodexHome();
  const selector = options.sandbox ?? codexSandboxSelector({ launch, codexHome });
  const secrets = options.secretPaths ?? (() => secretPaths());
  const caches = options.packageCaches ?? (() => packageCachePaths());
  const skillRoots = options.userSkillRoots ?? [path.join(os.homedir(), '.agents', 'skills'), path.join(codexHome, 'skills')];
  return {
    id: CODEX_ID,
    displayName: 'Codex',
    readUsage: () => readCodexUsage(launch),
    async checkReady(): Promise<ReadyStatus> {
      const js = launch.args[0];
      if (js && js.endsWith('.js') && !existsSync(js)) return { ok: false, path: js, detail: 'codex.js가 없습니다 (npm i -g @openai/codex)' };
      const ready = await probeVersion(launch);
      if (!ready.ok) return ready;
      // 쓸 샌드박스를 이때 미리 정해 둔다 (점검에 몇 초 걸림)
      const sandbox = await selector.status();
      if (sandbox.windows && !sandbox.mode) {
        const checks = sandbox.checks.map((c) => `${c.mode}: ${c.detail ?? '실패'}`).join('; ');
        return { ...ready, ok: false, detail: `${sandbox.advice}${checks ? ` (점검: ${checks})` : ''}` };
      }
      return ready;
    },
    run(req: AgentRunRequest): AgentRunHandle {
      const sandbox = selector.current();
      // 쓸 수 있는 샌드박스가 없으면 샌드박스 없이 돌리지 않는다
      if (sandbox.windows && !sandbox.mode) throw new Error(sandbox.advice ?? 'Codex 샌드박스를 쓸 수 없습니다');
      const denyRead = sandbox.denyRead ? secrets() : [];
      // 없는 폴더는 샌드박스가 권한을 걸지 못할 수 있어 먼저 만든다 (cargo의 registry·git은 처음 받을 때 생긴다)
      const writable = req.access === 'workspace-write' ? caches() : [];
      for (const w of writable) mkdirSync(w, { recursive: true });
      const instructions = sandboxInstructions(sandbox.mode);
      const files = runFiles(req, CODEX_ID, { last: req.outputSchema ? '.last.json' : '.last.txt' });
      const lastFile = files.last as string;
      mkdirSync(req.logDir, { recursive: true });
      rmSync(lastFile, { force: true });
      // Codex는 시작할 때 스키마 파일을 읽으므로 실행 전에 쓴다.
      if (files.schema) writeFileSync(files.schema, JSON.stringify(req.outputSchema, null, 2));
      const args = codexArgs(req, {
        userSkillFiles: req.isolation.userSkills ? [] : findUserSkillFiles(skillRoots),
        ...(files.schema ? { schemaFile: files.schema } : {}),
        lastFile,
        windowsSandbox: sandbox.mode,
        denyRead,
        writable,
        ...(instructions ? { instructions } : {}),
      });
      return runProcess({
        agent: CODEX_ID,
        req,
        launch,
        args,
        ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}),
        envOverrides: codexEnv(req.cwd, options.baseEnv ?? process.env, policy === undefined ? (policy = userExecutionPolicy()) : policy),
        stdin: req.prompt,
        files,
        state: codexState({ resumed: !!req.resumeSessionId }),
        parse: parseCodex,
        decide: (s, exit) => decideCodex(s, exit, { req, codexHome, lastFile, windowsSandbox: sandbox.mode, denyRead }),
      });
    },
  };
}
