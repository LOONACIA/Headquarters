// 새 의뢰 창: 거래처 고르기, 여러 건 나눠 붙이기, 쓰다가 닫은 초안 되살리기.
import type { Project, Run } from '@hq/core';
import { api } from '../api.js';
import { errorText, h, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import { Portrait } from '../voxel/portrait.js';
import { characterOf, ROSTER, type CrewPick } from '../../shared/crowd.js';
import { DUTIES, type Duty } from '../../shared/scene.js';
import type { BusyMembers } from '../hall.js';
import { skinOf } from '../skin.js';
import { AGENT_DUTY_TEXT } from '../../shared/labels.js';
import { AGENTS, roleDiff, rolesProblem, RUN_ROLES, type RoleOverride, type Roles } from '../../shared/agents.js';
import { rolePicker } from './role-picker.js';
import { goalHeadline, MAX_GOALS, splitGoals } from '@hq/service/protocol';
import { type Toast, modal } from './modal.js';

const DRAFT_KEY = 'hq.newRunDraft';

function readDraft(): { projectId: string; goal: string; roles: RoleOverride } | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as { projectId?: unknown; goal?: unknown; roles?: unknown } | null;
    return d && typeof d.goal === 'string' && d.goal.trim() && typeof d.projectId === 'string' ? { projectId: d.projectId, goal: d.goal, roles: draftRoles(d.roles) } : null;
  } catch {
    return null;
  }
}

/** 초안에 남긴, 거래처 설정과 다르게 고른 역할 (역할 칸 전에 저장한 초안이면 없음, 지금은 없는 에이전트는 버림) */
function draftRoles(v: unknown): RoleOverride {
  if (!v || typeof v !== 'object') return {};
  const r = v as Record<string, unknown>;
  return Object.fromEntries(RUN_ROLES.flatMap((k) => (typeof r[k] === 'string' && AGENTS.includes(r[k] as (typeof AGENTS)[number]) ? [[k, r[k] as string]] : [])));
}

/**
 * 거래처 배정에 이 의뢰만 고른 역할을 덮는다. 고른 역할만 남기므로(초안, 접수 이벤트) 그 뒤 거래처 설정을 바꿨으면
 * 고르지 않은 역할은 새 설정을 따른다. 구현을 맡지 못하는 배정이 되면 덮지 않는다
 */
function withPicked(base: Roles, picked: RoleOverride): Roles {
  const r = { ...base, ...picked } as Roles;
  return rolesProblem(r) ? base : r;
}

/**
 * 새 의뢰 창의 파티 고르기: 직무마다 "자동" 또는 명단의 길드원 하나. 일하거나 순서를 기다리는 의뢰가 골라 둔 길드원은 고를 수 없다.
 * 고르지 않은 직무는 의뢰가 홀에 나올 때 쉬는 길드원이 명단 앞 순서대로 맡는다 (renderer/hall.ts)
 */
function crewPicker(busy: BusyMembers): { el: HTMLDetailsElement; picks: () => CrewPick } {
  const picks: CrewPick = {};
  const chosen = h('span', { class: 'hint' });
  const show = () =>
    replace(chosen, Object.keys(picks).length ? DUTIES.map((d) => (picks[d] ? skinOf(picks[d]).name : '자동')).join(' · ') : '자동: 쉬는 길드원이 명단 앞 순서대로');
  show();
  const chip = (duty: Duty, look: string | null) => {
    const b = look ? busy.get(look) : undefined;
    const skin = look ? skinOf(look) : null;
    const input = h('input', { type: 'radio', name: `crew-${duty}`, value: look ?? '', checked: !look, disabled: !!b }) as HTMLInputElement;
    input.onchange = () => {
      if (look) picks[duty] = look;
      else delete picks[duty];
      show();
    };
    const title = skin ? `${skin.name}: ${skin.bio}${b ? `\n${b.queued ? '순서를 기다리는 의뢰에 골라 둠' : '일하는 중'}: ${goalHeadline(b.goal)}` : ''}` : '쉬는 길드원 중 명단 앞 사람';
    return h(
      'label',
      { class: `pick-chip${b ? ' busy' : ''}${look ? '' : ' auto'}`, dataset: look ? { look } : {}, title, ...(skin ? { style: `--agent-color:${skin.color}` } : {}) },
      input,
      look ? h('span', { class: 'pick-avatar' }, new Portrait(look, duty, 'crew-sprite', 1).el) : null,
      h('span', null, skin ? skin.name : '자동'),
    );
  };
  const el = h(
    'details',
    { class: 'crew-pick' },
    h('summary', null, h('span', null, '파티 '), chosen),
    DUTIES.map((duty) =>
      h(
        'div',
        { class: 'pick-row', dataset: { duty } },
        h('span', { class: 'pick-duty' }, AGENT_DUTY_TEXT[duty]),
        chip(duty, null),
        Array.from({ length: ROSTER }, (_, n) => chip(duty, characterOf(duty, n))),
      ),
    ),
    h('small', { class: 'hint' }, '누가 맡든 일은 위의 역할 배정대로 에이전트가 합니다. 흐린 길드원은 다른 의뢰를 맡고 있습니다.'),
  ) as HTMLDetailsElement;
  return { el, picks: () => ({ ...picks }) };
}

