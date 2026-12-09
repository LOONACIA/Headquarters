// 의뢰 상세의 머리: 상태 칩, 제목, 사유, 단계·회차 요약, 철회·이어 가기·다시 붙이기.
import type { PrState, Project } from '@hq/core';
import { AGENT_DUTY_TEXT, PR_STATE_TEXT, afterText, agentText, decisionText, josa, retryText, roundsOf, runLook } from '../../shared/labels.js';
import { goalHeadline, type RunDetail, type RunSummary } from '@hq/service/protocol';
import { api } from '../api.js';
import { ask } from '../dialogs.js';
import { errorText, h, type Child } from '../dom.js';
import { icon } from '../pixel/view.js';
import { memberName } from '../skin.js';
import { type PanelCtx, isTerminalStatus, act, askSubject, statusBadge } from './common.js';
import { revokeDelegationButton } from './gates.js';

/** 의뢰의 첫 줄 (제목으로 쓴다). 마크다운 제목 기호(# )는 뺀다: 장부·알림과 같은 제목 */
export function goalTitle(goal: string): string {
  return goalHeadline(goal, Infinity);
}
const goalRest = (goal: string) => goal.trim().includes('\n');
/** 긴 글을 n자로 줄인다 */
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 순서 대기, 결재함, 앞 의뢰 기다림 표시 (진행 중은 따로) */
export function drivingChip(s: Pick<RunSummary, 'driving' | 'decided' | 'after' | 'run'>): HTMLElement | null {
  if (s.decided) return h('span', { class: 'chip decided', title: decidedText(s.decided) }, `${decisionText(s.decided.action)} · 차례 기다림`);
  if (s.driving === 'queued') return h('span', { class: 'chip', title: '동시에 진행할 수 있는 의뢰 수가 차 있습니다. 진행 중인 의뢰가 결재나 끝에 닿으면 시작합니다' }, '순서 대기');
  if (waitsAfter(s)) return h('span', { class: 'chip after', title: afterTitle(s.after!) }, '앞 의뢰 기다림');
  return null;
}

/** 앞 의뢰가 머지되기를 기다리는 접수 의뢰 (차례 잇기, 설계 결정 62) */
export function waitsAfter(s: Pick<RunSummary, 'after' | 'run'>): boolean {
  return s.run.status === 'queued' && s.after?.state === 'waiting';
}

function afterTitle(a: NonNullable<RunSummary['after']>): string {
  return `앞 의뢰 ${a.title ? `「${a.title}」` : a.runId}${a.on === 'pr' ? '의 납품 요청서(PR)' : ''}${a.on === 'pr' ? '가' : '이(가)'} 머지되면 그 위에서 시작합니다`;
}

function decidedText(d: NonNullable<RunSummary['decided']>): string {
  return `${josa(decisionText(d.action), '으로', '로')} 결재했습니다. 다른 의뢰가 진행 중이라, 그 의뢰가 결재나 끝에 닿으면 이 결재대로 이어 갑니다.`;
}

