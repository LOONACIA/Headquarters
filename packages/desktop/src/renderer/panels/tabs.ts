// 가운데 아래 탭: 의뢰서, 감정서, 변경(파일별로 접는 칸), 작업(설계·구현·시험·감정 기록과 에이전트 호출).
import { AGENT_DUTY_TEXT, STAGE_TEXT, agentText, clock, duration, placeText, resultText, retryText, roundsOf, tokenText } from '../../shared/labels.js';
import { isDuty } from '../../shared/scene.js';
import { completeTruncated, parseDiff, startsFolded, type DiffFile, type RunDetail } from '@hq/service/protocol';
import { api } from '../api.js';
import { h, replace } from '../dom.js';
import { markdown } from '../markdown.js';
import { icon } from '../pixel/view.js';
import { memberName } from '../skin.js';
import { criteriaList } from './gates.js';
import { reportView } from './report.js';

export type TabId = 'log' | 'spec' | 'report' | 'diff' | 'stages';
export const TABS: [TabId, string][] = [
  ['log', '기록'],
  ['spec', '의뢰서'],
  ['report', '감정서'],
  ['diff', '변경'],
  ['stages', '작업'],
];

const sizeText = (n: number) => (n < 1024 ? `${n}B` : n < 1024 ** 2 ? `${Math.round(n / 1024)}KB` : `${(n / 1024 ** 2).toFixed(1)}MB`);

/** 의뢰에 붙인 참고 자료 (결정 65): 이름과 크기, 담당들이 읽는 폴더 */
function attachmentsBox(a: NonNullable<RunDetail['attachments']>): HTMLElement {
  return h(
    'section',
    { class: 'attach-box' },
    h('h4', null, `참고 자료 ${a.entries.length}개`),
    h(
      'ul',
      { class: 'attach-list' },
      a.entries.map((e) => h('li', null, h('span', { class: 'attach-name' }, e.kind === 'dir' ? `${e.name}/` : e.name), h('span', { class: 'hint' }, e.kind === 'dir' ? `파일 ${e.files}개 · ${sizeText(e.bytes)}` : sizeText(e.bytes)))),
    ),
    h('small', { class: 'hint' }, '담당들은 이 복사본을 읽기만 합니다: ', h('span', { class: 'mono' }, a.dir)),
  );
}

export async function specTab(d: RunDetail): Promise<HTMLElement> {
  const runId = d.run.id;
  const [spec, acc] = await Promise.all([api.call('runs.artifact', { runId, kind: 'spec' }), api.call('runs.artifact', { runId, kind: 'acceptance' })]);
  const attached = d.attachments ? attachmentsBox(d.attachments) : null;
  // 앞 의뢰를 기다리는 의뢰(차례 잇기)는 아직 설계를 시작하지 않았다
  if (!spec) return h('div', null, h('p', { class: 'empty' }, '아직 의뢰서가 없습니다. 전략실에서 설계를 마치면 여기에 보입니다.'), attached);
  let criteria: { id: string; desc: string; verify: string }[] = [];
  try {
    criteria = JSON.parse(acc?.text ?? '[]') as typeof criteria;
  } catch {
    /* 무시 */
  }
  return h('div', null, attached, markdown(spec.text), criteria.length ? [h('h4', null, `완료 기준 ${criteria.length}개`), criteriaList(criteria)] : null);
}

export async function reportTab(d: RunDetail): Promise<HTMLElement> {
  const rounds = d.stages.filter((s) => s.kind === 'verify' && s.status === 'succeeded' && s.round > 0).map((s) => s.round);
  if (!rounds.length) return h('p', { class: 'empty' }, '아직 감정서가 없습니다.');
  const body = h('div');
  // 감정서 고르기: 나눈 의뢰는 단계와 그 단계의 회차 ("단계 2 · 2회차", 처음 감정이면 "단계 2"), 나누지 않았으면 "2회차"·"처음"
  const roundOf = roundsOf(d.stages, d.run.step);
  const label = (r: number) => placeText(roundOf('verify', r), d.run.stepCount > 1) || '처음';
  const select = h('select', { class: 'input small' }, [...rounds].reverse().map((r) => h('option', { value: String(r) }, label(r)))) as HTMLSelectElement;
  const load = async () => {
    const a = await api.call('runs.artifact', { runId: d.run.id, kind: 'report', round: Number(select.value) });
    let parsed: unknown = null;
    try {
      parsed = a ? JSON.parse(a.text) : null;
    } catch {
      /* 무시 */
    }
    replace(body, parsed ? reportView(parsed, d.run.id, { place: placeText(roundOf('verify', Number(select.value)), d.run.stepCount > 1) }) : h('p', { class: 'empty' }, '감정서를 읽지 못했습니다.'));
  };
  select.onchange = () => void load();
  await load();
  return h('div', null, rounds.length > 1 ? h('label', { class: 'field inline' }, h('span', null, '감정'), select) : null, body);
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
  const tokens = (n: number | null) => (n === null ? '-' : tokenText(n));
  // 나눈 의뢰는 몇째 단계의 작업인지 함께. 회차는 그 단계에서 다시 한 번호다 (처음이면 비움. 엔진의 회차는 의뢰 전체로 이어 셈)
  const stepped = d.run.stepCount > 1;
  const roundOf = roundsOf(d.stages, d.run.step);
  return h(
    'div',
    null,
    h('h4', null, '작업'),
    h(
      'table',
      { class: 'grid' },
      h('thead', null, h('tr', null, ['작업', ...(stepped ? ['단계'] : []), '회차', '상태', '결과', '시간', '시작'].map((x) => h('th', null, x)))),
      h(
        'tbody',
        null,
        d.stages.map((s) => {
          const p = roundOf(s.kind, s.round);
          return h(
            'tr',
            { class: `st-${s.status}`, title: s.detail ?? '' },
            h('td', null, STAGE_TEXT[s.kind]),
            stepped ? h('td', null, p?.step ? `${p.step}/${d.run.stepCount}` : '') : null,
            h('td', { title: s.round > 0 ? `의뢰 전체로 ${s.round}번째 ${STAGE_TEXT[s.kind]}` : '' }, p ? retryText(p.nth) : ''),
            h('td', null, resultText(s.status)),
            h('td', { title: s.outcome ?? '' }, resultText(s.outcome)),
            h('td', null, span(s.startedAt, s.endedAt)),
            h('td', null, clock(Date.parse(s.startedAt))),
          );
        }),
      ),
    ),
    h('h4', null, '에이전트 호출'),
    d.attempts.length
      ? h(
          'table',
          { class: 'grid' },
          h('thead', null, h('tr', null, ['길드원', '에이전트', '모델', '입력(캐시)/출력', '비용', '시간', '결과'].map((x) => h('th', null, x)))),
          h(
            'tbody',
            null,
            d.attempts.map((a) =>
              h(
                'tr',
                { title: a.error ?? a.logDir },
                h('td', null, isDuty(a.role) ? `${memberName(a.role, d.run.id)} (${AGENT_DUTY_TEXT[a.role]})` : (AGENT_DUTY_TEXT[a.role] ?? a.role)),
                h('td', null, agentText(a.agent)),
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
