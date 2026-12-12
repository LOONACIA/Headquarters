// 에이전트의 구독 사용량 읽기. 셋 다 모델을 부르지 않는 조회가 있다 (2026-12-06 확인).
// - Claude: `claude -p /usage --output-format json` → 사람이 읽는 글 (세션·주간 비율과 리셋 시각)
// - Codex: `codex app-server`의 `account/rateLimits/read` → 5시간·주간 비율과 리셋 시각
// - agy: `agy usage --json` → 모델 묶음별 남은 비율과 리셋 시각
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import { cleanEnv, killChildTree, type SubscriptionUsage, type Launch, type UsageWindow } from '@hq/core';
import { runCommand } from './ready.js';

const PROBE_TIMEOUT_MS = 30_000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function short(s: string): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function usageFailure(agent: string, error: string, now = Date.now()): SubscriptionUsage {
  return { agent, ok: false, windows: [], checkedAt: now, error: short(error) || '알 수 없는 오류' };
}

/** 5시간이 먼저, 그다음 주간, 나머지는 받은 순서 */
function ordered(windows: UsageWindow[]): UsageWindow[] {
  const rank = (w: UsageWindow) => (w.label === '5시간' ? 0 : w.label === '주간' ? 1 : 2);
  return windows.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map(({ w }) => w);
}

function clampPercent(n: number): number {
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

/** 창 길이(분)를 화면 이름으로 */
export function windowLabel(minutes: number): string {
  if (minutes === 300) return '5시간';
  if (minutes === 10_080) return '주간';
  if (minutes % 1440 === 0) return `${minutes / 1440}일`;
  if (minutes % 60 === 0) return `${minutes / 60}시간`;
  return `${minutes}분`;
}

// ---------------------------------------------------------------- Claude

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * `/usage`의 리셋 시각 ("Dec 6, 6:20pm (Asia/Seoul)", "10am")을 이 컴퓨터의 시간대로 읽는다.
 * Claude Code는 이 컴퓨터의 시간대로 적는다. 연도가 없어 지난 시각이면 다음 해로 본다.
 */
export function parseClaudeReset(text: string, now: Date): number | null {
  const m = /^(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(text.replace(/\s*\([^)]*\)\s*$/, '').trim());
  if (!m) return null;
  const [, mon, day, hh, mm, ampm] = m;
  const hour = (Number(hh) % 12) + ((ampm as string).toLowerCase() === 'pm' ? 12 : 0);
  if (mon) {
    const month = MONTHS.indexOf(mon.toLowerCase());
    if (month < 0) return null;
    let at = new Date(now.getFullYear(), month, Number(day), hour, Number(mm ?? 0));
    if (at.getTime() < now.getTime() - 2 * 86_400_000) at = new Date(now.getFullYear() + 1, month, Number(day), hour, Number(mm ?? 0));
    return at.getTime();
  }
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, Number(mm ?? 0));
  return at.getTime() < now.getTime() - 60_000 ? at.getTime() + 86_400_000 : at.getTime();
}

/**
 * `/usage` 글에서 "Current session: 18% used · resets …" 줄들을 읽는다.
 * 비율과 리셋 사이에 다른 토막이 끼기도 한다 ("9% used · 17m of 5h · resets …", "45% used · day 7 of 7 · resets …", 2026-12-12 확인)
 */
export function parseClaudeUsageText(text: string, now: Date): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*Current (session|week(?:\s*\(([^)]+)\))?)\s*:\s*(\d+(?:\.\d+)?)%\s*used\b(.*)$/i.exec(line);
    if (!m) continue;
    const [, kind, model, pct, rest] = m;
    const reset = /(?:^|[·•|]|\s-\s)\s*resets\s+([^·•|]+?)\s*(?=[·•|]|$)/i.exec(rest as string)?.[1];
    const label = (kind as string).toLowerCase() === 'session' ? '5시간' : !model || /^all models$/i.test(model) ? '주간' : `주간 (${model})`;
    windows.push({ label, usedPercent: clampPercent(Number(pct)), resetsAt: reset ? parseClaudeReset(reset, now) : null });
  }
  return ordered(windows);
}

