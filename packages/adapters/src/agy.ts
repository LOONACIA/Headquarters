// Antigravity CLI(agy) 어댑터 (설계 4.2절, 기술 검증 S1·S4-P·S5·S9-B·S11).
// stream-json 이벤트의 키는 `type`이 아니라 `event`다.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appPaths, DEFAULT_AGENT_MODELS, type AgentAdapter, type AgentEvent, type AgentRunHandle, type AgentRunRequest, type Launch, type ProcExit, type ReadyStatus } from '@hq/core';
import { agyToolActivity, agyToolDetail } from './activity.js';
import { detectLimitText } from './limits.js';
import { probeVersion } from './ready.js';
import { readAgyUsage } from './usage.js';
import { baseState, describeFailure, isRecord, num, runFiles, runProcess, str, type BaseState, type Verdict } from './runner.js';

export const AGY_ID = 'antigravity';
/** 모델 다양성 때문에 agy는 Gemini 모델을 항상 지정한다 (설계 4.2절). */
export const DEFAULT_AGY_MODEL = DEFAULT_AGENT_MODELS.antigravity as string;
/** `--mode plan`은 읽기 전용이 아니므로 deny 규칙으로만 막는다 (S5). */
export const AGY_READ_ONLY_SETTINGS = { permissions: { deny: ['write_file(*)', 'command(*)'] } } as const;
/**
 * 읽기 전용(설계·감정) 프롬프트 앞에 붙이는 안내. 명령이 모두 거부되는 것을 모르고 감정 담당이
 * git log·git status·Get-ChildItem을 거듭 시도했다(2026-12-08~09, 의뢰 다섯 건). 프롬프트는 에이전트를 모르므로 어댑터가 붙인다
 * (Codex 감정은 읽기 전용 샌드박스에서 명령이 돈다).
 */
export const AGY_READ_ONLY_NOTE =
  '실행 환경 안내 (Headquarters): 이 실행에서는 명령(run_command)이 모두 거부됩니다. git log·git diff 같은 명령도 마찬가지입니다. ' +
  '파일은 view_file, grep_search, list_dir, find_by_name 같은 읽기 도구로 보고, 변경 내용과 커밋 메시지는 아래 글에 있으면 그것을 보세요.';

/**
 * 구현(작업 사본 쓰기)의 명령 권한 방식 (S11). 명령은 터미널 샌드박스 안에서만 승인 없이 돈다.
 * 샌드박스 안 명령은 작업 폴더와 TEMP에만 쓰고, 네트워크는 막혀 있다. 샌드박스를 벗어나려는 명령은 승인이 필요해 거부된다.
 */
export const AGY_WRITE_TOOL_PERMISSION = 'proceed-in-sandbox';

const slash = (p: string) => p.replaceAll('\\', '/');

/** 구현 샌드박스에 더 여는 것 ({@link agySandboxGrants}) */
export interface AgySandboxGrants {
  /** 읽기를 여는 폴더 */
  read: string[];
  /** 쓰기를 여는 폴더 */
  write: string[];
  /** 연 폴더 안에서도 읽기를 막는 파일 (인증 정보) */
  deny: string[];
  /** 네트워크를 여는 도메인 (샌드박스의 프록시를 거친다) */
  urls: string[];
  /** 자식 프로세스에 넘길 환경 변수 */
  env: Record<string, string>;
  /** 프롬프트 앞에 붙일 실행 환경 안내 */
  notes: string[];
}

export const NO_GRANTS: AgySandboxGrants = { read: [], write: [], deny: [], urls: [], env: {}, notes: [] };

const CRATES_IO = ['index.crates.io', 'static.crates.io', 'crates.io'];

