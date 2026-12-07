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
    dlg.addEventListener('close', () => resolve(answer));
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
