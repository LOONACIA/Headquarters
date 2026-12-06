// Antigravity CLI(agy) 어댑터 (설계 4.2절 검증 단계, spikes S1·S4-P·S5·S9-B).
// stream-json 이벤트의 키는 `type`이 아니라 `event`다.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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

/** 설치 직후에는 이미 떠 있던 프로세스의 PATH에 없을 수 있어 알려진 설치 경로를 먼저 본다. */
export function defaultAgyLaunch(env: NodeJS.ProcessEnv = process.env): Launch {
  const exe = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : undefined;
  return { command: exe && existsSync(exe) ? exe : 'agy', args: [] };
}

export function agyArgs(req: AgentRunRequest): string[] {
  if (req.access !== 'read-only') throw new Error('agy 어댑터는 읽기 전용만 지원합니다');
  if (!req.model) throw new Error('agy는 모델을 반드시 지정해야 합니다 (예: gemini-4-neon-medium)');
  if (!/gemini/i.test(req.model)) throw new Error(`agy 모델은 Gemini여야 합니다 (모델 다양성): ${req.model}`);
  const args = [
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--model', req.model,
    '--settings', JSON.stringify(AGY_READ_ONLY_SETTINGS),
  ];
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

export function decideAgy(s: AgyState, wantStructured: boolean, exit: ProcExit): Verdict {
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
  // 아무것도 못 해도 SUCCESS가 나오므로 구조화 출력이 있어야 성공으로 본다 (S4, S5).
  if (wantStructured && (r.structured === undefined || r.structured === null)) {
    return { outcome: 'no_output', error: 'structured_output이 없습니다 (status=SUCCESS여도 실패로 봄)' };
  }
  return { outcome: 'ok', ...(wantStructured ? { structured: r.structured } : {}) };
}

export interface AgyAdapterOptions {
  launch?: Launch;
  /** 앱 전용 홈. 기본: `<앱 데이터>\agent-home\agy` */
  appHome?: string;
  baseEnv?: NodeJS.ProcessEnv;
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
      const args = agyArgs(req);
      const env = agyEnv(req, appHome);
      if (env.USERPROFILE) mkdirSync(appHome, { recursive: true });
      const files = runFiles(req, AGY_ID);
      const handle = runProcess({
        agent: AGY_ID,
        req,
        launch,
        args,
        envOverrides: env,
        ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}),
        stdin: agyStdin(req.prompt),
        files,
        state: agyState(),
        parse: parseAgy,
        decide: (s, exit) => decideAgy(s, req.outputSchema !== undefined, exit),
      });
      if (files.schema) writeFileSync(files.schema, JSON.stringify(req.outputSchema, null, 2));
      return handle;
    },
  };
}
