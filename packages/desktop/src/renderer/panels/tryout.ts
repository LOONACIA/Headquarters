// 최종 결재의 직접 써 보기 칸. 백엔드가 상태를 알려 오면 결재 패널 전체가 아니라 이 칸만 다시 그린다.
import { clock, tryOutNote } from '../../shared/labels.js';
import type { RunDetail, TryOutState } from '@hq/service/protocol';
import { api } from '../api.js';
import { errorText, h, replace } from '../dom.js';
import { icon } from '../pixel/view.js';
import type { PanelCtx } from './common.js';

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

export function tryOutBox(d: RunDetail, ctx: PanelCtx): HTMLElement | null {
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
