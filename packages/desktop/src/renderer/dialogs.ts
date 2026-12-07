// 대화 상자: 새 의뢰, 거래처(프로젝트) 등록과 설정 고치기.
import type { HqSkillStatus, Project, ProjectConfig, Run } from '@hq/core';
import { describeNaming } from '@hq/core/branch';
import type { CodexSandboxSetting, CodexSandboxView, ProjectDraft, RunSummary } from '@hq/service/protocol';
import { api } from './api.js';
import { branchNamingForm } from './branch-form.js';
import { errorText, h, replace } from './dom.js';
import { icon } from './pixel/view.js';
import { agentName } from './skin.js';
import { AGENTS, DEFAULT_MODELS, DEFAULT_ROLES, isDefaultRoles, isTestedRoles, rolesProblem, TESTED_ROLES, WRITERS, type Roles } from '../shared/agents.js';
import { setUsage, usageTable } from './usage-view.js';
import { goalHeadline, MAX_GOALS, splitGoals } from '@hq/service/protocol';
import { STATUS_TEXT, duration, statusTone } from '../shared/labels.js';
import { isFirstTry, ledgerCsv, ledgerTotals, type LedgerRow } from '@hq/service/protocol';

type Toast = (level: 'info' | 'warn' | 'error', message: string) => void;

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

function modal(title: string, body: HTMLElement, foot: HTMLElement): HTMLDialogElement {
  const dlg = h('dialog', { class: 'dialog' }, h('form', { method: 'dialog', class: 'dialog-inner', onsubmit: (e: Event) => e.preventDefault() }, h('h3', null, title), body, foot)) as HTMLDialogElement;
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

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
    replace(info, `전략가 ${agentName(r.design)} → 대장장이 ${agentName(r.implement)} → 감정사 ${agentName(r.verify)} · 검사 ${p.config.checks.map((c) => c.name).join(', ') || '없음'}${p.config.devServer ? ' · 개발 서버 있음 (E2E)' : ''}`);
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

/** 주격 조사를 붙인다: 받침이 있으면 '이', 없으면 '가' (엘린이, 미라가) */
function withSubject(name: string): string {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  return name + (c >= 0 && c < 11172 && c % 28 !== 0 ? '이' : '가');
}

function parseChecks(text: string): { name: string; command: string }[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf('=');
      if (i <= 0) throw new Error(`검사는 "이름=명령" 형식으로 한 줄에 하나씩: ${l}`);
      return { name: l.slice(0, i).trim(), command: l.slice(i + 1).trim() };
    });
}

