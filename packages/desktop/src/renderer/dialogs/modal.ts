// 대화 상자의 틀과 확인 상자 (window.confirm 대신).
import { h } from '../dom.js';

export type Toast = (level: 'info' | 'warn' | 'error', message: string) => void;

/** 확인 상자 (window.confirm 대신). 확인하면 true */
export function ask(message: string, o: { ok?: string; danger?: boolean; title?: string } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const ok = h('button', { class: `btn ${o.danger ? 'danger' : 'primary'}`, type: 'button', dataset: { role: 'ok' } }, o.ok ?? '확인') as HTMLButtonElement;
    const no = h('button', { class: 'btn', type: 'button', dataset: { role: 'cancel' } }, '취소') as HTMLButtonElement;
    const dlg = modal(o.title ?? '확인', h('div', { class: 'dialog-body' }, h('p', null, message)), h('div', { class: 'buttons' }, ok, no));
    dlg.classList.add('ask');
    let answer = false;
    ok.onclick = () => ((answer = true), dlg.close());
    no.onclick = () => dlg.close();
    // 상자가 열린 동안 화면이 다시 그려져 누른 단추가 떨어져 나갔으면, 닫을 때 다시 그린 같은 단추로 포커스를 돌린다 (아니면 body로 빠짐)
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dlg.addEventListener('close', () => {
      if (back && !back.isConnected) {
        const same = [...document.querySelectorAll<HTMLElement>(back.tagName)].find((x) => x.id === back.id && x.textContent === back.textContent);
        same?.focus();
      }
      resolve(answer);
    });
    ok.focus();
  });
}

export function modal(title: string, body: HTMLElement, foot: HTMLElement): HTMLDialogElement {
  const dlg = h('dialog', { class: 'dialog' }, h('form', { method: 'dialog', class: 'dialog-inner', onsubmit: (e: Event) => e.preventDefault() }, h('h3', null, title), body, foot)) as HTMLDialogElement;
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