/**
 * 구현 샌드박스에서 툴체인이 쓰는 폴더와 네트워크 (있는 도구만). 2026-12-11 agy 1.5.29로 실측 (의뢰 20261211-a058).
 * agy 터미널 샌드박스는 사용자 프로필(~/.rustup 등)과 C:\ProgramData 읽기를 막고, 네트워크는 read_url로 연 도메인만 프록시로 보낸다.
 * 폴더는 `read_file`·`write_file` 권한 규칙이 샌드박스 규칙으로도 쓰인다. 설정 키(allowUnrestrictedNetwork 등)로는 열 수 없다.
 * - Rust: 격리로 홈을 바꾸면 rustup이 앱 전용 홈에 .rustup을 만들려다 막혀(os error 5) cargo가 아예 돌지 않았다.
 *   RUSTUP_HOME·CARGO_HOME을 실제 위치로 고정하고 읽기를 연다. 새 크레이트는 CARGO_HOME의 registry·git 쓰기와 crates.io 도메인으로 받는다.
 *   cargo는 프록시의 인증서를 모른다. agy가 인증서 경로를 SSL_CERT_FILE 등에는 주지만 cargo의 CARGO_HTTP_CAINFO에는 주지 않고,
 *   경로가 실행마다 달라 앱이 미리 넣을 수 없어 안내로 붙이게 한다. 인증 정보(credentials)는 막는다.
 * - Visual Studio 찾기: rustc(그리고 cc·node-gyp)는 C:\ProgramData\Microsoft\VisualStudio의 설치 정보로 link.exe를 찾는다. 막히면 "linker link.exe not found".
 */
export function agySandboxGrants(o: { env?: NodeJS.ProcessEnv; home?: string; exists?: (p: string) => boolean } = {}): AgySandboxGrants {
  const env = o.env ?? process.env;
  const home = o.home ?? os.homedir();
  const exists = o.exists ?? existsSync;
  const g: AgySandboxGrants = { read: [], write: [], deny: [], urls: [], env: {}, notes: [] };
  const rustupHome = env.RUSTUP_HOME || path.join(home, '.rustup');
  if (exists(rustupHome)) {
    g.read.push(rustupHome);
    g.env.RUSTUP_HOME = rustupHome;
  }
  const cargoHome = env.CARGO_HOME || path.join(home, '.cargo');
  if (exists(cargoHome)) {
    g.read.push(cargoHome);
    g.write.push(path.join(cargoHome, 'registry'), path.join(cargoHome, 'git'));
    g.deny.push(path.join(cargoHome, 'credentials'), path.join(cargoHome, 'credentials.toml'));
    g.urls.push(...CRATES_IO);
    g.env.CARGO_HOME = cargoHome;
    g.env.CARGO_HTTP_CHECK_REVOKE = 'false';
    g.notes.push(
      '실행 환경 안내 (Headquarters): 명령은 Antigravity 터미널 샌드박스에서 돕니다. 네트워크는 crates.io만 열려 있고 샌드박스의 프록시를 거칩니다. ' +
        'cargo는 그 프록시의 인증서를 모르므로, 크레이트를 내려받을 수 있는 cargo 명령(cargo add, cargo fetch, 새 의존성이 든 cargo build·test)은 ' +
        '앞에 `$env:CARGO_HTTP_CAINFO=$env:SSL_CERT_FILE;`를 붙여 같은 명령줄에서 실행하세요.',
    );
  }
  const vs = path.join(env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData', 'Microsoft', 'VisualStudio');
  if (exists(vs)) g.read.push(vs);
  return g;
}

/**
 * 구현할 때의 `--settings` (S11).
 * - 거래처 저장소의 .git 읽기를 연다. 작업 사본(git worktree)의 git 폴더가 그 안에 있어, 열지 않으면 샌드박스 안의 git 명령이 "not a git repository"로 실패한다.
 * - 툴체인 폴더와 도메인을 연다 ({@link agySandboxGrants}).
 */
export function agyWriteSettings(gitDir: string | undefined, grants: AgySandboxGrants = NO_GRANTS, readDirs: readonly string[] = []) {
  const allow = [
    ...(gitDir ? [gitDir] : []).concat(grants.read, readDirs).map((p) => `read_file(${slash(p)})`),
    ...grants.write.map((p) => `write_file(${slash(p)})`),
    ...grants.urls.map((u) => `read_url(${u})`),
  ];
  return {
    toolPermission: AGY_WRITE_TOOL_PERMISSION,
    permissions: {
      allow,
      ...(grants.deny.length ? { deny: grants.deny.map((p) => `read_file(${slash(p)})`) } : {}),
    },
  };
}

/** 작업 폴더가 git worktree이면 그 git 폴더들이 든 거래처 저장소의 .git (공용 폴더). 일반 저장소나 git 폴더가 아니면 undefined */
export function worktreeGitDir(cwd: string): string | undefined {
  const dotGit = path.join(cwd, '.git');
  let gitdir: string;
  try {
    if (!statSync(dotGit).isFile()) return undefined;
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!m) return undefined;
    gitdir = path.resolve(cwd, m[1]!.trim());
  } catch {
    return undefined;
  }
  try {
    return path.resolve(gitdir, readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim());
  } catch {
    return gitdir;
  }
}