/** 거래처 설정 칸 (등록과 설정 고치기가 함께 쓴다). 브랜치 이름은 길드 설정을 따르거나 따로 정한다 */
function projectForm(o: { branch?: ProjectConfig['branch']; repoPath?: string } = {}) {
  const guild = api.call('app.branchNaming', {});
  guild.catch(() => {});
  const branch = branchNamingForm({ initial: o.branch ?? null, guild, ...(o.repoPath ? { repoPath: o.repoPath } : {}) });
  const setup = h('input', { class: 'input mono', placeholder: '예: npm ci (없으면 비움)' }) as HTMLInputElement;
  const checks = h('textarea', { class: 'input mono', rows: 3, placeholder: 'test=npm test\nbuild=npm run build' }) as HTMLTextAreaElement;
  const devCmd = h('input', { class: 'input mono', placeholder: '예: npm run dev -- --port 5199 --strictPort (없으면 비움)' }) as HTMLInputElement;
  const devUrl = h('input', { class: 'input mono', placeholder: '예: http://127.0.0.1:5199' }) as HTMLInputElement;
  const appCmd = h('input', { class: 'input mono', placeholder: '예: dotnet run --project src/App --no-build (없으면 비움)' }) as HTMLInputElement;
  const completion = h('select', { class: 'input' }, h('option', { value: 'merge' }, '로컬 머지 (보상 수령)'), h('option', { value: 'pr' }, 'PR 만들기 (납품)')) as HTMLSelectElement;
  const retries = h('input', { class: 'input small', type: 'number', min: '0', max: '10', step: '1' }) as HTMLInputElement;
  const coAuthors = h('input', { type: 'checkbox', checked: true, dataset: { coAuthors: '' } }) as HTMLInputElement;
  return {
    setup,
    checks,
    devCmd,
    devUrl,
    appCmd,
    fields: [
      h('label', { class: 'field' }, h('span', null, '설치 명령 (worktree를 만든 뒤 한 번)'), setup),
      h('label', { class: 'field' }, h('span', null, '정해진 검사 (한 줄에 이름=명령)'), checks),
      h('label', { class: 'field' }, h('span', null, 'E2E 개발 서버 명령'), devCmd),
      h('label', { class: 'field' }, h('span', null, 'E2E 개발 서버 주소'), devUrl),
      h(
        'label',
        { class: 'field', title: '감정할 때마다 작업 사본에서 이 명령으로 앱을 띄워 첫 창을 찍고 끕니다. 감정사와 최종 결재에서 그 화면을 봅니다 (Windows). APPDATA·LOCALAPPDATA 환경 변수는 빈 폴더로 바꿔 띄웁니다 (찍은 화면은 감정사에게도 보입니다)' },
        h('span', null, '데스크톱 앱 실행 명령 (감정 때 첫 창을 찍음)'),
        appCmd,
        // 마우스를 올려야 보이던 경고를 늘 보이게 (P40, 2026-12-06 길드장 결정)
        h('small', { class: 'hint', dataset: { appDataWarning: '' } }, '주의: .NET·Electron처럼 Windows 폴더 API로 데이터 위치를 찾는 앱은 감정 때 이 컴퓨터의 실제 데이터 폴더를 읽고 씁니다. 그런 앱이면 데이터 위치를 바꾸는 옵션을 명령에 넣으세요.'),
      ),
      h('label', { class: 'field' }, h('span', null, '완료 방식'), completion),
      branch.el,
      h(
        'label',
        { class: 'field inline', title: '의뢰서 커밋에는 설계 담당, 구현 커밋에는 구현 담당, 머지 커밋에는 둘 다 붙입니다. 공식 표기가 있는 Claude와 Codex만 붙고, Antigravity(감정)는 붙지 않습니다' },
        coAuthors,
        h('span', null, '커밋에 공동 작성자(Co-authored-by) 붙이기'),
      ),
    ],
    retriesField: h('label', { class: 'field inline' }, h('span', null, '구현 재시도 (0~10번)'), retries),
    fill(c: ProjectConfig): void {
      setup.value = c.setupCommand ?? '';
      checks.value = c.checks.map((x) => `${x.name}=${x.command}`).join('\n');
      devCmd.value = c.devServer?.command ?? '';
      devUrl.value = c.devServer?.url ?? '';
      appCmd.value = c.desktopApp?.command ?? '';
      completion.value = c.completion;
      retries.value = String(c.maxImplRetries);
      coAuthors.checked = c.commitCoAuthors;
    },
    /** 화면의 값 → 설정 일부 (재시도 칸은 고치기에서만) */
    read(withRetries: boolean): Record<string, unknown> {
      const devServer = devCmd.value.trim() ? { command: devCmd.value.trim(), url: devUrl.value.trim() } : null;
      const desktopApp = appCmd.value.trim() ? { command: appCmd.value.trim() } : null;
      const bad = branch.problem();
      if (bad) throw new Error(`브랜치 이름: ${bad}`);
      const out: Record<string, unknown> = { setupCommand: setup.value.trim() || null, checks: parseChecks(checks.value), devServer, desktopApp, completion: completion.value, branch: branch.read(), commitCoAuthors: coAuthors.checked };
      if (withRetries) out.maxImplRetries = Number(retries.value);
      return out;
    },
  };
}

type TimeoutKey = keyof ProjectConfig['timeouts'];
/** 고급 칸의 시간 제한: [키, 이름, 단위(초)] */
const TIME_LIMITS: [TimeoutKey, string, 60 | 1][] = [
  ['designSec', '설계', 60],
  ['implementSec', '구현', 60],
  ['verifySec', '감정', 60],
  ['checkSec', '정해진 검사', 60],
  ['setupSec', '설치 명령', 60],
  ['devServerSec', '개발 서버 응답', 1],
  ['e2eTestSec', 'E2E 테스트 하나', 1],
  ['appWindowSec', '앱 창 기다림', 1],
];
const ROLE_TEXT: [keyof Roles, string][] = [
  ['design', '설계 (전략가)'],
  ['implement', '구현 (대장장이)'],
  ['verify', '감정 (감정사)'],
];

