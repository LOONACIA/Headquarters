// 화면 오른쪽 아래 알림 (토스트)
import { h } from '../dom.js';
import { els } from './state.js';

/** action: 알림 안의 버튼 (누르면 알림을 닫고 실행). 버튼이 있으면 오래 둔다 */
export function toast(level: 'info' | 'warn' | 'error', message: string, action?: { label: string; id?: string; run: () => void }): void {
  const button = action
    ? h(
        'button',
        {
          class: 'btn small toast-action',
          type: 'button',
          ...(action.id ? { id: action.id } : {}),
          onclick: (e: Event) => {
            e.stopPropagation();
            t.remove();
            action.run();
          },
        },
        action.label,
      )
    : null;
  const t = h('div', { class: `toast ${level}`, onclick: () => t.remove() }, message, button);
  els.toasts.append(t);
  while (els.toasts.childElementCount > 3) els.toasts.firstElementChild?.remove();
  window.setTimeout(() => t.remove(), action ? 30_000 : level === 'error' ? 12_000 : level === 'warn' ? 8_000 : 4_000);
}
