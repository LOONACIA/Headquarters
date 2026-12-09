// hq agent-run: 어댑터 하나를 단독으로 실행한다 (디버그용, 설계 10절, docs/open.md 3절 리스크).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_AGY_MODEL, resolveAgentId } from '@hq/adapters';
import { cliAdapters, readTextFile } from '../context.js';
import { appDataRoot, type AgentAccess, type AgentEvent, type AgentRole, type AgentRunResult, type AgentId } from '@hq/core';

export const AGENT_RUN_HELP = `사용법: hq agent-run <claude|codex|agy> [옵션] [프롬프트]

프롬프트는 위치 인자, --prompt-file, stdin 순서로 찾습니다.

옵션:
  --cwd <폴더>          작업 폴더 (기본: 현재 폴더)
  --prompt-file <파일>  프롬프트 파일
  --schema <파일>       구조화 출력 JSON Schema
  --access <값>         read-only | workspace-write (기본: codex는 workspace-write, 나머지는 read-only)
  --role <값>           design | implement | verify | suggest (기본: claude=design, codex=implement, agy=verify)
  --resume <ID>         세션 이어 가기 (Codex 스레드, agy 대화, Claude 세션)
  --model <이름>        모델 (agy 기본: ${DEFAULT_AGY_MODEL})
  --timeout <초>        시간 제한 (기본: 900)
  --log-dir <폴더>      원본 로그 폴더 (기본: <앱 데이터>\\debug\\agent-run\\<시각>-<에이전트>)
  --user-skills         사용자 전역 스킬 사용 (기본: 격리)
  --user-config         사용자 설정·플러그인·MCP 사용 (기본: 격리)
  --json                이벤트를 JSON 줄로 출력

Ctrl+C를 누르면 프로세스 트리 전체를 종료합니다.`;

const DEFAULT_ROLE: Record<AgentId, AgentRole> = { 'claude-code': 'design', codex: 'implement', antigravity: 'verify' };

export async function agentRun(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      cwd: { type: 'string' },
      'prompt-file': { type: 'string' },
      schema: { type: 'string' },
      access: { type: 'string' },
      role: { type: 'string' },
      resume: { type: 'string' },
      model: { type: 'string' },
      timeout: { type: 'string' },
      'log-dir': { type: 'string' },
      'user-skills': { type: 'boolean' },
      'user-config': { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals.length === 0) {
    console.log(AGENT_RUN_HELP);
    return values.help ? 0 : 2;
  }
  const [agentName = '', ...promptWords] = positionals;
  const agent = resolveAgentId(agentName);
  if (!agent) {
    console.error(`알 수 없는 에이전트: ${agentName} (claude, codex, agy 중 하나)`);
    return 2;
  }

  let prompt = promptWords.join(' ');
  if (!prompt && values['prompt-file']) prompt = readTextFile(values['prompt-file'], '프롬프트 파일');
  if (!prompt && !process.stdin.isTTY) prompt = readFileSync(0, 'utf8');
  if (!prompt.trim()) {
    console.error('프롬프트가 없습니다 (위치 인자, --prompt-file, stdin)');
    return 2;
  }

  const access = (values.access ?? (agent === 'codex' ? 'workspace-write' : 'read-only')) as AgentAccess;
  if (access !== 'read-only' && access !== 'workspace-write') {
    console.error(`--access는 read-only 또는 workspace-write: ${String(access)}`);
    return 2;
  }
  const role = (values.role ?? DEFAULT_ROLE[agent]) as AgentRole;
  const model = values.model ?? (agent === 'antigravity' ? DEFAULT_AGY_MODEL : undefined);
  const timeoutSec = Number(values.timeout ?? 900);
  const stamp = localStamp(new Date());
  const logDir = path.resolve(values['log-dir'] ?? path.join(appDataRoot(), 'debug', 'agent-run', `${stamp}-${agent}`));
  const cwd = path.resolve(values.cwd ?? process.cwd());
  const outputSchema = values.schema ? (JSON.parse(readFileSync(values.schema, 'utf8')) as object) : undefined;

  const adapter = cliAdapters()[agent];
  const controller = new AbortController();
  let handle;
  try {
    handle = adapter.run({
      role,
      cwd,
      prompt,
      access,
      isolation: { userSkills: values['user-skills'] ?? false, userConfig: values['user-config'] ?? false },
      logDir,
      timeoutMs: timeoutSec * 1000,
      signal: controller.signal,
      ...(outputSchema ? { outputSchema } : {}),
      ...(values.resume ? { resumeSessionId: values.resume } : {}),
      ...(model ? { model } : {}),
    });
  } catch (e) {
    console.error(`실행할 수 없습니다: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }

  const onSigint = () => {
    console.error('\n취소하는 중… (프로세스 트리 종료)');
    controller.abort();
  };
  process.once('SIGINT', onSigint);

  if (!values.json) console.error(`${adapter.displayName} 실행 (pid ${handle.pid ?? '?'}, ${role}, ${access})\n  작업 폴더: ${cwd}\n  로그: ${logDir}\n`);
  const t0 = Date.now();
  for await (const e of handle.events) {
    if (values.json) console.log(JSON.stringify({ t: Date.now() - t0, ...e }));
    else {
      const line = formatEvent(e);
      if (line) console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${line}`);
    }
  }
  const result = await handle.result;
  process.off('SIGINT', onSigint);
  writeFileSync(path.join(logDir, `${agent}.result.json`), JSON.stringify(result, null, 2));
  if (values.json) console.log(JSON.stringify({ result }));
  else printResult(result, logDir);
  return result.outcome === 'cancelled' ? 130 : result.ok ? 0 : 1;
}

