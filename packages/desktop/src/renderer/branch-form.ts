// 브랜치 이름 규칙 고르기: 길드 설정(모든 거래처의 기본)과 거래처 설정(길드 설정 따르기 또는 따로)이 함께 쓴다.
import { BRANCH_PREFIX_TEXT, describeNaming, namingExample, namingProblem, type BranchNaming, type BranchPrefixMode } from '@hq/core/branch';
import { api } from './api.js';
import { errorText, h, replace } from './dom.js';

export interface BranchForm {
  el: HTMLElement;
  /** 고른 규칙. 거래처에서 "길드 설정 따르기"면 null */
  read(): BranchNaming | null;
  /** 저장할 수 없는 이유 (user·custom인데 접두사가 비었거나 규칙에 맞지 않음) */
  problem(): string | null;
  /** 저장한 값과 다른지 */
  changed(): boolean;
}

const MODES: BranchPrefixMode[] = ['ai', 'user', 'custom', 'none'];
const MODE_HINT: Record<BranchPrefixMode, string> = {
  ai: '엘린이 설계하면서 작업 종류(feat, fix, docs …)를 고릅니다. 저장소에서 이미 쓰는 접두사가 있으면 그 관례를 따릅니다.',
  user: 'GitHub 로그인이나 git 사용자 이름(영어)을 접두사로 씁니다. 여럿이 쓰는 저장소에서 누구 브랜치인지 보입니다.',
  custom: '정한 접두사를 늘 씁니다. /로 단계를 나눌 수 있습니다 (예: team/gildong).',
  none: '접두사 없이 이름만 씁니다. 사람이 만든 브랜치와 이름이 겹치면 끝에 -2를 붙입니다.',
};

let seq = 0;

/**
 * guild를 주면 거래처 설정: "길드 설정 따르기"를 고를 수 있다 (guild는 Promise여도 됨).
 * repoPath를 주면 사용자 이름을 그 저장소의 git 설정에서도 찾는다.
 */