/** 설치 직후에는 이미 떠 있던 프로세스의 PATH에 없을 수 있어 알려진 설치 경로를 먼저 본다. */
export function defaultAgyLaunch(env: NodeJS.ProcessEnv = process.env): Launch {
  const exe = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : undefined;
  return { command: exe && existsSync(exe) ? exe : 'agy', args: [] };
}

/**
 * - 읽기 전용(감정, 설계): deny 규칙으로 파일 쓰기와 명령을 막는다 (S5).
 * - 구현: `--mode accept-edits`는 작업 폴더 안 파일 편집만 자동 승인한다. 밖을 읽거나 쓰려면 승인이 필요한데
 *   headless라 거부되고 실행이 그 자리에서 끝난다. 명령은 `--sandbox`와 proceed-in-sandbox로 샌드박스 안에서만 돈다 (S11).
 *   기본 모드(request-review)는 headless에서 파일 도구가 작업 폴더 밖, 거래처 저장소 원본까지 고쳤다.
 */
export function agyArgs(req: AgentRunRequest, opts: { gitDir?: string; grants?: AgySandboxGrants } = {}): string[] {
  if (!req.model) throw new Error('agy는 모델을 반드시 지정해야 합니다 (예: gemini-4-neon-medium)');
  if (!/gemini/i.test(req.model)) throw new Error(`agy 모델은 Gemini여야 합니다 (모델 다양성): ${req.model}`);
  const write = req.access === 'workspace-write';
  const args = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', req.model];
  if (write) args.push('--mode', 'accept-edits', '--sandbox');
  // 작업 폴더 밖 읽기(readDirs: 감정의 검사 산출물, 첨부 자료)는 read_file 허용 규칙으로 연다
  const readDirs = req.readDirs ?? [];
  const settings = write
    ? agyWriteSettings(opts.gitDir, opts.grants, readDirs)
    : readDirs.length
      ? { permissions: { allow: readDirs.map((p) => `read_file(${slash(p)})`), deny: AGY_READ_ONLY_SETTINGS.permissions.deny } }
      : AGY_READ_ONLY_SETTINGS;
  args.push('--settings', JSON.stringify(settings));
  if (req.outputSchema) args.push('--json-schema', JSON.stringify(req.outputSchema));
  if (req.resumeSessionId) args.push('--conversation', req.resumeSessionId);
  args.push('-p', '');
  return args;
}

/** stdin 한 줄: `{"event":"user","message":{"content":…}}` */
export function agyStdin(prompt: string): string {
  return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
}

/** 격리하면 USERPROFILE과 HOME을 앱 전용 홈으로 바꾼다. 로그인은 유지된다 (설계 4.4절, S9-B). */
export function agyEnv(req: AgentRunRequest, appHome: string): Record<string, string> {
  return req.isolation.userSkills || req.isolation.userConfig ? {} : { USERPROFILE: appHome, HOME: appHome };
}

export interface AgyState extends BaseState {
  /** init이 알린 도구 권한 방식 (예: request-review, proceed-in-sandbox) */
  permissionMode?: string;
  /** step_index별로 모은 응답 텍스트 */
  texts: Map<number, string>;
  startedSteps: Set<number>;
  result?: {
    status?: string;
    response?: string;
    structured?: unknown;
  };
}

export function agyState(): AgyState {
  return { ...baseState(), texts: new Map(), startedSteps: new Set() };
}

