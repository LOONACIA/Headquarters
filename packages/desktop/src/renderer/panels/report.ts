// 감정서: 기준별 판정, 스크린샷, E2E 콘솔 오류, 앞 단계 E2E, 앱 창, 검사 산출물, 원래 실패하던 검사.
import type { VerifyReport, VerifyResult } from '@hq/core';
import { agentText, shortRunPaths } from '../../shared/labels.js';
import { api } from '../api.js';
import { h, replace } from '../dom.js';
import { memberName } from '../skin.js';

/** 감정서(VerifyReport). 저장소의 report-N.json에서 읽은 것은 예전 판일 수 있어 칸마다 없을 수 있다고 본다 */
type ReportLike = Partial<VerifyReport>;

const VERDICT_TEXT: Record<string, string> = { pass: '합격', fail: '불합격', blocked: '감정 불가' };
const DEFECT_TEXT: Record<string, string> = { implementation: '구현 결함', spec: '의뢰서 결함', none: '' };

export function resultsList(results: VerifyResult[], onlyProblems = false): HTMLElement {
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

export function reportView(report: unknown, runId: string, o: { compact?: boolean; place?: string } = {}): HTMLElement {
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
      // 자리(단계·회차)는 부르는 쪽이 정한다: 엔진 회차(r.round)는 의뢰 전체로 이어 세서 그대로 쓰지 않는다
      `${o.place ? ` ${o.place} ·` : ''} 합격 ${count('pass')} · 불합격 ${count('fail')} · 감정 불가 ${count('blocked')}`,
      r.verifier ? h('span', { class: 'hint' }, ` · 감정사 ${memberName('verify', runId)} (${agentText(r.verifier.agent)} · ${r.verifier.model ?? '모델 모름'})`) : null,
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
    r.e2e?.tests.length || r.e2e?.appDown
      ? h(
          'details',
          { class: 'e2e', open: !o.compact || !!r.e2e.appDown },
          h('summary', r.e2e.app ? { title: `테스트마다 화면에 보이지 않는 곳에 띄워 조작: ${r.e2e.app}` } : null, r.e2e.appDown ? 'E2E 시험 못 함 · 앱이 끝남' :`E2E 시험 ${r.e2e.tests.length}개${r.e2e.app ? ' · 앱을 띄워 조작' : ''}`),
          r.e2e.appDown ? h('p', { class: 'hint' }, '테스트를 쓰려고 앱을 다시 띄웠더니 앱이 끝나 테스트를 돌리지 못했습니다. 감정사가 테스트 없이 코드로 판정했습니다.') : null,
          r.e2e.appDown ? h('pre', { class: 'error' }, r.e2e.appDown) : null,
          r.e2e.wpf ? h('p', { class: 'hint' }, 'WPF 앱이라 화면에 보이지 않는 곳에서는 그림이 비어 있습니다. 감정사는 테스트 뒤 창의 컨트롤 글로 판정했습니다 (의뢰 폴더 e2e 결과의 uiTree).') : null,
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
  if (!('screenshot' in w)) {
    return h(
      'details',
      { class: 'app-window failed', open: true },
      h('summary', null, w.environment ? '앱 첫 화면: 띄우지 못함 (이 컴퓨터의 문제)' : '앱 첫 화면: 찍지 못함'),
      h('pre', { class: 'error' }, w.error ?? '이유를 모릅니다'),
      h(
        'p',
        { class: 'hint', title: w.command },
        w.environment ? 'Headquarters 쪽에서 앱을 띄우지 못했습니다. 앱이나 실행 명령의 문제가 아니며, 감정사도 그렇게 알고 판정했습니다.' : '감정사도 이 내용을 보고 판정했습니다. 실행 명령은 거래처 설정에서 고칠 수 있습니다.',
      ),
    );
  }
  return h(
    'details',
    { class: 'app-window', open: true },
    h('summary', null, `앱 첫 화면 · ${w.title ? `"${w.title}" ` : ''}${w.width}×${w.height}${w.blank ? ' · 한 가지 색뿐 (제대로 찍히지 않았을 수 있음)' : w.hiddenWpf ? ' · WPF를 숨은 화면에서 찍음 (내용이 그려지지 않았을 수 있음)' : w.contentBlank ? ' · 내용 칸이 한 가지 색 (제대로 찍히지 않았을 수 있음)' : ''}`),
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