export function detailHead(d: RunDetail, project: Project | undefined, ctx: PanelCtx): HTMLElement {
  const r = d.run;
  const terminal = isTerminalStatus(r.status);
  const chips: Child[] = [statusBadge(r)];
  // PR로 납품한 의뢰의 "PR을 만들었습니다"는 받아들여질 때까지 중립 색 (돌려보냄의 붉은색은 배지에만)
  const look = runLook(r);
  const reasonTone = look.outcome && look.outcome !== 'accepted' ? 'review' : look.tone;
  if (r.kind === 'solo') chips.push(h('span', { class: 'chip solo' }, '단독 실행 (걷어낸 비교 실험의 기록)'));
  if (d.driving === 'running') chips.push(h('span', { class: 'chip live' }, '● 진행 중'));
  // 결재를 의뢰를 붙인 세션에 맡김 (설계 결정 56, 전부 맡김은 58). 거두기는 결재 중이면 결재 패널에서, 아니면 아래 단추로 (언제든 거둘 수 있게)
  if (r.delegated && !terminal) {
    chips.push(
      r.delegatedAll
        ? h('span', { class: 'chip', title: '의뢰를 붙인 세션이 모든 결재를 정합니다. 머지·PR은 감정에 모두 합격하고 조심할 파일·충돌이 없을 때만, 의뢰 철회도 합니다' }, '결재 전부 위임')
        : h('span', { class: 'chip', title: '의뢰를 붙인 세션이 설계 결재·고쳐 오게 하기·호출을 정합니다. 머지·PR·의뢰 철회는 길드장만 합니다' }, '결재 위임'),
    );
  }
  const dchip = drivingChip(d);
  if (dchip) chips.push(dchip);
  chips.push(h('span', { class: 'chip mono', title: '실행 ID' }, r.id));
  // 셋째 값: 시각 줄 (작은 창에서 결재를 기다리는 동안은 숨겨 결재 칸에 자리를 준다. 날짜는 실행 ID와 기록 탭에도 있음)
  const meta: [string, string | null, 'when'?][] = [
    ['거래처', project ? project.name : r.projectId],
    // 시작한 뒤에는 기록에 남으므로 기다리는 동안과 앞 의뢰 호출에서만 (작은 창에서 결재 칸을 밀어내지 않게 제목은 줄임)
    ['앞 의뢰', d.after && (r.status === 'queued' || r.escalation?.kind === 'after') ? `${clip(d.after.title ?? d.after.runId, 32)} · ${afterText(d.after)}` : null],
    ['브랜치', r.branch],
    ...progressMeta(d, terminal),
    ['접수', new Date(r.createdAt).toLocaleString(), 'when'],
    ['끝', r.finishedAt ? new Date(r.finishedAt).toLocaleString() : null, 'when'],
  ];
  const cancel = h('button', { class: 'btn danger small' }, '의뢰 철회') as HTMLButtonElement;
  cancel.onclick = async () => {
    if (!(await ask('이 의뢰를 철회할까요? 일하던 에이전트를 멈춥니다. 브랜치는 남깁니다.', { ok: '의뢰 철회', danger: true, subject: askSubject(r) }))) return;
    void act(cancel, ctx, () => api.call('runs.cancel', { runId: r.id }), '철회를 요청했습니다');
  };
  const resume = h('button', { class: 'btn small' }, '이어 가기') as HTMLButtonElement;
  resume.onclick = () => void act(resume, ctx, () => api.call('runs.resume', { runId: r.id }), '이어 갑니다');
  // 앞 의뢰를 기다리는 의뢰는 이어 갈 것이 없다: 대신 기다리지 않고 시작
  const waiting = waitsAfter(d);
  const canResume = !terminal && !d.gate && d.driving === null && !waiting;
  const startNow = h('button', { class: 'btn small', id: 'start-now', title: '앞 의뢰를 기다리지 않고 지금의 기본 브랜치에서 시작합니다' }, '기다리지 않고 시작') as HTMLButtonElement;
  startNow.onclick = async () => {
    if (!(await ask('앞 의뢰를 기다리지 않고 지금 시작할까요? 앞 의뢰의 변경 없이 지금의 기본 브랜치에서 시작합니다.', { ok: '지금 시작', subject: askSubject(r) }))) return;
    void act(startNow, ctx, () => api.call('runs.startNow', { runId: r.id }), '기다리지 않고 시작합니다');
  };
  return h(
    'div',
    // 결재 대기(아직 결재하지 않음): 작은 창에서 머리를 줄인다 (detail.css)
    { class: `detail-head${d.gate && !d.decided ? ' gating' : ''}` },
    h('div', { class: 'chips' }, chips),
    h('h2', { class: 'goal', title: r.goal }, goalTitle(r.goal)),
    goalRest(r.goal) ? h('details', { class: 'goal-more' }, h('summary', null, '의뢰 내용 전체'), h('p', { class: 'goal-full' }, r.goal)) : null,
    // 길드장 호출의 사유는 결재 패널이 쉬운 말로 풀고 원문은 접어 둔다. "PR을 만들었습니다: <주소>"는 바로 아래 납품 요청서 줄과 같다
    r.statusReason && !d.decided && d.gate !== 'escalation' && !(r.prUrl && r.statusReason.includes(r.prUrl)) ? h('p', { class: `reason tone-${reasonTone}` }, r.statusReason) : null,
    d.decided ? h('p', { class: 'reason tone-decided' }, decidedText(d.decided)) : null,
    prLine(r, ctx),
    h(
      'dl',
      { class: 'meta' },
      meta.filter(([, v]) => v).map(([k, v, cls]) => [h('dt', { class: cls ?? null }, k), h('dd', { class: cls ?? null, title: v ?? '' }, v)]),
    ),
    terminal
      ? r.status !== 'done' && r.kind === 'pipeline' && ctx.repost
        ? h('div', { class: 'detail-actions' }, h('button', { class: 'btn small', id: 'repost', title: '같은 내용으로 새 의뢰 창을 엽니다. 고쳐서 붙일 수 있습니다', onclick: () => ctx.repost?.(r) }, icon('pin'), '다시 붙이기'))
        : null
      : h('div', { class: 'detail-actions' }, canResume ? resume : null, resumeWithButtons(d, ctx), waiting ? startNow : null, r.delegated && !d.gate ? revokeDelegationButton(d, ctx) : null, d.gate ? null : cancel),
  );
}