export function parseAgy(obj: unknown, s: AgyState): AgentEvent[] {
  if (!isRecord(obj)) return [];
  switch (obj.event) {
    case 'init': {
      s.sessionId = str(obj.conversation_id);
      s.model = isRecord(obj.init) ? str(obj.init.model) : undefined;
      s.permissionMode = isRecord(obj.init) ? str(obj.init.permission_mode) : undefined;
      return s.sessionId ? [{ type: 'started', sessionId: s.sessionId, ...(s.model ? { model: s.model } : {}) }] : [];
    }
    case 'step_update':
      return isRecord(obj.step_update) ? agyStep(obj.step_update, s) : [];
    case 'result': {
      const r = isRecord(obj.result) ? obj.result : {};
      const response = str(r.response);
      s.result = { status: str(r.status), response, structured: r.structured_output ?? undefined };
      s.sessionId ??= str(r.conversation_id);
      if (response) s.text = response;
      const out: AgentEvent[] = [];
      if (isRecord(r.usage)) {
        const cacheRead = num(r.usage.cache_read_tokens);
        s.usage = {
          inputTokens: num(r.usage.input_tokens) + cacheRead,
          outputTokens: num(r.usage.output_tokens),
          cachedInputTokens: cacheRead,
          reasoningTokens: num(r.usage.thinking_tokens),
        };
        out.push({ type: 'usage', usage: s.usage });
      }
      // plan 모드에서 승인 불가로 자동 거부된 동작 (S5)
      for (const d of Array.isArray(r.denied_actions) ? r.denied_actions : []) {
        if (!isRecord(d)) continue;
        const denial = { tool: str(d.display_name) ?? str(d.action) ?? '?', detail: JSON.stringify(d).slice(0, 300) };
        s.denials.push(denial);
        out.push({ type: 'permission_denied', ...denial });
      }
      return out;
    }
    default:
      return [];
  }
}

function agyStep(step: Record<string, unknown>, s: AgyState): AgentEvent[] {
  const index = num(step.step_index);
  const state = str(step.state);
  switch (step.step_type) {
    case 'agent_response': {
      const out: AgentEvent[] = [];
      if (!s.startedSteps.has(index)) {
        s.startedSteps.add(index);
        out.push({ type: 'activity', activity: 'thinking' });
      }
      const delta = str(step.text_delta);
      if (delta) s.texts.set(index, (s.texts.get(index) ?? '') + delta);
      if (state === 'DONE') {
        const text = s.texts.get(index)?.trim();
        if (text) {
          s.text = text;
          out.push({ type: 'message', text });
        }
      }
      return out;
    }
    case 'tool': {
      const info = isRecord(step.tool_info) ? step.tool_info : {};
      const name = str(step.tool_name) ?? str(info.name) ?? '?';
      const params = info.parameters;
      const detail = agyToolDetail(params);
      const base = { id: `step-${index}`, name, activity: agyToolActivity(name, params), ...(detail ? { detail } : {}) };
      if (state === 'ACTIVE') {
        if (s.startedSteps.has(index)) return [];
        s.startedSteps.add(index);
        return [{ type: 'tool', ...base, status: 'started' }];
      }
      if (state === 'ERROR') {
        const out: AgentEvent[] = [{ type: 'tool', ...base, status: 'failed' }];
        const message = isRecord(info.error) ? (str(info.error.message) ?? '') : '';
        if (/permission/i.test(message)) {
          const denial = { tool: name, detail: `${detail ?? ''} → ${message}`.slice(0, 300) };
          s.denials.push(denial);
          out.push({ type: 'permission_denied', ...denial });
        }
        return out;
      }
      return state === 'DONE' ? [{ type: 'tool', ...base, status: 'completed' }] : [];
    }
    case 'subagent': {
      const info = isRecord(step.subagent_info) ? step.subagent_info : {};
      const first = Array.isArray(info.subagents) && isRecord(info.subagents[0]) ? info.subagents[0] : {};
      const kind = str(first.type_name) ?? '?';
      const base = { id: `step-${index}`, name: `subagent:${kind}`, activity: kind === 'browser' ? ('browsing' as const) : ('thinking' as const) };
      if (state === 'ACTIVE') {
        if (s.startedSteps.has(index)) return [];
        s.startedSteps.add(index);
        return [{ type: 'tool', ...base, status: 'started' }];
      }
      return state === 'DONE' || state === 'ERROR' ? [{ type: 'tool', ...base, status: state === 'DONE' ? 'completed' : 'failed' }] : [];
    }
    default:
      return [];
  }
}

/** headless에서 승인이 필요한 도구를 만나면 agy가 stderr에 남기고 실행을 끝낸다 (S11) */
const HEADLESS_DENIED = /headless mode cannot prompt/i;

