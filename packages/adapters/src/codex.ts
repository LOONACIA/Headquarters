// Codex 어댑터 (설계 4.2절 구현 단계, spikes S3·S9·S9-B).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentEvent, AgentRunHandle, AgentRunRequest, Launch, LimitInfo, ProcExit, ReadyStatus } from '@hq/core';
import { commandActivity, unwrapShellCommand } from './activity.js';
import { detectLimitText } from './limits.js';
import { probeVersion } from './ready.js';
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

/** TOML 문자열. 작은따옴표가 없으면 literal string(역슬래시 그대로), 있으면 basic string. */
function tomlString(s: string): string {
  return s.includes("'") ? JSON.stringify(s) : `'${s}'`;
}

export interface CodexArgsContext {
  userSkillFiles: readonly string[];
  schemaFile?: string;
  lastFile: string;
}

export function codexArgs(req: AgentRunRequest, ctx: CodexArgsContext): string[] {
  const sandbox = req.access === 'workspace-write' ? 'workspace-write' : 'read-only';
  const args = ['exec'];
  if (req.resumeSessionId) {
    // resume는 샌드박스 설정을 이어받지 않고 read-only로 돌아가므로 매번 다시 넘긴다 (S3).
    args.push('resume', req.resumeSessionId, '--json', '-c', `sandbox_mode="${sandbox}"`);
  } else {
    args.push('--json', '-C', req.cwd, '-s', sandbox);
  }
  if (sandbox === 'workspace-write') args.push('-c', 'sandbox_workspace_write.network_access=true');
  // 사용자 config.toml을 빼면 이 값이 사라져 read-only로 떨어지므로 항상 넘긴다 (S9-B).
  args.push('-c', 'windows.sandbox="elevated"');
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
  turnCompleted: boolean;
  failure?: string;
  /** 일시 오류 이벤트에 한도 문구가 있었음. 턴이 끝내 실패했을 때만 한도로 본다 */
  pendingLimit?: LimitInfo;
  seenItems: Set<string>;
}

export function codexState(): CodexState {
  return { ...baseState(), turnCompleted: false, seenItems: new Set() };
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
  ctx: { req: AgentRunRequest; codexHome: string; lastFile: string },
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
  const meta = { ...(rollout?.model ? { model: rollout.model } : {}), ...(rollout?.sandbox ? { sandbox: rollout.sandbox } : {}), ...(rollout?.cliVersion ? { cliVersion: rollout.cliVersion } : {}) };
  if (!rollout?.sandbox) s.warnings.push('rollout 파일에서 실제 모델·샌드박스를 확인하지 못했습니다');

  if (!s.turnCompleted && s.pendingLimit) {
    s.limit = s.pendingLimit;
    return { outcome: 'limit', error: s.limit.detail, ...meta };
  }
  if (!s.turnCompleted) return { outcome: 'agent_error', error: describeFailure(s.failure, exit), ...meta };
  if (rollout?.sandbox && rollout.sandbox !== ctx.req.access) {
    return { outcome: 'sandbox_mismatch', error: `샌드박스가 ${rollout.sandbox}로 적용됨 (요청: ${ctx.req.access})`, ...meta };
  }
  if (ctx.req.outputSchema) {
    const last = existsSync(ctx.lastFile) ? readFileSync(ctx.lastFile, 'utf8') : undefined;
    const parsed = [parseJson(last), parseJson(s.text)].find((p) => p.ok);
    if (!parsed?.ok) return { outcome: 'no_output', error: '마지막 응답을 JSON으로 읽을 수 없습니다', ...meta };
    return { outcome: 'ok', structured: parsed.value, ...meta };
  }
  return { outcome: 'ok', ...meta };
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
}

export function createCodexAdapter(options: CodexAdapterOptions = {}): AgentAdapter {
  const launch = options.launch ?? { command: process.execPath, args: [defaultCodexJs()] };
  let policy = options.executionPolicy;
  const codexHome = options.codexHome ?? defaultCodexHome();
  const skillRoots = options.userSkillRoots ?? [path.join(os.homedir(), '.agents', 'skills'), path.join(codexHome, 'skills')];
  return {
    id: CODEX_ID,
    displayName: 'Codex',
    async checkReady(): Promise<ReadyStatus> {
      const js = launch.args[0];
      if (js && js.endsWith('.js') && !existsSync(js)) return { ok: false, path: js, detail: 'codex.js가 없습니다 (npm i -g @openai/codex)' };
      return probeVersion(launch);
    },
    run(req: AgentRunRequest): AgentRunHandle {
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
        state: codexState(),
        parse: parseCodex,
        decide: (s, exit) => decideCodex(s, exit, { req, codexHome, lastFile }),
      });
    },
  };
}
