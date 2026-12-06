import type { AgentAdapter, AgentId } from '@hq/core';
import { createAgyAdapter, type AgyAdapterOptions } from './agy.js';
import { createClaudeAdapter, type ClaudeAdapterOptions } from './claude.js';
import { createCodexAdapter, type CodexAdapterOptions } from './codex.js';

export * from './activity.js';
export * from './agy.js';
export * from './claude.js';
export * from './codex.js';
export * from './codex-sandbox.js';
export * from './limits.js';
export * from './ready.js';
export * from './usage.js';

/** 명령줄에서 쓰는 짧은 이름 */
const ALIASES: Record<string, AgentId> = {
  claude: 'claude-code',
  'claude-code': 'claude-code',
  codex: 'codex',
  agy: 'antigravity',
  antigravity: 'antigravity',
};

export function resolveAgentId(name: string): AgentId | undefined {
  return ALIASES[name.toLowerCase()];
}

export interface AdapterOptions {
  claude?: ClaudeAdapterOptions;
  codex?: CodexAdapterOptions;
  agy?: AgyAdapterOptions;
}

export function createAdapters(options: AdapterOptions = {}): Record<AgentId, AgentAdapter> {
  return {
    'claude-code': createClaudeAdapter(options.claude),
    codex: createCodexAdapter(options.codex),
    antigravity: createAgyAdapter(options.agy),
  };
}