/**
 * 새 의뢰. "---" 줄로 나누면 여러 건을 한 번에 붙인다 (onCreated는 첫 의뢰로). o.goal: 처음 채울 내용 (다시 붙이기).
 * o.roles: 그 의뢰가 거래처 설정과 다르게 고른 역할 (다시 붙이기, 거래처 배정 위에 덮음).
 * o.busy: 지금 고를 수 없는 길드원 (있으면 파티를 고르는 칸을 보인다)
 */
export function openNewRun(projects: Project[], current: string | null, onCreated: (run: Run) => void, toast: Toast, o: { goal?: string; roles?: RoleOverride; busy?: () => BusyMembers } = {}): void {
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
    // 역할은 거래처 설정과 다르게 고른 것만 (건드리지 않은 칸의 그때 기본값을 남기면, 그 뒤 거래처 설정을 바꿔도 옛 값이 되살아난다)
    const base = project()?.config.roles;
    if (goal.value.trim()) localStorage.setItem(DRAFT_KEY, JSON.stringify({ projectId: select.value, goal: goal.value, roles: base ? roleDiff(roles.read(), base) : {} }));
    else localStorage.removeItem(DRAFT_KEY);
  };
  const restored = draft
    ? h(
        'p',
        { class: 'hint draft-note' },
        '쓰다가 닫은 내용을 되살렸습니다. ',
        h(
          'button',
          {
            class: 'linkish',
            type: 'button',
            // 글과 함께 초안의 역할도 비우고 거래처 설정으로
            onclick: () => {
              goal.value = '';
              const p = project();
              if (p) roles.fill(p.config.roles);
              saveDraft();
              showMany();
              restored?.remove();
              goal.focus();
            },
          },
          '비우기',
        ),
      )
    : null;
  const many = h('div', { class: 'many-goals' });
  const crew = o.busy ? crewPicker(o.busy()) : null;
  const project = () => projects.find((x) => x.id === select.value) ?? null;
  // 역할 배정: 거래처 설정의 배정으로 채우고, 이 의뢰만 바꿀 수 있다 (예: 웹 화면 일이면 감정을 Antigravity에게)
  const roles = rolePicker({ base: () => project()?.config.roles ?? null, onChange: () => saveDraft() });
  const info = h('p', { class: 'hint' });
  const showProject = () => {
    const p = project();
    if (!p) return;
    roles.fill(p.config.roles);
    replace(info, `검사 ${p.config.checks.map((c) => c.name).join(', ') || '없음'}${p.config.devServer ? ' · 개발 서버 있음 (E2E)' : ''}${p.config.desktopApp ? ' · 데스크톱 앱 있음' : ''}`);
  };
  select.onchange = () => (showProject(), saveDraft());
  showProject();
  // 다시 붙이면 그 의뢰가, 초안을 되살리면 초안이 따로 고른 역할을 지금 거래처 배정 위에 (거래처를 바꾸면 그 거래처의 배정으로)
  const picked = o.roles ?? (draft && draft.projectId === select.value ? draft.roles : {});
  const p0 = project();
  if (p0 && Object.keys(picked).length) roles.fill(withPicked(p0.config.roles, picked));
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
            h('p', { class: list.length > MAX_GOALS ? 'hint bad' : 'hint' }, `의뢰 ${list.length}건${list.length > MAX_GOALS ? ` (한 번에 ${MAX_GOALS}건까지)` : ''}: 위에서부터 차례로 접수해 함께 진행합니다. 앞 의뢰의 결과가 필요한 의뢰는 앞 의뢰가 머지된 뒤에 붙이세요. 파티는 쉬는 길드원이 명단 앞 순서대로 맡습니다.`),
            h('ol', { class: 'goal-list' }, list.map((g) => h('li', null, goalHeadline(g)))),
          ]
        : h('p', { class: 'hint' }, '여러 의뢰를 한 번에 붙이려면 의뢰 사이에 --- 만 있는 줄을 넣으세요. Ctrl+Enter로 바로 붙입니다.'),
    );
    // 여러 건을 붙일 때는 파티를 고르지 않는다 (한 길드원은 한 의뢰만)
    if (crew) crew.el.hidden = list.length > 1;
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
  const dlg = modal(
    '새 의뢰',
    h(
      'div',
      { class: 'dialog-body' },
      h('label', { class: 'field' }, h('span', null, '거래처'), select),
      info,
      h('label', { class: 'field' }, h('span', null, '의뢰 내용 (목표)'), goal),
      restored,
      many,
      h('div', { class: 'run-roles', dataset: { runRoles: '' } }, h('div', { class: 'role-grid' }, roles.fields), roles.note),
      crew?.el ?? null,
    ),
    h('div', { class: 'buttons' }, submit, close),
  );
  close.onclick = () => dlg.close();
  submit.onclick = async () => {
    const list = goals();
    if (list.length === 0 || list.length > MAX_GOALS) {
      goal.focus();
      return;
    }
    const bad = rolesProblem(roles.read());
    if (bad) {
      toast('error', `역할 배정: ${bad}`);
      return;
    }
    submit.disabled = true;
    try {
      const picked = crew?.picks() ?? {};
      // 보이는 세 칸을 그대로 보낸다: 화면의 거래처 설정이 낡았어도(hq project edit 등 앱 밖에서 바꿈) 본 대로 맡긴다
      const withRoles = { roles: roles.read() };
      const runs =
        list.length === 1
          ? [await api.call('runs.create', { projectId: select.value, goal: list[0] as string, ...(Object.keys(picked).length ? { crew: picked } : {}), ...withRoles })]
          : await api.call('runs.createMany', { projectId: select.value, goals: list, ...withRoles });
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
