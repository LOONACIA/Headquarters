// 결재 패널: 설계 결재(의뢰서·기준·단계 계획), 최종 결재(어긋남·구현 메모·감정사 메모), 길드장 호출.
import type { Criterion, EscalationAction } from '@hq/core';
import { branchSyntaxProblem, describeNaming } from '@hq/core/branch';
import { ESCALATION_ACTION_TEXT, ESCALATION_KIND_TEXT, escalationAdvice, josa, particle, placeText, retryText, roundsOf } from '../../shared/labels.js';
import { criteriaChanges } from '../../shared/criteria.js';
import type { RunDetail } from '@hq/service/protocol';
import { api } from '../api.js';
import { ask } from '../dialogs.js';
import { errorText, h, replace, type Child } from '../dom.js';
import { markdown } from '../markdown.js';
import { icon } from '../pixel/view.js';
import { memberName } from '../skin.js';
import { type PanelCtx, act, askSubject, decide } from './common.js';
import { tryOutBox } from './tryout.js';
import { resultsList, reportView } from './report.js';

/** 결재 패널을 다시 그릴지 가르는 열쇠. 의뢰마다 달라야 한다 (결재가 없는 의뢰를 고르면 앞 의뢰의 결재 패널을 지워야 하므로) */
export function gateKey(d: RunDetail): string {
  const g = d.gateView;
  if (!g) return `${d.run.id}:${d.gate ?? 'none'}`;
  // 결재 위임을 거둬도 열쇠는 그대로 둔다 (새로 그리면 쓰던 답·메모가 지워진다). 안내 상자는 dropDelegationBox가 뺀다
  if (g.gate === 'design') return `${d.run.id}:design:${g.round}`;
  if (g.gate === 'final') return `${d.run.id}:final:${g.info.head}`;
  return `${d.run.id}:escalation:${g.info.kind}:${d.run.updatedAt}`;
}

