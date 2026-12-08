// 거래처 설정 칸: 일하는 방식(설치·검사·개발 서버·앱), 브랜치 이름, 접힌 "고급" 칸(역할 배정·모델·시간 제한).
import type { ProjectConfig, ProjectDetection } from '@hq/core';
import { api } from '../api.js';
import { branchNamingForm } from '../branch-form.js';
import { clear, errorText, h, replace, type Child } from '../dom.js';
import { devUrlFor, portOfCommand, readCheckRows, type CheckRow } from '../../shared/project-form.js';
import { agentText } from '../../shared/labels.js';
import { AGENTS, DEFAULT_MODELS, DEFAULT_ROLES, isDefaultRoles, isTestedRoles, rolesProblem, TESTED_ROLES, WRITERS, type Roles } from '../../shared/agents.js';

/** 주격 조사를 붙인다: 받침이 있으면 '이', 없으면 '가' (엘린이, 미라가) */
function withSubject(name: string): string {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  return name + (c >= 0 && c < 11172 && c % 28 !== 0 ? '이' : '가');
}

/** 일하는 방식을 채우는 값: 즉시 추정(ProjectDetection)과 설정 제안(ProjectSuggestionResult)이 같은 모양 */
interface WorkFill {
  setupCommand: string | null;
  setupWhy?: string;
  checks: readonly { name: string; command: string; why?: string }[];
  devServer: { command: string; url: string } | null;
  devServerWhy?: string | null;
  desktopApp: { command: string } | null;
  /** 데스크톱 앱으로 보이지만 실행 명령을 비워 둔 때 (즉시 추정) */
  desktop?: string | null;
}

// 마우스를 올려야 보이던 경고를 늘 보이게 (2026-12-06 길드장 결정)
const APP_DATA_WARNING = '주의: .NET·Electron처럼 Windows 폴더 API로 데이터 위치를 찾는 앱은 감정 때 이 컴퓨터의 실제 데이터 폴더를 읽고 씁니다. 그런 앱이면 데이터 위치를 바꾸는 옵션을 명령에 넣으세요.';

/** 즉시 추정을 무엇으로 보았는지 */
export function detectedOrigin(d: ProjectDetection): string {
  return d.kind ? `파일을 보고 추정 · ${d.kind} · ${d.basis.join(', ')}` : '파일로는 알아보지 못함';
}

/** 정해진 검사: 한 줄에 이름 칸과 명령 칸 하나씩, 더하기와 빼기 (2026-12-07 길드장 결정, 전에는 "이름=명령" 글상자) */
function checkRowsForm(onChange: () => void) {
  const list = h('div', { class: 'check-rows', dataset: { checks: '' } });
  const addRow = (name = '', command = ''): HTMLElement => {
    const n = h('input', { class: 'input mono', placeholder: '비우면 자동', value: name, spellcheck: false, 'aria-label': '검사 이름', dataset: { checkName: '' } }) as HTMLInputElement;
    const c = h('input', { class: 'input mono', placeholder: '예: npm test', value: command, spellcheck: false, 'aria-label': '검사 명령', dataset: { checkCommand: '' } }) as HTMLInputElement;
    const x = h('button', { class: 'btn small', type: 'button', title: '이 검사 빼기', 'aria-label': '이 검사 빼기', dataset: { removeCheck: '' } }, '✕') as HTMLButtonElement;
    const row = h('div', { class: 'check-row' }, n, c, x);
    n.oninput = onChange;
    c.oninput = onChange;
    x.onclick = () => {
      row.remove();
      if (!list.children.length) addRow();
      onChange();
    };
    list.append(row);
    return row;
  };
  const more = h('button', { class: 'btn small', type: 'button', dataset: { addCheck: '' } }, '+ 검사 추가') as HTMLButtonElement;
  more.onclick = () => {
    (addRow().querySelector('[data-check-command]') as HTMLInputElement).focus();
    onChange();
  };
  const value = (row: Element, sel: string) => (row.querySelector(sel) as HTMLInputElement).value;
  return {
    el: h('div', { class: 'checks-box' }, h('div', { class: 'check-head' }, h('span', null, '이름'), h('span', null, '명령')), list, more),
    set(cs: readonly CheckRow[]): void {
      clear(list);
      for (const c of cs) addRow(c.name, c.command);
      if (!cs.length) addRow();
    },
    rows: (): CheckRow[] => [...list.querySelectorAll('.check-row')].map((r) => ({ name: value(r, '[data-check-name]'), command: value(r, '[data-check-command]') })),
  };
}