/** 거래처 설정의 접힌 "고급" 칸: 역할 배정·모델·시간 제한 (P13 다시 봄, 2026-12-06 길드장 결정) */
function advancedForm() {
  const roleSel = Object.fromEntries(
    ROLE_TEXT.map(([role]) => [
      role,
      h(
        'select',
        { class: 'input', dataset: { role } },
        AGENTS.filter((a) => role !== 'implement' || WRITERS.includes(a)).map((a) => h('option', { value: a }, `${agentName(a)} (${a})`)),
      ) as HTMLSelectElement,
    ]),
  ) as Record<keyof Roles, HTMLSelectElement>;
  const models = Object.fromEntries(
    AGENTS.map((a) => [a, h('input', { class: 'input mono', placeholder: DEFAULT_MODELS[a] ? `비우면 ${DEFAULT_MODELS[a]}` : '비우면 CLI 기본 모델', dataset: { model: a } }) as HTMLInputElement]),
  ) as Record<string, HTMLInputElement>;
  const times = Object.fromEntries(
    TIME_LIMITS.map(([k, , unit]) => [k, h('input', { class: 'input small', type: 'number', min: unit === 60 ? '0.1' : '1', step: unit === 60 ? 'any' : '1', dataset: { timeout: k } }) as HTMLInputElement]),
  ) as Record<TimeoutKey, HTMLInputElement>;
  /** 채운 값: 칸을 건드리지 않았으면 저장된 초를 그대로 둔다 (60의 배수가 아닌 값을 분으로 반올림해 몰래 바꾸지 않게) */
  const filled = new Map<TimeoutKey, { text: string; sec: number }>();
  const rolesText = (x: Roles) => `${agentName(x.design)} 설계 · ${agentName(x.implement)} 구현 · ${agentName(x.verify)} 감정`;
  const roleNote = h('small', { class: 'hint', dataset: { roleNote: '' } });
  const readRoles = (): Roles => ({ design: roleSel.design.value, implement: roleSel.implement.value, verify: roleSel.verify.value });
  const showRoleNote = () => {
    const r = readRoles();
    const notes: string[] = [];
    // 시험해 지나간 조합은 알리기만, 시험하지 않은 조합과 스스로 감정은 경고
    let warn = false;
    if (isTestedRoles(r)) notes.push('기본 조합은 아니지만 실제 길드원으로 한 번 시험해 머지까지 지나간 조합입니다.');
    else if (!isDefaultRoles(r)) {
      notes.push(`실제 길드원으로 시험하지 않은 조합입니다. 시험한 조합은 기본 조합(${rolesText(DEFAULT_ROLES)})${TESTED_ROLES.map((t) => `과 ${rolesText(t)}`).join('')}입니다.`);
      warn = true;
    }
    if (r.verify === r.implement) {
      notes.push(`${withSubject(agentName(r.verify))} 만든 것을 스스로 감정하게 됩니다.`);
      warn = true;
    }
    roleNote.textContent = notes.join(' ');
    roleNote.classList.toggle('bad', warn);
  };
  for (const sel of Object.values(roleSel)) sel.onchange = showRoleNote;
  const el = h(
    'details',
    { class: 'advanced', dataset: { advanced: '' } },
    h('summary', null, '고급: 역할 배정 · 모델 · 시간 제한'),
    h('div', { class: 'adv-title' }, '역할 배정'),
    h('div', { class: 'adv-grid' }, ROLE_TEXT.map(([role, text]) => h('label', { class: 'field' }, h('span', null, text), roleSel[role]))),
    roleNote,
    h('small', { class: 'hint' }, '미라(Antigravity)는 읽기 전용으로만 일해서 구현을 맡지 못합니다. 본부 화면에서는 맡은 역할의 일터로 갑니다.'),
    h('div', { class: 'adv-title' }, '모델'),
    h('div', { class: 'adv-grid' }, AGENTS.map((a) => h('label', { class: 'field' }, h('span', null, agentName(a)), models[a]))),
    h('small', { class: 'hint' }, '각 CLI가 받는 모델 이름을 그대로 적습니다. 이름이 틀리면 그 단계가 실패합니다.'),
    h('div', { class: 'adv-title' }, '시간 제한'),
    h(
      'div',
      { class: 'adv-grid' },
      TIME_LIMITS.map(([k, text, unit]) => h('label', { class: 'field inline' }, h('span', null, text), times[k], h('small', { class: 'hint' }, unit === 60 ? '분' : '초'))),
    ),
    h('small', { class: 'hint' }, '설계·구현·감정은 길드원을 한 번 부를 때마다, 검사·설치는 명령 하나마다 적용합니다. 검사가 넘기면 불합격으로 보고, 길드원이나 설치 명령이 넘기면 그 단계가 멈추고 길드장을 부릅니다.'),
  ) as HTMLDetailsElement;
  return {
    el,
    fill(c: ProjectConfig): void {
      for (const [role] of ROLE_TEXT) roleSel[role].value = c.roles[role];
      for (const a of AGENTS) models[a]!.value = c.models[a] ?? '';
      for (const [k, , unit] of TIME_LIMITS) {
        const sec = c.timeouts[k];
        // 분 칸: 나누어떨어지지 않으면 소수 한 자리까지 (90초 → 1.5분)
        const text = String(unit === 60 && sec % 60 ? Math.round((sec / 60) * 10) / 10 : sec / unit);
        times[k].value = text;
        filled.set(k, { text, sec });
      }
      showRoleNote();
    },
    read(): Record<string, unknown> {
      const roles = readRoles();
      const bad = rolesProblem(roles);
      if (bad) throw new Error(`역할 배정: ${bad}`);
      const timeouts: Record<string, number> = {};
      for (const [k, text, unit] of TIME_LIMITS) {
        const was = filled.get(k);
        if (was && times[k].value.trim() === was.text) {
          timeouts[k] = was.sec;
          continue;
        }
        const n = Number(times[k].value);
        const sec = Math.round(n * unit);
        if (!times[k].value.trim() || !Number.isFinite(n) || sec < 1) throw new Error(`시간 제한: ${text}을(를) ${unit === 60 ? '분으로 (예: 15, 1.5)' : '1 이상의 정수 초로'} 적으세요`);
        timeouts[k] = sec;
      }
      const picked = Object.fromEntries(AGENTS.flatMap((a) => (models[a]!.value.trim() ? [[a, models[a]!.value.trim()]] : [])));
      return { roles, models: picked, timeouts };
    },
  };
}

