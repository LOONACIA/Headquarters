// Claude Code 어댑터 (설계 4.2절 설계 단계, 기술 검증 S2·S9).
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import type { AgentAdapter, AgentEvent, AgentRunHandle, AgentRunRequest, Launch, ReadyStatus } from '@hq/core';
import { claudeToolActivity, claudeToolDetail } from './activity.js';
import { detectLimitText } from './limits.js';
import { probeVersion } from './ready.js';
import { readClaudeUsage } from './usage.js';
import { baseState, describeFailure, isRecord, num, runFiles, runProcess, str, type BaseState, type Verdict } from './runner.js';

export const CLAUDE_ID = 'claude-code';
const READ_ONLY_TOOLS = 'Read,Grep,Glob';
/**
 * 쓰기 모드(Claude가 구현을 맡을 때)의 도구. 바깥으로 나가는 도구(웹, 예약, 알림, 하위 에이전트 등)는 뺀다.
 * Windows에는 Claude용 OS 샌드박스가 없다(S10). 파일 도구는 작업 폴더 밖이 거부되지만,
 * Bash·PowerShell은 전체 허용이라 명령이 worktree 밖에 쓰는 것은 막지 못한다 (결정 41).
 */
const WRITE_TOOLS = 'Read,Grep,Glob,Edit,Write,Bash,PowerShell';
const WRITE_ALLOWED = 'Bash,PowerShell';

export interface ClaudeAdapterOptions {
  /** 기본: PATH의 `claude` (네이티브 설치 claude.exe) */
  launch?: Launch;
  baseEnv?: NodeJS.ProcessEnv;
}

export function claudeArgs(req: AgentRunRequest): string[] {
  const write = req.access === 'workspace-write';
  const useUser = req.isolation.userSkills || req.isolation.userConfig;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none'];
  // 사용자 MCP를 쓰기로 했으면 --strict-mcp-config를 빼야 사용자 MCP가 들어온다.
  if (!req.isolation.userConfig) args.push('--strict-mcp-config');
  args.push('--setting-sources', useUser ? 'user,project,local' : 'project,local');
  if (req.model) args.push('--model', req.model);
  if (req.resumeSessionId) args.push('--resume', req.resumeSessionId);
  if (req.outputSchema) args.push('--json-schema', JSON.stringify(req.outputSchema));
  // 쓰기 모드: 파일 편집은 자동 승인(작업 폴더 안만), 명령은 전체 허용. 그 밖의 권한 요청은 자동 거부
  if (write) args.push('--permission-mode', 'acceptEdits', '--allowedTools', WRITE_ALLOWED);
  // 가변 인자 옵션은 뒤 인자를 삼키므로 맨 끝에 둔다 (S2).
  // 작업 폴더 밖 읽기(readDirs). 쓰기 모드에서는 acceptEdits가 그 폴더의 편집까지 자동 승인하므로, 엔진은 구현에 검사 산출물·증거 폴더를
  // 주지 않고 첨부 자료(파일이 읽기 전용이라 편집 도구가 고치지 못함)만 준다.
  // 쓰기 모드는 시스템 임시 폴더도 연다. 프롬프트가 임시 파일을 거기 두라고 하는데 Read가 막혀, 명령으로 만든 미리보기 그림을
  // 열지 못했다(2026-12-11, 의뢰 세 건에서 10번). Bash·PowerShell은 이미 전체 허용이라 새로 열리는 것은 없다 (결정 41)
  const dirs = [...(write ? [os.tmpdir()] : []), ...(req.readDirs ?? [])];
  if (dirs.length) args.push('--add-dir', ...dirs);
  args.push('--tools', write ? WRITE_TOOLS : READ_ONLY_TOOLS);
  return args;
}

export interface ClaudeState extends BaseState {
  apiKeySource?: string;
  toolNames: Map<string, string>;
  result?: {
    subtype?: string;
    isError: boolean;
    text?: string;
    structured?: unknown;
  };
}

export function claudeState(): ClaudeState {
  return { ...baseState(), toolNames: new Map() };
}