/**
 * 거래처 설정 칸 (등록과 설정 고치기가 함께 쓴다). 브랜치 이름은 길드 설정을 따르거나 따로 정한다.
 * 등록(add): 설치 명령·검사·개발 서버·앱 실행 명령은 "일하는 방식" 요약으로 보이고, "직접 고치기"를 펼쳐야 칸이 나온다.
 *   브랜치 이름도 접어 둔다 (2026-12-07 길드장 결정: 등록 때 명령을 직접 적는 장벽을 낮춤).
 * 설정(edit): 고치러 들어온 창이라 칸을 모두 펼쳐 둔다.
 * 커밋 공동 작성자는 설정하지 않고 늘 붙인다 (2026-12-07 길드장 결정).
 */
export function projectForm(o: { mode: 'add' | 'edit'; branch?: ProjectConfig['branch']; repoPath?: string }) {
  const add = o.mode === 'add';
  const guild = api.call('app.branchNaming', {});
  guild.catch(() => {});
  const branch = branchNamingForm({ initial: o.branch ?? null, guild, ...(o.repoPath ? { repoPath: o.repoPath } : {}) });
  /** 채운 뒤 길드장이 칸을 고쳤는가 */
  let edited = false;
  let refresh = (): void => {};
  const changed = () => {
    edited = true;
    refresh();
  };
  const setup = h('input', { class: 'input mono', placeholder: '예: npm ci', spellcheck: false, dataset: { field: 'setup' } }) as HTMLInputElement;
  const checks = checkRowsForm(changed);
  // 처음에도 빈 줄 하나는 보이게
  checks.set([]);
  const devCmd = h('input', { class: 'input mono', placeholder: '예: npm run dev -- --port 5199 --strictPort', spellcheck: false, dataset: { field: 'devCmd' } }) as HTMLInputElement;
  const devUrl = h('input', { class: 'input mono', placeholder: '예: http://localhost:5199/', spellcheck: false, dataset: { field: 'devUrl' } }) as HTMLInputElement;
  const appCmd = h('input', { class: 'input mono', placeholder: '예: dotnet run --project src/App --no-build', spellcheck: false, dataset: { field: 'appCmd' } }) as HTMLInputElement;
  // 주소는 명령의 포트를 따라간다 (길드장이 주소를 따로 적었으면 건드리지 않음)
  let autoUrl = '';
  devCmd.oninput = () => {
    const port = portOfCommand(devCmd.value);
    const auto = !devUrl.value.trim() || devUrl.value === autoUrl;
    if (auto && port) devUrl.value = autoUrl = devUrlFor(port);
    else if (auto && !devCmd.value.trim()) devUrl.value = autoUrl = '';
    changed();
  };
  setup.oninput = changed;
  devUrl.oninput = changed;
  appCmd.oninput = changed;
  const completion = h('select', { class: 'input' }, h('option', { value: 'merge' }, '로컬 머지 (보상 수령)'), h('option', { value: 'pr' }, 'PR 만들기 (납품)')) as HTMLSelectElement;
  const retries = h('input', { class: 'input small', type: 'number', min: '0', max: '10', step: '1' }) as HTMLInputElement;
  const field = (label: string, control: HTMLElement, hint: string, attrs: Record<string, unknown> = {}, ...more: HTMLElement[]) =>
    // 칸이 여럿인 검사 줄은 label로 감싸지 않는다 (누르면 첫 칸으로만 가므로)
    h(control instanceof HTMLInputElement ? 'label' : 'div', { class: 'field', ...attrs }, h('span', null, label), control, h('small', { class: 'hint' }, hint), ...more);
  const workFields = [
    field('설치 명령', setup, '새 작업 사본(worktree)마다 처음에 한 번 실행해 의존성을 설치합니다. 설치할 것이 없으면 비웁니다.'),
    field('정해진 검사', checks.el, '구현이 끝날 때마다 위에서부터 차례로 실행해, 종료 코드로 통과를 정합니다. 감시(watch) 모드처럼 끝나지 않는 명령은 안 됩니다.'),
    field('웹 화면: 개발 서버 명령', devCmd, '감정사가 진짜 Chrome으로 화면을 확인할 때 작업 사본에서 띄웁니다. 웹 앱이 아니면 비웁니다.'),
    field('웹 화면: 주소', devUrl, '명령에 포트가 있으면 저절로 채웁니다. 이 주소가 응답하면 준비된 것으로 봅니다.'),
    field(
      '데스크톱 앱: 실행 명령',
      appCmd,
      '감정할 때마다 작업 사본에서 앱을 띄워 첫 창을 찍고 끕니다 (Windows). 웹 화면이 없으면 e2e 기준도 이 앱을 띄워 조작해 확인합니다. 데스크톱 앱이 아니면 비웁니다.',
      { title: '감정사와 최종 결재에서 그 화면을 봅니다. e2e 기준은 테스트마다 화면에 보이지 않는 곳에 띄워 UI Automation으로 조작합니다. APPDATA·LOCALAPPDATA 환경 변수는 빈 폴더로 바꿔 띄웁니다 (찍은 화면은 감정사에게도 보입니다)' },
      h('small', { class: 'hint', dataset: { appDataWarning: '' } }, APP_DATA_WARNING),
    ),
  ];
  const completionField = h('label', { class: 'field' }, h('span', null, '완료 방식'), completion);

  // 등록: 일하는 방식 요약
  let origin: string | null = null;
  let whys = { setup: new Map<string, string>(), check: new Map<string, string>(), dev: new Map<string, string>() };
  let desktopSeen: string | null = null;
  const source = h('span', { class: 'work-source', dataset: { workSource: '' } });
  const actions = h('span', { class: 'work-actions' });
  const summary = h('dl', { class: 'work-summary', dataset: { workSummary: '' } });
  const status = h('div', { class: 'hint work-status', dataset: { workStatus: '' } });
  const notes = h('div', { class: 'work-notes', dataset: { workNotes: '' } });
  const edit = h('details', { class: 'work-edit', dataset: { workEdit: '' } }, h('summary', null, '직접 고치기'), ...workFields) as HTMLDetailsElement;
  const work = h('section', { class: 'work', dataset: { work: '' } }, h('div', { class: 'work-head' }, h('span', { class: 'work-title' }, '일하는 방식'), source, actions), summary, status, notes, edit);
  const moreOptions = h('details', { class: 'work-more', dataset: { moreOptions: '' } }, h('summary', null, '브랜치 이름'), branch.el) as HTMLDetailsElement;
  refresh = () => {
    if (!add) return;
    source.textContent = origin ? `${origin}${edited ? ' · 직접 고침' : ''}` : edited ? '직접 적음' : '폴더를 고르면 저장소 파일을 보고 채웁니다';
    // 폴더를 고르기 전에는 "없음" 줄을 미리 보이지 않는다
    summary.hidden = !origin && !edited;
    const why = (m: Map<string, string>, k: string) => (m.get(k) ? h('small', { class: 'hint why' }, m.get(k)) : null);
    const none = (t: string) => h('span', { class: 'hint' }, t);
    let list: CheckRow[];
    let checkProblem: string | null = null;
    try {
      list = readCheckRows(checks.rows());
    } catch (e) {
      checkProblem = errorText(e);
      list = checks.rows().filter((r) => r.command.trim());
    }
    const sv = setup.value.trim();
    const dc = devCmd.value.trim();
    const du = devUrl.value.trim();
    const ac = appCmd.value.trim();
    replace(
      summary,
      h('dt', null, '설치'),
      h('dd', { dataset: { summary: 'setup' } }, sv ? h('code', null, sv) : none('없음'), why(whys.setup, sv)),
      h('dt', null, '검사'),
      h(
        'dd',
        { dataset: { summary: 'checks' } },
        list.length ? h('ul', { class: 'work-checks' }, list.map((c) => h('li', null, h('b', null, c.name.trim() || '?'), ' ', h('code', null, c.command.trim()), why(whys.check, c.command.trim())))) : none('없음: 구현 뒤에 돌릴 검사 없이 감정사의 확인만 받습니다'),
        checkProblem ? h('small', { class: 'hint bad why' }, checkProblem) : null,
      ),
      h('dt', null, '웹 화면'),
      h(
        'dd',
        { dataset: { summary: 'devServer' } },
        dc ? [h('code', null, dc), du ? h('span', { class: 'hint' }, ` → ${du}`) : h('small', { class: 'hint bad why' }, '주소를 적어야 합니다 (직접 고치기)'), why(whys.dev, dc)] : none('없음 (웹 앱이 아니면 비워 둡니다)'),
      ),
      h('dt', null, '데스크톱 앱'),
      h(
        'dd',
        { dataset: { summary: 'desktopApp' } },
        ac
          ? [h('code', null, ac), h('small', { class: 'hint warn why' }, APP_DATA_WARNING)]
          : desktopSeen
            ? h('span', { class: 'hint warn' }, `비어 있음: ${desktopSeen}으로 보입니다. 실행 명령은 전략가에게 설정 제안을 받으세요 (앱이 데이터를 어디에 쓰는지 확인해야 합니다)`)
            : none('없음'),
      ),
    );
  };
  refresh();

  /** 칸 값이 틀리면 그 칸을 보이게 펼치고 알린다 */
  const fail = (message: string, focus?: HTMLElement, box: HTMLDetailsElement = edit): never => {
    if (add) box.open = true;
    focus?.focus();
    throw new Error(message);
  };
  return {
    fields: add ? [work, completionField, moreOptions] : [...workFields, completionField, branch.el],
    /** 등록: 일하는 방식 머리에 단추를 붙일 자리 */
    actions,
    retriesField: h('label', { class: 'field inline' }, h('span', null, '구현 재시도 (0~10번)'), retries),
    /** 등록: 추정이나 제안으로 일하는 방식을 채운다 (길드장이 고친 칸도 덮어씀) */
    apply(f: WorkFill, from: string, noteItems: Child): void {
      setup.value = f.setupCommand ?? '';
      checks.set(f.checks);
      devCmd.value = f.devServer?.command ?? '';
      devUrl.value = autoUrl = f.devServer?.url ?? '';
      appCmd.value = f.desktopApp?.command ?? '';
      whys = {
        setup: new Map(f.setupWhy ? [[setup.value.trim(), f.setupWhy]] : []),
        check: new Map(f.checks.flatMap((c) => (c.why ? [[c.command.trim(), c.why] as [string, string]] : []))),
        dev: new Map(f.devServer && f.devServerWhy ? [[f.devServer.command.trim(), f.devServerWhy]] : []),
      };
      desktopSeen = f.desktop ?? null;
      origin = from;
      edited = false;
      replace(notes, noteItems);
      refresh();
    },
    /** 등록: 진행 상황이나 실패 한 줄 (비우면 지움) */
    setStatus(text: string, bad = false): void {
      status.textContent = text;
      status.classList.toggle('bad', bad);
    },
    fill(c: ProjectConfig): void {
      setup.value = c.setupCommand ?? '';
      checks.set(c.checks);
      devCmd.value = c.devServer?.command ?? '';
      devUrl.value = autoUrl = c.devServer?.url ?? '';
      appCmd.value = c.desktopApp?.command ?? '';
      completion.value = c.completion;
      retries.value = String(c.maxImplRetries);
    },
    /** 화면의 값 → 설정 일부 (재시도 칸은 고치기에서만) */
    read(withRetries: boolean): Record<string, unknown> {
      let checkList: CheckRow[] = [];
      try {
        checkList = readCheckRows(checks.rows());
      } catch (e) {
        fail(errorText(e), checks.el.querySelector<HTMLElement>('[data-check-command]') ?? undefined);
      }
      const dc = devCmd.value.trim();
      const du = devUrl.value.trim();
      if (dc && !du) fail('웹 화면 주소를 적으세요 (예: http://localhost:5199/)', devUrl);
      if (!dc && du) fail('웹 화면 주소만 있고 개발 서버 명령이 없습니다. 명령을 적거나 주소를 비우세요', devCmd);
      const bad = branch.problem();
      if (bad) fail(`브랜치 이름: ${bad}`, undefined, moreOptions);
      const out: Record<string, unknown> = {
        setupCommand: setup.value.trim() || null,
        checks: checkList,
        devServer: dc ? { command: dc, url: du } : null,
        desktopApp: appCmd.value.trim() ? { command: appCmd.value.trim() } : null,
        completion: completion.value,
        branch: branch.read(),
      };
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

/** 거래처 설정의 접힌 "고급" 칸: 역할 배정·모델·시간 제한 (2026-12-06 길드장 결정) */
export function advancedForm() {
  const roleSel = Object.fromEntries(
    ROLE_TEXT.map(([role]) => [
      role,
      h(
        'select',
        { class: 'input', dataset: { role } },
        AGENTS.filter((a) => role !== 'implement' || WRITERS.includes(a)).map((a) => h('option', { value: a }, agentText(a))),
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
  const rolesText = (x: Roles) => `${agentText(x.design)} 설계 · ${agentText(x.implement)} 구현 · ${agentText(x.verify)} 감정`;
  const roleNote = h('small', { class: 'hint', dataset: { roleNote: '' } });
  const readRoles = (): Roles => ({ design: roleSel.design.value, implement: roleSel.implement.value, verify: roleSel.verify.value });
  const showRoleNote = () => {
    const r = readRoles();
    const notes: string[] = [];
    // 시험해 지나간 조합은 알리기만, 시험하지 않은 조합과 스스로 감정은 경고
    let warn = false;
    if (isTestedRoles(r)) notes.push('기본 조합은 아니지만 실제 에이전트로 한 번 시험해 머지까지 지나간 조합입니다.');
    else if (!isDefaultRoles(r)) {
      notes.push(`실제 에이전트로 시험하지 않은 조합입니다. 시험한 조합은 기본 조합(${rolesText(DEFAULT_ROLES)})${TESTED_ROLES.map((t) => `, ${rolesText(t)}`).join('')}입니다.`);
      warn = true;
    }
    if (r.verify === r.implement) {
      notes.push(`${withSubject(agentText(r.verify))} 만든 것을 스스로 감정하게 됩니다.`);
      warn = true;
    }
    // agy 쓰기 모드의 제약 (S11): 명령은 샌드박스 안에서만, 네트워크 없음. 밖을 건드리면 실행이 그 자리에서 끝난다
    if (r.implement === 'antigravity') notes.push(`${withSubject(agentText('antigravity'))} 구현하면 명령이 샌드박스 안에서만 돌아 인터넷을 쓰지 못합니다(새 패키지 설치 불가, 설치 명령은 앱이 미리 돌림).`);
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
    h('small', { class: 'hint' }, '고른 에이전트는 그 직무 길드원의 이름표 옆에 보입니다 (예: 엘린 · Codex).'),
    h('div', { class: 'adv-title' }, '모델'),
    h('div', { class: 'adv-grid' }, AGENTS.map((a) => h('label', { class: 'field' }, h('span', null, agentText(a)), models[a]))),
    h('small', { class: 'hint' }, '각 CLI가 받는 모델 이름을 그대로 적습니다. 이름이 틀리면 그 작업이 실패합니다.'),
    h('div', { class: 'adv-title' }, '시간 제한'),
    h(
      'div',
      { class: 'adv-grid' },
      TIME_LIMITS.map(([k, text, unit]) => h('label', { class: 'field inline' }, h('span', null, text), times[k], h('small', { class: 'hint' }, unit === 60 ? '분' : '초'))),
    ),
    h('small', { class: 'hint' }, '설계·구현·감정은 에이전트를 한 번 부를 때마다, 검사·설치는 명령 하나마다 적용합니다. 검사가 넘기면 불합격으로 보고, 에이전트나 설치 명령이 넘기면 그 단계가 멈추고 길드장을 부릅니다.'),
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
