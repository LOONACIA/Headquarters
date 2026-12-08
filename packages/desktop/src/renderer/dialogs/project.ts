// 거래처 등록과 설정 고치기·지우기 창.
import type { Project } from '@hq/core';
import type { ProjectDraft, RunSummary } from '@hq/service/protocol';
import { api } from '../api.js';
import { errorText, h } from '../dom.js';
import { icon } from '../pixel/view.js';
import { type Toast, ask, modal } from './modal.js';
import { detectedOrigin, projectForm, advancedForm } from './project-form.js';

/** 거래처 등록: 폴더를 고르면 저장소 파일만 보고 일하는 방식을 바로 채우고, 전략가의 설정 제안은 단추로 (2026-12-07 길드장 결정) */
export function openAddProject(onAdded: (p: Project) => void, toast: Toast): void {
  let draft: ProjectDraft | null = null;
  const form = projectForm({ mode: 'add' });
  const pathText = h('div', { class: 'mono path' }, '아직 고르지 않았습니다');
  const pick = h('button', { class: 'btn', type: 'button' }, icon('folder'), '저장소 폴더 고르기') as HTMLButtonElement;
  const id = h('input', { class: 'input mono', placeholder: '영어 소문자, 숫자, -' }) as HTMLInputElement;
  const suggest = h(
    'button',
    { class: 'btn small', type: 'button', disabled: true, title: '전략가가 README·CI 설정·코드를 읽고 더 정확히 채웁니다 (Claude Code, 1~3분, 사용 한도를 조금 씀). 데스크톱 앱 실행 명령은 이 제안으로 받습니다' },
    icon('compass'),
    '전략가에게 설정 제안 받기',
  ) as HTMLButtonElement;
  form.actions.append(suggest);
  const add = h('button', { class: 'btn primary', type: 'button', disabled: true }, '등록') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const fields = h('div', { class: 'fields' }, h('label', { class: 'field' }, h('span', null, '거래처 ID'), id), ...form.fields);
  const dlg = modal(
    '거래처(대상 저장소) 등록',
    h('div', { class: 'dialog-body' }, h('p', { class: 'hint' }, '길드가 일할 git 저장소를 고르세요. 의뢰마다 따로 만든 작업 사본에서 일하고, 결재한 것만 기본 브랜치에 머지합니다.'), h('div', { class: 'folder-row' }, pick, pathText), fields),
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
        form.setStatus(`이미 등록된 거래처입니다: ${draft.existing}`, true);
        add.disabled = true;
        suggest.disabled = true;
        return;
      }
      form.setStatus('');
      const d = draft.detected;
      if (d) form.apply(d, detectedOrigin(d), d.notes.length ? h('ul', null, d.notes.map((x) => h('li', null, x))) : null);
      add.disabled = false;
      suggest.disabled = false;
    } catch (e) {
      toast('error', errorText(e));
    }
  };
  suggest.onclick = async () => {
    if (!draft) return;
    const repoPath = draft.repoPath;
    suggest.disabled = true;
    suggest.classList.add('busy');
    form.setStatus('전략가가 저장소를 읽는 중입니다 (1~3분)… 기다리는 동안 그대로 등록해도 됩니다.');
    try {
      const r = await api.call('projects.suggest', { repoPath });
      // 기다리는 동안 다른 폴더를 골랐으면 버린다
      if (draft?.repoPath !== repoPath) return;
      if (!r.ok) {
        form.setStatus(`제안을 받지 못했습니다: ${r.error} (채워 둔 값은 그대로입니다)`, true);
        return;
      }
      const sg = r.suggestion;
      form.apply(sg, `전략가가 저장소를 읽고 제안${sg.model ? ` (${sg.model})` : ''}`, [sg.notes ? h('p', null, sg.notes) : null, sg.dropped.length ? h('p', { class: 'hint' }, `뺀 항목: ${sg.dropped.join('; ')}`) : null]);
      form.setStatus('');
    } catch (e) {
      form.setStatus(errorText(e), true);
    } finally {
      suggest.disabled = draft?.existing !== null;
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
  const form = projectForm({ mode: 'edit', branch: project.config.branch, repoPath: project.repoPath });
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