export function decideAgy(s: AgyState, wantStructured: boolean, exit: ProcExit, access: AgentRunRequest['access'] = 'read-only'): Verdict {
  const r = s.result;
  if (!r) return { outcome: 'agent_error', error: describeFailure(undefined, exit) };
  if (r.status !== 'SUCCESS') {
    const text = `${r.status ?? ''} ${r.response ?? ''} ${exit.stderrTail}`;
    const limit = detectLimitText(text);
    if (limit) {
      s.limit = limit;
      return { outcome: 'limit', error: limit.detail };
    }
    return { outcome: 'agent_error', error: `agy status=${r.status ?? '?'}: ${(r.response ?? '').slice(0, 300)}` };
  }
  // 구현은 명령이 샌드박스 안에서만 도는 권한 방식이어야 한다 (Codex의 rollout 확인과 같은 뜻).
  // 실패한 결과는 위에서 이미 실패로 보므로(한도면 휴식) 성공한 결과에만 본다
  if (access === 'workspace-write' && s.permissionMode !== AGY_WRITE_TOOL_PERMISSION) {
    return { outcome: 'sandbox_mismatch', error: `agy 도구 권한이 ${s.permissionMode ?? '알 수 없음'}로 적용됨 (요청: ${AGY_WRITE_TOOL_PERMISSION})` };
  }
  // 아무것도 못 해도 SUCCESS가 나오므로 구조화 출력이 있어야 성공으로 본다 (S4, S5).
  if (wantStructured && (r.structured === undefined || r.structured === null)) {
    if (HEADLESS_DENIED.test(exit.stderrTail)) {
      // 도구 단계의 거부(경로와 까닭이 있음)가 결과 이벤트의 denied_actions보다 먼저 쌓인다
      const what = s.denials[0]?.detail ?? s.denials[0]?.tool ?? '?';
      return { outcome: 'no_output', error: `작업 폴더 밖 파일이나 샌드박스 밖 명령이 거부되어 agy가 멈췄습니다: ${what.slice(0, 200)}` };
    }
    return { outcome: 'no_output', error: 'structured_output이 없습니다 (status=SUCCESS여도 실패로 봄)' };
  }
  return { outcome: 'ok', ...(wantStructured ? { structured: r.structured } : {}) };
}

export interface AgyAdapterOptions {
  launch?: Launch;
  /** 앱 전용 홈. 기본: `<앱 데이터>\agent-home\agy` */
  appHome?: string;
  baseEnv?: NodeJS.ProcessEnv;
  /** 구현 샌드박스에 더 여는 것. 기본: agySandboxGrants() (테스트·가짜 에이전트용) */
  sandboxGrants?: () => AgySandboxGrants;
}

export function createAgyAdapter(options: AgyAdapterOptions = {}): AgentAdapter {
  const launch = options.launch ?? defaultAgyLaunch();
  const appHome = options.appHome ?? appPaths().agentHome('agy');
  return {
    id: AGY_ID,
    displayName: 'Antigravity',
    checkReady: (): Promise<ReadyStatus> => probeVersion(launch),
    readUsage: () => readAgyUsage(launch, appHome),
    run(req: AgentRunRequest): AgentRunHandle {
      const write = req.access === 'workspace-write';
      const grants = write ? (options.sandboxGrants ?? agySandboxGrants)() : NO_GRANTS;
      const args = agyArgs(req, write ? { gitDir: worktreeGitDir(req.cwd), grants } : {});
      const env = { ...agyEnv(req, appHome), ...grants.env };
      if (env.USERPROFILE) mkdirSync(appHome, { recursive: true });
      const notes = write ? grants.notes : [AGY_READ_ONLY_NOTE];
      const prompt = notes.length ? `${notes.join('\n')}\n\n${req.prompt}` : req.prompt;
      const files = runFiles(req, AGY_ID);
      const handle = runProcess({
        agent: AGY_ID,
        req,
        launch,
        args,
        envOverrides: env,
        ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}),
        stdin: agyStdin(prompt),
        files,
        state: agyState(),
        parse: parseAgy,
        decide: (s, exit) => decideAgy(s, req.outputSchema !== undefined, exit, req.access),
      });
      if (files.schema) writeFileSync(files.schema, JSON.stringify(req.outputSchema, null, 2));
      return handle;
    },
  };
}