export function openAddProject(onAdded: (p: Project) => void, toast: Toast): void {
  let draft: ProjectDraft | null = null;
  const form = projectForm();
  const pathText = h('div', { class: 'mono path' }, '아직 고르지 않았습니다');
  const pick = h('button', { class: 'btn', type: 'button' }, icon('folder'), '저장소 폴더 고르기') as HTMLButtonElement;
  const id = h('input', { class: 'input mono', placeholder: '영어 소문자, 숫자, -' }) as HTMLInputElement;
  const suggest = h('button', { class: 'btn', type: 'button', disabled: true }, icon('compass'), '엘린에게 설정 제안 받기') as HTMLButtonElement;
  const notes = h('div', { class: 'hint' });
  const add = h('button', { class: 'btn primary', type: 'button', disabled: true }, '등록') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const fields = h('div', { class: 'fields' }, h('label', { class: 'field' }, h('span', null, '거래처 ID'), id), h('div', { class: 'suggest-row' }, suggest, notes), ...form.fields);
  const dlg = modal(
    '거래처(대상 저장소) 등록',
    h('div', { class: 'dialog-body' }, h('p', { class: 'hint' }, '길드가 일할 git 저장소를 고르세요. 의뢰마다 별도 worktree에서 일하고, 결재한 것만 기본 브랜치에 머지합니다.'), h('div', { class: 'pick-row' }, pick, pathText), fields),
    h('div', { class: 'buttons' }, add, close),
  );
  close.onclick = () => dlg.close();
  pick.onclick = async () => {
    const dir = await api.pickFolder();
    if (!dir) return;
    try {
      draft = await api.call('projects.inspect', { path: dir });
      pathText.textContent = `${draft.repoPath} (기본 브랜치 ${draft.defaultBranch})`;
      id.value = draft.id;
      if (draft.existing) {
        notes.textContent = `이미 등록된 거래처입니다: ${draft.existing}`;
        add.disabled = true;
        suggest.disabled = true;
      } else {
        notes.textContent = '';
        add.disabled = false;
        suggest.disabled = false;
      }
    } catch (e) {
      toast('error', errorText(e));
    }
  };
  suggest.onclick = async () => {
    if (!draft) return;
    suggest.disabled = true;
    suggest.classList.add('busy');
    notes.textContent = '엘린이 저장소를 읽는 중입니다 (1~3분)…';
    try {
      const r = await api.call('projects.suggest', { repoPath: draft.repoPath });
      if (!r.ok) {
        notes.textContent = `제안을 받지 못했습니다: ${r.error}`;
        return;
      }
      const sg = r.suggestion;
      form.setup.value = sg.setupCommand ?? '';
      form.checks.value = sg.checks.map((c) => `${c.name}=${c.command}`).join('\n');
      form.devCmd.value = sg.devServer?.command ?? '';
      form.devUrl.value = sg.devServer?.url ?? '';
      form.appCmd.value = sg.desktopApp?.command ?? '';
      replace(notes, h('div', null, sg.notes), sg.checks.length ? h('ul', null, sg.checks.map((c) => h('li', null, h('b', null, c.name), ` — ${c.why}`))) : null, sg.dropped.length ? h('div', null, `뺀 항목: ${sg.dropped.join('; ')}`) : null);
    } catch (e) {
      notes.textContent = errorText(e);
    } finally {
      suggest.disabled = false;
      suggest.classList.remove('busy');
    }
  };
  add.onclick = async () => {
    if (!draft) return;
    add.disabled = true;
    try {
      const project = await api.call('projects.add', { repoPath: draft.repoPath, id: id.value.trim(), config: form.read(false) });
      dlg.close();
      toast('info', `거래처를 등록했습니다: ${project.name}`);
      onAdded(project);
    } catch (e) {
      toast('error', errorText(e));
      add.disabled = false;
    }
  };
}