/** stream-json 한 줄을 정규화한다 */
export function parseClaude(obj: unknown, s: ClaudeState): AgentEvent[] {
  if (!isRecord(obj)) return [];
  const out: AgentEvent[] = [];
  switch (obj.type) {
    case 'system': {
      if (obj.subtype !== 'init') break;
      s.sessionId = str(obj.session_id);
      s.model = str(obj.model);
      s.apiKeySource = str(obj.apiKeySource);
      if (s.apiKeySource && s.apiKeySource !== 'none') s.warnings.push(`구독이 아닌 인증으로 실행됨 (apiKeySource=${s.apiKeySource})`);
      if (s.sessionId) out.push({ type: 'started', sessionId: s.sessionId, ...(s.model ? { model: s.model } : {}) });
      break;
    }
    case 'assistant': {
      const content = isRecord(obj.message) && Array.isArray(obj.message.content) ? obj.message.content : [];
      for (const c of content) {
        if (!isRecord(c)) continue;
        if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
          s.text = c.text;
          out.push({ type: 'message', text: c.text });
        } else if (c.type === 'thinking') {
          out.push({ type: 'activity', activity: 'thinking' });
        } else if (c.type === 'tool_use') {
          const name = str(c.name) ?? '?';
          const id = str(c.id);
          if (id) s.toolNames.set(id, name);
          const detail = claudeToolDetail(name, c.input);
          out.push({ type: 'tool', ...(id ? { id } : {}), name, status: 'started', activity: claudeToolActivity(name, c.input), ...(detail ? { detail } : {}) });
        }
      }
      break;
    }
    case 'user': {
      const content = isRecord(obj.message) && Array.isArray(obj.message.content) ? obj.message.content : [];
      for (const c of content) {
        if (!isRecord(c) || c.type !== 'tool_result') continue;
        const id = str(c.tool_use_id);
        const name = (id && s.toolNames.get(id)) ?? '?';
        out.push({ type: 'tool', ...(id ? { id } : {}), name, status: c.is_error === true ? 'failed' : 'completed', activity: claudeToolActivity(name, undefined) });
      }
      break;
    }
    case 'rate_limit_event': {
      const info = isRecord(obj.rate_limit_info) ? obj.rate_limit_info : {};
      const status = str(info.status) ?? '';
      if (status === 'rejected') {
        const resetsAt = num(info.resetsAt);
        s.limit = { ...(resetsAt ? { resetAt: resetsAt * 1000 } : {}), detail: `Claude 사용 한도 (${str(info.rateLimitType) ?? '?'}: ${status})` };
        out.push({ type: 'limit_reached', ...(s.limit.resetAt ? { resetAt: s.limit.resetAt } : {}), detail: s.limit.detail });
      }
      break;
    }
    case 'result': {
      const isError = obj.is_error === true || obj.subtype !== 'success';
      const text = str(obj.result);
      s.result = { subtype: str(obj.subtype), isError, text, structured: obj.structured_output ?? undefined };
      if (text && !s.text) s.text = text;
      if (!s.sessionId) s.sessionId = str(obj.session_id);
      const u = isRecord(obj.usage) ? obj.usage : {};
      const cacheRead = num(u.cache_read_input_tokens);
      s.usage = {
        inputTokens: num(u.input_tokens) + num(u.cache_creation_input_tokens) + cacheRead,
        outputTokens: num(u.output_tokens),
        cachedInputTokens: cacheRead,
        ...(typeof obj.total_cost_usd === 'number' ? { costUsd: obj.total_cost_usd } : {}),
      };
      out.push({ type: 'usage', usage: s.usage });
      for (const d of Array.isArray(obj.permission_denials) ? obj.permission_denials : []) {
        if (!isRecord(d)) continue;
        const denial = { tool: str(d.tool_name) ?? '?', detail: JSON.stringify(d.tool_input ?? {}).slice(0, 300) };
        s.denials.push(denial);
        out.push({ type: 'permission_denied', ...denial });
      }
      if (isError && text && !s.limit) {
        const limit = detectLimitText(text);
        if (limit) {
          s.limit = limit;
          out.push({ type: 'limit_reached', ...(limit.resetAt ? { resetAt: limit.resetAt } : {}), detail: limit.detail });
        }
      }
      if (isError) out.push({ type: 'error', message: text ?? str(obj.subtype) ?? 'error' });
      break;
    }
  }
  return out;
}

export function decideClaude(s: ClaudeState, wantStructured: boolean, exit: Parameters<typeof describeFailure>[1]): Verdict {
  const r = s.result;
  if (!r) return { outcome: 'agent_error', error: describeFailure(undefined, exit) };
  if (r.isError) return { outcome: 'agent_error', error: r.text ?? r.subtype ?? 'Claude 실행 오류' };
  if (wantStructured && r.structured === undefined) return { outcome: 'no_output', error: '구조화 출력(structured_output)이 없습니다' };
  return { outcome: 'ok', ...(wantStructured ? { structured: r.structured } : {}) };
}

export function createClaudeAdapter(options: ClaudeAdapterOptions = {}): AgentAdapter {
  const launch = options.launch ?? { command: 'claude', args: [] };
  return {
    id: CLAUDE_ID,
    displayName: 'Claude Code',
    checkReady: (): Promise<ReadyStatus> => probeVersion(launch),
    readUsage: () => readClaudeUsage(launch),
    run(req: AgentRunRequest): AgentRunHandle {
      const args = claudeArgs(req);
      const files = runFiles(req, CLAUDE_ID);
      const handle = runProcess({
        agent: CLAUDE_ID,
        req,
        launch,
        args,
        ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}),
        stdin: req.prompt,
        files,
        state: claudeState(),
        parse: parseClaude,
        decide: (s, exit) => decideClaude(s, req.outputSchema !== undefined, exit),
      });
      if (files.schema) writeFileSync(files.schema, JSON.stringify(req.outputSchema, null, 2));
      return handle;
    },
  };
}
