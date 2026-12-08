// 프로젝트 등록 제안 (설계 7.1절): Claude가 저장소를 읽기만 하고 설치 명령, 검사, 개발 서버를 제안한다.
// 사람이 확인한 뒤에 등록한다 (hq project add).
import path from 'node:path';
import { FULL_ISOLATION, type AgentAdapter, type AgentEvent, type IsolationOptions, type LimitInfo } from './agent.js';
import { projectSuggestPrompt } from './engine/prompts.js';
import { agentJsonSchema, CheckSchema, DesktopAppSchema, DevServerSchema, formatZodError, ProjectSuggestionSchema, type CheckConfig, type DesktopAppConfig, type DevServerConfig } from './schemas.js';

export interface ProjectSuggestionResult {
  setupCommand: string | null;
  checks: (CheckConfig & { why: string })[];
  devServer: DevServerConfig | null;
  desktopApp: DesktopAppConfig | null;
  notes: string;
  /** 제안에서 뺀 항목과 이유 */
  dropped: string[];
  model?: string;
}

export type SuggestOutcome = { ok: true; suggestion: ProjectSuggestionResult } | { ok: false; error: string; limit?: LimitInfo };

export interface SuggestOptions {
  adapter: AgentAdapter;
  repo: string;
  logDir: string;
  timeoutMs?: number;
  model?: string;
  isolation?: IsolationOptions;
  signal?: AbortSignal;
  onEvent?: (e: AgentEvent) => void;
}

export async function suggestProjectConfig(o: SuggestOptions): Promise<SuggestOutcome> {
  let handle;
  try {
    handle = o.adapter.run({
      role: 'design',
      cwd: o.repo,
      prompt: projectSuggestPrompt({ repoName: path.basename(o.repo) }),
      outputSchema: agentJsonSchema(ProjectSuggestionSchema),
      access: 'read-only',
      isolation: o.isolation ?? FULL_ISOLATION,
      logDir: o.logDir,
      logName: 'project-suggest',
      timeoutMs: o.timeoutMs ?? 600_000,
      ...(o.model ? { model: o.model } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  for await (const ev of handle.events) o.onEvent?.(ev);
  const r = await handle.result;
  if (r.outcome === 'limit') return { ok: false, error: r.limit?.detail ?? '사용 한도', ...(r.limit ? { limit: r.limit } : {}) };
  if (!r.ok) return { ok: false, error: `${r.outcome}: ${r.error ?? ''}`.trim() };
  const parsed = ProjectSuggestionSchema.safeParse(r.structured);
  if (!parsed.success) return { ok: false, error: `출력이 스키마와 맞지 않습니다: ${formatZodError(parsed.error)}` };
  return { ok: true, suggestion: { ...clean(parsed.data), ...(r.meta.model ? { model: r.meta.model } : {}) } };
}

/** 설정 규칙에 맞지 않는 항목은 빼고 이유를 남긴다 */
function clean(s: (typeof ProjectSuggestionSchema)['_output']): Omit<ProjectSuggestionResult, 'model'> {
  const dropped: string[] = [];
  const seen = new Set<string>();
  const checks: ProjectSuggestionResult['checks'] = [];
  for (const c of s.checks) {
    const ok = CheckSchema.safeParse({ name: c.name.trim(), command: c.command.trim() });
    if (!ok.success) dropped.push(`검사 ${c.name}: ${formatZodError(ok.error)}`);
    else if (seen.has(ok.data.name)) dropped.push(`검사 ${c.name}: 이름이 겹침`);
    else {
      seen.add(ok.data.name);
      checks.push({ ...ok.data, why: c.why.trim() });
    }
  }
  let devServer: DevServerConfig | null = null;
  if (s.devServer) {
    const d = DevServerSchema.safeParse({ command: s.devServer.command.trim(), url: s.devServer.url.trim() });
    if (d.success) devServer = d.data;
    else dropped.push(`개발 서버: ${formatZodError(d.error)}`);
  }
  let desktopApp: DesktopAppConfig | null = null;
  if (s.desktopApp) {
    const d = DesktopAppSchema.safeParse({ command: s.desktopApp.command.trim() });
    if (d.success) desktopApp = d.data;
    else dropped.push(`데스크톱 앱: ${formatZodError(d.error)}`);
  }
  const setup = s.setupCommand?.trim();
  return { setupCommand: setup ? setup : null, checks, devServer, desktopApp, notes: s.notes.trim(), dropped };
}