export function branchNamingForm(o: { initial: BranchNaming | null; guild?: Promise<BranchNaming> | BranchNaming; repoPath?: string }): BranchForm {
  const id = `branch-${++seq}`;
  const start: BranchNaming = o.initial ?? { prefix: 'ai', value: '', date: false };
  let follow = o.guild !== undefined && o.initial === null;
  let mode: BranchPrefixMode = start.prefix;
  const userValue = h('input', { class: 'input mono small-input', placeholder: 'gildong', spellcheck: false, value: start.prefix === 'user' ? start.value : '', dataset: { branchValue: 'user' } }) as HTMLInputElement;
  const customValue = h('input', { class: 'input mono small-input', placeholder: 'hq', spellcheck: false, value: start.prefix === 'custom' ? start.value : '', dataset: { branchValue: 'custom' } }) as HTMLInputElement;
  const date = h('input', { type: 'checkbox', checked: start.date, dataset: { branchDate: '' } }) as HTMLInputElement;
  const found = h('span', { class: 'hint branch-found' });
  const detect = h('button', { class: 'btn small', type: 'button', title: 'GitHub 로그인(gh)이나 git 사용자 이름에서 찾습니다' }, '찾기') as HTMLButtonElement;
  const preview = h('div', { class: 'branch-preview mono', dataset: { branchPreview: '' } });
  const modeHint = h('p', { class: 'hint' });
  const followText = h('span', { class: 'hint' }, '불러오는 중…');
  let guild: BranchNaming | null = null;

  const current = (): BranchNaming => ({ prefix: mode, value: mode === 'user' ? userValue.value.trim() : mode === 'custom' ? customValue.value.trim() : '', date: date.checked });
  const problem = (): string | null => (follow ? null : namingProblem(current()));

  const radio = (value: string, checked: boolean, onPick: () => void) => {
    const r = h('input', { type: 'radio', name: id, value, checked }) as HTMLInputElement;
    r.onchange = () => r.checked && onPick();
    return r;
  };

  const own = h('div', { class: 'branch-own' });
  const sync = () => {
    own.classList.toggle('off', follow);
    for (const el of own.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) el.disabled = follow;
    userValue.disabled ||= mode !== 'user';
    customValue.disabled ||= mode !== 'custom';
    detect.disabled ||= mode !== 'user';
    modeHint.textContent = follow ? '' : MODE_HINT[mode];
    if (follow) {
      replace(preview, guild ? `예: ${namingExample(guild)}` : '');
      preview.classList.remove('bad');
      return;
    }
    const p = problem();
    preview.classList.toggle('bad', p !== null);
    replace(preview, p ?? `예: ${namingExample(current())}${mode === 'ai' ? '  (종류는 의뢰마다 다름)' : ''}`);
  };

  const findUser = async (quiet: boolean) => {
    detect.disabled = true;
    replace(found, '찾는 중…');
    try {
      const r = await api.call('app.detectUserName', o.repoPath ? { repoPath: o.repoPath } : {});
      if (r) {
        userValue.value = r.value;
        replace(found, r.source === 'github' ? 'GitHub 로그인에서 찾음' : 'git 사용자 이름에서 찾음');
      } else replace(found, quiet ? '' : '찾지 못했습니다. 영어로 적어 주세요');
    } catch (e) {
      replace(found, errorText(e));
    } finally {
      sync();
    }
  };

  const lower = (input: HTMLInputElement) => {
    input.oninput = () => {
      const pos = input.selectionStart;
      const v = input.value.toLowerCase();
      if (v !== input.value) {
        input.value = v;
        if (pos !== null) input.setSelectionRange(pos, pos);
      }
      sync();
    };
  };
  lower(userValue);
  lower(customValue);
  date.onchange = sync;
  detect.onclick = () => void findUser(false);

  const pick = (m: BranchPrefixMode) => () => {
    mode = m;
    if (m === 'user' && !userValue.value.trim()) void findUser(true);
    sync();
    (m === 'user' ? userValue : m === 'custom' ? customValue : null)?.focus();
  };
  replace(
    own,
    h(
      'div',
      { class: 'branch-modes' },
      MODES.map((m) =>
        h(
          'label',
          { class: 'branch-mode', dataset: { branchMode: m } },
          radio(m, m === mode, pick(m)),
          ` ${BRANCH_PREFIX_TEXT[m]}`,
          m === 'user' ? [' ', userValue, ' ', detect, ' ', found] : m === 'custom' ? [' ', customValue] : null,
        ),
      ),
    ),
    h('label', { class: 'branch-date' }, date, ' 날짜 붙이기 (예: 20261206-)'),
  );

  const followRow =
    o.guild !== undefined
      ? h(
          'div',
          { class: 'branch-follow' },
          h('label', { dataset: { branchFollow: 'guild' } }, radio('follow', follow, () => ((follow = true), sync())), ' 길드 설정 따르기 ', followText),
          h('label', { dataset: { branchFollow: 'own' } }, radio('own', !follow, () => ((follow = false), sync())), ' 이 거래처만 따로 정하기'),
        )
      : null;
  // 거래처 설정의 두 줄(따르기/따로)과 접두사 고르기는 서로 다른 radio 묶음
  if (followRow) for (const r of followRow.querySelectorAll<HTMLInputElement>('input[type=radio]')) r.name = `${id}-follow`;

  if (o.guild !== undefined) {
    void Promise.resolve(o.guild).then(
      (g) => {
        guild = g;
        replace(followText, `— ${describeNaming(g)}`);
        sync();
      },
      () => replace(followText, ''),
    );
  }

  const el = h('div', { class: 'field branch-field' }, h('span', null, '브랜치 이름'), followRow, own, preview, modeHint);
  sync();
  const initialJson = JSON.stringify(o.initial);
  return {
    el,
    read: () => (follow ? null : current()),
    problem,
    changed: () => JSON.stringify(follow ? null : current()) !== initialJson,
  };
}