/**
 * 사용 한도로 쉬는 의뢰를 다른 에이전트에게 맡겨 지금 이어 가기 (설계 결정 64). 재개 시각을 기다리지 않는다.
 * 고를 수 있는 에이전트는 엔진이 정한다 (구현한 에이전트는 감정하지 않고, 감정 담당은 구현하지 않음)
 */
function resumeWithButtons(d: RunDetail, ctx: PanelCtx): HTMLElement[] {
  const c = d.resumeChoices;
  if (!c) return [];
  const duty = `${memberName(c.role, d.run.id)}(${AGENT_DUTY_TEXT[c.role] ?? c.role})`;
  const how = c.role === 'implement' ? '하다 만 변경은 작업 폴더에 남아 있어 그 위에서 이어 갑니다.' : '이 단계를 처음부터 다시 합니다.';
  return c.choices.map(({ agent, limitedUntil, owner }) => {
    const name = agentText(agent);
    const notes = [
      limitedUntil !== undefined ? `${josa(name, '은', '는')} 이 의뢰에서 사용 한도에 걸렸습니다 (${limitedUntil ? `${new Date(limitedUntil).toLocaleString()}에 풀림` : '언제 풀리는지 모름'}).` : '',
      owner ? `${josa(name, '은', '는')} 길드장이 직접 쓰는 에이전트라 저절로 넘길 때는 사용률을 보지만, 여기서 고르면 보지 않습니다.` : '',
    ].filter(Boolean);
    const b = h('button', { class: 'btn small', dataset: { resumeWith: agent }, title: `${duty}의 일을 ${name}에게 맡겨, 한도가 풀리기를 기다리지 않고 지금 이어 갑니다` }, `${name}에게 맡겨 이어 가기`) as HTMLButtonElement;
    b.onclick = async () => {
      const message = [`${duty}의 일을 ${name}에게 맡겨 지금 이어 갈까요?`, how, ...notes].join(' ');
      if (!(await ask(message, { ok: '맡겨 이어 가기', subject: askSubject(d.run) }))) return;
      void act(b, ctx, () => api.call('runs.resume', { runId: d.run.id, agent }), `${name}에게 맡겨 이어 갑니다`);
    };
    return b;
  });
}

/**
 * 요약의 단계·설계·구현·감정 줄. 단계는 의뢰를 나눈 단계, 회차는 같은 일을 다시 한 번호다 (구현·감정은 단계마다 1부터, 처음이면 "처음").
 * 진행 중이면 지금 단계 기준이고, 끝난 의뢰는 의뢰 전체의 횟수를 보인다
 */