/** 등록한 거래처의 설정 고치기와 지우기. 역할 배정·모델·시간 제한은 접힌 "고급" 칸에 */
export function openEditProject(project: Project, onSaved: (p: Project) => void, toast: Toast, onRemoved?: (id: string) => void): void {
  const form = projectForm({ branch: project.config.branch, repoPath: project.repoPath });
  form.fill(project.config);
  const adv = advancedForm();
  adv.fill(project.config);
  const save = h('button', { class: 'btn primary', type: 'button' }, '저장') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const remove = h('button', { class: 'btn danger push-left', type: 'button', id: 'remove-project', title: '이 거래처와 그 의뢰 기록을 앱에서 지웁니다. 저장소 폴더와 브랜치는 그대로 둡니다' }, '거래처 지우기') as HTMLButtonElement;
  const dlg = modal(
    `거래처 설정: ${project.name}`,
    h(
      'div',
      { class: 'dialog-body' },
      h('div', { class: 'mono path' }, `${project.repoPath} (기본 브랜치 ${project.defaultBranch}, ID ${project.id})`),
      h('p', { class: 'hint' }, '새로 붙이는 의뢰부터 적용됩니다. 이미 시작한 의뢰는 접수할 때의 설정으로 끝까지 갑니다.'),
      h('div', { class: 'fields' }, ...form.fields, form.retriesField, adv.el),
    ),
    h('div', { class: 'buttons' }, save, close, remove),
  );
  close.onclick = () => dlg.close();
  remove.onclick = async () => {
    let runs: RunSummary[] = [];
    try {
      runs = await api.call('runs.list', { projectId: project.id, limit: 10_000 });
    } catch (e) {
      toast('error', errorText(e));
      return;
    }
    const open = runs.filter((s) => !['done', 'cancelled', 'failed'].includes(s.run.status)).length;
    if (open) {
      toast('error', `끝나지 않은 의뢰 ${open}건이 있어 지울 수 없습니다. 철회하거나 끝낸 뒤에 지우세요`);
      return;
    }
    const sure = await ask(`'${project.name}' 거래처와 의뢰 기록 ${runs.length}건을 앱에서 지울까요? 장부에서도 빠집니다. 저장소 폴더와 브랜치는 그대로 둡니다. 되돌릴 수 없습니다.`, { ok: '지우기', danger: true, title: '거래처 지우기' });
    if (!sure) return;
    remove.disabled = true;
    try {
      const r = await api.call('projects.remove', { id: project.id });
      dlg.close();
      toast('info', `거래처를 지웠습니다: ${project.name} (의뢰 기록 ${r.runs}건)`);
      for (const w of r.warnings) toast('warn', w);
      onRemoved?.(project.id);
    } catch (e) {
      toast('error', errorText(e));
      remove.disabled = false;
    }
  };
  save.onclick = async () => {
    save.disabled = true;
    try {
      const updated = await api.call('projects.update', { id: project.id, config: { ...form.read(true), ...adv.read() } });
      dlg.close();
      toast('info', `거래처 설정을 저장했습니다: ${updated.name}`);
      onSaved(updated);
    } catch (e) {
      toast('error', errorText(e));
      save.disabled = false;
    }
  };
}

const concurrencyText = (n: number | null): string => (n === null ? '제한 없음' : `${n}건까지`);

const SANDBOX_OPTIONS: [CodexSandboxSetting, string][] = [
  ['auto', '자동 (권장): MXC, 안 되면 elevated'],
  ['mxc', 'MXC만'],
  ['elevated', 'elevated만'],
  ['unelevated', 'unelevated (격리 약함, 비밀 경로 막기 안 됨)'],
];

/** 길드 설정에 보여 줄 Codex 샌드박스 상태 */
export function sandboxSummary(v: CodexSandboxView): { text: string; bad: boolean } {
  if (!v.windows) return { text: 'Windows가 아니라 Codex 기본 샌드박스를 씁니다. 비밀 경로를 막습니다.', bad: false };
  const tried = v.checks.map((c) => `${c.mode} ${c.ok ? '됨' : `안 됨 (${c.detail ?? '?'})`}`).join(' · ');
  if (!v.mode) return { text: `쓸 수 있는 샌드박스가 없어 대장장이가 일하지 못합니다. ${tried ? `점검: ${tried}. ` : ''}${v.advice ?? ''}`, bad: true };
  const deny = v.denyRead ? `비밀 경로 ${v.secretPaths.length}곳을 막습니다.` : '비밀 경로를 막지 못합니다 (unelevated).';
  return { text: `지금 쓰는 샌드박스: ${v.mode}. ${deny}${tried ? ` 점검: ${tried}` : ''}`, bad: v.mode === 'unelevated' };
}

/** 길드 설정에 보여 줄 Claude Code 스킬 상태와 쓸 수 있는 버튼 */
export function skillSummary(s: HqSkillStatus): { text: string; bad: boolean; install: string | null; uninstall: boolean } {
  if (s.state === 'missing') return { text: '설치하지 않았습니다.', bad: false, install: '설치', uninstall: false };
  if (s.state === 'current') return { text: `설치됨: ${s.file}`, bad: false, install: null, uninstall: true };
  if (s.state === 'outdated') return { text: `설치됨 · 앱의 스킬 글과 달라 업데이트가 필요합니다: ${s.file}`, bad: true, install: '업데이트', uninstall: true };
  return { text: `같은 이름의 다른 스킬이 있어 건드리지 않습니다: ${s.file}`, bad: true, install: null, uninstall: false };
}

