// 오른쪽 의뢰 상세: 머리, 결재 패널(설계·최종·호출), 산출물 탭.
import type { Criterion, EscalationAction, Project, VerifyResult } from '@hq/core';
import { branchSyntaxProblem, describeNaming } from '@hq/core/branch';
import { AGENT_DUTY_TEXT, ESCALATION_ACTION_TEXT, ESCALATION_KIND_TEXT, escalationAdvice, STAGE_TEXT, STATUS_TEXT, clock, tryOutNote, decisionText, duration, josa, particle, resultText, shortRunPaths, statusTone, stepsOfStages } from '../shared/labels.js';
import { criteriaChanges } from '../shared/criteria.js';
import { completeTruncated, parseDiff, startsFolded, type DiffFile } from '@hq/service/protocol';
import type { Decision, RunDetail, RunSummary, TryOutState } from '@hq/service/protocol';
import { api } from './api.js';
import { ask } from './dialogs.js';
import { errorText, h, replace, type Child } from './dom.js';
import { markdown } from './markdown.js';
import { icon } from './pixel/view.js';
import { agentName } from './skin.js';

export interface PanelCtx {
  toast(level: 'info' | 'warn' | 'error', message: string): void;
  /** 결정 뒤 상세를 다시 읽는다 */
  refresh(): void;
  /** 다른 의뢰를 고른다 */
  select?(runId: string): void;
  /** 끝난 의뢰의 내용으로 새 의뢰 창을 연다 */
  repost?(run: RunDetail['run']): void;
  /** 길드원 상태 창을 연다 */
  openAgents?(): void;
  /** 거래처 설정 창을 연다 */
  editProject?(projectId: string): void;
  /** 결재를 전달함 (다른 결재가 기다리면 그쪽으로 넘어간다) */
  decided?(runId: string): void;
}

const TERMINAL = new Set(['done', 'cancelled', 'failed']);

export function isTerminalStatus(status: string): boolean {
  return TERMINAL.has(status);
}

/** 버튼을 누르는 동안 막고, 오류는 알림으로 */
async function act(btn: HTMLButtonElement | null, ctx: PanelCtx, fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  const scope = btn?.closest<HTMLElement>('.gate, .detail-actions, dialog');
  const buttons = scope ? [...scope.querySelectorAll('button')] : btn ? [btn] : [];
  const prev = buttons.map((b) => b.disabled);
  buttons.forEach((b) => (b.disabled = true));
  // 그동안 새로 그려지는 칸(직접 써 보기)의 버튼도 잠그게 표시. 성공하면 패널을 새로 그려서 지울 필요가 없다
  scope?.setAttribute('data-busy', '');
  btn?.classList.add('busy');
  try {
    await fn();
    if (done) ctx.toast('info', done);
    ctx.refresh();
    return true;
  } catch (e) {
    ctx.toast('error', errorText(e));
    buttons.forEach((b, i) => (b.disabled = prev[i] ?? false));
    scope?.removeAttribute('data-busy');
    return false;
  } finally {
    btn?.classList.remove('busy');
  }
}

async function decide(ctx: PanelCtx, runId: string, d: Decision) {
  const r = await api.call('runs.decide', { runId, ...d });
  ctx.decided?.(runId);
  return r;
}

export function statusBadge(status: RunDetail['run']['status']): HTMLElement {
  return h('span', { class: `badge tone-${statusTone(status)}` }, STATUS_TEXT[status]);
}

// ---------------------------------------------------------------- 머리

/** 의뢰의 첫 줄 (제목으로 쓴다) */
export function goalTitle(goal: string): string {
  return (goal.trim().split('\n')[0] ?? goal).trim();
}
const goalRest = (goal: string) => goal.trim().includes('\n');

/** 순서 대기, 결재함 표시 (진행 중은 따로) */
export function drivingChip(s: Pick<RunSummary, 'driving' | 'decided'>): HTMLElement | null {
  if (s.decided) return h('span', { class: 'chip decided', title: decidedText(s.decided) }, `${decisionText(s.decided.action)} · 차례 기다림`);
  if (s.driving === 'queued') return h('span', { class: 'chip', title: '동시에 진행할 수 있는 의뢰 수가 차 있습니다. 진행 중인 의뢰가 결재나 끝에 닿으면 시작합니다' }, '순서 대기');
  return null;
}

function decidedText(d: NonNullable<RunSummary['decided']>): string {
  return `${josa(decisionText(d.action), '으로', '로')} 결재했습니다. 다른 의뢰가 진행 중이라, 그 의뢰가 결재나 끝에 닿으면 이 결재대로 이어 갑니다.`;
}

