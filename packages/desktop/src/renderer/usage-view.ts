// 에이전트 구독 사용량 표시: 길드원 카드·첫 화면의 한 줄과 에이전트 상태 창의 표. 보여 주기만 한다 (진행을 막지 않음).
import type { SubscriptionUsage, UsageWindow } from '@hq/core';
import { h, replace } from './dom.js';
import { icon } from './pixel/view.js';
import { agentText } from '../shared/labels.js';

let latest: SubscriptionUsage[] = [];
let loaded = false;

/** 백엔드에서 받은 사용량으로 바꾸고, 화면에 나와 있는 사용량 줄을 모두 다시 그린다 */
export function setUsage(list: SubscriptionUsage[]): void {
  latest = list;
  loaded = true;
  for (const el of document.querySelectorAll<HTMLElement>('[data-usage-agent]')) replace(el, ...usageContent(el.dataset.usageAgent ?? ''));
}

export function usageOf(agent: string): SubscriptionUsage | undefined {
  return latest.find((u) => u.agent === agent);
}

/** 쓴 비율에 따른 색: 80% 이상 주의, 95% 이상 위험 */
export function usageLevel(percent: number): '' | 'warn' | 'danger' {
  return percent >= 95 ? 'danger' : percent >= 80 ? 'warn' : '';
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** "18:20에 다시 채워짐", 하루 넘게 남았으면 "12월 7일 10:00에 다시 채워짐" */
export function resetText(at: number | null, now = Date.now()): string {
  if (at === null) return '다시 채워지는 시각 모름';
  const d = new Date(at);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return at - now < 20 * 3_600_000 ? `${time}에 다시 채워짐` : `${d.getMonth() + 1}월 ${d.getDate()}일 ${time}에 다시 채워짐`;
}

export function agoText(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return '방금';
  if (min < 60) return `${min}분 전`;
  return `${Math.floor(min / 60)}시간 전`;
}

function pct(w: UsageWindow): number {
  return Math.round(w.usedPercent);
}

function meter(w: UsageWindow): HTMLElement {
  return h(
    'span',
    { class: `usage-win ${usageLevel(w.usedPercent)}`.trim(), title: `${w.label} ${pct(w)}% 사용 · ${resetText(w.resetsAt)}` },
    `${w.label} `,
    h('span', { class: 'usage-bar' }, h('i', { style: `width:${Math.min(100, pct(w))}%` })),
    ` ${pct(w)}%`,
  );
}

function usageContent(agent: string): (HTMLElement | string)[] {
  const u = usageOf(agent);
  if (!u) return loaded ? [] : [h('span', { class: 'hint' }, '구독 사용량 확인 중…')];
  if (!u.windows.length) return [h('span', { class: 'hint', title: u.error ?? '' }, icon('warn', 1), ' 구독 사용량을 읽지 못함')];
  const all = u.windows.map((w) => `${w.label} ${pct(w)}% · ${resetText(w.resetsAt)}`).join('\n');
  return [
    h('span', { class: 'usage-label', title: `구독 사용량 (${agoText(u.checkedAt)} 확인)\n${all}` }, '구독'),
    ...u.windows.slice(0, 2).map(meter),
    !u.ok ? h('span', { class: 'usage-stale', title: `다시 읽지 못해 ${agoText(u.checkedAt)} 값입니다: ${u.error ?? ''}` }, icon('warn', 1)) : '',
  ];
}

/** 카드에 넣는 사용량 줄. 사용량이 바뀌면 setUsage가 다시 그린다 */
export function usageSlot(agent: string): HTMLElement {
  return h('div', { class: 'usage', dataset: { usageAgent: agent } }, ...usageContent(agent));
}

/** 에이전트 상태 창의 표: 에이전트마다 모든 창과 리셋 시각, 언제 읽었는지 */
export function usageTable(list: SubscriptionUsage[]): HTMLElement {
  if (!list.length) return h('p', { class: 'hint' }, '구독 사용량을 읽을 수 있는 에이전트가 없습니다.');
  return h(
    'table',
    { class: 'grid usage-table' },
    h(
      'tbody',
      null,
      list.map((u) =>
        h(
          'tr',
          null,
          h('td', null, agentText(u.agent)),
          h('td', null, u.windows.length ? u.windows.map((w) => h('div', { class: `usage-win ${usageLevel(w.usedPercent)}`.trim() }, `${w.label} ${pct(w)}%`, h('span', { class: 'hint' }, ` · ${resetText(w.resetsAt)}`))) : h('span', { class: 'hint' }, '읽지 못함')),
          h('td', { class: 'hint' }, u.ok ? `${agoText(u.checkedAt)} 확인` : h('span', { title: u.error ?? '' }, icon('warn', 1), ` ${u.error ?? '읽지 못함'}`)),
        ),
      ),
    ),
  );
}