function progressMeta(d: RunDetail, terminal: boolean): [string, string | null][] {
  const r = d.run;
  const stepped = r.stepCount > 1;
  const passed = r.steps.filter((s) => s.passedRound !== null).length;
  const returns = r.designReturns ? ` (복귀 ${r.designReturns})` : '';
  if (terminal)
    return [
      ['단계', stepped ? `${r.stepCount}단계${passed < r.stepCount ? ` 가운데 ${passed}단계 합격` : ''}` : null],
      ['설계', r.designRound ? `모두 ${r.designRound}번${returns}` : null],
      ['구현', r.implAttempt ? `모두 ${r.implAttempt}번` : null],
      ['감정', r.verifyRound ? `모두 ${r.verifyRound}번` : null],
    ];
  const roundOf = roundsOf(d.stages, r.step);
  // 지금 단계에서 한 마지막 구현·감정 (다음 단계로 막 넘어가 아직 하지 않았으면 없음)
  const here = (kind: 'implement' | 'verify', round: number) => {
    const p = round > 0 ? roundOf(kind, round) : null;
    return p && (!stepped || p.step === r.step) ? p : null;
  };
  const impl = here('implement', r.implAttempt);
  const verify = here('verify', r.verifyRound);
  const max = r.config.maxImplRetries;
  return [
    ['단계', stepped ? `${r.step}/${r.stepCount}${passed ? ` · ${passed > 1 ? `단계 1~${passed}` : '단계 1'} 합격` : ''}` : null],
    ['설계', r.designRound ? `${retryText(r.designRound) || '처음'}${returns}` : null],
    ['구현', impl ? `${retryText(impl.nth) || '처음'} · 재시도 ${r.implRetries}/${max}` : null],
    ['감정', verify ? retryText(verify.nth) || '처음' : null],
  ];
}

const PR_TONE: Record<PrState, string> = { open: '', merged: 'ok', closed: 'warn' };

/** 납품 요청서(PR) 줄: 주소, 의뢰인이 검수 중인지·받아들였는지·돌려보냈는지. 열려 있으면 지금 다시 확인하기 */
function prLine(r: RunDetail['run'], ctx: PanelCtx): HTMLElement | null {
  if (!r.prUrl) return null;
  const url = r.prUrl;
  const state = r.prState;
  // 마지막 확인이 실패했으면 그 시각은 시도한 시각이다 (상태는 그 전에 읽은 것)
  const checked = r.prCheckedAt ? `${r.prCheckError ? '마지막 확인 시도(실패)' : '마지막 확인'}: ${new Date(r.prCheckedAt).toLocaleString()}` : '';
  const when = [r.prStateAt ? `${state === 'merged' ? '머지' : '닫음'}: ${new Date(r.prStateAt).toLocaleString()}` : '', checked].filter(Boolean).join(' · ');
  const recheck = h('button', { type: 'button', class: 'btn small', id: 'pr-recheck', title: 'GitHub에서 지금 상태를 읽습니다 (gh). 열려 있는 동안은 앱이 저절로도 봅니다' }, '다시 확인') as HTMLButtonElement;
  recheck.onclick = () => {
    recheck.disabled = true;
    api
      .call('runs.followPr', { runId: r.id })
      .then(
        (res) => {
          if (res.error) ctx.toast('warn', `납품 요청서 상태를 읽지 못했습니다: ${res.error}`);
          else if (res.state === state) ctx.toast('info', `그대로입니다: ${res.state ? PR_STATE_TEXT[res.state] : '모름'}`);
          ctx.refresh();
        },
        (e: unknown) => ctx.toast('error', errorText(e)),
      )
      .finally(() => (recheck.disabled = false));
  };
  return h(
    'p',
    { class: 'pr-line' },
    '납품 요청서: ',
    h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), void api.openExternal(url)) }, url),
    ' ',
    state ? h('span', { class: `chip ${PR_TONE[state]}`, title: when }, PR_STATE_TEXT[state]) : null,
    r.prCheckError ? [' ', h('span', { class: 'chip warn', title: `${checked}\n${r.prCheckError}` }, '상태를 읽지 못함')] : null,
    state === 'open' || state === null ? [' ', recheck] : null,
  );
}
