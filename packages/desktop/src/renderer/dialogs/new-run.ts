// 새 의뢰 창: 거래처 고르기, 여러 건 나눠 붙이기, 쓰다가 닫은 초안 되살리기.
import type { Project, Run } from '@hq/core';
import { api } from '../api.js';
import { errorText, h, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import { agentText } from '../../shared/labels.js';
import { goalHeadline, MAX_GOALS, splitGoals } from '@hq/service/protocol';
import { type Toast, modal } from './modal.js';

const DRAFT_KEY = 'hq.newRunDraft';

function readDraft(): { projectId: string; goal: string } | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as { projectId?: unknown; goal?: unknown } | null;
    return d && typeof d.goal === 'string' && d.goal.trim() && typeof d.projectId === 'string' ? { projectId: d.projectId, goal: d.goal } : null;
  } catch {
    return null;
  }
}

/** 새 의뢰. "---" 줄로 나누면 여러 건을 한 번에 붙인다 (onCreated는 첫 의뢰로). o.goal: 처음 채울 내용 (다시 붙이기) */
export function openNewRun(projects: Project[], current: string | null, onCreated: (run: Run) => void, toast: Toast, o: { goal?: string } = {}): void {
  if (!projects.length) {
    toast('warn', '먼저 거래처(대상 저장소)를 등록하세요');
    return;
  }
  const select = h('select', { class: 'input' }, projects.map((p) => h('option', { value: p.id, selected: p.id === current }, `${p.name} (${p.id})`))) as HTMLSelectElement;
  const goal = h('textarea', { class: 'input', rows: 6, placeholder: '예: 장바구니 화면에 쿠폰 제거 버튼을 추가해 줘. 누르면 할인이 0원이 되고 총액이 바로 바뀌어야 한다.' }) as HTMLTextAreaElement;
  // 쓰다가 Esc나 닫기로 닫아도 다음에 열면 되살린다 (붙이면 지움)
  const draft = o.goal ? null : readDraft();
  if (o.goal) goal.value = o.goal;
  else if (draft) {
    goal.value = draft.goal;
    if (projects.some((p) => p.id === draft.projectId)) select.value = draft.projectId;
  }
  // "다시 붙이기" 창은 철회한 의뢰의 내용으로 열리므로 써 두던 초안을 건드리지 않는다
  const ownsDraft = !o.goal;
  const saveDraft = () => {
    if (!ownsDraft) return;
    if (goal.value.trim()) localStorage.setItem(DRAFT_KEY, JSON.stringify({ projectId: select.value, goal: goal.value }));
    else localStorage.removeItem(DRAFT_KEY);
  };
  const restored = draft
    ? h(
        'p',
        { class: 'hint draft-note' },
        '쓰다가 닫은 내용을 되살렸습니다. ',
        h('button', { class: 'linkish', type: 'button', onclick: () => ((goal.value = ''), saveDraft(), showMany(), restored?.remove(), goal.focus()) }, '비우기'),
      )
    : null;
  const many = h('div', { class: 'many-goals' });
  const info = h('p', { class: 'hint' });
  const showRoles = () => {
    const p = projects.find((x) => x.id === select.value);
    if (!p) return;
    const r = p.config.roles;
    replace(info, `전략가 ${agentText(r.design)} → 대장장이 ${agentText(r.implement)} → 감정사 ${agentText(r.verify)} · 검사 ${p.config.checks.map((c) => c.name).join(', ') || '없음'}${p.config.devServer ? ' · 개발 서버 있음 (E2E)' : ''}`);
  };
  select.onchange = () => (showRoles(), saveDraft());
  showRoles();
  const submit = h('button', { class: 'btn primary', type: 'button', title: 'Ctrl+Enter' }, icon('pin'), '게시판에 붙이기') as HTMLButtonElement;
  const label = submit.lastChild as Text;
  const goals = () => splitGoals(goal.value);
  const showMany = () => {
    const list = goals();
    label.textContent = list.length > 1 ? `게시판에 ${list.length}건 붙이기` : '게시판에 붙이기';
    replace(
      many,
      list.length > 1
        ? [
            h('p', { class: list.length > MAX_GOALS ? 'hint bad' : 'hint' }, `의뢰 ${list.length}건${list.length > MAX_GOALS ? ` (한 번에 ${MAX_GOALS}건까지)` : ''}: 위에서부터 차례로 접수해 함께 진행합니다. 앞 의뢰의 결과가 필요한 의뢰는 앞 의뢰가 머지된 뒤에 붙이세요.`),
            h('ol', { class: 'goal-list' }, list.map((g) => h('li', null, goalHeadline(g)))),
          ]
        : h('p', { class: 'hint' }, '여러 의뢰를 한 번에 붙이려면 의뢰 사이에 --- 만 있는 줄을 넣으세요. Ctrl+Enter로 바로 붙입니다.'),
    );
  };
  goal.oninput = () => (showMany(), saveDraft());
  // 글을 다 쓰고 손을 떼지 않고 붙이기 (Enter만으로는 줄바꿈)
  goal.onkeydown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !submit.disabled) {
      e.preventDefault();
      submit.click();
    }
  };
  showMany();
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const dlg = modal('새 의뢰', h('div', { class: 'dialog-body' }, h('label', { class: 'field' }, h('span', null, '거래처'), select), info, h('label', { class: 'field' }, h('span', null, '의뢰 내용 (목표)'), goal), restored, many), h('div', { class: 'buttons' }, submit, close));
  close.onclick = () => dlg.close();
  submit.onclick = async () => {
    const list = goals();
    if (list.length === 0 || list.length > MAX_GOALS) {
      goal.focus();
      return;
    }
    submit.disabled = true;
    try {
      const runs = list.length === 1 ? [await api.call('runs.create', { projectId: select.value, goal: list[0] as string })] : await api.call('runs.createMany', { projectId: select.value, goals: list });
      const first = runs[0] as Run;
      if (ownsDraft) localStorage.removeItem(DRAFT_KEY);
      dlg.close();
      toast('info', runs.length > 1 ? `의뢰 ${runs.length}건을 접수했습니다: ${first.id}부터` : `의뢰를 접수했습니다: ${first.id}`);
      onCreated(first);
    } catch (e) {
      toast('error', errorText(e));
      submit.disabled = false;
    }
  };
  goal.focus();
}