/** 로컬 시각 `YYYYMMDD-HHmmss` (폴더 이름용) */
export function localStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function oneLine(s: string, max = 200): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function formatEvent(e: AgentEvent): string | undefined {
  switch (e.type) {
    case 'started':
      return `▶ 세션 ${e.sessionId}${e.model ? ` (모델 ${e.model})` : ''}`;
    case 'activity':
      return `· ${e.activity}${e.detail ? ` ${oneLine(e.detail, 120)}` : ''}`;
    case 'message':
      return `💬 ${oneLine(e.text)}`;
    case 'tool':
      if (e.status === 'completed') return undefined;
      return `${e.status === 'failed' ? '✗' : ' '} [${e.activity}] ${e.name}${e.detail ? ` ${oneLine(e.detail, 120)}` : ''}`;
    case 'file_change':
      return `✎ ${e.paths.join(', ')}`;
    case 'permission_denied':
      return `⛔ 권한 거부: ${e.tool} — ${oneLine(e.detail, 160)}`;
    case 'limit_reached':
      return `⏸ 사용 한도: ${oneLine(e.detail, 160)}${e.resetAt ? ` (재개 ${new Date(e.resetAt).toLocaleString()})` : ''}`;
    case 'warning':
      return `! ${oneLine(e.message, 200)}`;
    case 'error':
      return `✗ ${oneLine(e.message, 200)}`;
    case 'usage':
      return undefined;
  }
}

function printResult(r: AgentRunResult, logDir: string): void {
  const lines = [
    '',
    `결과: ${r.ok ? '✓' : '✗'} ${r.outcome} (${(r.meta.durationMs / 1000).toFixed(1)}초, 종료 코드 ${r.meta.exitCode})`,
    r.sessionId && `  세션: ${r.sessionId}`,
    `  모델: ${r.meta.model ?? '?'}${r.meta.sandbox ? `, 샌드박스: ${r.meta.sandbox}` : ''}${r.meta.cliVersion ? `, CLI ${r.meta.cliVersion}` : ''}`,
    r.usage &&
      `  토큰: 입력 ${r.usage.inputTokens.toLocaleString()} (캐시 ${(r.usage.cachedInputTokens ?? 0).toLocaleString()}) / 출력 ${r.usage.outputTokens.toLocaleString()}${r.usage.costUsd !== undefined ? `, 환산 $${r.usage.costUsd.toFixed(4)}` : ''}`,
    r.denials.length > 0 && `  권한 거부: ${r.denials.map((d) => d.tool).join(', ')}`,
    r.limit && `  사용 한도: ${r.limit.detail}${r.limit.resetAt ? ` (재개 ${new Date(r.limit.resetAt).toLocaleString()})` : ''}`,
    ...r.warnings.map((w) => `  ! ${w}`),
    r.error && `  오류: ${r.error}`,
    `  로그: ${logDir}`,
  ].filter((l): l is string => typeof l === 'string');
  console.log(lines.join('\n'));
  if (r.structured !== undefined) console.log(`\n구조화 출력:\n${JSON.stringify(r.structured, null, 2)}`);
  else if (r.text) console.log(`\n마지막 응답:\n${r.text}`);
}
