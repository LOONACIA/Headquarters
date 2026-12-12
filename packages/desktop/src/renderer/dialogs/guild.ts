// 길드 설정(창을 닫으면, 동시 진행, 사용 한도 넘기기, 브랜치 이름, Codex 샌드박스, 에이전트 스킬)과 에이전트 상태 창.
import type { HqSkillTarget, HqSkillTargetStatus } from '@hq/core';
import { describeNaming } from '@hq/core/branch';
import type { CodexSandboxSetting, CodexSandboxView } from '@hq/service/protocol';
import { api, type CloseAction } from '../api.js';
import { branchNamingForm } from '../branch-form.js';
import { errorText, h, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import { agentText } from '../../shared/labels.js';
import { AGENTS } from '../../shared/agents.js';
import { setUsage, usageTable } from '../usage-view.js';
import { type Toast, modal } from './modal.js';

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

/** 스킬을 설치하는 곳의 이름 (Codex와 Antigravity는 같은 폴더를 읽어 한 곳) */
export const SKILL_TARGET_TEXT: Readonly<Record<HqSkillTarget, string>> = { claude: 'Claude Code', agents: 'Codex·Antigravity' };

/** 길드 설정에 보여 줄 스킬 상태(한 곳)와 쓸 수 있는 버튼 */
export function skillSummary(s: Pick<HqSkillTargetStatus, 'state' | 'file' | 'error'>): { text: string; bad: boolean; install: string | null; uninstall: boolean } {
  if (s.state === 'unreadable') return { text: `${s.error ?? `스킬 파일을 읽지 못했습니다: ${s.file}`} · 건드리지 않습니다`, bad: true, install: null, uninstall: false };
  if (s.state === 'missing') return { text: '설치하지 않았습니다.', bad: false, install: '설치', uninstall: false };
  if (s.state === 'current') return { text: `설치됨: ${s.file}`, bad: false, install: null, uninstall: true };
  if (s.state === 'outdated') return { text: `설치됨 · 앱의 스킬 글과 달라 업데이트가 필요합니다: ${s.file}`, bad: true, install: '업데이트', uninstall: true };
  return { text: `같은 이름의 다른 스킬이 있어 건드리지 않습니다: ${s.file}`, bad: true, install: null, uninstall: false };
}

/** 길드 설정 (앱 전체): 동시에 진행할 의뢰 수, 사용 한도 넘기기, 브랜치 이름, Codex 샌드박스, 에이전트 스킬 */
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
  // 창을 닫으면 (떼어 돈 엔진일 때만, 설계 결정 60): 주 프로세스의 설정이라 못 읽으면 칸을 빼고 연다
  const prefs = await api.windowPrefs().catch(() => null);
  const closeSel = h(
    'select',
    { class: 'input', id: 'close-action' },
    h('option', { value: 'tray' }, '트레이로 (앱만 닫고 엔진은 트레이에 남음)'),
    h('option', { value: 'quit' }, '종료 (앱과 엔진을 함께 끔)'),
  ) as HTMLSelectElement;
  closeSel.value = prefs?.closeAction ?? 'tray';
  const closeRows = prefs?.detached
    ? [
        h('div', { class: 'fields' }, h('label', { class: 'field inline' }, h('span', null, '창을 닫으면'), closeSel)),
        h(
          'p',
          { class: 'hint' },
          '엔진은 트레이 아이콘으로 길드 본부와 따로 돕니다. 트레이로는 길드 본부만 닫고 엔진은 트레이에 남아 의뢰를 계속 진행합니다. 트레이 아이콘을 누르면 다시 열립니다. 종료는 길드 본부와 엔진을 함께 끄고, 진행 중이던 의뢰는 다음에 열 때 이어 갑니다. 트레이 아이콘의 메뉴에서 "끄기"를 골라도 함께 꺼집니다.',
        ),
      ]
    : [];
  let handover;
  try {
    handover = await api.call('app.limitHandover', {});
  } catch (e) {
    toast('error', errorText(e));
    return;
  }
  const handoverOn = h('input', { type: 'checkbox', id: 'limit-handover', checked: handover.enabled }) as HTMLInputElement;
  const owners = AGENTS.map((a) => ({ agent: a, box: h('input', { type: 'checkbox', checked: handover.ownerAgents.includes(a), dataset: { ownerAgent: a } }) as HTMLInputElement }));
  const syncOwners = () => owners.forEach((o) => (o.box.disabled = !handoverOn.checked));
  handoverOn.onchange = syncOwners;
  syncOwners();
  const sandbox = h('select', { class: 'input', id: 'codex-sandbox', disabled: true }, ...SANDBOX_OPTIONS.map(([v, label]) => h('option', { value: v }, label))) as HTMLSelectElement;
  const sandboxState = h('p', { class: 'hint', id: 'codex-sandbox-state' }, 'Codex 샌드박스를 확인하는 중…');
  const recheck = h('button', { class: 'btn', type: 'button', disabled: true }, '다시 점검') as HTMLButtonElement;
  let sandboxView: CodexSandboxView | null = null;
  const showSandbox = (v: CodexSandboxView | null) => {
    sandboxView = v;
    if (!v) {
      replace(sandboxState, '가짜 에이전트 모드에서는 Codex 샌드박스를 쓰지 않습니다.');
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
  // 에이전트 스킬: 설치하는 곳마다 한 줄. 버튼은 바로 적용 (저장과 따로)
  const skillRows = h('div', { class: 'skill-rows', id: 'hq-skill' }, h('p', { class: 'hint' }, '에이전트 스킬을 확인하는 중…'));
  const skillButtons: HTMLButtonElement[] = [];
  const skillNotes = new Map<HqSkillTarget, HTMLElement>();
  const showSkills = (list: HqSkillTargetStatus[]) => {
    skillButtons.length = 0;
    skillNotes.clear();
    replace(
      skillRows,
      ...list.map((s) => {
        const sum = skillSummary(s);
        const name = SKILL_TARGET_TEXT[s.target];
        const install = h('button', { class: 'btn', type: 'button', 'data-skill-install': s.target }, sum.install ?? '설치') as HTMLButtonElement;
        const remove = h('button', { class: 'btn', type: 'button', 'data-skill-uninstall': s.target }, '제거') as HTMLButtonElement;
        install.hidden = !sum.install;
        remove.hidden = !sum.uninstall;
        install.onclick = () => skillCall('skill.install', s.target, `${name} 스킬 "hq"를 ${sum.install === '업데이트' ? '업데이트' : '설치'}했습니다. 새 세션부터 씁니다`);
        remove.onclick = () => skillCall('skill.uninstall', s.target, `${name} 스킬 "hq"를 제거했습니다`);
        skillButtons.push(install, remove);
        // 단추가 실패하면 이 줄의 안내를 오류로 바꿔 쓴다 (쌓이지 않게, 어느 곳의 오류인지 보이게)
        const note = h('p', { class: sum.bad ? 'hint bad' : 'hint', 'data-skill-note': s.target }, sum.text);
        skillNotes.set(s.target, note);
        return h(
          'div',
          { class: 'skill-row', 'data-skill-target': s.target, 'data-state': s.state },
          h('div', { class: 'fields' }, h('div', { class: 'field inline' }, h('span', null, `${name} 스킬`), install, remove)),
          note,
        );
      }),
    );
  };
  const skillFailed = (target: HqSkillTarget, e: unknown) => {
    for (const b of skillButtons) b.disabled = false;
    const note = skillNotes.get(target);
    if (!note) return void toast('error', errorText(e));
    note.className = 'hint bad';
    replace(note, errorText(e));
  };
  const skillCall = (method: 'skill.install' | 'skill.uninstall', target: HqSkillTarget, done: string) => {
    for (const b of skillButtons) b.disabled = true;
    api.call(method, { target }).then((list) => {
      showSkills(list);
      toast('info', done);
    }, (e: unknown) => skillFailed(target, e));
  };
  api.call('skill.status', {}).then(showSkills, (e: unknown) => replace(skillRows, h('p', { class: 'hint bad' }, errorText(e))));
  const save = h('button', { class: 'btn primary', type: 'button' }, '저장') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const dlg = modal(
    '길드 설정',
    h(
      'div',
      { class: 'dialog-body' },
      ...closeRows,
      h('div', { class: 'fields' }, h('label', { class: 'field inline' }, h('span', null, '동시에 진행할 의뢰'), limit)),
      h(
        'p',
        { class: 'hint' },
        '길드원이 일하는 의뢰의 수입니다. 결재를 기다리는 의뢰는 세지 않습니다. 제한을 넘는 의뢰는 게시판에서 "순서 대기"로 기다렸다가 자리가 나면 시작합니다. 에이전트의 사용 한도를 아끼고 싶을 때 제한하세요.',
      ),
      h('p', { class: 'hint' }, '같은 거래처의 의뢰가 함께 감정할 때 E2E 개발 서버는 같은 주소라서 차례로 씁니다. 그 밖에 검사 명령이 고정된 포트나 파일을 함께 쓰는 거래처라면 제한하는 편이 안전합니다.'),
      h('div', { class: 'fields' }, h('div', { class: 'field inline check-field' }, h('span', null, '사용 한도에 걸리면'), h('label', null, handoverOn, ' 다른 에이전트가 이어받음'))),
      h('div', { class: 'fields' }, h('div', { class: 'field inline check-field', id: 'owner-agents' }, h('span', null, '길드장이 직접 쓰는 에이전트'), ...owners.map((o) => h('label', null, o.box, ` ${agentText(o.agent)}`)))),
      h(
        'p',
        { class: 'hint' },
        '길드원이 쓰던 에이전트가 사용 한도에 걸리면 한도가 풀리기를 기다리지 않고 다른 에이전트가 같은 일을 새로 이어받습니다. 길드원은 그대로이고 이름표 옆의 에이전트만 바뀌며, 그 의뢰가 끝날 때까지 바뀐 에이전트로 일합니다. 구현한 에이전트는 감정을 넘겨받지 않고, 감정하던 에이전트는 구현을 넘겨받지 않습니다. 넘겨받을 에이전트가 없으면 그 길드원이 여관에서 쉽니다. 길드장이 직접 쓰는 에이전트는 사용률이 80% 아래일 때만 넘겨받아, 길드장이 쓸 몫을 남깁니다.',
      ),
      h('div', { class: 'fields', id: 'guild-branch' }, branch.el),
      h('p', { class: 'hint' }, '거래처 설정에서 따로 정하지 않은 거래처는 이 규칙을 씁니다. 새로 붙이는 의뢰부터 적용되고, 설계 결재에서 이름을 고칠 수 있습니다.'),
      h('div', { class: 'fields' }, h('label', { class: 'field inline' }, h('span', null, 'Codex 샌드박스'), sandbox, recheck)),
      sandboxState,
      h(
        'p',
        { class: 'hint' },
        '대장장이(Codex)가 실행하는 명령을 가두는 방식입니다. MXC는 관리자 승인 없이 되고 Windows 11 24H2 이상이 필요합니다. elevated는 관리자 승인을 받아 한 번 설치해야 합니다. 둘 다 작업 폴더 밖에 쓰지 못하게 하고, 로그인 정보 같은 비밀 경로를 읽지 못하게 막습니다.',
      ),
      skillRows,
      h(
        'p',
        { class: 'hint' },
        '에이전트 세션에서 "이 일은 HQ에 맡겨"라고 하면 그 세션이 의뢰를 붙이고, 결재를 기다리게 되면 알려 줍니다. 진행은 이 앱이 하고 결재는 언제나 이 앱에서 합니다. 새 세션부터 적용되고, HQ가 띄운 에이전트는 쓰지 못하게 막혀 있습니다. Codex와 Antigravity는 같은 폴더의 스킬을 읽어 함께 설치됩니다. 두 에이전트는 샌드박스 밖에서 hq를 실행하도록 승인을 요청합니다.',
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
      if (prefs?.detached && closeSel.value !== prefs.closeAction) await api.setCloseAction(closeSel.value as CloseAction);
      const r = await api.call('app.setConcurrency', { concurrency: limit.value ? Number(limit.value) : null });
      const naming = branch.changed() ? await api.call('app.setBranchNaming', { naming: branch.read() ?? { prefix: 'ai', value: '', date: false } }) : null;
      const handed = await api.call('app.setLimitHandover', { settings: { enabled: handoverOn.checked, ownerAgents: owners.filter((o) => o.box.checked).map((o) => o.agent) } });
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
      toast('info', `동시 진행: ${concurrencyText(r.concurrency)} · 한도 넘기기: ${handed.enabled ? '켬' : '끔'}${naming ? ` · 브랜치 이름: ${describeNaming(naming)}` : ''}${sandboxText}`);
    } catch (e) {
      toast('error', errorText(e));
      replace(save, '저장');
      save.disabled = false;
    }
  };
}

export async function openAgentsCheck(toast: Toast): Promise<void> {
  const body = h('div', { class: 'dialog-body' }, h('p', { class: 'hint' }, '에이전트 CLI 상태를 확인하는 중…'));
  const usageBox = h('div', { id: 'usage-box' }, h('p', { class: 'hint' }, '구독 사용량을 읽는 중…'));
  const refresh = h('button', { class: 'btn small', type: 'button', id: 'usage-refresh', title: '세 에이전트의 구독 사용량을 지금 다시 읽습니다 (토큰을 쓰지 않음)' }, '다시 확인') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const dlg = modal('에이전트 상태', body, h('div', { class: 'buttons' }, close));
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
        h('tbody', null, list.map((a) => h('tr', null, h('td', null, agentText(a.agent)), h('td', { class: 'mono' }, a.agent), h('td', null, icon(a.ok ? 'ok' : 'fail')), h('td', { class: 'mono' }, a.version ?? a.error ?? '')))),
      ),
      h('div', { class: 'usage-head' }, h('h4', null, '구독 사용량'), refresh),
      usageBox,
      h('p', { class: 'hint' }, '직접 쓰는 Claude Code·Codex와 함께 쓰는 구독의 사용량입니다. 보여 주기만 하고 진행을 막지는 않습니다. 한도에 걸리면 다른 에이전트가 이어받습니다(길드 설정). 이어받을 에이전트가 없으면 길드원이 여관에서 쉬었다가 이어 갑니다.'),
      // 경로는 mono로: 맑은 고딕은 역슬래시를 ₩로 그린다
      h('p', { class: 'hint' }, `앱 ${info.version} · 데이터 `, h('span', { class: 'mono' }, info.home), ` · 동시 진행 ${concurrencyText(info.concurrency)}${info.fakeAgents ? ' · 가짜 에이전트 모드' : ''}`),
    );
  } catch (e) {
    toast('error', errorText(e));
  }
  await loadUsage(false);
}
