// 새 의뢰 창: 거래처 고르기, 여러 건 나눠 붙이기, 앞 의뢰 뒤에 잇기, 쓰다가 닫은 초안 되살리기.
import type { Project, Run } from '@hq/core';
import { api } from '../api.js';
import { errorText, h, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import { Portrait } from '../voxel/portrait.js';
import { characterOf, ROSTER, type CrewPick } from '../../shared/crowd.js';
import { DUTIES, type Duty } from '../../shared/scene.js';
import type { BusyMembers } from '../hall.js';
import { skinOf } from '../skin.js';
import { AGENT_DUTY_TEXT, runLook } from '../../shared/labels.js';
import { AGENTS, roleDiff, rolesProblem, RUN_ROLES, type RoleOverride, type Roles } from '../../shared/agents.js';
import { rolePicker } from './role-picker.js';
import { goalHeadline, MAX_GOALS, splitGoals } from '@hq/service/protocol';
import { type Toast, modal } from './modal.js';

const DRAFT_KEY = 'hq.newRunDraft';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * 앞 의뢰로 고를 수 있는 의뢰 (차례 잇기, 설계 결정 62): 아직 끝나지 않았거나, 납품 요청서(PR)를 내고 머지를 기다리는 의뢰.
 * 이미 머지된 의뢰는 뒤에 붙일 까닭이 없고, 머지되지 않고 끝난 의뢰는 엔진이 받지 않는다
 */
function afterPickable(r: Run): boolean {
  if (r.status !== 'done' && r.status !== 'cancelled' && r.status !== 'failed') return true;
  return r.status === 'done' && r.prUrl !== null && r.prState !== 'merged' && r.prState !== 'closed';
}

function readDraft(): { projectId: string; goal: string; roles: RoleOverride; attachments: string[] } | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as { projectId?: unknown; goal?: unknown; roles?: unknown; attachments?: unknown } | null;
    // 첨부는 첨부 칸 전에 저장한 초안이면 없음
    const attachments = Array.isArray(d?.attachments) ? d.attachments.filter((a): a is string => typeof a === 'string') : [];
    return d && typeof d.goal === 'string' && d.goal.trim() && typeof d.projectId === 'string' ? { projectId: d.projectId, goal: d.goal, roles: draftRoles(d.roles), attachments } : null;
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

const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

/**
 * 참고 자료 붙이기 (결정 65): 파일·폴더 단추와 끌어다 놓기. 경로만 모으고, 복사와 확인(크기, 없는 경로)은 엔진이 접수할 때 한다.
 * acceptDrops: 끌어다 놓기를 받을 칸 (창 전체. 글을 끌어 옮기는 것은 그대로 둔다)
 */
function attachPicker(initial: readonly string[], onChange: () => void): { el: HTMLElement; read: () => string[]; clear: () => void; acceptDrops: (zone: HTMLElement) => void } {
  const paths: string[] = [...initial];
  const list = h('ul', { class: 'attach-list' });
  const add = (more: readonly string[]) => {
    for (const p of more) if (p && !paths.includes(p)) paths.push(p);
    show();
    onChange();
  };
  const show = () =>
    replace(
      list,
      paths.map((p) =>
        h(
          'li',
          { title: p },
          h('span', { class: 'attach-name' }, baseName(p)),
          h('span', { class: 'attach-path hint mono' }, p),
          h(
            'button',
            {
              class: 'btn small ghost',
              type: 'button',
              'aria-label': `${baseName(p)} 빼기`,
              onclick: () => {
                const at = paths.indexOf(p);
                paths.splice(at, 1);
                show();
                onChange();
                // 목록을 다시 그려 누른 단추가 사라진다: 키보드 포커스를 같은 자리의 다음 항목(없으면 파일 붙이기)으로
                const next = list.querySelectorAll<HTMLButtonElement>('button')[Math.min(at, paths.length - 1)];
                (next ?? pickFile).focus();
              },
            },
            '빼기',
          ),
        ),
      ),
    );
  show();
  const pick = (kind: 'file' | 'dir') => async () => add(await api.pickAttachments(kind));
  const pickFile = h('button', { class: 'btn small', type: 'button', onclick: pick('file') }, '파일 붙이기') as HTMLButtonElement;
  const el = h(
    'div',
    { class: 'field attach-field' },
    h('span', null, '참고 자료'),
    list,
    h(
      'div',
      { class: 'attach-buttons' },
      pickFile,
      h('button', { class: 'btn small', type: 'button', onclick: pick('dir') }, '폴더 붙이기'),
      h('small', { class: 'hint' }, '또는 이 창에 끌어다 놓기'),
    ),
    h('small', { class: 'hint' }, '저장소에 없는 문서·그림·원본 자료를 줄 때. 붙일 때 복사해 두고, 설계·구현·감정 담당 모두 읽기만 합니다.'),
  );
  const acceptDrops = (zone: HTMLElement) => {
    const files = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    zone.addEventListener('dragover', (e) => {
      if (!files(e)) return;
      e.preventDefault();
      el.classList.add('drop');
    });
    zone.addEventListener('dragleave', (e) => {
      if (!zone.contains(e.relatedTarget as Node | null)) el.classList.remove('drop');
    });
    zone.addEventListener('drop', (e) => {
      el.classList.remove('drop');
      if (!files(e)) return;
      e.preventDefault();
      add([...(e.dataTransfer?.files ?? [])].map((f) => api.pathForFile(f)));
    });
  };
  const clear = () => {
    paths.length = 0;
    show();
  };
  return { el, read: () => [...paths], clear, acceptDrops };
}

/**
 * 새 의뢰. "---" 줄로 나누면 여러 건을 한 번에 붙인다 (onCreated는 첫 의뢰로). o.goal: 처음 채울 내용 (다시 붙이기).
 * o.roles: 그 의뢰가 거래처 설정과 다르게 고른 역할 (다시 붙이기, 거래처 배정 위에 덮음).
 * o.attachments: 그 의뢰에 붙였던 자료 (다시 붙이기, 그 의뢰의 첨부 폴더에서 다시 복사).
 * o.busy: 지금 고를 수 없는 길드원 (있으면 파티를 고르는 칸을 보인다)
 */
export function openNewRun(
  projects: Project[],
  current: string | null,
  onCreated: (run: Run) => void,
  toast: Toast,
  o: { goal?: string; roles?: RoleOverride; attachments?: string[]; busy?: () => BusyMembers } = {},
): void {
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
  // 보내는 동안(큰 자료는 복사에 몇 초)에는 초안을 남기지 않는다: 닫았다 다시 열어 같은 의뢰를 또 붙이지 않게
  let sending = false;
  const saveDraft = () => {
    if (!ownsDraft || sending) return;
    // 역할은 거래처 설정과 다르게 고른 것만 (건드리지 않은 칸의 그때 기본값을 남기면, 그 뒤 거래처 설정을 바꿔도 옛 값이 되살아난다)
    const base = project()?.config.roles;
    if (goal.value.trim()) localStorage.setItem(DRAFT_KEY, JSON.stringify({ projectId: select.value, goal: goal.value, roles: base ? roleDiff(roles.read(), base) : {}, attachments: attach.read() }));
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
              attach.clear();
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
  const attach = attachPicker(o.attachments ?? draft?.attachments ?? [], () => saveDraft());
  const crew = o.busy ? crewPicker(o.busy()) : null;
  const project = () => projects.find((x) => x.id === select.value) ?? null;
  // 역할 배정: 거래처 설정의 배정으로 채우고, 이 의뢰만 바꿀 수 있다 (예: 웹 화면 일이면 감정을 Antigravity에게)
  const roles = rolePicker({ base: () => project()?.config.roles ?? null, onChange: () => saveDraft() });
  const info = h('p', { class: 'hint' });
  // 앞 의뢰 (차례 잇기): 이 거래처의 아직 머지되지 않은 의뢰를 고르면 그 의뢰가 머지된 뒤에 그 위에서 시작한다. 고를 것이 없으면 칸을 숨긴다
  const NO_AFTER = '없음 · 바로 시작';
  const after = h('select', { class: 'input', id: 'new-run-after' }, h('option', { value: '' }, NO_AFTER)) as HTMLSelectElement;
  const afterField = h(
    'label',
    { class: 'field', id: 'after-field', hidden: true },
    h('span', null, '앞 의뢰'),
    after,
    h('small', { class: 'hint' }, '고르면 그 의뢰가 머지된 뒤에(납품 요청서면 의뢰인이 머지한 뒤에) 그 위에서 시작합니다. 그때까지 게시판에서 기다립니다.'),
  );
  let afterLoads = 0;
  const loadAfter = async () => {
    const n = ++afterLoads;
    const projectId = select.value;
    const list = await api.call('runs.list', { projectId, limit: 100 }).catch(() => []);
    if (n !== afterLoads) return;
    const pickable = list.filter((x) => afterPickable(x.run));
    const keep = after.value;
    replace(after, [h('option', { value: '' }, NO_AFTER), ...pickable.map((x) => h('option', { value: x.run.id, title: x.run.goal }, `${clip(goalHeadline(x.run.goal), 40)} · ${runLook(x.run).text} (${x.run.id})`))]);
    after.value = pickable.some((x) => x.run.id === keep) ? keep : '';
    afterField.hidden = pickable.length === 0;
  };
  const showProject = () => {
    const p = project();
    if (!p) return;
    roles.fill(p.config.roles);
    replace(info, `검사 ${p.config.checks.map((c) => c.name).join(', ') || '없음'}${p.config.devServer ? ' · 개발 서버 있음 (E2E)' : ''}${p.config.desktopApp ? ' · 데스크톱 앱 있음' : ''}`);
    void loadAfter();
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
  // 여러 건을 차례로 잇기: 둘째부터 바로 앞 의뢰가 머지된 뒤에 시작 (앞 의뢰의 결과가 필요한 일)
  const chain = h('input', { type: 'checkbox', id: 'new-run-chain' }) as HTMLInputElement;
  const chainRow = h('div', { class: 'field inline check-field', hidden: true }, h('label', null, chain, ' 차례로 잇기: 앞 의뢰가 머지되면 다음 의뢰를 시작'));
  const showMany = () => {
    const list = goals();
    label.textContent = list.length > 1 ? `게시판에 ${list.length}건 붙이기` : '게시판에 붙이기';
    const how = chain.checked
      ? '위에서부터 차례로 접수하고, 앞 의뢰가 머지되면 그 위에서 다음 의뢰를 시작합니다.'
      : '위에서부터 차례로 접수해 함께 진행합니다. 앞 의뢰의 결과가 필요하면 차례로 잇기를 켜세요.';
    replace(
      many,
      list.length > 1
        ? [
            h('p', { class: list.length > MAX_GOALS ? 'hint bad' : 'hint' }, `의뢰 ${list.length}건${list.length > MAX_GOALS ? ` (한 번에 ${MAX_GOALS}건까지)` : ''}: ${how} 파티는 쉬는 길드원이 명단 앞 순서대로 맡습니다.`),
            h('ol', { class: 'goal-list' }, list.map((g) => h('li', null, goalHeadline(g)))),
          ]
        : h('p', { class: 'hint' }, '여러 의뢰를 한 번에 붙이려면 의뢰 사이에 --- 만 있는 줄을 넣으세요. Ctrl+Enter로 바로 붙입니다.'),
    );
    chainRow.hidden = list.length < 2;
    // 여러 건을 붙일 때는 파티를 고르지 않는다 (한 길드원은 한 의뢰만)
    if (crew) crew.el.hidden = list.length > 1;
  };
  chain.onchange = () => showMany();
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
  const body = h(
    'div',
    { class: 'dialog-body' },
    h('label', { class: 'field' }, h('span', null, '거래처'), select),
    info,
    h('label', { class: 'field' }, h('span', null, '의뢰 내용 (목표)'), goal),
    restored,
    many,
    attach.el,
    chainRow,
    afterField,
    h('div', { class: 'run-roles', dataset: { runRoles: '' } }, h('div', { class: 'role-grid' }, roles.fields), roles.note),
    crew?.el ?? null,
  );
  const dlg = modal('새 의뢰', body, h('div', { class: 'buttons' }, submit, close));
  attach.acceptDrops(dlg);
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
    const files = attach.read();
    sending = true;
    if (ownsDraft) localStorage.removeItem(DRAFT_KEY);
    goal.readOnly = true;
    if (files.length) label.textContent = '참고 자료를 복사하는 중…';
    try {
      const picked = crew?.picks() ?? {};
      // 보이는 세 칸을 그대로 보낸다: 화면의 거래처 설정이 낡았어도(hq project edit 등 앱 밖에서 바꿈) 본 대로 맡긴다
      const withRoles = { roles: roles.read(), ...(after.value ? { after: after.value } : {}), ...(files.length ? { attachments: files } : {}) };
      const chained = list.length > 1 && chain.checked;
      const runs =
        list.length === 1
          ? [await api.call('runs.create', { projectId: select.value, goal: list[0] as string, ...(Object.keys(picked).length ? { crew: picked } : {}), ...withRoles })]
          : await api.call('runs.createMany', { projectId: select.value, goals: list, ...withRoles, ...(chained ? { chain: true } : {}) });
      const first = runs[0] as Run;
      dlg.close();
      // 엔진이 아직 이전 판이면(새로 빌드한 앱을 열고 엔진이 바뀌기 전) 앞 의뢰를 모르고 그냥 접수한다: 돌려받은 의뢰로 확인한다
      const asked = (i: number) => (chained && i > 0 ? (runs[i - 1] as Run).id : after.value || null);
      const lost = runs.some((r, i) => r.afterRunId !== asked(i));
      const waits = first.afterRunId ? ' · 앞 의뢰가 머지되면 시작합니다' : '';
      // 첨부도 이전 판 엔진은 모르고 버린다: 붙인 의뢰의 상세로 확인한다
      const attachLost = files.length > 0 && !(await api.call('runs.get', { runId: first.id }).catch(() => null))?.attachments;
      if (lost) toast('warn', `의뢰를 접수했지만 앞 의뢰에 잇지 못했습니다 (엔진이 이전 판입니다). 바로 시작하니, 기다려야 하는 의뢰면 철회하고 엔진이 바뀐 뒤 다시 붙이세요: ${first.id}`);
      else if (attachLost) toast('warn', `의뢰를 접수했지만 참고 자료를 붙이지 못했습니다 (엔진이 이전 판입니다). 자료가 있어야 하는 의뢰면 철회하고 엔진이 바뀐 뒤 다시 붙이세요: ${first.id}`);
      else toast('info', runs.length > 1 ? `의뢰 ${runs.length}건을 접수했습니다: ${first.id}부터${chained ? ' · 하나씩 머지되면 다음을 시작합니다' : waits}${files.length ? ` · 참고 자료 ${files.length}개는 의뢰마다 복사` : ''}` : `의뢰를 접수했습니다: ${first.id}${waits}`);
      onCreated(first);
    } catch (e) {
      toast('error', errorText(e));
      sending = false;
      goal.readOnly = false;
      saveDraft();
      showMany();
      submit.disabled = false;
      // 그사이 앞 의뢰가 철회되었을 수 있다
      if (after.value) void loadAfter();
    }
  };
  goal.focus();
}
