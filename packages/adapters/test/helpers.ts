import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AgentEvent, AgentRunRequest } from '@hq/core';

export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
export const FAKE_CLI = fileURLToPath(new URL('./fake-cli.mjs', import.meta.url));

export function fixture(rel: string): string {
  return fileURLToPath(new URL(`./fixtures/${rel}`, import.meta.url));
}

export function fixtureLines(rel: string): unknown[] {
  return readFileSync(fixture(rel), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as unknown);
}

/** 녹화 파일을 파서에 넣고 이벤트를 모은다 */
export function replay<S>(rel: string, parse: (obj: unknown, s: S) => AgentEvent[], state: S): AgentEvent[] {
  return fixtureLines(rel).flatMap((o) => parse(o, state));
}

export function request(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    role: 'design',
    cwd: 'C:\\wt\\run1',
    prompt: '목표',
    access: 'read-only',
    isolation: { userSkills: false, userConfig: false },
    logDir: 'C:\\logs',
    timeoutMs: 60_000,
    ...overrides,
  };
}

export function countTypes(events: AgentEvent[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const e of events) m[e.type] = (m[e.type] ?? 0) + 1;
  return m;
}
