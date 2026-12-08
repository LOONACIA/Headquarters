// 사용 한도 신호 (설계 11절, 기술 검증 S7).
// Claude는 rate_limit_event로 알려 주지만, Codex와 agy는 오류 메시지 텍스트로만 알 수 있다.
// Codex는 2026-12-09 codex-cli 0.174.0의 실제 5시간 한도에서 확인했다 (fixtures/codex/s7-codex-limit.jsonl):
// "You’ve hit your usage limit. … or try again at 1:31 AM." 시각은 같은 날이면 "%-I:%M %p",
// 다른 날이면 "%b %-d<접미사>, %Y %-I:%M %p"다 (바이너리의 형식 문자열). agy는 아직 보지 못해 텍스트 규칙을 넓게 잡는다.
import type { LimitInfo } from '@hq/core';

const LIMIT_TEXT_RE =
  /usage limit|rate[ _-]?limit(?:ed)?|hit your (?:usage )?limit|limit (?:reached|exceeded)|quota (?:exceeded|exhausted)|RESOURCE_EXHAUSTED|too many requests|\b429\b/i;

export function isLimitText(text: string): boolean {
  return LIMIT_TEXT_RE.test(text);
}

/** 한도 메시지면 LimitInfo, 아니면 null. 재개 시각은 읽을 수 있을 때만 채운다. */
export function detectLimitText(text: string, now: Date = new Date()): LimitInfo | null {
  if (!isLimitText(text)) return null;
  const resetAt = parseResetTime(text, now);
  return resetAt === undefined ? { detail: text.slice(0, 500) } : { resetAt, detail: text.slice(0, 500) };
}

const UNIT_MS: Record<string, number> = {
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  s: 1_000,
  sec: 1_000,
  secs: 1_000,
  second: 1_000,
  seconds: 1_000,
};

const MINUTE_MS = 60_000;

/**
 * 메시지에서 재개 시각(epoch ms)을 읽는다.
 * - "try again in 2 hours 5 minutes", "retry in 30s"
 * - "try again at 3:05 PM", "resets at Dec 6th, 2026 3:05 PM", "resets 3pm"
 *
 * 초가 없는 시각은 초를 버린 것이라(Codex: 실제 리셋 01:31:40 → "1:31 AM") 그 분이 끝날 때로 잡는다.
 * 분의 시작으로 잡으면 리셋 전에 재개해 다시 막히고, 그때 받은 같은 문구의 시각은 이미 지나 내일로 읽힌다.
 */
export function parseResetTime(text: string, now: Date = new Date()): number | undefined {
  const rel = /(?:try again|retry|resets?)\s+in\s+((?:\d+\s*[a-z]+[\s,]*(?:and\s+)?)+)/i.exec(text);
  if (rel?.[1]) {
    let ms = 0;
    for (const m of rel[1].matchAll(/(\d+)\s*([a-z]+)/gi)) {
      const unit = UNIT_MS[(m[2] ?? '').toLowerCase()];
      if (unit) ms += Number(m[1]) * unit;
    }
    if (ms > 0) return now.getTime() + ms;
  }

  const abs = /(?:try again|retry|resets?)\s+(?:at\s+|after\s+)?([^.\n·()]+)/i.exec(text);
  const when = abs?.[1]?.replace(/(\d)(st|nd|rd|th)\b/g, '$1').trim();
  if (!when) return undefined;
  // 날짜가 들어 있는 형식 (예: "Dec 6, 2026 3:05 PM", ISO 문자열)
  if (/\d{4}|[a-z]{3,}\s+\d{1,2}/i.test(when)) {
    const t = Date.parse(when.replace(/\s+at\s+/i, ' '));
    if (!Number.isNaN(t)) return /:\d{2}:\d{2}/.test(when) ? t : t + MINUTE_MS;
  }
  // 시각만 있는 형식 (예: "3:05 PM", "3pm", "15:05") → 오늘, 이미 지났으면 내일
  const tm = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(when);
  if (!tm) return undefined;
  let hour = Number(tm[1]);
  const minute = Number(tm[2] ?? 0);
  const ampm = tm[3]?.toLowerCase();
  if (!tm[2] && !ampm) return undefined; // 숫자 하나만으로는 시각이라고 보기 어렵다
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return undefined;
  const d = new Date(now);
  d.setHours(hour, minute + 1, 0, 0);
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