/** 길드 설정 (앱 전체): 동시에 진행할 의뢰 수, Codex 샌드박스, Claude Code 스킬 */
export async function openGuildSettings(toast: Toast): Promise<void> {
  let info;
  try {
    info = await api.call('app.info', {});
  } catch (e) {
    toast('error', errorText(e));
    return;
  }
  const limit = h(
    'select',
    { class: 'input', id: 'concurrency' },
    h('option', { value: '' }, '제한 없음'),
    ...Array.from({ length: 10 }, (_, i) => h('option', { value: String(i + 1) }, `${i + 1}건까지`)),
  ) as HTMLSelectElement;
  limit.value = info.concurrency === null ? '' : String(info.concurrency);
  let naming;
  try {
    naming = await api.call('app.branchNaming', {});
  } catch (e) {
    toast('error', errorText(e));
    return;
  }
  const branch = branchNamingForm({ initial: naming });
  const sandbox = h('select', { class: 'input', id: 'codex-sandbox', disabled: true }, ...SANDBOX_OPTIONS.map(([v, label]) => h('option', { value: v }, label))) as HTMLSelectElement;
  const sandboxState = h('p', { class: 'hint', id: 'codex-sandbox-state' }, 'Codex 샌드박스를 확인하는 중…');
  const recheck = h('button', { class: 'btn', type: 'button', disabled: true }, '다시 점검') as HTMLButtonElement;
  let sandboxView: CodexSandboxView | null = null;
  const showSandbox = (v: CodexSandboxView | null) => {
    sandboxView = v;
    if (!v) {
      replace(sandboxState, '가짜 길드원 모드에서는 Codex 샌드박스를 쓰지 않습니다.');
      return;
    }
    sandbox.value = v.setting;
    sandbox.disabled = false;
    recheck.disabled = false;
    const sum = sandboxSummary(v);
    sandboxState.className = sum.bad ? 'hint bad' : 'hint';
    replace(sandboxState, sum.text);
  };
  const loadSandbox = (refresh: boolean) => {
    recheck.disabled = true;
    replace(sandboxState, 'Codex 샌드박스를 점검하는 중… (몇 초 걸립니다)');
    api.call('codex.sandbox', refresh ? { refresh: true } : {}).then(showSandbox, (e: unknown) => {
      recheck.disabled = false;
      sandboxState.className = 'hint bad';
      replace(sandboxState, errorText(e));
    });
  };
  recheck.onclick = () => loadSandbox(true);
  loadSandbox(false);
  // Claude Code 스킬: 버튼은 바로 적용 (저장과 따로)
  const skillState = h('p', { class: 'hint', id: 'hq-skill-state' }, 'Claude Code 스킬을 확인하는 중…');
  const skillInstall = h('button', { class: 'btn', type: 'button', id: 'hq-skill-install' }, '설치') as HTMLButtonElement;
  const skillRemove = h('button', { class: 'btn', type: 'button', id: 'hq-skill-uninstall' }, '제거') as HTMLButtonElement;
  skillInstall.hidden = skillRemove.hidden = true;
  const showSkill = (s: HqSkillStatus) => {
    const sum = skillSummary(s);
    skillState.className = sum.bad ? 'hint bad' : 'hint';
    skillState.dataset.state = s.state;
    replace(skillState, sum.text);
    skillInstall.hidden = !sum.install;
    if (sum.install) replace(skillInstall, sum.install);
    skillRemove.hidden = !sum.uninstall;
    skillInstall.disabled = skillRemove.disabled = false;
  };
  const skillCall = (method: 'skill.status' | 'skill.install' | 'skill.uninstall', done?: string) => {
    skillInstall.disabled = skillRemove.disabled = true;
    api.call(method, {}).then(
      (s) => {
        showSkill(s);
        if (done) toast('info', done);
      },
      (e: unknown) => {
        skillInstall.disabled = skillRemove.disabled = false;
        skillState.className = 'hint bad';
        replace(skillState, errorText(e));
      },
    );
  };
  skillInstall.onclick = () => skillCall('skill.install', 'Claude Code 스킬 "hq"를 설치했습니다. 새 세션부터 씁니다');
  skillRemove.onclick = () => skillCall('skill.uninstall', 'Claude Code 스킬 "hq"를 제거했습니다');
  skillCall('skill.status');
  const save = h('button', { class: 'btn primary', type: 'button' }, '저장') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const dlg = modal(
    '길드 설정',
    h(
      'div',
      { class: 'dialog-body' },
      h('div', { class: 'fields' }, h('label', { class: 'field inline' }, h('span', null, '동시에 진행할 의뢰'), limit)),
      h(
        'p',
        { class: 'hint' },
        '길드원이 일하는 의뢰의 수입니다. 결재를 기다리는 의뢰는 세지 않습니다. 제한을 넘는 의뢰는 게시판에서 "순서 대기"로 기다렸다가 자리가 나면 시작합니다. 길드원의 사용 한도를 아끼고 싶을 때 제한하세요.',
      ),
      h('p', { class: 'hint' }, '같은 거래처의 의뢰가 함께 감정할 때 E2E 개발 서버는 같은 주소라서 차례로 씁니다. 그 밖에 검사 명령이 고정된 포트나 파일을 함께 쓰는 거래처라면 제한하는 편이 안전합니다.'),
      h('div', { class: 'fields', id: 'guild-branch' }, branch.el),
      h('p', { class: 'hint' }, '거래처 설정에서 따로 정하지 않은 거래처는 이 규칙을 씁니다. 새로 붙이는 의뢰부터 적용되고, 설계 결재에서 이름을 고칠 수 있습니다.'),
      h('div', { class: 'fields' }, h('label', { class: 'field inline' }, h('span', null, 'Codex 샌드박스'), sandbox, recheck)),
      sandboxState,
      h(
        'p',
        { class: 'hint' },
        '대장장이(Codex)가 실행하는 명령을 가두는 방식입니다. MXC는 관리자 승인 없이 되고 Windows 11 24H2 이상이 필요합니다. elevated는 관리자 승인을 받아 한 번 설치해야 합니다. 둘 다 작업 폴더 밖에 쓰지 못하게 하고, 로그인 정보 같은 비밀 경로를 읽지 못하게 막습니다.',
      ),
      h('div', { class: 'fields' }, h('div', { class: 'field inline', id: 'hq-skill' }, h('span', null, 'Claude Code 스킬'), skillInstall, skillRemove)),
      skillState,
      h(
        'p',
        { class: 'hint' },
        'Claude Code 세션에서 "이 일은 HQ에 맡겨"라고 하면 그 세션이 의뢰를 붙이고, 결재를 기다리게 되면 알려 줍니다. 진행은 이 앱이 하고 결재는 언제나 이 앱에서 합니다. 새 세션부터 적용되고, HQ의 길드원은 쓰지 못하게 막혀 있습니다.',
      ),
    ),
    h('div', { class: 'buttons' }, save, close),
  );
  close.onclick = () => dlg.close();
  save.onclick = async () => {
    const bad = branch.problem();
    if (bad) {
      toast('error', `브랜치 이름: ${bad}`);
      return;
    }
    save.disabled = true;
    try {
      const r = await api.call('app.setConcurrency', { concurrency: limit.value ? Number(limit.value) : null });
      const naming = branch.changed() ? await api.call('app.setBranchNaming', { naming: branch.read() ?? { prefix: 'ai', value: '', date: false } }) : null;
      let sandboxText = '';
      if (sandboxView && sandbox.value !== sandboxView.setting) {
        replace(save, '샌드박스 점검 중…');
        const v = await api.call('codex.setSandbox', { setting: sandbox.value as CodexSandboxSetting });
        if (v) {
          sandboxText = ` · Codex 샌드박스: ${v.mode ?? '쓸 수 없음'}`;
          if (!v.mode || v.mode === 'unelevated') toast('error', sandboxSummary(v).text);
        }
      }
      dlg.close();
      toast('info', `동시 진행: ${concurrencyText(r.concurrency)}${naming ? ` · 브랜치 이름: ${describeNaming(naming)}` : ''}${sandboxText}`);
    } catch (e) {
      toast('error', errorText(e));
      replace(save, '저장');
      save.disabled = false;
    }
  };
}