export function detailHead(d: RunDetail, project: Project | undefined, ctx: PanelCtx): HTMLElement {
  const r = d.run;
  const terminal = isTerminalStatus(r.status);
  const chips: Child[] = [statusBadge(r.status)];
  if (r.kind === 'solo') chips.push(h('span', { class: 'chip solo' }, '단독 실행 (걷어낸 비교 실험의 기록)'));
  // 단계로 나눈 의뢰 (설계 3.3절): 진행 중이면 지금 단계, 끝났으면 단계 수
  if (r.stepCount > 1) chips.push(h('span', { class: 'chip step', title: '의뢰를 단계로 나눠 단계마다 구현·감정합니다' }, terminal ? `${r.stepCount}단계` : `단계 ${r.step}/${r.stepCount}`));
  if (d.driving === 'running') chips.push(h('span', { class: 'chip live' }, '● 진행 중'));
  const dchip = drivingChip(d);
  if (dchip) chips.push(dchip);
  chips.push(h('span', { class: 'chip mono', title: '실행 ID' }, r.id));
  const meta: [string, string | null][] = [
    ['거래처', project ? project.name : r.projectId],
    ['브랜치', r.branch],
    ['설계', r.designRound ? `${r.designRound}회차${r.designReturns ? ` (복귀 ${r.designReturns})` : ''}` : null],
    // 나눈 의뢰는 구현·감정 회차를 단계마다 이어 센다 (3회차가 세 번 다시 한 것이 아니라 셋째 단계일 수 있다)
    ['구현', r.implAttempt ? `${r.implAttempt}회차 (${r.stepCount > 1 ? `${r.stepCount}단계를 이어 셈 · ` : ''}재시도 ${r.implRetries}/${r.config.maxImplRetries})` : null],
    ['감정', r.verifyRound ? `${r.verifyRound}회차${r.stepCount > 1 ? ` (${r.stepCount}단계를 이어 셈)` : ''}` : null],
    ['접수', new Date(r.createdAt).toLocaleString()],
    ['끝', r.finishedAt ? new Date(r.finishedAt).toLocaleString() : null],
  ];
  const cancel = h('button', { class: 'btn danger small' }, '의뢰 철회') as HTMLButtonElement;
  cancel.onclick = async () => {
    if (!(await ask('이 의뢰를 철회할까요? 진행 중인 길드원을 멈춥니다. 브랜치는 남깁니다.', { ok: '의뢰 철회', danger: true }))) return;
    void act(cancel, ctx, () => api.call('runs.cancel', { runId: r.id }), '철회를 요청했습니다');
  };
  const resume = h('button', { class: 'btn small' }, '이어 가기') as HTMLButtonElement;
  resume.onclick = () => void act(resume, ctx, () => api.call('runs.resume', { runId: r.id }), '이어 갑니다');
  const canResume = !terminal && !d.gate && d.driving === null;
  return h(
    'div',
    { class: 'detail-head' },
    h('div', { class: 'chips' }, chips),
    h('h2', { class: 'goal', title: r.goal }, goalTitle(r.goal)),
    goalRest(r.goal) ? h('details', { class: 'goal-more' }, h('summary', null, '의뢰 내용 전체'), h('p', { class: 'goal-full' }, r.goal)) : null,
    // 길드장 호출의 사유는 결재 패널이 쉬운 말로 풀고 원문은 접어 둔다
    r.statusReason && !d.decided && d.gate !== 'escalation' ? h('p', { class: `reason tone-${statusTone(r.status)}` }, r.statusReason) : null,
    d.decided ? h('p', { class: 'reason tone-decided' }, decidedText(d.decided)) : null,
    r.prUrl ? h('p', null, '납품 요청서: ', h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), void api.openExternal(r.prUrl as string)) }, r.prUrl)) : null,
    h(
      'dl',
      { class: 'meta' },
      meta.filter(([, v]) => v).map(([k, v]) => [h('dt', null, k), h('dd', { title: v ?? '' }, v)]),
    ),
    terminal
      ? r.status !== 'done' && r.kind === 'pipeline' && ctx.repost
        ? h('div', { class: 'detail-actions' }, h('button', { class: 'btn small', id: 'repost', title: '같은 내용으로 새 의뢰 창을 엽니다. 고쳐서 붙일 수 있습니다', onclick: () => ctx.repost?.(r) }, icon('pin'), '다시 붙이기'))
        : null
      : h('div', { class: 'detail-actions' }, canResume ? resume : null, d.gate ? null : cancel),
  );
}

// ---------------------------------------------------------------- 결재

/** 결재 패널을 다시 그릴지 가르는 열쇠. 의뢰마다 달라야 한다 (결재가 없는 의뢰를 고르면 앞 의뢰의 결재 패널을 지워야 하므로) */
export function gateKey(d: RunDetail): string {
  const g = d.gateView;
  if (!g) return `${d.run.id}:${d.gate ?? 'none'}`;
  if (g.gate === 'design') return `${d.run.id}:design:${g.round}`;
  if (g.gate === 'final') return `${d.run.id}:final:${g.info.head}`;
  return `${d.run.id}:escalation:${g.info.kind}:${d.run.updatedAt}`;
}

export function gatePanel(d: RunDetail, ctx: PanelCtx): HTMLElement | null {
  const g = d.gateView;
  if (!g) return d.gate ? h('section', { class: 'gate' }, h('h3', null, icon('bell'), '결재'), h('p', null, '결재 정보를 읽지 못했습니다. CLI의 hq status로 확인하세요.')) : null;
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
    if (await ask('이 의뢰를 철회할까요?', { ok: '의뢰 철회', danger: true })) void act(cancel, ctx, () => decide(ctx, runId, { gate: 'design', decision: { action: 'cancel' } }), '의뢰를 철회했습니다');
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
    h('h3', null, icon('bell'), `설계 결재 · ${round}회차`),
    h('p', { class: 'hint' }, `${agentName(d.run.config.roles.design)}(전략가)${particle(agentName(d.run.config.roles.design), '이', '가')} 의뢰서를 올렸습니다. 읽고 승인하거나 수정을 요청하세요.`),
    g.returned ? returnedBox(g.returned, agentName(d.run.config.roles.implement)) : null,
    // 사람이 정할 것(확인 요청)을 먼저: 완료 기준이 십수 개면 맨 아래 질문까지 한참 내려가야 했다
    questions.length ? [h('h4', null, `확인 요청 ${questions.length}개`), ...questions] : null,
    h('details', { class: 'spec' }, h('summary', null, '의뢰서', h('span', { class: 'hint' }, ' (가운데 의뢰서 탭에 펼쳐 두었습니다)')), markdown(design.specMarkdown)),
    h('h4', null, `완료 기준 ${design.criteria.length}개`),
    previous ? criteriaChangeNote(design.criteria, previous, round) : null,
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

function criteriaChangeNote(now: Criterion[], before: Criterion[], round: number): HTMLElement {
  const { mark, removed } = criteriaChanges(now, before);
  const count = (k: 'new' | 'changed') => [...mark.values()].filter((v) => v === k).length;
  const parts = [count('new') && `새 기준 ${count('new')}개`, count('changed') && `바뀐 기준 ${count('changed')}개`, removed.length && `빠진 기준 ${removed.join(', ')}`].filter(Boolean);
  return h('p', { class: 'hint crit-diff' }, `${round - 1}회차와 비교: ${parts.length ? parts.join(' · ') : '완료 기준은 그대로입니다'}`);
}

const CHANGE_TEXT = { new: '새 기준', changed: '바뀜' } as const;

function criteriaList(criteria: { id: string; desc: string; verify: string }[], changes?: { mark: Map<string, 'new' | 'changed'> }): HTMLElement {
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
  const implementer = agentName(d.run.config.roles.implement);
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
    if (await ask(`${josa(info.branch, '을', '를')} 기본 브랜치에 머지할까요?`, { ok: '머지' })) void act(merge, ctx, () => decide(ctx, runId, { gate: 'final', decision: { action: 'merge' } }), '보상을 받으러 갑니다 (머지)');
  };
  pr.onclick = async () => {
    if (await ask(`${josa(info.branch, '을', '를')} ${info.remote}에 push하고 PR을 만들까요?`, { ok: 'PR 만들기' })) void act(pr, ctx, () => decide(ctx, runId, { gate: 'final', decision: { action: 'pr' } }), '납품 요청서를 만듭니다 (PR)');
  };
  cancel.onclick = async () => {
    if (await ask('이 의뢰를 철회할까요? 브랜치는 남깁니다.', { ok: '의뢰 철회', danger: true })) void act(cancel, ctx, () => decide(ctx, runId, { gate: 'final', decision: { action: 'cancel' } }), '의뢰를 철회했습니다');
  };
  return h(
    'section',
    { class: 'gate gate-final' },
    h('h3', null, icon('bell'), '최종 결재'),
    h('p', { class: 'hint' }, `감정서와 변경을 확인하고 보상을 받으세요. 브랜치 ${info.branch} · 커밋 ${info.commits}개 · ${info.base.slice(0, 7)}..${info.head.slice(0, 7)}`),
    syncedBox(info, agentName(d.run.config.roles.implement)),
    driftBox(info, agentName(d.run.config.roles.implement)),
    info.risky.length ? h('div', { class: 'warn-box' }, h('b', null, icon('warn'), ' 조심할 파일'), h('ul', null, info.risky.map((f) => h('li', { class: 'mono' }, f)))) : null,
    info.steps
      ? info.steps.map((s) =>
          h(
            'details',
            { class: 'step-report', open: true },
            h('summary', null, `단계 ${s.step}. ${s.name} 감정서`, h('span', { class: 'hint' }, s.passed ? ' · 합격' : s.round === null ? ' · 아직 구현하지 않음' : ' · 합격하지 못함')),
            s.report ? reportView(s.report, runId, { compact: true }) : h('p', { class: 'hint' }, '이 단계는 감정하지 않았습니다.'),
          ),
        )
      : h('details', { open: true }, h('summary', null, '감정서'), reportView(info.report, runId, { compact: true })),
    implNotesBox(info, agentName(d.run.config.roles.implement)),
    tryOutBox(d, ctx),
    h('details', null, h('summary', null, '변경 요약 (diff --stat)', h('span', { class: 'hint' }, ' · 파일별로는 가운데 변경 탭')), h('pre', { class: 'stat' }, info.stat)),
    verifierNotesBox(info, feedback, syncButtons),
    h('label', { class: 'field' }, h('span', null, '고칠 점 (선택)'), feedback),
    h('div', { class: 'buttons gate-actions' }, merge, pr, rework, cancel),
  );
}

