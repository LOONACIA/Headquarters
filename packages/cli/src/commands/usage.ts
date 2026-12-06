// hq usage: 길드원(에이전트 CLI)의 구독 사용량. 모델을 부르지 않는 조회만 쓴다.
import { parseArgs } from 'node:util';
import type { SubscriptionUsage } from '@hq/core';
import { cliAdapters } from '../context.js';
import { padDisplay } from './doctor.js';

export const USAGE_HELP = `사용법: hq usage [--json]

세 길드원의 구독 사용량(5시간·주간 등 쓴 비율과 다시 채워지는 시각)을 보여 줍니다.
모델을 부르지 않는 조회만 쓰므로 토큰을 쓰지 않습니다.
  Claude: claude -p /usage   Codex: codex app-server   Antigravity: agy usage

옵션:
  --json   JSON으로 출력`;

function when(at: number | null): string {
  return at === null ? '리셋 시각 모름' : `${new Date(at).toLocaleString()}에 다시 채워짐`;
}

export function formatUsage(list: readonly SubscriptionUsage[], names: Readonly<Record<string, string>>): string {
  const width = Math.max(0, ...list.map((u) => (names[u.agent] ?? u.agent).length));
  const lines: string[] = [];
  for (const u of list) {
    const name = padDisplay(names[u.agent] ?? u.agent, width);
    if (!u.windows.length) {
      lines.push(`  ✗ ${name}  읽지 못함: ${u.error ?? '?'}`);
      continue;
    }
    // 화면과 같이 80% 이상이면 주의 표시 (보여 주기만 함)
    const head = u.windows.some((x) => x.usedPercent >= 80) ? '!' : '✓';
    u.windows.forEach((w, i) => {
      const mark = i ? ' ' : head;
      lines.push(`  ${mark} ${i ? ' '.repeat(width) : name}  ${padDisplay(w.label, 12)} ${String(Math.round(w.usedPercent)).padStart(3)}%  ${when(w.resetsAt)}`);
    });
    if (!u.ok && u.error) lines.push(`    ${' '.repeat(width)}  (다시 읽지 못함: ${u.error})`);
  }
  return lines.join('\n');
}

export async function usageCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(USAGE_HELP);
    return 0;
  }
  const adapters = Object.values(cliAdapters());
  const list = await Promise.all(
    adapters.flatMap((a) =>
      a.readUsage
        ? [a.readUsage().catch((e: unknown): SubscriptionUsage => ({ agent: a.id, ok: false, windows: [], checkedAt: Date.now(), error: e instanceof Error ? e.message : String(e) }))]
        : [],
    ),
  );
  if (values.json) {
    console.log(JSON.stringify(list, null, 2));
  } else {
    console.log('구독 사용량 (직접 쓰는 CLI와 함께 쓰는 구독)\n');
    console.log(formatUsage(list, Object.fromEntries(adapters.map((a) => [a.id, a.displayName]))));
  }
  return list.some((u) => !u.windows.length) ? 1 : 0;
}