export async function openAgentsCheck(toast: Toast): Promise<void> {
  const body = h('div', { class: 'dialog-body' }, h('p', { class: 'hint' }, '길드원(에이전트 CLI) 상태를 확인하는 중…'));
  const usageBox = h('div', { id: 'usage-box' }, h('p', { class: 'hint' }, '구독 사용량을 읽는 중…'));
  const refresh = h('button', { class: 'btn small', type: 'button', id: 'usage-refresh', title: '세 길드원의 구독 사용량을 지금 다시 읽습니다 (토큰을 쓰지 않음)' }, '다시 확인') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const dlg = modal('길드원 상태', body, h('div', { class: 'buttons' }, close));
  close.onclick = () => dlg.close();
  const loadUsage = async (force: boolean) => {
    refresh.disabled = true;
    try {
      const list = await api.call('agents.usage', force ? { refresh: true } : {});
      setUsage(list);
      replace(usageBox, usageTable(list));
    } catch (e) {
      replace(usageBox, h('p', { class: 'hint' }, `구독 사용량을 읽지 못했습니다: ${errorText(e)}`));
    } finally {
      refresh.disabled = false;
    }
  };
  refresh.onclick = () => void loadUsage(true);
  try {
    const [list, info] = await Promise.all([api.call('agents.check', {}), api.call('app.info', {})]);
    replace(
      body,
      h(
        'table',
        { class: 'grid' },
        h('tbody', null, list.map((a) => h('tr', null, h('td', null, agentName(a.agent)), h('td', { class: 'mono' }, a.agent), h('td', null, icon(a.ok ? 'ok' : 'fail')), h('td', { class: 'mono' }, a.version ?? a.error ?? '')))),
      ),
      h('div', { class: 'usage-head' }, h('h4', null, '구독 사용량'), refresh),
      usageBox,
      h('p', { class: 'hint' }, '직접 쓰는 Claude Code·Codex와 함께 쓰는 구독의 사용량입니다. 보여 주기만 하고 진행을 막지는 않습니다. 한도에 걸리면 길드원은 여관에서 쉬었다가 이어 갑니다.'),
      h('p', { class: 'hint' }, `앱 ${info.version} · 데이터 ${info.home} · 동시 진행 ${concurrencyText(info.concurrency)}${info.fakeAgents ? ' · 가짜 길드원 모드' : ''}`),
    );
  } catch (e) {
    toast('error', errorText(e));
  }
  await loadUsage(false);
}

// ---------------------------------------------------------------- 장부

