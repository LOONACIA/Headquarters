// 도구 호출을 길드 본부 화면의 동작(AgentActivity)으로 분류한다 (docs/ui-concept.md 5절, 8절).
import type { AgentActivity } from '@hq/core';

/** 테스트 실행으로 볼 명령 */
export const TEST_COMMAND_RE =
  /\b(?:(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s+(?:run\s+)?test|npx(?:\.cmd)?\s+(?:vitest|jest|playwright|mocha)|vitest|jest|mocha|pytest|node(?:\.exe)?\s+--test|go\s+test|cargo\s+test|dotnet\s+test|mvn\s+(?:\S+\s+)*test|gradlew?(?:\.bat)?\s+(?:\S+\s+)*test|playwright\s+test|deno\s+test|phpunit|rspec)\b/i;

export function commandActivity(command: string): AgentActivity {
  return TEST_COMMAND_RE.test(command) ? 'testing' : 'running';
}

/**
 * Codex는 Windows에서 명령을 `"…\powershell.exe" -Command '<명령>'` 형태로 감싸서 보고한다.
 * 화면에는 안쪽 명령만 보여 준다.
 */
export function unwrapShellCommand(command: string): string {
  const m = /^\s*(?:"[^"]*?(?:powershell|pwsh|bash|sh|cmd)(?:\.exe)?"|\S*?(?:powershell|pwsh|bash|sh|cmd)(?:\.exe)?)\s+-(?:Command|c)\s+([\s\S]*)$/i.exec(command);
  if (!m?.[1]) return command.trim();
  let inner = m[1].trim();
  const q = inner[0];
  if (q === "'" || q === '"') {
    // 안쪽 명령에 다른 따옴표가 섞여 끝 따옴표가 다를 수 있어서 짝이 맞을 때만 끝을 뗀다.
    inner = inner.length >= 2 && inner.endsWith(q) ? inner.slice(1, -1) : inner.slice(1);
  }
  return inner.trim();
}

const CLAUDE_TOOLS: Record<string, AgentActivity> = {
  Read: 'reading',
  Grep: 'reading',
  Glob: 'reading',
  LS: 'reading',
  NotebookRead: 'reading',
  Edit: 'editing',
  MultiEdit: 'editing',
  Write: 'editing',
  NotebookEdit: 'editing',
  WebFetch: 'browsing',
  WebSearch: 'browsing',
  StructuredOutput: 'reporting',
  TodoWrite: 'thinking',
  Task: 'thinking',
  Agent: 'thinking',
};

export function claudeToolActivity(name: string, input: unknown): AgentActivity {
  if (name === 'Bash' || name === 'PowerShell') return commandActivity(stringField(input, 'command') ?? '');
  return CLAUDE_TOOLS[name] ?? 'running';
}

export function claudeToolDetail(name: string, input: unknown): string | undefined {
  switch (name) {
    case 'Read':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
      return stringField(input, 'file_path');
    case 'Grep':
    case 'Glob':
      return stringField(input, 'pattern');
    case 'Bash':
    case 'PowerShell':
      return stringField(input, 'command');
    case 'WebFetch':
      return stringField(input, 'url');
    case 'WebSearch':
      return stringField(input, 'query');
    default:
      return undefined;
  }
}

const AGY_TOOLS: Record<string, AgentActivity> = {
  read_file: 'reading',
  view_file: 'reading',
  list_dir: 'reading',
  grep_search: 'reading',
  find_by_name: 'reading',
  codebase_search: 'reading',
  write_file: 'editing',
  write_to_file: 'editing',
  edit_file: 'editing',
  sed_file: 'editing',
  replace_file_content: 'editing',
  multi_replace_file_content: 'editing',
  read_url_content: 'browsing',
  search_web: 'browsing',
};

export function agyToolActivity(name: string, params: unknown): AgentActivity {
  if (name === 'run_command') return commandActivity(stringField(params, 'CommandLine') ?? '');
  if (name.startsWith('browser_')) return 'browsing';
  return AGY_TOOLS[name] ?? 'running';
}

export function agyToolDetail(params: unknown): string | undefined {
  return (
    stringField(params, 'Path') ??
    stringField(params, 'AbsolutePath') ??
    stringField(params, 'CommandLine') ??
    stringField(params, 'Url') ??
    stringField(params, 'Query')
  );
}

export function stringField(obj: unknown, key: string): string | undefined {
  if (typeof obj !== 'object' || obj === null) return undefined;
  const v = (obj as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : undefined;
}
