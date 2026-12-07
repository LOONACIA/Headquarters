// 장부: 거래처의 의뢰마다 결과·회차·결재 수·시간·비용, CSV로 받기.
import type { Project } from '@hq/core';
import { api } from '../api.js';
import { errorText, h } from '../dom.js';
import { icon } from '../pixel/view.js';
import { goalHeadline, isFirstTry, ledgerCsv, ledgerTotals, type LedgerRow } from '@hq/service/protocol';
import { PR_STATE_SHORT, duration, lookOf } from '../../shared/labels.js';
import { type Toast, modal } from './modal.js';

/** 현지 날짜 YYYY-MM-DD. toISOString은 UTC라 한국 시간 오전 9시 전에는 전날이 된다 (의뢰 id도 현지 날짜를 쓴다) */
function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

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
  // 길드가 일을 마친 의뢰 (PR이 아직 머지되지 않았거나 돌려보낸 것도): 재작업·기준 합격은 길드 일의 품질이라 이것으로 센다
  const finished = t.done + t.reviewing + t.delivered + t.returned;
  const look = (r: LedgerRow) => lookOf(r.status, r.prOutcome);
  const save = h('button', { class: 'btn', type: 'button', disabled: rows.length === 0 }, icon('folder'), 'CSV로 저장') as HTMLButtonElement;
  const close = h('button', { class: 'btn', type: 'button' }, '닫기') as HTMLButtonElement;
  const money = (v: number | null) => (v === null ? '-' : `$${v.toFixed(2)}`);
  const summary = h(
    'div',
    { class: 'ledger-summary' },
    h('p', null, h('b', null, `의뢰 ${t.runs}건`), ` — 완료 ${t.done}${t.returned ? ` · 돌려보냄 ${t.returned}` : ''}${t.reviewing ? ` · 검수 중 ${t.reviewing}` : ''}${t.delivered ? ` · 납품함 ${t.delivered}` : ''} · 철회 ${t.cancelled}${t.failed ? ` · 실패 ${t.failed}` : ''}${t.open ? ` · 진행 중 ${t.open}` : ''}`),
    h('p', null, `재작업 없이 합격 ${t.firstTry}/${finished}건 · 끝낸 의뢰의 기준 ${t.criteriaPass}/${t.criteriaTotal} 합격`),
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
                { class: `ledger-row tone-${look(r).tone}${isFirstTry(r) ? ' first-try' : ''}`, dataset: { run: r.runId }, title: r.goal, onclick: () => (dlg.close(), onSelect(r.runId)) },
                // 같은 날 붙인 의뢰가 많아 시각까지 (예: 12. 6. 10:06)
                h('td', { class: 'mono' }, new Date(r.createdAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })),
                h('td', { class: 'ledger-goal' }, goalHeadline(r.goal, 40)),
                // 모든 거래처를 볼 때만: 어느 거래처의 의뢰인지
                project ? null : h('td', { class: 'ledger-project', title: r.project }, r.project),
                h('td', { title: look(r).hint ?? null }, look(r).text, r.pr?.state ? h('small', { class: 'pr-state', title: r.pr.url }, ` · ${PR_STATE_SHORT[r.pr.state]}`) : null),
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
    const a = h('a', { href: URL.createObjectURL(new Blob([ledgerCsv(rows)], { type: 'text/csv' })), download: `ledger-${project?.id ?? 'all'}-${localDay(new Date())}.csv` }) as HTMLAnchorElement;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
}