/** 장부: 거래처의 의뢰마다 결과·회차·결재 수·일한 시간·기다린 시간·비용. 줄을 누르면 그 의뢰로 간다 */
export async function openLedger(project: Project | null, onSelect: (runId: string) => void, toast: Toast): Promise<void> {
  let rows: LedgerRow[];
  try {
    rows = await api.call('projects.ledger', project ? { projectId: project.id } : {});
  } catch (e) {
    toast('error', errorText(e));
    return;
  }
  const t = ledgerTotals(rows);
  const save = h('button', { class: 'btn', type: 'button', disabled: rows.length === 0 }, icon('folder'), 'CSV로 저장') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const money = (v: number | null) => (v === null ? '-' : `$${v.toFixed(2)}`);
  const summary = h(
    'div',
    { class: 'ledger-summary' },
    h('p', null, h('b', null, `의뢰 ${t.runs}건`), ` — 완료 ${t.done} · 철회 ${t.cancelled}${t.failed ? ` · 실패 ${t.failed}` : ''}${t.open ? ` · 진행 중 ${t.open}` : ''}`),
    h('p', null, `재작업 없이 합격 ${t.firstTry}/${t.done}건 · 완료한 의뢰의 기준 ${t.criteriaPass}/${t.criteriaTotal} 합격`),
    h('p', null, `길드원이 일한 시간 ${duration(t.activeMs)} · 결재 기다림 ${duration(t.gateWaitMs)}${t.restMs ? ` · 여관 휴식 ${duration(t.restMs)}` : ''}`),
    h('p', null, `길드장 결재 ${t.decisions}번${t.escalations ? ` (호출 응답 ${t.escalations}번)` : ''} · 알려 준 비용 ${money(t.costUsd)} (Claude만)`),
  );
  const table = rows.length
    ? h(
        'div',
        { class: 'ledger-table' },
        h(
          'table',
          { class: 'grid' },
          h('thead', null, h('tr', null, ['접수', '의뢰', ...(project ? [] : ['거래처']), '결과', '기준', '설계·구현·감정', '결재', '일한 시간', '기다림', '비용'].map((x) => h('th', null, x)))),
          h(
            'tbody',
            null,
            rows.map((r) =>
              h(
                'tr',
                { class: `ledger-row tone-${statusTone(r.status)}${isFirstTry(r) ? ' first-try' : ''}`, dataset: { run: r.runId }, title: r.goal, onclick: () => (dlg.close(), onSelect(r.runId)) },
                // 같은 날 붙인 의뢰가 많아 시각까지 (예: 12. 6. 10:06)
                h('td', { class: 'mono' }, new Date(r.createdAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })),
                h('td', { class: 'ledger-goal' }, goalHeadline(r.goal, 40)),
                // 모든 거래처를 볼 때만: 어느 거래처의 의뢰인지
                project ? null : h('td', { class: 'ledger-project', title: r.project }, r.project),
                h('td', null, STATUS_TEXT[r.status] ?? r.status),
                h('td', null, r.criteria ? `${r.criteria.pass}/${r.criteria.total}` : '-'),
                h('td', { title: `설계 ${r.designRounds}회차${r.designReturns ? ` (복귀 ${r.designReturns})` : ''} · 구현 ${r.implAttempts}회 · 감정 ${r.verifyRounds}회차${r.steps > 1 ? ` (${r.steps}단계를 합한 값)` : ''}${r.mainMerges ? ` · 기본 브랜치 합침 ${r.mainMerges}번` : ''}` }, `${r.designRounds}·${r.implAttempts}·${r.verifyRounds}${r.designReturns ? ' ↩' : ''}${r.mainMerges ? ' ⇄' : ''}`),
                h('td', null, `${r.decisions}${r.escalations ? ` (호출 ${r.escalations})` : ''}`),
                h('td', null, duration(r.activeMs)),
                h('td', null, duration(r.gateWaitMs + r.restMs)),
                h('td', null, money(r.costUsd)),
              ),
            ),
          ),
        ),
      )
    : h('p', { class: 'empty' }, '아직 의뢰가 없습니다.');
  const dlg = modal(`장부 · ${project?.name ?? '모든 거래처'}`, h('div', { class: 'dialog-body' }, summary, table, h('p', { class: 'hint' }, '설계·구현·감정: 설계 회차·구현 횟수·감정 회차 (↩ 설계 복귀, ⇄ 머지할 때 기본 브랜치를 합침. 그때 충돌을 푼 구현은 구현 횟수에 넣지 않음). 기다림: 결재를 기다린 시간과 사용 한도로 쉰 시간. 줄을 누르면 그 의뢰로 갑니다.')), h('div', { class: 'buttons' }, save, close));
  dlg.classList.add('wide');
  close.onclick = () => dlg.close();
  save.onclick = () => {
    const a = h('a', { href: URL.createObjectURL(new Blob([ledgerCsv(rows)], { type: 'text/csv' })), download: `ledger-${project?.id ?? 'all'}-${new Date().toISOString().slice(0, 10)}.csv` }) as HTMLAnchorElement;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
}