/** `claude -p /usage --output-format json`의 결과. 모델을 불렀으면(비용이 났으면) 실패로 본다 */
export function claudeUsageFromResult(raw: string, now: Date): SubscriptionUsage {
  let obj: unknown;
  try {
    obj = JSON.parse(raw.trim().split(/\r?\n/).pop() ?? '');
  } catch {
    return usageFailure('claude-code', `출력을 읽을 수 없음: ${raw}`, now.getTime());
  }
  if (!isRecord(obj)) return usageFailure('claude-code', '출력 형식이 다름', now.getTime());
  const cost = typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : 0;
  if (cost > 0 || (typeof obj.num_turns === 'number' && obj.num_turns > 0)) {
    return usageFailure('claude-code', `/usage가 모델 호출로 처리됐습니다 (비용 $${cost.toFixed(2)}). 이번 실행에서는 다시 읽지 않습니다`, now.getTime());
  }
  const text = typeof obj.result === 'string' ? obj.result : '';
  if (obj.is_error === true) return usageFailure('claude-code', text || '오류', now.getTime());
  const windows = parseClaudeUsageText(text, now);
  if (!windows.length) return usageFailure('claude-code', `사용량 줄을 찾지 못함: ${text}`, now.getTime());
  return { agent: 'claude-code', ok: true, windows, checkedAt: now.getTime() };
}

/** 모델 호출로 넘어간 적이 있으면 이 프로세스에서는 다시 묻지 않는다 (/usage가 바뀌어 비용이 나는 것을 막음) */
let claudeProbeBlocked: string | null = null;

export async function readClaudeUsage(launch: Launch, o: { now?: () => Date } = {}): Promise<SubscriptionUsage> {
  const now = o.now ?? (() => new Date());
  if (claudeProbeBlocked) return usageFailure('claude-code', claudeProbeBlocked, now().getTime());
  // 사용자 설정(hook 등)과 MCP는 불러오지 않는다. 작업 폴더도 저장소가 아닌 임시 폴더.
  // 세션 기록을 남기지 않는다 (남기면 몇 분마다 사용자의 Claude 세션 목록에 하나씩 쌓임)
  const r = await runCommand(launch.command, [...launch.args, '-p', '/usage', '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--no-session-persistence'], {
    cwd: os.tmpdir(),
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  if (r.error) return usageFailure('claude-code', r.error, now().getTime());
  const u = claudeUsageFromResult(r.stdout, now());
  if (!u.ok && u.error?.startsWith('/usage가 모델 호출로')) claudeProbeBlocked = u.error;
  return u;
}

// ---------------------------------------------------------------- Codex

/** `account/rateLimits/read` 결과의 rateLimits (primary·secondary) */
export function codexUsageFromRateLimits(result: unknown, now: number): SubscriptionUsage {
  const rl = isRecord(result) && isRecord(result.rateLimits) ? result.rateLimits : null;
  if (!rl) return usageFailure('codex', '사용 한도 정보가 없음', now);
  const windows: UsageWindow[] = [];
  for (const key of ['primary', 'secondary']) {
    const w = rl[key];
    if (!isRecord(w) || typeof w.usedPercent !== 'number') continue;
    const minutes = typeof w.windowDurationMins === 'number' ? w.windowDurationMins : null;
    windows.push({
      label: minutes ? windowLabel(minutes) : key === 'primary' ? '5시간' : '주간',
      usedPercent: clampPercent(w.usedPercent),
      resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null,
    });
  }
  if (!windows.length) return usageFailure('codex', '사용 한도 창이 없음', now);
  return { agent: 'codex', ok: true, windows: ordered(windows), checkedAt: now };
}

/** `codex app-server`에 요청 하나를 보내고 결과를 받는다 (JSON-RPC 줄). 모델은 부르지 않는다 */
export function codexAppServerRequest(launch: Launch, method: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<{ result?: unknown; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(launch.command, [...launch.args, 'app-server'], { cwd: os.tmpdir(), env: cleanEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    let stderr = '';
    let settled = false;
    const finish = (r: { result?: unknown; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      void killChildTree(child);
      resolve(r);
    };
    const send = (o: unknown) => child.stdin.write(`${JSON.stringify(o)}\n`);
    const timer = setTimeout(() => finish({ error: `시간 초과 (${Math.round(timeoutMs / 1000)}초)` }), timeoutMs);
    child.on('error', (e) => finish({ error: e.message }));
    child.on('close', (code) => finish({ error: `app-server가 끝남 (${code}) ${short(stderr)}` }));
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr = (stderr + d).slice(-2000)));
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      buf += d;
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m: unknown;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isRecord(m)) continue;
        const err = isRecord(m.error) ? String(m.error.message ?? '오류') : undefined;
        if (m.id === 1) {
          if (err) return finish({ error: err });
          send({ method: 'initialized' });
          send({ id: 2, method });
        } else if (m.id === 2) {
          finish(err ? { error: err } : { result: m.result });
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'headquarters', version: '0' } } });
  });
}