// ---------------------------------------------------------------- 직접 써 보기

/** 직접 써 보기 칸마다 다시 그리는 함수 (백엔드가 상태를 알려 오면 결재 패널 전체가 아니라 이 칸만 바꾼다) */
const tryOutRender = new WeakMap<HTMLElement, (s: TryOutState | null) => void>();
/** 길드장이 이 화면에서 띄운 개발 서버: 알림으로 준비됐다고 오면 브라우저로 연다 */
const openWhenReady = new Set<string>();

/** 백엔드가 알려 온 상태 (알림) */
export function updateTryOut(s: TryOutState): void {
  // 띄우는 중이던 것이 켜졌을 때만 연다. 다른 의뢰를 보다가 돌아와 처음 그릴 때는 열지 않는다
  if (s.status === 'running' && s.kind === 'web' && s.url && openWhenReady.delete(s.runId)) void api.openExternal(s.url);
  if (s.status !== 'starting') openWhenReady.delete(s.runId);
  for (const el of document.querySelectorAll<HTMLElement>('.try-out')) if (el.dataset.run === s.runId) tryOutRender.get(el)?.(s);
}

function tryOutBox(d: RunDetail, ctx: PanelCtx): HTMLElement | null {
  const runId = d.run.id;
  const web = d.run.config.devServer;
  const app = d.run.config.desktopApp;
  if (!web && !app) return null;
  const box = h('div', { class: 'try-out', dataset: { run: runId } });
  const what = web ? '개발 서버' : '앱';
  /** 그린 상태의 순번: 늦게 온 옛 상태(누른 버튼의 응답 등)로 새 상태를 덮지 않는다 */
  let shown = -1;
  // 결재 버튼용 act()는 쓰지 않는다: act는 성공하면 결재 패널을 새로 그린다고 보고 패널의 버튼을 모두 잠가 두는데,
  // 써 보기는 결재가 아니라서 패널이 다시 그려지지 않는다. 누른 버튼만 잠근다
  const press = (e: Event, call: () => Promise<TryOutState | { ok: true }>) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    call().then(
      (r) => 'runId' in r && render(r),
      (err: unknown) => {
        b.disabled = false;
        openWhenReady.delete(runId);
        ctx.toast('error', errorText(err));
      },
    );
  };
  const render = (s: TryOutState | null) => {
    if (s && s.rev < shown) return;
    if (s) shown = s.rev;
    const live = s?.status === 'starting' || s?.status === 'running';
    // 결재를 처리하는 동안은 띄우지 않는다 (머지·정리할 작업 폴더를 다시 붙잡지 않게)
    const deciding = box.closest('[data-busy]') !== null;
    const start = h(
      'button',
      {
        type: 'button',
        class: 'btn small',
        onclick: (e: Event) => {
          if (web) openWhenReady.add(runId);
          press(e, () => api.call('runs.tryOut', { runId }));
        },
      },
      icon('browsing'),
      `${what} 띄우기`,
    ) as HTMLButtonElement;
    start.disabled = deciding;
    const stop = h('button', { type: 'button', class: 'btn small', onclick: (e: Event) => press(e, () => api.call('runs.stopTryOut', { runId })) }, '멈추기');
    const until = s ? `${clock(Date.parse(s.stopsAt)).slice(0, 5)}에 저절로 끕니다` : '';
    replace(
      box,
      h('b', null, '직접 써 보기'),
      !live
        ? [
            h('p', { class: 'hint' }, `이 의뢰의 작업 폴더에서 ${web ? `개발 서버(${web.url})를 띄워 브라우저로 엽니다` : '앱을 띄웁니다 (APPDATA 환경 변수는 이 의뢰 전용 폴더로)'}. 결재하거나 30분이 지나면 저절로 끕니다.`),
            s?.status === 'failed' ? h('p', { class: 'try-note bad' }, `띄우지 못했습니다: ${s.note ?? ''}`) : s && tryOutNote(s) ? h('p', { class: 'try-note' }, tryOutNote(s)) : null,
            h('div', { class: 'buttons' }, start),
          ]
        : s.status === 'starting'
          ? [h('p', { class: 'try-note' }, `${what}를 띄우는 중… `, s.note ? h('span', { class: 'hint' }, s.note) : null), h('div', { class: 'buttons' }, stop)]
          : [
              s.kind === 'web' && s.url
                ? h('p', { class: 'try-note good' }, '열림: ', h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), void api.openExternal(s.url as string)) }, s.url))
                : h('p', { class: 'try-note good' }, '앱을 띄웠습니다. 창을 닫으면 여기서도 꺼집니다.'),
              h('p', { class: 'hint' }, until),
              h('div', { class: 'buttons' }, s.kind === 'web' && s.url ? h('button', { type: 'button', class: 'btn small', onclick: () => void api.openExternal(s.url as string) }, '브라우저로 열기') : null, stop),
            ],
    );
  };
  tryOutRender.set(box, render);
  render(d.tryOut);
  return box;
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
function implNotesBox(info: FinalInfo, implementer: string): HTMLElement | null {
  const n = info.implNotes;
  if (!n) return null;
  const status = { partial: '일부', not_done: '못 함' } as const;
  return h(
    'details',
    { class: 'impl-notes', open: true },
    h('summary', null, `${implementer}의 메모 (구현 ${n.round}회차)`),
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
  const notes = sources.map((s) => ({ step: s.step, text: ((s.report ?? {}) as ReportLike).notes?.trim() ?? '' })).filter((n) => n.text);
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
  const feedback = h('textarea', { class: 'input', rows: 3, placeholder: '다시 설계하거나 처음부터 다시 맡길 때 넘길 메모 (선택)' }) as HTMLTextAreaElement;
  const advice = escalationAdvice(info.kind, reason, info.options);
  const buttons = info.options.map((action: EscalationAction) => {
    const t = ESCALATION_ACTION_TEXT[action];
    const recommended = action === advice.recommend;
    const b = h('button', { class: `btn ${action === 'cancel' ? 'danger' : recommended ? 'primary' : ''}`, title: t.hint }, t.label) as HTMLButtonElement;
    b.onclick = async () => {
      if (action === 'cancel' && !(await ask('이 의뢰를 철회할까요?', { ok: '의뢰 철회', danger: true }))) return;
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
    h(
      'div',
      { class: 'advice' },
      h('p', null, advice.explain),
      advice.checkAgents && ctx.openAgents ? h('button', { class: 'btn small', type: 'button', onclick: () => ctx.openAgents?.() }, icon('crew'), '길드원 상태 보기') : null,
      advice.checkProject && ctx.editProject ? h('button', { class: 'btn small', type: 'button', onclick: () => ctx.editProject?.(d.run.projectId) }, icon('gear'), '거래처 설정 열기 (다음 의뢰부터 적용)') : null,
    ),
    reason ? h('details', { class: 'reason-raw' }, h('summary', null, '자세한 사유'), h('p', { class: 'mono' }, reason)) : null,
    h('p', { class: 'hint' }, `구현 재시도 ${info.implRetries}/${info.maxImplRetries} · 설계 복귀 ${info.designReturns}/${info.maxDesignReturns}`),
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
    info.report ? h('details', { open: true }, h('summary', null, `마지막 감정서 (${info.report.round}회차)`), resultsList(info.report.results, true)) : null,
    info.options.includes('redesign') || info.options.includes('restart_step')
      ? h('label', { class: 'field' }, h('span', null, info.options.includes('restart_step') ? '메모 (다시 설계·처음부터 다시)' : '재설계 메모'), feedback)
      : null,
    h('div', { class: 'options' }, buttons),
  );
}

// ---------------------------------------------------------------- 감정서

interface ReportLike {
  round?: number;
  /** 단계로 나눈 의뢰만: 이 감정이 판정한 단계 */
  step?: number;
  verdict?: string;
  kind?: string;
  agent?: string;
  checks?: { name: string; command?: string; exitCode: number | null; newFailures: string[]; baselineFailed?: boolean; knownFailures?: string[]; warning?: string }[];
  results?: VerifyResult[];
  /** 데스크톱 앱 첫 화면 (감정 전에 앱이 띄워 찍음) */
  window?: { command: string; screenshot?: string; title?: string; width?: number; height?: number; blank?: boolean; error?: string };
  /** 정해진 검사가 산출물 폴더에 남긴 파일 (감정사도 같은 그림을 봄) */
  artifacts?: { dir: string; images: { file: string; name: string; bytes: number }[]; moreImages?: number; tooLarge?: string[]; others?: string[] };
  e2e?: {
    url?: string;
    tests: { id: string; pass: boolean; error: string | null; durationMs: number; screenshot: string | null; consoleErrors: number; consoleErrorTexts?: string[] }[];
    missing?: string[];
    notes?: string;
    /** 앞 단계에서 합격한 E2E를 앱이 다시 돌린 결과 */
    prior?: { id: string; pass: boolean; error: string | null; screenshot: string | null }[];
  };
  notes?: string;
  verifier?: { agent: string; model: string | null };
  next?: string;
}

const VERDICT_TEXT: Record<string, string> = { pass: '합격', fail: '불합격', blocked: '감정 불가' };
const DEFECT_TEXT: Record<string, string> = { implementation: '구현 결함', spec: '의뢰서 결함', none: '' };

function resultsList(results: VerifyResult[], onlyProblems = false): HTMLElement {
  const list = onlyProblems ? results.filter((r) => r.verdict !== 'pass') : results;
  if (!list.length) return h('p', { class: 'hint' }, onlyProblems ? '문제가 된 기준이 없습니다.' : '기준이 없습니다.');
  return h(
    'ul',
    { class: 'results' },
    list.map((r) =>
      h(
        'li',
        { class: `verdict-${r.verdict}` },
        h('div', { class: 'result-head' }, h('span', { class: 'mono crit-id' }, r.id), h('span', { class: `vbadge ${r.verdict}` }, VERDICT_TEXT[r.verdict] ?? r.verdict), DEFECT_TEXT[r.defect] ? h('span', { class: 'defect' }, DEFECT_TEXT[r.defect]) : null),
        h('div', { class: 'reason-text' }, r.reason),
        // 의뢰 폴더의 긴 절대 경로는 줄이고, 전체는 마우스를 올리면
        r.evidence.length ? h('div', { class: 'evidence' }, r.evidence.slice(0, 6).map((e) => {
          const short = shortRunPaths(e);
          return h('span', { class: 'mono', ...(short ? { title: e } : {}) }, short ?? e);
        })) : null,
      ),
    ),
  );
}

/** 작게 볼 때의 폭 상한과 틀 높이 (CSS .shot-frame의 max-height는 이것 + 테두리 4px) */
const SHOT_MAX_W = 520;
const SHOT_MAX_H = 300;
/** 틀보다 이만큼(배)까지 긴 그림은 가리지 않고 높이에 맞춰 줄인다 (앱 창처럼 조금 긴 그림). 그보다 길면 전체 페이지라 위쪽만 */
const SHOT_SHRINK_UPTO = 1.5;

function screenshot(runId: string, file: string): HTMLElement {
  const box = h('div', { class: 'shot' }, h('span', { class: 'hint' }, '스크린샷 읽는 중…'));
  void api.call('runs.screenshot', { runId, file }).then(
    (r) => {
      if (!r) return replace(box, h('span', { class: 'hint' }, '스크린샷이 없습니다'));
      // 키보드로도 (Tab으로 옮겨 Enter·Space)
      const img = h('img', { src: r.dataUrl, alt: file, title: '눌러서 크게 보기', tabindex: 0, role: 'button' }) as HTMLImageElement;
      const frame = h('div', { class: 'shot-frame' }, img);
      const note = h('span', { class: 'hint shot-note' });
      // 전체 페이지 스크린샷은 아주 길어서, 높이에 맞춰 줄이면 폭이 수십 px로 줄어 읽을 수 없다.
      // 비율은 늘 지키고: 작게 볼 때는 폭 SHOT_MAX_W(칸이 좁으면 칸 폭)까지. 조금 긴 그림은 틀 높이에 맞춰 줄이고,
      // 아주 긴 그림만 틀 높이를 넘는 아래쪽을 가린다. 누르면 전체
      const fit = () => {
        const zoom = box.classList.contains('zoom');
        let w = zoom ? img.naturalWidth : Math.min(img.naturalWidth, SHOT_MAX_W);
        const tall = img.naturalWidth > 0 ? (img.naturalHeight * w) / img.naturalWidth : 0;
        if (!zoom && tall > SHOT_MAX_H && tall <= SHOT_MAX_H * SHOT_SHRINK_UPTO) w = Math.floor((w * SHOT_MAX_H) / tall);
        if (w > 0) frame.style.width = `min(${w + 4}px, 100%)`; // 테두리 2px씩
        note.textContent = zoom ? '눌러서 줄이기' : img.offsetHeight > frame.clientHeight + 1 ? '위쪽만 보입니다 · 눌러서 전체 보기' : '';
      };
      // 칸 폭이 바뀌거나(창 크기, 접힌 칸을 펼침) 그림을 다 읽으면 다시 잰다. 화면에서 빠지면 그만
      const watch = new ResizeObserver(() => (img.isConnected ? fit() : watch.disconnect()));
      watch.observe(frame);
      img.onload = fit;
      img.onclick = () => {
        box.classList.toggle('zoom');
        img.title = box.classList.contains('zoom') ? '눌러서 줄이기' : '눌러서 크게 보기';
        fit();
      };
      img.onkeydown = (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        img.click();
      };
      replace(box, frame, note);
    },
    () => replace(box, h('span', { class: 'hint' }, '스크린샷을 읽지 못했습니다')),
  );
  return box;
}

export function reportView(report: unknown, runId: string, o: { compact?: boolean } = {}): HTMLElement {
  const r = (report ?? {}) as ReportLike;
  const results = r.results ?? [];
  const count = (v: string) => results.filter((x) => x.verdict === v).length;
  return h(
    'div',
    { class: 'report' },
    h(
      'div',
      { class: 'report-sum' },
      h('span', { class: `vbadge big ${r.verdict ?? ''}` }, VERDICT_TEXT[r.verdict ?? ''] ?? r.verdict ?? '?'),
      ` ${r.step ? `단계 ${r.step} · ` : ''}${r.round ?? '?'}회차 · 합격 ${count('pass')} · 불합격 ${count('fail')} · 감정 불가 ${count('blocked')}`,
      r.verifier ? h('span', { class: 'hint' }, ` · 감정사 ${agentName(r.verifier.agent)} (${r.verifier.model ?? '모델 모름'})`) : null,
    ),
    r.checks?.length
      ? h(
          'div',
          { class: 'report-checks' },
          r.checks.map((c) =>
            h('span', { class: `chip ${c.exitCode === 0 ? 'ok' : c.baselineFailed && !c.newFailures.length ? 'warn' : 'bad'}`, title: c.command ?? '' }, `${c.name} ${c.exitCode === 0 ? '통과' : c.baselineFailed && !c.newFailures.length ? '작업 전부터 실패' : '실패'}`),
          ),
        )
      : null,
    knownFailuresBox(r.checks ?? []),
    // 결재 패널에서는 모두 합격이면 기준별 결과를 접어 둔다 (결재 버튼이 멀리 밀리지 않게)
    o.compact && results.length > 0 && count('pass') === results.length
      ? h('details', { class: 'results-fold' }, h('summary', null, `기준별 결과 ${results.length}개 (모두 합격)`), resultsList(results, false))
      : resultsList(results, false),
    appWindowBox(r.window, runId),
    artifactsBox(r.artifacts, runId, o.compact),
    r.e2e?.tests.length
      ? h(
          'details',
          { class: 'e2e', open: !o.compact },
          h('summary', null, `E2E 시험 ${r.e2e.tests.length}개`),
          r.e2e.tests.map((t) =>
            h(
              'div',
              { class: 'e2e-test' },
              h('div', null, h('span', { class: 'mono crit-id' }, t.id), h('span', { class: `vbadge ${t.pass ? 'pass' : 'fail'}` }, t.pass ? '통과' : '실패'), h('span', { class: 'hint' }, ` ${(t.durationMs / 1000).toFixed(1)}초${t.consoleErrors && !t.consoleErrorTexts?.length ? ` · 콘솔 오류 ${t.consoleErrors}` : ''}`)),
              t.error ? h('pre', { class: 'error' }, t.error) : null,
              consoleErrorsBox(t),
              t.screenshot ? screenshot(runId, t.screenshot) : null,
            ),
          ),
        )
      : null,
    r.e2e?.prior?.length ? priorE2eBox(r.e2e.prior, runId, o.compact) : null,
    // 결재 패널에서는 메모를 고칠 점 칸 위에 따로 보인다 (verifierNotesBox)
    r.notes && !o.compact ? h('p', { class: 'notes' }, h('b', null, '메모 '), r.notes) : null,
  );
}

/** E2E 시험 중 브라우저 콘솔 오류 (감정서에 앞의 3개 글이 있을 때만. 예전 감정서는 개수만) */
function consoleErrorsBox(t: { consoleErrors: number; consoleErrorTexts?: string[] }): HTMLElement | null {
  const texts = t.consoleErrorTexts ?? [];
  if (!texts.length) return null;
  const more = t.consoleErrors - texts.length;
  return h(
    'details',
    { class: 'console-errors' },
    h('summary', null, `콘솔 오류 ${t.consoleErrors}개 보기`),
    h('ul', null, texts.map((e) => h('li', { class: 'mono' }, e))),
    more > 0 ? h('p', { class: 'hint' }, `그 밖에 ${more}개는 의뢰 폴더의 e2e 결과에 있습니다`) : null,
  );
}

/** 앞 단계에서 합격한 E2E를 앱이 다시 돌린 결과 (실패한 기준은 이번 감정에서 다시 판정함) */
function priorE2eBox(prior: NonNullable<NonNullable<ReportLike['e2e']>['prior']>, runId: string, compact = false): HTMLElement {
  const failed = prior.filter((p) => !p.pass);
  return h(
    'details',
    { class: 'e2e prior', open: !compact || failed.length > 0 },
    h('summary', null, `앞 단계 E2E 다시 실행 ${prior.length}개 · ${failed.length ? `실패 ${failed.length} (이번 감정에서 다시 판정)` : '모두 통과'}`),
    prior.map((t) =>
      h(
        'div',
        { class: 'e2e-test' },
        h('div', null, h('span', { class: 'mono crit-id' }, t.id), h('span', { class: `vbadge ${t.pass ? 'pass' : 'fail'}` }, t.pass ? '통과' : '실패')),
        t.error ? h('pre', { class: 'error' }, t.error) : null,
        !t.pass && t.screenshot ? screenshot(runId, t.screenshot) : null,
      ),
    ),
  );
}

/** 데스크톱 앱 첫 화면: 감정사가 본 것과 같은 그림. 결재 패널에서도 펼쳐 둔다 (화면 결함은 길드장이 한눈에 봐야 함) */
function appWindowBox(w: ReportLike['window'], runId: string): HTMLElement | null {
  if (!w) return null;
  if (!w.screenshot) {
    return h(
      'details',
      { class: 'app-window failed', open: true },
      h('summary', null, '앱 첫 화면: 찍지 못함'),
      h('pre', { class: 'error' }, w.error ?? '이유를 모릅니다'),
      h('p', { class: 'hint', title: w.command }, '감정사도 이 내용을 보고 판정했습니다. 실행 명령은 거래처 설정에서 고칠 수 있습니다.'),
    );
  }
  return h(
    'details',
    { class: 'app-window', open: true },
    h('summary', null, `앱 첫 화면 · ${w.title ? `"${w.title}" ` : ''}${w.width}×${w.height}${w.blank ? ' · 한 가지 색뿐 (제대로 찍히지 않았을 수 있음)' : ''}`),
    screenshot(runId, w.screenshot),
    h('p', { class: 'hint', title: w.command }, '감정 전에 앱을 띄운 직후의 화면입니다 (조작 없음). 감정사도 같은 그림을 봤습니다. 눌러서 크게 보기'),
  );
}

/**
 * 검사 산출물: 정해진 검사가 남긴 그림 (감정사가 본 것과 같은 그림).
 * 결재 패널에서는 그림이 적을 때만 펼쳐 둔다 (많으면 결재 버튼이 멀리 밀림)
 */
function artifactsBox(a: ReportLike['artifacts'], runId: string, compact = false): HTMLElement | null {
  if (!a || (!a.images.length && !a.others?.length && !a.tooLarge?.length)) return null;
  const more = [
    a.moreImages ? `그림 ${a.moreImages}개 더` : '',
    a.tooLarge?.length ? `너무 커서 뺀 그림 ${a.tooLarge.join(', ')}` : '',
    a.others?.length ? `그 밖의 파일 ${a.others.join(', ')}` : '',
  ].filter(Boolean);
  return h(
    'details',
    { class: 'artifacts', open: !compact || a.images.length <= 4 },
    h('summary', null, `검사 산출물 · 그림 ${a.images.length}개`),
    a.images.map((f) => h('div', { class: 'artifact' }, h('div', { class: 'mono hint' }, f.name), screenshot(runId, f.file))),
    more.length ? h('p', { class: 'hint', title: a.dir }, `${more.join(' · ')} (의뢰 폴더의 ${a.dir})`) : null,
    h('p', { class: 'hint' }, '정해진 검사가 남긴 파일입니다. 감정사도 같은 그림을 봤습니다. 눌러서 크게 보기'),
  );
}

/** 작업 전부터 실패하던 항목 (새 실패로 보지 않은 것). 해석하지 못해 이름이 없으면 경고만 */
function knownFailuresBox(checks: NonNullable<ReportLike['checks']>): HTMLElement | null {
  const known = checks.filter((c) => c.knownFailures?.length || (c.baselineFailed && c.warning));
  if (!known.length) return null;
  return h(
    'details',
    { class: 'known-failures' },
    h('summary', null, `작업 전부터 실패하던 항목 (새 실패로 보지 않음)`),
    known.map((c) =>
      h(
        'div',
        null,
        h('span', { class: 'mono' }, c.name),
        c.knownFailures?.length ? h('ul', null, c.knownFailures.slice(0, 12).map((f) => h('li', { class: 'mono' }, f)), c.knownFailures.length > 12 ? h('li', { class: 'hint' }, `외 ${c.knownFailures.length - 12}개`) : null) : null,
        c.warning ? h('p', { class: 'hint' }, c.warning) : null,
      ),
    ),
  );
}

// ---------------------------------------------------------------- 탭

export type TabId = 'log' | 'spec' | 'report' | 'diff' | 'stages';
export const TABS: [TabId, string][] = [
  ['log', '기록'],
  ['spec', '의뢰서'],
  ['report', '감정서'],
  ['diff', '변경'],
  ['stages', '단계'],
];

export async function specTab(runId: string): Promise<HTMLElement> {
  const [spec, acc] = await Promise.all([api.call('runs.artifact', { runId, kind: 'spec' }), api.call('runs.artifact', { runId, kind: 'acceptance' })]);
  if (!spec) return h('p', { class: 'empty' }, '아직 의뢰서가 없습니다. 전략실에서 쓰는 중입니다.');
  let criteria: { id: string; desc: string; verify: string }[] = [];
  try {
    criteria = JSON.parse(acc?.text ?? '[]') as typeof criteria;
  } catch {
    /* 무시 */
  }
  return h('div', null, markdown(spec.text), criteria.length ? [h('h4', null, `완료 기준 ${criteria.length}개`), criteriaList(criteria)] : null);
}

export async function reportTab(d: RunDetail): Promise<HTMLElement> {
  const rounds = d.stages.filter((s) => s.kind === 'verify' && s.status === 'succeeded' && s.round > 0).map((s) => s.round);
  if (!rounds.length) return h('p', { class: 'empty' }, '아직 감정서가 없습니다.');
  const body = h('div');
  const select = h('select', { class: 'input small' }, [...rounds].reverse().map((r) => h('option', { value: String(r) }, `${r}회차`))) as HTMLSelectElement;
  const load = async () => {
    const a = await api.call('runs.artifact', { runId: d.run.id, kind: 'report', round: Number(select.value) });
    let parsed: unknown = null;
    try {
      parsed = a ? JSON.parse(a.text) : null;
    } catch {
      /* 무시 */
    }
    replace(body, parsed ? reportView(parsed, d.run.id) : h('p', { class: 'empty' }, '감정서를 읽지 못했습니다.'));
  };
  select.onchange = () => void load();
  await load();
  return h('div', null, rounds.length > 1 ? h('label', { class: 'field inline' }, h('span', null, '회차'), select) : null, body);
}

const DIFF_STATUS: Record<DiffFile['status'], string> = { added: '새 파일', deleted: '지움', modified: '바뀜', renamed: '이름 바꿈', copied: '복사' };

function diffCounts(f: { add: number; del: number; binary?: boolean }): HTMLElement {
  if (f.binary) return h('span', { class: 'diff-counts mono' }, '바이너리');
  return h('span', { class: 'diff-counts mono' }, h('span', { class: 'n-add' }, `+${f.add}`), ' ', h('span', { class: 'n-del' }, `−${f.del}`));
}

/** 내용 줄이 없는 파일의 한 줄 설명 */
function emptyText(f: DiffFile): string {
  if (f.omitted || f.partial) return '변경이 너무 커서 이 파일의 내용은 싣지 못했습니다. 저장소에서 브랜치를 직접 보세요.';
  if (f.binary) return '바이너리 파일이라 내용은 보여 주지 않습니다.';
  if (f.status === 'renamed') return '내용은 그대로이고 이름만 바뀌었습니다.';
  if (f.status === 'copied') return '내용 그대로 복사했습니다.';
  if (f.status === 'added') return '빈 파일입니다.';
  if (f.status === 'deleted') return '빈 파일을 지웠습니다.';
  if (f.mode) return '권한만 바뀌었습니다.';
  return '내용 변경 없음';
}

function diffBody(f: DiffFile): HTMLElement {
  if (!f.lines.length) return h('p', { class: 'hint' }, emptyText(f));
  const lines = h('div', { class: 'diff-lines' });
  const frag = document.createDocumentFragment();
  for (const l of f.lines) {
    frag.appendChild(
      l.kind === 'hunk' || l.kind === 'note'
        ? h('span', { class: l.kind }, l.text)
        : h('span', { class: l.kind }, h('i', null, l.old === undefined ? '' : String(l.old)), h('i', null, l.new === undefined ? '' : String(l.new)), l.text),
    );
  }
  if (f.partial) frag.appendChild(h('span', { class: 'note' }, '… 변경이 너무 커서 여기까지만 실었습니다'));
  lines.appendChild(frag);
  return h('pre', { class: 'diff' }, lines);
}

/** 접힌 채로 시작한 칸은 처음 펼칠 때 내용을 그린다 (잠금 파일 같은 큰 변경) */
function ensureBody(box: HTMLDetailsElement, f: DiffFile): void {
  if (box.childElementCount === 1) box.append(diffBody(f));
}

/** 파일 하나: 접는 칸 */
function diffFileBox(f: DiffFile): HTMLDetailsElement {
  const folded = startsFolded(f);
  const name = f.from ? `${f.from} → ${f.path}` : f.path;
  const box = h(
    'details',
    { class: 'diff-file', open: !folded, dataset: { path: f.path } },
    h(
      'summary',
      null,
      h('span', { class: `diff-kind ${f.status}` }, DIFF_STATUS[f.status]),
      h('span', { class: 'diff-path mono', title: name }, name),
      f.mode ? h('span', { class: 'diff-mode mono', title: '파일 권한' }, f.mode) : null,
      f.omitted ? h('span', { class: 'diff-mode' }, '내용 생략') : f.partial ? h('span', { class: 'diff-mode' }, '앞부분만') : null,
      diffCounts(f),
    ),
  ) as HTMLDetailsElement;
  if (!folded) ensureBody(box, f);
  else box.addEventListener('toggle', () => box.open && ensureBody(box, f));
  return box;
}

export async function diffTab(runId: string): Promise<HTMLElement> {
  const a = await api.call('runs.artifact', { runId, kind: 'diff' });
  if (!a || !a.text.trim()) return h('p', { class: 'empty' }, '아직 변경이 없습니다.');
  const parsed = parseDiff(a.text);
  // git 오류 글처럼 diff가 아니면 그대로 보여 준다
  if (!parsed.files.length && !a.listing?.length) return h('div', null, h('p', { class: 'hint mono' }, a.name), h('pre', { class: 'diff' }, a.text));
  const d = a.truncated && a.listing ? completeTruncated(parsed, a.listing) : parsed;
  const boxes = d.files.map(diffFileBox);
  const openAll = (open: boolean) => {
    boxes.forEach((b, i) => {
      if (open) ensureBody(b, d.files[i]!);
      b.open = open;
    });
  };
  const jump = (i: number) => {
    const b = boxes[i]!;
    // 내용을 먼저 그려야 그 칸을 맨 위까지 올릴 수 있다 (toggle 이벤트는 스크롤 뒤에 온다)
    ensureBody(b, d.files[i]!);
    b.open = true;
    b.scrollIntoView({ block: 'start' });
    b.querySelector('summary')?.focus({ preventScroll: true });
  };
  const omitted = d.files.filter((f) => f.omitted).length;
  return h(
    'div',
    { class: 'diff-view' },
    h('p', { class: 'hint mono' }, a.name),
    a.truncated
      ? h(
          'div',
          { class: 'warn-box diff-truncated' },
          h('b', null, icon('warn'), omitted && omitted === d.files.length ? ' 변경이 너무 커서 내용을 싣지 못했습니다' : ' 변경이 커서 앞부분만 실었습니다'),
          h(
            'p',
            null,
            a.listing
              ? `파일 목록과 줄 수는 전체입니다. ${omitted === d.files.length ? '파일마다 내용은 저장소에서 브랜치를 직접 보세요.' : omitted ? `뒤쪽 ${omitted}개 파일은 내용을 싣지 못했습니다("내용 생략").` : ''}`
              : '뒤쪽 파일은 목록에서도 빠졌을 수 있습니다. 최종 결재 때는 결재 패널의 변경 요약(diff --stat)에서 전체 파일을 볼 수 있습니다.',
          ),
        )
      : null,
    h(
      'div',
      { class: 'diff-summary' },
      h('b', null, `파일 ${d.files.length}개`),
      diffCounts(d),
      h('span', { class: 'spacer' }),
      d.files.length > 1 ? [h('button', { type: 'button', class: 'btn small', onclick: () => openAll(true) }, '모두 펼치기'), h('button', { type: 'button', class: 'btn small', onclick: () => openAll(false) }, '모두 접기')] : null,
    ),
    d.files.length > 1
      ? h(
          'ol',
          { class: 'diff-files' },
          d.files.map((f, i) =>
            h(
              'li',
              null,
              h(
                'button',
                { type: 'button', class: 'linkish', title: f.from ? `${f.from} → ${f.path}` : f.path, onclick: () => jump(i) },
                h('span', { class: `diff-kind ${f.status}` }, DIFF_STATUS[f.status]),
                h('span', { class: 'diff-path mono' }, f.path),
                f.omitted ? h('span', { class: 'diff-mode' }, '내용 생략') : null,
              ),
              diffCounts(f),
            ),
          ),
        )
      : null,
    boxes,
  );
}

function span(start: string, end: string | null): string {
  if (!end) return '진행 중';
  return duration(Date.parse(end) - Date.parse(start));
}

export function stagesTab(d: RunDetail): HTMLElement {
  const tokens = (n: number | null) => (n === null ? '-' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  // 나눈 의뢰: 구현·시험·감정의 회차는 단계마다 이어 세므로 몇째 단계의 것인지 함께 (회차 2가 다시 한 것이 아니라 둘째 단계일 수 있다)
  const stepped = d.run.stepCount > 1;
  const stepOf = stepped ? stepsOfStages(d.stages, d.run.step) : [];
  const stepCell = (i: number) => {
    const k = stepOf[i] ?? null;
    return h('td', null, k === null ? '' : `${k}/${d.run.stepCount}`);
  };
  return h(
    'div',
    null,
    h('h4', null, '단계'),
    h(
      'table',
      { class: 'grid' },
      h('thead', null, h('tr', null, ['단계', ...(stepped ? ['나눈 단계'] : []), '회차', '상태', '결과', '시간', '시작'].map((x) => h('th', null, x)))),
      h(
        'tbody',
        null,
        d.stages.map((s, i) =>
          h(
            'tr',
            { class: `st-${s.status}`, title: s.detail ?? '' },
            h('td', null, STAGE_TEXT[s.kind]),
            stepped ? stepCell(i) : null,
            h('td', null, String(s.round)),
            h('td', null, resultText(s.status)),
            h('td', { title: s.outcome ?? '' }, resultText(s.outcome)),
            h('td', null, span(s.startedAt, s.endedAt)),
            h('td', null, clock(Date.parse(s.startedAt))),
          ),
        ),
      ),
    ),
    h('h4', null, '에이전트 호출'),
    d.attempts.length
      ? h(
          'table',
          { class: 'grid' },
          h('thead', null, h('tr', null, ['길드원', '직무', '모델', '입력(캐시)/출력', '비용', '시간', '결과'].map((x) => h('th', null, x)))),
          h(
            'tbody',
            null,
            d.attempts.map((a) =>
              h(
                'tr',
                { title: a.error ?? a.logDir },
                h('td', null, agentName(a.agent)),
                h('td', null, AGENT_DUTY_TEXT[a.role] ?? a.role),
                h('td', { class: 'mono' }, a.model ?? '-'),
                h('td', null, `${tokens(a.inputTokens)}(${tokens(a.cachedInputTokens)})/${tokens(a.outputTokens)}`),
                h('td', null, a.costUsd === null ? '-' : `$${a.costUsd.toFixed(2)}`),
                h('td', null, a.durationMs === null ? span(a.startedAt, a.endedAt) : duration(a.durationMs)),
                h('td', { title: a.outcome ?? '' }, resultText(a.outcome)),
              ),
            ),
          ),
        )
      : h('p', { class: 'empty' }, '아직 없습니다.'),
  );
}