/** 위임을 거뒀으면 결재 패널에서 위임 안내만 뺀다. 포커스가 그 안(거두기 단추)에 있었으면 결재 제목으로 옮긴다 */
export function dropDelegationBox(panel: HTMLElement): void {
  const box = panel.querySelector<HTMLElement>('.info-box.delegated');
  if (!box) return;
  const hadFocus = box.contains(document.activeElement);
  const heading = box.closest('section')?.querySelector<HTMLElement>('h3');
  box.remove();
  if (hadFocus && heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

/** 결재 위임 거두기 단추 (결재 패널의 안내 상자, 결재 중이 아닐 때는 의뢰 머리) */
export function revokeDelegationButton(d: RunDetail, ctx: PanelCtx): HTMLButtonElement {
  const revoke = h('button', { class: 'btn small', type: 'button', title: '이 의뢰의 결재를 이제 길드장만 합니다' }, '위임 거두기') as HTMLButtonElement;
  // act()를 쓰지 않는다: act는 결재 패널 전체를 잠그고 성공하면 패널을 새로 그린다고 보는데, 거두기는 안내 상자만 빼므로
  // 잠긴 채 남는다. 단추도 끄지 않는다 (끄면 포커스가 사라진다. 안내 상자를 뺄 때 dropDelegationBox가 결재 제목으로 옮김)
  let busy = false;
  revoke.onclick = async () => {
    if (busy || !(await ask('결재 위임을 거둘까요? 이 의뢰의 결재는 이제 길드장만 합니다.', { ok: '위임 거두기', subject: askSubject(d.run) }))) return;
    busy = true;
    revoke.classList.add('busy');
    try {
      await api.call('runs.revokeDelegation', { runId: d.run.id });
      ctx.toast('info', '결재 위임을 거뒀습니다');
      ctx.refresh();
    } catch (e) {
      ctx.toast('error', errorText(e));
    } finally {
      busy = false;
      revoke.classList.remove('busy');
    }
  };
  return revoke;
}

export function gatePanel(d: RunDetail, ctx: PanelCtx): HTMLElement | null {
  const g = d.gateView;
  // 읽지 못해도 위임한 의뢰면 안내와 거두기는 둔다 (머리는 결재 중이면 거두기를 결재 패널에 맡긴다)
  if (!g) return d.gate ? h('section', { class: 'gate' }, h('h3', null, icon('bell'), '결재'), h('p', null, '결재 정보를 읽지 못했습니다. CLI의 hq status로 확인하세요.'), delegationBox(d, ctx, d.gate)) : null;
  if (g.gate === 'design') return designGate(d, g, ctx);
  if (g.gate === 'final') return finalGate(d, g.info, ctx);
  return escalationGate(d, g.info, g.reason, ctx);
}

type DesignGateView = Extract<NonNullable<RunDetail['gateView']>, { gate: 'design' }>;

function designGate(d: RunDetail, g: DesignGateView, ctx: PanelCtx): HTMLElement {
  const { round, design, previousCriteria: previous } = g;
  const runId = d.run.id;
  const answers = new Map<string, HTMLTextAreaElement>();
  // 브랜치 전체 이름: 의뢰의 규칙대로 만든 이름을 채워 두고, 고치면 저장소에 비춰 본다 (이미 만들었으면 고칠 수 없음)
  const suggested = g.branch.name;
  const branch = h('input', { class: 'input mono', id: 'gate-branch', value: suggested, spellcheck: false, readonly: g.branch.fixed || undefined }) as HTMLInputElement;
  const branchNote = h('div', { class: 'hint branch-note' });
  let branchProblem: string | null = null;
  let checking = 0;
  const feedback = h('textarea', { class: 'input', rows: 3, placeholder: '고칠 점이 있으면 적으세요. 적으면 다시 설계합니다.' }) as HTMLTextAreaElement;
  const approve = h('button', { class: 'btn primary' }, icon('stamp'), '승인 도장') as HTMLButtonElement;
  const revise = h('button', { class: 'btn' }, icon('quill'), '수정 요청') as HTMLButtonElement;
  const cancel = h('button', { class: 'btn danger' }, '의뢰 철회') as HTMLButtonElement;
  const hint = h('p', { class: 'hint' });
  const sync = () => {
    const wantsRevise = feedback.value.trim() !== '' || [...answers.values()].some((t) => t.value.trim() !== '');
    const name = branch.value.trim();
    approve.disabled = wantsRevise || branchProblem !== null || checking > 0;
    revise.disabled = !wantsRevise;
    hint.textContent = wantsRevise ? '답변이나 메모가 있어 다시 설계합니다 (수정 요청).' : '질문은 제안안대로 진행합니다. 승인하면 공방에 의뢰서를 넘깁니다.';
    branch.classList.toggle('bad', branchProblem !== null);
    replace(
      branchNote,
      g.branch.fixed
        ? '이미 만든 브랜치입니다 (설계로 돌아온 의뢰).'
        : branchProblem
          ? h('span', { class: 'bad' }, branchProblem)
          : name === suggested
            ? `규칙: ${describeNaming(g.branch.naming)}`
            : checking
              ? '저장소에서 확인하는 중…'
              : '고친 이름으로 만듭니다.',
    );
  };
  let timer: number | undefined;
  branch.oninput = () => {
    const name = branch.value.trim();
    window.clearTimeout(timer);
    branchProblem = branchSyntaxProblem(name);
    if (!branchProblem && name !== suggested) {
      // 저장소의 브랜치(로컬·원격)와 겹치는지는 백엔드에서
      const n = ++checking;
      timer = window.setTimeout(() => {
        void api.call('runs.checkBranch', { runId, branch: name }).then(
          (r) => {
            if (n !== checking || branch.value.trim() !== name) return;
            branchProblem = r.problem;
            checking = 0;
            sync();
          },
          (e: unknown) => {
            if (n !== checking) return;
            branchProblem = errorText(e);
            checking = 0;
            sync();
          },
        );
      }, 250);
    } else checking = 0;
    sync();
  };
  approve.onclick = () => {
    const b = branch.value.trim();
    void act(approve, ctx, () => decide(ctx, runId, { gate: 'design', decision: { action: 'approve', ...(b !== suggested && !g.branch.fixed ? { branch: b } : {}) } }), '승인했습니다. 공방에 의뢰서를 넘깁니다');
  };
  revise.onclick = () => {
    const a: Record<string, string> = {};
    for (const [id, t] of answers) if (t.value.trim()) a[id] = t.value.trim();
    void act(revise, ctx, () => decide(ctx, runId, { gate: 'design', decision: { action: 'revise', answers: a, feedback: feedback.value.trim() } }), '수정을 요청했습니다');
  };
  cancel.onclick = async () => {
    if (await ask('이 의뢰를 철회할까요?', { ok: '의뢰 철회', danger: true, subject: askSubject(d.run) })) void act(cancel, ctx, () => decide(ctx, runId, { gate: 'design', decision: { action: 'cancel' } }), '의뢰를 철회했습니다');
  };
  feedback.oninput = sync;
  const questions = design.openQuestions.map((q) => {
    const t = h('textarea', { class: 'input', rows: 2, placeholder: '비워 두면 제안안대로 합니다' }) as HTMLTextAreaElement;
    t.oninput = sync;
    answers.set(q.id, t);
    return h('div', { class: 'question' }, h('div', null, h('b', null, q.id), ' ', q.question), h('div', { class: 'proposal' }, '제안: ', q.proposal), t);
  });
  sync();
  return h(
    'section',
    { class: 'gate gate-design' },
    h('h3', null, icon('bell'), `설계 결재${retryText(round) ? ` · ${retryText(round)}` : ''}`),
    h('p', { class: 'hint' }, `${memberName('design', d.run.id)}(전략가)${particle(memberName('design', d.run.id), '이', '가')} 의뢰서를 올렸습니다. 읽고 승인하거나 수정을 요청하세요.`),
    delegationBox(d, ctx, 'design'),
    g.returned ? returnedBox(g.returned, memberName('implement', d.run.id)) : null,
    // 사람이 정할 것(확인 요청)을 먼저: 완료 기준이 십수 개면 맨 아래 질문까지 한참 내려가야 했다
    questions.length ? [h('h4', null, `확인 요청 ${questions.length}개`), ...questions] : null,
    h('details', { class: 'spec' }, h('summary', null, '의뢰서', h('span', { class: 'hint' }, ' (가운데 의뢰서 탭에 펼쳐 두었습니다)')), markdown(design.specMarkdown)),
    h('h4', null, `완료 기준 ${design.criteria.length}개`),
    previous ? criteriaChangeNote(design.criteria, previous) : null,
    design.steps.length > 1
      ? stepPlanView(design, previous && criteriaChanges(design.criteria, previous), g.lock)
      : criteriaList(design.criteria, previous && criteriaChanges(design.criteria, previous)),
    h('label', { class: 'field' }, h('span', null, '브랜치 이름'), branch, branchNote),
    h('label', { class: 'field' }, h('span', null, '수정 요청 메모'), feedback),
    hint,
    h('div', { class: 'buttons gate-actions' }, approve, revise, cancel),
  );
}

/** 단계로 나눈 의뢰 (설계 3.3절): 나눈 이유, 설계 복귀면 어디부터 다시 하는지, 단계별 기준 */
function stepPlanView(design: DesignGateView['design'], changes: { mark: Map<string, 'new' | 'changed'> } | undefined, lock: DesignGateView['lock']): Child[] {
  const range = (n: number) => (n === 1 ? '1' : `1~${n}`);
  return [
    h(
      'div',
      { class: 'step-plan' },
      h('b', null, `${design.steps.length}단계로 나눔`),
      design.splitReason ? h('p', null, design.splitReason) : null,
      h('p', { class: 'hint' }, '단계마다 구현하고 감정합니다. 단계 사이에는 결재가 없고, 마지막 단계가 합격하면 최종 결재를 올립니다.'),
      lock
        ? lock.restart <= lock.passed
          ? h('p', { class: 'bad' }, `합격한 단계 ${lock.restart}의 기준이 바뀌었습니다. 승인하면 단계 ${lock.restart}부터 다시 구현합니다.`)
          : h('p', null, `합격한 단계(${range(lock.passed)})는 그대로 두고, 단계 ${lock.restart}부터 다시 구현합니다.`)
        : null,
    ),
    design.steps.map((s, i) => {
      const cs = design.criteria.filter((c) => (c.step ?? 1) === i + 1);
      return h(
        'div',
        { class: 'step-block' },
        h('h5', { class: 'step-head' }, `단계 ${i + 1}. ${s.name}`, h('span', { class: 'hint' }, ` · ${s.goal} · 기준 ${cs.length}개`)),
        criteriaList(cs, changes),
      );
    }),
  ];
}

function criteriaChangeNote(now: Criterion[], before: Criterion[]): HTMLElement {
  const { mark, removed } = criteriaChanges(now, before);
  const count = (k: 'new' | 'changed') => [...mark.values()].filter((v) => v === k).length;
  const parts = [count('new') && `새 기준 ${count('new')}개`, count('changed') && `바뀐 기준 ${count('changed')}개`, removed.length && `빠진 기준 ${removed.join(', ')}`].filter(Boolean);
  return h('p', { class: 'hint crit-diff' }, `지난 설계와 비교: ${parts.length ? parts.join(' · ') : '완료 기준은 그대로입니다'}`);
}

const CHANGE_TEXT = { new: '새 기준', changed: '바뀜' } as const;

export function criteriaList(criteria: { id: string; desc: string; verify: string }[], changes?: { mark: Map<string, 'new' | 'changed'> }): HTMLElement {
  return h(
    'ul',
    { class: 'criteria' },
    criteria.map((c) => {
      const m = changes?.mark.get(c.id);
      return h(
        'li',
        { class: m ? `crit-${m}` : null },
        h('span', { class: 'mono crit-id' }, c.id),
        h('span', { class: `kind kind-${c.verify}` }, c.verify),
        h('span', null, m ? h('span', { class: `crit-mark crit-mark-${m}` }, CHANGE_TEXT[m]) : null, c.desc),
      );
    }),
  );
}

function finalGate(d: RunDetail, info: Extract<NonNullable<RunDetail['gateView']>, { gate: 'final' }>['info'], ctx: PanelCtx): HTMLElement {
  const runId = d.run.id;
  const merge = h('button', { class: `btn ${info.completion === 'merge' ? 'primary' : ''}` }, icon('coin'), '보상 수령 (로컬 머지)') as HTMLButtonElement;
  const pr = h('button', { class: `btn ${info.completion === 'pr' ? 'primary' : ''}`, disabled: info.remote === null, title: info.remote ? `${info.remote}에 push하고 PR을 만듭니다` : '원격 저장소가 없어 PR을 만들 수 없습니다' }, icon('report'), '납품 (PR 만들기)') as HTMLButtonElement;
  const cancel = h('button', { class: 'btn danger' }, '의뢰 철회') as HTMLButtonElement;
  const implementer = memberName('implement', d.run.id);
  const feedback = h('textarea', { class: 'input', rows: 2, placeholder: `적으면 ${josa(implementer, '이', '가')} 고친 뒤 시험·감정을 다시 거쳐 돌아옵니다` }) as HTMLTextAreaElement;
  const rework = h('button', { class: 'btn' }, icon('quill'), '고쳐 오게 하기') as HTMLButtonElement;
  const syncButtons = () => {
    const wants = feedback.value.trim() !== '';
    rework.disabled = !wants;
    merge.disabled = wants;
    pr.disabled = wants || info.remote === null;
  };
  feedback.oninput = syncButtons;
  syncButtons();
  rework.onclick = () => {
    void act(rework, ctx, () => decide(ctx, runId, { gate: 'final', decision: { action: 'rework', feedback: feedback.value.trim() } }), `${implementer}에게 고칠 점을 넘겼습니다`);
  };
  merge.onclick = async () => {
    if (await ask(`${josa(info.branch, '을', '를')} 기본 브랜치에 머지할까요?`, { ok: '머지', subject: askSubject(d.run) })) void act(merge, ctx, () => decide(ctx, runId, { gate: 'final', decision: { action: 'merge' } }), '보상을 받으러 갑니다 (머지)');
  };
  pr.onclick = async () => {
    if (await ask(`${josa(info.branch, '을', '를')} ${info.remote}에 push하고 PR을 만들까요?`, { ok: 'PR 만들기', subject: askSubject(d.run) })) void act(pr, ctx, () => decide(ctx, runId, { gate: 'final', decision: { action: 'pr' } }), '납품 요청서를 만듭니다 (PR)');
  };
  cancel.onclick = async () => {
    if (await ask('이 의뢰를 철회할까요? 브랜치는 남깁니다.', { ok: '의뢰 철회', danger: true, subject: askSubject(d.run) })) void act(cancel, ctx, () => decide(ctx, runId, { gate: 'final', decision: { action: 'cancel' } }), '의뢰를 철회했습니다');
  };
  return h(
    'section',
    { class: 'gate gate-final' },
    h('h3', null, icon('bell'), '최종 결재'),
    h('p', { class: 'hint' }, `감정서와 변경을 확인하고 보상을 받으세요. 브랜치 ${info.branch} · 커밋 ${info.commits}개 · ${info.base.slice(0, 7)}..${info.head.slice(0, 7)}`),
    delegationBox(d, ctx, 'final'),
    syncedBox(info, memberName('implement', d.run.id)),
    driftBox(info, memberName('implement', d.run.id)),
    info.risky.length ? h('div', { class: 'warn-box' }, h('b', null, icon('warn'), ' 조심할 파일'), h('ul', null, info.risky.map((f) => h('li', { class: 'mono' }, f)))) : null,
    info.steps
      ? info.steps.map((s) =>
          h(
            'details',
            { class: 'step-report', open: true },
            h('summary', null, `단계 ${s.step}. ${s.name} 감정서`, h('span', { class: 'hint' }, s.passed ? ' · 합격' : s.round === null ? ' · 아직 구현하지 않음' : ' · 합격하지 못함')),
            s.report ? reportView(s.report, runId, { compact: true, place: verifyPlace(d, s.report, false) }) : h('p', { class: 'hint' }, '이 단계는 감정하지 않았습니다.'),
          ),
        )
      : h('details', { open: true }, h('summary', null, '감정서'), reportView(info.report, runId, { compact: true, place: verifyPlace(d, info.report, true) })),
    implNotesBox(info, memberName('implement', d.run.id), info.implNotes ? placeText(roundsOf(d.stages, d.run.step)('implement', info.implNotes.round), d.run.stepCount > 1) : ''),
    tryOutBox(d, ctx),
    h('details', null, h('summary', null, '변경 요약 (diff --stat)', h('span', { class: 'hint' }, ' · 파일별로는 가운데 변경 탭')), h('pre', { class: 'stat' }, info.stat)),
    verifierNotesBox(info, feedback, syncButtons),
    h('label', { class: 'field' }, h('span', null, '고칠 점 (선택)'), feedback),
    h('div', { class: 'buttons gate-actions' }, merge, pr, rework, cancel),
  );
}


/**
 * 감정서의 자리 글 ("단계 2 · 2회차", 처음이면 빈 글). 감정서의 round는 의뢰 전체로 이어 센 엔진 회차다.
 * withStep: 단계도 적는다 (단계마다 나눈 감정서는 제목에 단계가 있어 뺌)
 */
function verifyPlace(d: RunDetail, report: unknown, withStep: boolean): string {
  const round = (report as { round?: unknown } | null)?.round;
  return typeof round === 'number' ? placeText(roundsOf(d.stages, d.run.step)('verify', round), withStep && d.run.stepCount > 1) : '';
}

/**
 * 결재를 의뢰를 붙인 세션(길드장의 Claude Code 등)에 맡긴 의뢰 (설계 결정 56).
 * 세션이 정하기 전에 길드장이 여기서 직접 결재해도 되고, 위임을 거두면 그 뒤로는 길드장만 결재한다
 */
function delegationBox(d: RunDetail, ctx: PanelCtx, gate: 'design' | 'final' | 'escalation'): HTMLElement | null {
  if (!d.run.delegated) return null;
  const revoke = revokeDelegationButton(d, ctx);
  const all = d.run.delegatedAll;
  // 세션이 맡지 않는 호출: 고를 게 없거나(되돌려 보내기를 다 씀) 머지·PR이 막혀 최종 결재로 돌려보내기(전부 맡김이면 철회)만 할 수 있음
  const escalation =
    d.delegate && !d.delegate.handles
      ? '결재를 세션에 맡긴 의뢰지만, 이 호출은 세션이 다시 시킬 수 있는 일이 없어(되돌려 보내기를 다 썼거나 머지·PR이 막힘) 길드장이 정합니다.'
      : `이 호출은 의뢰를 붙인 세션이 다시 시킬 일을 고릅니다${all ? ' (의뢰 철회도)' : ' (의뢰 철회는 빼고)'}. 그 전에 여기서 직접 정해도 됩니다.`;
  const completion = d.delegate?.completion;
  const verb = completion?.action === 'pr' ? '납품(PR)' : '머지';
  const final = !all
    ? '세션은 감정서를 읽고 고쳐 오게 할 수 있지만, 머지·PR·의뢰 철회는 길드장만 합니다. 세션이 고쳐 오게 할 수도 있으니 결재하기 전에 세션에 물어보세요.'
    : completion && completion.blockers.length === 0
      ? `세션이 감정서를 읽고 ${verb}하거나 고쳐 오게 합니다 (거래처의 완료 방식만). 그 전에 여기서 직접 결재해도 됩니다.`
      : `세션은 고쳐 오게 하거나 의뢰를 철회할 수 있지만, 지금은 ${verb}할 수 없어 길드장이 정합니다.`;
  const text = {
    design: `이 설계 결재는 의뢰를 붙인 세션이 의뢰서를 읽고 승인하거나 수정을 요청합니다${all ? ' (의뢰 철회도)' : ''}. 사용자의 뜻을 물어야 할 질문이면 세션이 대화에서 묻습니다. 그 전에 여기서 직접 결재해도 됩니다.`,
    final,
    escalation,
  }[gate];
  // 세션의 머지·PR을 막는 까닭 (엔진이 확인한 것: 감정 결과, 조심할 파일, 충돌 등)
  const blockers = gate === 'final' && all && completion?.blockers.length ? h('ul', { class: 'delegate-blockers' }, ...completion.blockers.map((b) => h('li', null, b))) : null;
  return h('div', { class: 'info-box delegated' }, h('b', null, icon('crew'), all ? ' 결재를 세션에 전부 맡긴 의뢰' : ' 결재를 세션에 맡긴 의뢰'), h('p', null, text), blockers, revoke);
}

/** 구현 뒤에 설계로 돌아온 회차: 왜 돌아왔는지 (감정에서 나온 명세 결함, 길드장 호출에서 남긴 메모) */
function returnedBox(r: NonNullable<DesignGateView['returned']>, implementer: string): HTMLElement {
  return h(
    'div',
    { class: 'warn-box returned' },
    h('b', null, icon('warn'), ' 구현 뒤에 설계로 돌아온 회차입니다'),
    r.specDefects.length
      ? [h('p', null, '감정에서 의뢰서 자체의 문제(명세 결함)로 판정된 기준:'), h('ul', null, r.specDefects.map((x) => h('li', null, h('b', { class: 'mono' }, x.id), ` ${x.reason}`)))]
      : null,
    r.feedback ? h('p', null, '길드장 메모: ', r.feedback) : null,
    h('p', { class: 'hint' }, `공방에는 이미 이전 의뢰서로 만든 구현이 있습니다. 승인하면 ${josa(implementer, '이', '가')} 새 의뢰서에 맞게 고칩니다.`),
  );
}

/** 의뢰를 시작한 뒤 기본 브랜치가 앞으로 갔으면: 함께 검사되지 않았다는 것과 충돌 여부 */
type FinalInfo = Extract<NonNullable<RunDetail['gateView']>, { gate: 'final' }>['info'];

/** 의뢰를 시작한 뒤(또는 마지막으로 합친 뒤) 기본 브랜치가 앞으로 갔으면: 머지를 누르면 어떻게 되는지 */
function driftBox(info: FinalInfo, implementer: string): HTMLElement | null {
  if (info.behind <= 0) return null;
  const pr = info.completion === 'pr';
  const conflict =
    info.conflicts === null
      ? h('p', { class: 'hint' }, '충돌 여부는 확인하지 못했습니다. 머지를 누르면 먼저 기본 브랜치를 합쳐 봅니다.')
      : info.conflicts.length
        ? h(
            'div',
            null,
            h('p', null, '아래 파일이 충돌합니다:'),
            h('ul', null, info.conflicts.map((f) => h('li', { class: 'mono' }, f))),
            h('p', { class: 'hint' }, `머지를 누르면 기본 브랜치를 먼저 합치고, 충돌은 ${josa(implementer, '이', '가')} 해결합니다. 시험과 감정을 다시 거쳐 이 결재로 돌아옵니다.`),
          )
        : h('p', { class: 'hint' }, '충돌은 없습니다. 머지를 누르면 기본 브랜치를 먼저 합쳐 시험을 다시 돌리고, 통과하면 그대로 머지합니다.');
  return h(
    'div',
    { class: 'warn-box drift' },
    h('b', null, icon('warn'), ` 기본 브랜치(${info.defaultBranch})가 앞으로 갔습니다`),
    h('p', null, `이 의뢰를 시작한 뒤 기본 브랜치에 커밋 ${info.behind}개가 새로 들어왔습니다. 이 변경은 아직 그 커밋들과 함께 시험하지 않았습니다.`),
    pr ? h('p', { class: 'hint' }, 'PR로 납품하면 합치기는 PR에서 합니다.') : conflict,
  );
}

/** 구현 담당이 마지막 회차에 남긴 걱정거리와 스스로 다 못 했다고 적은 기준. 감정 결과와 별개로 길드장이 읽어 볼 말 */
function implNotesBox(info: FinalInfo, implementer: string, place: string): HTMLElement | null {
  const n = info.implNotes;
  if (!n) return null;
  const status = { partial: '일부', not_done: '못 함' } as const;
  return h(
    'details',
    { class: 'impl-notes', open: true },
    h('summary', null, `${implementer}의 메모${place ? ` (구현 ${place})` : ''}`),
    h('p', { class: 'hint' }, '구현을 마치며 남긴 말입니다. 정해진 검사는 길드가 샌드박스 밖에서 그대로 다시 돌렸고(위 시험 결과), 합격 여부는 감정서가 정합니다.'),
    n.concerns.length ? h('ul', null, n.concerns.map((c) => h('li', null, c))) : null,
    n.unfinished.length
      ? [
          h('p', null, '스스로 다 못 했다고 적은 기준:'),
          h('ul', null, n.unfinished.map((c) => h('li', null, h('b', { class: 'mono' }, c.id), ` (${status[c.status]}) ${c.note}`))),
        ]
      : null,
  );
}

/** 감정사가 기준과 별개로 적은 메모. 기준 밖이라 합격에는 영향이 없으니, 고칠 일이면 길드장이 고칠 점 칸에 옮겨 다듬어 보낸다.
 * 나눈 의뢰는 단계마다 마지막 감정서의 메모 */
function verifierNotesBox(info: FinalInfo, feedback: HTMLTextAreaElement, changed: () => void): HTMLElement | null {
  const sources = info.steps ? info.steps.map((s) => ({ step: s.step as number | null, report: s.report })) : [{ step: null, report: info.report }];
  const notes = sources.map((s) => ({ step: s.step, text: s.report?.notes?.trim() ?? '' })).filter((n) => n.text);
  if (!notes.length) return null;
  return h(
    'div',
    { class: 'verify-notes' },
    h('b', null, icon('report'), ' 감정사 메모'),
    h('p', { class: 'hint' }, '기준과 별개로 감정사가 눈여겨본 것입니다. 합격에는 들어가지 않았습니다. 고칠 일이면 고칠 점으로 옮겨 다듬어 보내세요.'),
    notes.map((n) => {
      const move = h('button', { class: 'btn small' }, icon('quill'), '고칠 점에 옮기기') as HTMLButtonElement;
      move.onclick = () => {
        // 이미 옮긴 메모는 다시 붙이지 않는다 (두 번 눌러도 한 번)
        if (!feedback.value.includes(n.text)) {
          const text = `감정사 메모${n.step === null ? '' : ` (단계 ${n.step})`}:\n${n.text}`;
          feedback.value = feedback.value.trim() ? `${feedback.value.trimEnd()}\n\n${text}` : text;
        }
        feedback.rows = Math.max(feedback.rows, 6);
        changed();
        feedback.focus();
        feedback.setSelectionRange(feedback.value.length, feedback.value.length);
        feedback.scrollTop = feedback.scrollHeight;
        feedback.scrollIntoView({ block: 'nearest' });
      };
      return h('div', { class: 'verify-note' }, n.step === null ? null : h('span', { class: 'hint' }, `단계 ${n.step}`), h('p', null, n.text), move);
    }),
  );
}

/** 머지하려고 기본 브랜치를 합쳤고, 충돌이나 시험 실패를 구현 담당이 고친 뒤 감정까지 다시 거침 */
function syncedBox(info: FinalInfo, implementer: string): HTMLElement | null {
  const s = info.synced;
  if (!s) return null;
  const what = s.conflicts.length ? `충돌 파일 ${s.conflicts.length}개를 ${josa(implementer, '이', '가')} 해결했고` : `합친 코드의 시험 실패를 ${josa(implementer, '이', '가')} 고쳤고`;
  return h(
    'div',
    { class: 'info-box synced' },
    h('b', null, icon('ok'), ` 기본 브랜치(${info.defaultBranch})를 합쳤습니다`),
    h('p', null, `새로 들어온 커밋 ${s.behind}개를 이 의뢰에 합쳤습니다. ${what}, 시험과 감정을 다시 거쳤습니다. 아래 변경 요약은 기본 브랜치에 더해지는 부분만입니다.`),
    s.conflicts.length ? h('ul', null, s.conflicts.map((f) => h('li', { class: 'mono' }, f))) : null,
    s.commits.length ? h('details', null, h('summary', null, '들어온 커밋'), h('ul', null, s.commits.map((c) => h('li', { class: 'mono' }, c)))) : null,
  );
}

function escalationGate(d: RunDetail, info: Extract<NonNullable<RunDetail['gateView']>, { gate: 'escalation' }>['info'], reason: string | null, ctx: PanelCtx): HTMLElement {
  const runId = d.run.id;
  // 메모를 넘기는 선택지만 안내에 적는다 (처음부터 다시가 없는 호출에 그 말을 보이지 않게)
  const redesign = info.options.includes('redesign');
  const restart = info.options.includes('restart_step');
  const placeholder = `${redesign && restart ? '다시 설계하거나 처음부터 다시 맡길 때' : restart ? '처음부터 다시 맡길 때' : '다시 설계할 때'} 넘길 메모 (선택)`;
  const feedback = h('textarea', { class: 'input', rows: 3, placeholder }) as HTMLTextAreaElement;
  const advice = escalationAdvice(info.kind, reason, info.options);
  const buttons = info.options.map((action: EscalationAction) => {
    const t = ESCALATION_ACTION_TEXT[action];
    const recommended = action === advice.recommend;
    const b = h('button', { class: `btn ${action === 'cancel' ? 'danger' : recommended ? 'primary' : ''}`, title: t.hint }, t.label) as HTMLButtonElement;
    b.onclick = async () => {
      if (action === 'cancel' && !(await ask('이 의뢰를 철회할까요?', { ok: '의뢰 철회', danger: true, subject: askSubject(d.run) }))) return;
      const decision = action === 'redesign' || action === 'restart_step' ? { action, ...(feedback.value.trim() ? { feedback: feedback.value.trim() } : {}) } : { action };
      void act(b, ctx, () => decide(ctx, runId, { gate: 'escalation', decision: decision as never }), `${t.label}: 전달했습니다`);
    };
    return h('div', { class: `option${recommended ? ' recommended' : ''}` }, b, h('span', { class: 'hint' }, recommended ? h('b', { class: 'rec' }, '권함 ') : null, t.hint));
  });
  return h(
    'section',
    { class: 'gate gate-escalation' },
    h('h3', null, icon('bell'), '길드장 호출'),
    h('p', null, h('b', null, ESCALATION_KIND_TEXT[info.kind] ?? info.kind)),
    delegationBox(d, ctx, 'escalation'),
    h(
      'div',
      { class: 'advice' },
      h('p', null, advice.explain),
      advice.checkAgents && ctx.openAgents ? h('button', { class: 'btn small', type: 'button', onclick: () => ctx.openAgents?.() }, icon('crew'), '에이전트 상태 보기') : null,
      advice.checkProject && ctx.editProject ? h('button', { class: 'btn small', type: 'button', onclick: () => ctx.editProject?.(d.run.projectId) }, icon('gear'), '거래처 설정 열기 (다음 의뢰부터 적용)') : null,
    ),
    reason ? h('details', { class: 'reason-raw' }, h('summary', null, '자세한 사유'), h('p', { class: 'mono' }, reason)) : null,
    // 앞 의뢰가 머지되지 않고 끝난 호출은 아직 아무 일도 하지 않았다
    info.kind === 'after' ? null : h('p', { class: 'hint' }, `구현 재시도 ${info.implRetries}/${info.maxImplRetries} · 설계 복귀 ${info.designReturns}/${info.maxDesignReturns}`),
    info.checks.length
      ? h(
          'div',
          { class: 'warn-box' },
          h('b', null, '실패한 검사'),
          info.checks.map((c) =>
            h('div', null, h('span', { class: 'mono' }, c.name), ` 종료 코드 ${c.exitCode ?? '?'}`, c.newFailures.length ? h('ul', null, c.newFailures.slice(0, 12).map((f) => h('li', { class: 'mono' }, f))) : null),
          ),
        )
      : null,
    info.report ? h('details', { open: true }, h('summary', null, `마지막 감정서${verifyPlace(d, info.report, true) ? ` (${verifyPlace(d, info.report, true)})` : ''}`), resultsList(info.report.results, true)) : null,
    info.options.includes('redesign') || info.options.includes('restart_step')
      ? h('label', { class: 'field' }, h('span', null, redesign && restart ? '메모 (다시 설계·처음부터 다시)' : restart ? '메모 (처음부터 다시)' : '재설계 메모'), feedback)
      : null,
    h('div', { class: 'options' }, buttons),
  );
}