export async function readCodexUsage(launch: Launch, o: { now?: () => number } = {}): Promise<SubscriptionUsage> {
  const now = o.now ?? Date.now;
  const r = await codexAppServerRequest(launch, 'account/rateLimits/read');
  return r.error !== undefined ? usageFailure('codex', r.error, now()) : codexUsageFromRateLimits(r.result, now());
}

// ---------------------------------------------------------------- agy

/** `agy usage --json`: 앱이 쓰는 모델 묶음(Gemini)의 5시간·주간 남은 비율 */
export function agyUsageFromJson(raw: string, now: number, group = /gemini/i): SubscriptionUsage {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return usageFailure('antigravity', `출력을 읽을 수 없음: ${raw}`, now);
  }
  if (!isRecord(obj)) return usageFailure('antigravity', '출력 형식이 다름', now);
  if (typeof obj.status === 'string' && obj.status !== 'SUCCESS') return usageFailure('antigravity', `${obj.status} ${typeof obj.response === 'string' ? obj.response : ''}`, now);
  const data = isRecord(obj.command) && isRecord(obj.command.data) ? obj.command.data : null;
  const groups = data && Array.isArray(data.groups) ? data.groups.filter(isRecord) : [];
  const g = groups.find((x) => typeof x.name === 'string' && group.test(x.name)) ?? groups[0];
  const buckets = g && Array.isArray(g.buckets) ? g.buckets.filter(isRecord) : [];
  const windows: UsageWindow[] = [];
  for (const b of buckets) {
    if (typeof b.remaining_fraction !== 'number') continue;
    const label = b.window === '5h' ? '5시간' : b.window === 'weekly' ? '주간' : typeof b.name === 'string' ? b.name : String(b.window ?? '?');
    const reset = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : NaN;
    windows.push({ label, usedPercent: clampPercent((1 - b.remaining_fraction) * 100), resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null });
  }
  if (!windows.length) return usageFailure('antigravity', '사용량 묶음을 찾지 못함', now);
  return { agent: 'antigravity', ok: true, windows: ordered(windows), checkedAt: now };
}

/** agy는 앱 전용 홈(USERPROFILE)에서 로그인하므로 실행할 때와 같은 홈으로 묻는다 */
export async function readAgyUsage(launch: Launch, appHome: string, o: { now?: () => number } = {}): Promise<SubscriptionUsage> {
  const now = o.now ?? Date.now;
  mkdirSync(appHome, { recursive: true });
  const r = await runCommand(launch.command, [...launch.args, 'usage', '--json'], {
    cwd: os.tmpdir(),
    env: cleanEnv(process.env, { USERPROFILE: appHome, HOME: appHome }),
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  if (r.error) return usageFailure('antigravity', r.error, now());
  if (r.code !== 0 && !r.stdout.trim()) return usageFailure('antigravity', r.stderr || `종료 코드 ${r.code}`, now());
  return agyUsageFromJson(r.stdout, now());
}
