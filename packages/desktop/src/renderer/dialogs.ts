// 대화 상자: 새 의뢰, 거래처(프로젝트) 등록.
import type { Project, Run } from '@hq/core';
import type { ProjectDraft } from '../shared/rpc.js';
import { api } from './api.js';
import { errorText, h, replace } from './dom.js';
import { icon } from './pixel/view.js';
import { agentName } from './skin.js';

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

export function openNewRun(projects: Project[], current: string | null, onCreated: (run: Run) => void, toast: Toast): void {
  if (!projects.length) {
    toast('warn', '먼저 거래처(대상 저장소)를 등록하세요');
    return;
  }
  const select = h('select', { class: 'input' }, projects.map((p) => h('option', { value: p.id, selected: p.id === current }, `${p.name} (${p.id})`))) as HTMLSelectElement;
  const goal = h('textarea', { class: 'input', rows: 6, placeholder: '예: 장바구니 화면에 쿠폰 제거 버튼을 추가해 줘. 누르면 할인이 0원이 되고 총액이 바로 바뀌어야 한다.' }) as HTMLTextAreaElement;
  const info = h('p', { class: 'hint' });
  const showRoles = () => {
    const p = projects.find((x) => x.id === select.value);
    if (!p) return;
    const r = p.config.roles;
    replace(info, `전략가 ${agentName(r.design)} → 대장장이 ${agentName(r.implement)} → 감정사 ${agentName(r.verify)} · 검사 ${p.config.checks.map((c) => c.name).join(', ') || '없음'}${p.config.devServer ? ' · 개발 서버 있음 (E2E)' : ''}`);
  };
  select.onchange = showRoles;
  showRoles();
  const submit = h('button', { class: 'btn primary', type: 'button' }, icon('pin'), '게시판에 붙이기') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const dlg = modal('새 의뢰', h('div', { class: 'dialog-body' }, h('label', { class: 'field' }, h('span', null, '거래처'), select), info, h('label', { class: 'field' }, h('span', null, '의뢰 내용 (목표)'), goal)), h('div', { class: 'buttons' }, submit, close));
  close.onclick = () => dlg.close();
  submit.onclick = async () => {
    if (!goal.value.trim()) {
      goal.focus();
      return;
    }
    submit.disabled = true;
    try {
      const run = await api.call('runs.create', { projectId: select.value, goal: goal.value.trim() });
      dlg.close();
      toast('info', `의뢰를 접수했습니다: ${run.id}`);
      onCreated(run);
    } catch (e) {
      toast('error', errorText(e));
      submit.disabled = false;
    }
  };
  goal.focus();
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

export function openAddProject(onAdded: (p: Project) => void, toast: Toast): void {
  let draft: ProjectDraft | null = null;
  const pathText = h('div', { class: 'mono path' }, '아직 고르지 않았습니다');
  const pick = h('button', { class: 'btn', type: 'button' }, icon('folder'), '저장소 폴더 고르기') as HTMLButtonElement;
  const id = h('input', { class: 'input mono', placeholder: '영어 소문자, 숫자, -' }) as HTMLInputElement;
  const setup = h('input', { class: 'input mono', placeholder: '예: npm ci (없으면 비움)' }) as HTMLInputElement;
  const checks = h('textarea', { class: 'input mono', rows: 3, placeholder: 'test=npm test\nbuild=npm run build' }) as HTMLTextAreaElement;
  const devCmd = h('input', { class: 'input mono', placeholder: '예: npm run dev -- --port 5199 --strictPort (없으면 비움)' }) as HTMLInputElement;
  const devUrl = h('input', { class: 'input mono', placeholder: '예: http://127.0.0.1:5199' }) as HTMLInputElement;
  const completion = h('select', { class: 'input' }, h('option', { value: 'merge' }, '로컬 머지 (보상 수령)'), h('option', { value: 'pr' }, 'PR 만들기 (납품)')) as HTMLSelectElement;
  const suggest = h('button', { class: 'btn', type: 'button', disabled: true }, icon('compass'), '엘린에게 설정 제안 받기') as HTMLButtonElement;
  const notes = h('div', { class: 'hint' });
  const add = h('button', { class: 'btn primary', type: 'button', disabled: true }, '등록') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const fields = h(
    'div',
    { class: 'fields' },
    h('label', { class: 'field' }, h('span', null, '거래처 ID'), id),
    h('div', { class: 'suggest-row' }, suggest, notes),
    h('label', { class: 'field' }, h('span', null, '설치 명령 (worktree를 만든 뒤 한 번)'), setup),
    h('label', { class: 'field' }, h('span', null, '정해진 검사 (한 줄에 이름=명령)'), checks),
    h('label', { class: 'field' }, h('span', null, 'E2E 개발 서버 명령'), devCmd),
    h('label', { class: 'field' }, h('span', null, 'E2E 개발 서버 주소'), devUrl),
    h('label', { class: 'field' }, h('span', null, '완료 방식'), completion),
  );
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
      setup.value = sg.setupCommand ?? '';
      checks.value = sg.checks.map((c) => `${c.name}=${c.command}`).join('\n');
      devCmd.value = sg.devServer?.command ?? '';
      devUrl.value = sg.devServer?.url ?? '';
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
      const devServer = devCmd.value.trim() ? { command: devCmd.value.trim(), url: devUrl.value.trim() } : null;
      const project = await api.call('projects.add', {
        repoPath: draft.repoPath,
        id: id.value.trim(),
        config: { setupCommand: setup.value.trim() || null, checks: parseChecks(checks.value), devServer, completion: completion.value },
      });
      dlg.close();
      toast('info', `거래처를 등록했습니다: ${project.name}`);
      onAdded(project);
    } catch (e) {
      toast('error', errorText(e));
      add.disabled = false;
    }
  };
}

export async function openAgentsCheck(toast: Toast): Promise<void> {
  const body = h('div', { class: 'dialog-body' }, h('p', { class: 'hint' }, '길드원(에이전트 CLI) 상태를 확인하는 중…'));
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const dlg = modal('길드원 상태', body, h('div', { class: 'buttons' }, close));
  close.onclick = () => dlg.close();
  try {
    const [list, info] = await Promise.all([api.call('agents.check', {}), api.call('app.info', {})]);
    replace(
      body,
      h(
        'table',
        { class: 'grid' },
        h('tbody', null, list.map((a) => h('tr', null, h('td', null, agentName(a.agent)), h('td', { class: 'mono' }, a.agent), h('td', null, icon(a.ok ? 'ok' : 'fail')), h('td', { class: 'mono' }, a.version ?? a.error ?? '')))),
      ),
      h('p', { class: 'hint' }, `앱 ${info.version} · 데이터 ${info.home} · 동시 진행 ${info.concurrency}건${info.fakeAgents ? ' · 가짜 길드원 모드' : ''}`),
    );
  } catch (e) {
    toast('error', errorText(e));
  }
}
