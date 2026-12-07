// 본부 화면 미리보기: 앱 본부 화면(HqView)에 예시 장면을 넣어 본다. 엔진·길드원 없이 겹층 배치와 움직임을 살필 때 쓴다.
// vite 개발 서버에서 hq-preview.html로 연다 (npm run preview:hq -w @hq/desktop). 앱 번들에는 들어가지 않는다.
// 자동 점검: window.__hq.show('done') 처럼 장면을 바꾼다.
import type { StoredEvent } from '@hq/core';
import { initialScene, type Duty, type MemberScene, type RoomId, type SceneState } from '../shared/scene.js';
import { h } from './dom.js';
import { HqView } from './hq-view.js';
import './style.css';

type Patch = Partial<Omit<MemberScene, 'duty'>>;

function scene(members: Partial<Record<Duty, Patch>>, rest: Partial<SceneState> = {}): SceneState {
  const s = initialScene({ runId: 'preview' });
  for (const [duty, p] of Object.entries(members) as [Duty, Patch][]) s.members[duty] = { ...s.members[duty], ...p };
  return { ...s, ...rest };
}

const say = (text: string) => ({ text, ts: Date.now() });
const at = (room: RoomId, pose: MemberScene['pose'], detail: string | null = null, message: string | null = null): Patch => ({ room, pose, detail, message: message ? say(message) : null });

const SCENES: Record<string, { label: string; make: () => SceneState }> = {
  idle: { label: '대기', make: () => scene({}) },
  design: {
    label: '설계',
    make: () => scene({ design: at('strategy', 'thinking', 'README.md', '저장소를 읽고 의뢰서를 씁니다.') }, { status: 'designing', stage: { kind: 'design', round: 1 } }),
  },
  'design-gate': {
    label: '설계 결재',
    make: () => scene({ design: at('office', 'waiting', null, '의뢰서를 올렸습니다. 결재 부탁드립니다.') }, { status: 'awaiting_design_approval', gate: 'design' }),
  },
  workshop: {
    label: '구현',
    make: () =>
      scene(
        { implement: at('workshop', 'editing', 'src/cart/total.ts', '합계 계산을 고치는 중입니다.') },
        { status: 'implementing', stage: { kind: 'implement', round: 1 }, checks: [{ name: 'check', passed: true, baseline: true }, { name: 'lint', passed: false, baseline: true }] },
      ),
  },
  checking: {
    label: '검사',
    make: () =>
      scene(
        {},
        {
          status: 'checking',
          stage: { kind: 'checks', round: 1 },
          checks: [
            { name: 'test', passed: true, baseline: false },
            { name: 'lint', passed: false, baseline: false },
            { name: 'typecheck', passed: true, baseline: false },
          ],
          devServer: 'ready',
        },
      ),
  },
  verify: {
    label: '감정',
    make: () =>
      scene(
        { verify: at('appraisal', 'browsing', 'http://localhost:5173/cart', '장바구니 화면에서 합계를 확인합니다.') },
        {
          status: 'verifying',
          stage: { kind: 'verify', round: 1 },
          checks: [{ name: 'test', passed: true, baseline: false }],
          e2e: [
            { id: 'AC-1', pass: true },
            { id: 'AC-2', pass: false },
            { id: 'AC-3', pass: true },
          ],
          devServer: 'ready',
          verdict: { round: 1, pass: 2, fail: 1, blocked: 0 },
          warnings: ['감정사가 개발 서버를 다시 띄웠습니다'],
        },
      ),
  },
  'final-gate': {
    label: '최종 결재',
    make: () =>
      scene({ verify: at('office', 'waiting', null, '감정 결과: 모두 합격입니다.') }, { status: 'awaiting_final_approval', gate: 'final', verdict: { round: 2, pass: 3, fail: 0, blocked: 0 } }),
  },
  inn: {
    label: '여관',
    make: () =>
      scene({ implement: at('inn', 'resting', null, '힘이 다 빠졌어요… 잠깐 쉬고 올게요.') }, { status: 'paused_usage_limit', limit: { agent: 'codex', resetAt: Date.now() + 3_600_000 } }),
  },
  done: {
    label: '완료',
    make: () =>
      scene(
        { design: at('vault', 'celebrating'), implement: at('vault', 'celebrating'), verify: at('vault', 'celebrating') },
        { status: 'done', verdict: { round: 2, pass: 3, fail: 0, blocked: 0 }, prUrl: 'https://example.invalid/pr/1' },
      ),
  },
};

const view = new HqView((agent) => console.log('길드원 누름', agent));
document.querySelector('.hq-preview-box')!.append(view.el);
let eventId = 1;

function show(name: string, animate = true): void {
  const s = SCENES[name]!.make();
  if (animate) view.update(s);
  else view.reset(s);
  for (const b of document.querySelectorAll<HTMLElement>('.hq-preview-bar button[data-scene]')) b.classList.toggle('on', b.dataset.scene === name);
}

/** 산출물 전달 (의뢰서: 전략실 → 공방) */
function handoff(): void {
  const s = view.scene ?? initialScene();
  const id = eventId++;
  const next = { ...s, handoffs: [...s.handoffs, { eventId: id, ts: Date.now(), from: 'claude-code', to: 'codex', artifact: 'spec' as const, fromRoom: 'strategy' as const, toRoom: 'workshop' as const }] };
  view.update(next, { id, runId: 'preview', ts: Date.now(), event: { type: 'artifact.handoff', from: 'claude-code', to: 'codex', artifact: 'spec' } } satisfies StoredEvent);
}

document.querySelector('.hq-preview-bar')!.append(
  ...Object.entries(SCENES).map(([name, s]) => h('button', { type: 'button', class: 'btn', dataset: { scene: name }, onclick: () => show(name) }, s.label)),
  h('button', { type: 'button', class: 'btn', onclick: handoff }, '산출물 전달'),
  h('button', { type: 'button', class: 'btn', onclick: () => view.visit('장바구니 합계가 틀리게 나오는 문제를 고쳐 주세요') }, '의뢰인'),
);
show('idle', false);

declare global {
  interface Window {
    __hq: { show: (name: string, animate?: boolean) => void; handoff: () => void; visit: () => void; scenes: string[] };
  }
}
window.__hq = { show, handoff, visit: () => view.visit('장바구니 합계가 틀리게 나오는 문제를 고쳐 주세요'), scenes: Object.keys(SCENES) };
