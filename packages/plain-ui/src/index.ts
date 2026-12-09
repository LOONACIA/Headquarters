// 세계관 없는 최소 화면: 길드 본부와 다른 컨셉(평범한 작업 목록)으로 같은 일을 한다.
// 엔진·서비스는 고치지 않는다. 서비스 규약(@hq/service/protocol)과 엔진 타입만 쓰고, 보이는 말은 모두 여기서 짓는다.
// 화면을 갈아끼울 수 있는지 지키는 자동 테스트(test/plain-ui.test.ts)가 이것으로 처음부터 끝까지 돌린다.
import type { EscalationAction, GateKind, HqEvent, RunStatus, TryOutReason, TryOutState } from '@hq/core';
import { goalHeadline, type MethodName, type Notice, type Params, type Push, type Result, type RunDetail } from '@hq/service/protocol';

/** 서비스와 주고받는 길: 같은 프로세스의 HqService든, server.js와 JSON 줄이든 */
export interface Transport {
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>;
}

export const STATUS: Record<RunStatus, string> = {
  queued: '대기열',
  designing: '계획 짜는 중',
  awaiting_design_approval: '계획 확인 필요',
  implementing: '작업 중',
  checking: '검사 중',
  verifying: '확인 중',
  awaiting_final_approval: '반영 확인 필요',
  completing: '반영 중',
  done: '끝남',
  paused_usage_limit: '사용량 한도로 쉬는 중',
  escalated: '도움 필요',
  failed: '실패',
  cancelled: '그만둠',
};

export const GATE: Record<GateKind, string> = { design: '계획 확인', final: '반영 확인', escalation: '도움 요청' };

/** 미리 보기가 꺼진 까닭 (없는 것은 엔진의 설명) */
const STOPPED: Partial<Record<TryOutReason, string>> = {
  manual: '껐습니다',
  decided: '확인을 마쳐서 껐습니다',
  cancelled: '그만둬서 껐습니다',
  left: '확인 단계를 벗어나 껐습니다',
  elsewhere: '다른 곳에서 처리되어 껐습니다',
};

export function noticeLine(n: Notice): string {
  if (n.kind === 'gate') return `${GATE[n.gate]} · ${n.title}${n.reason ? ` (${n.reason})` : ''}`;
  if (n.kind === 'delivered') return `PR을 보냄 (머지되면 끝남) · ${n.title} (${n.url})`;
  if (n.kind === 'returned') return `PR이 머지되지 않고 닫힘 · ${n.title} (${n.url})`;
  if (n.kind === 'cancelled') return `세션이 취소함 · ${n.title}${n.reason ? ` (${n.reason})` : ''}`;
  if (n.kind === 'paused') return `사용 한도로 멈춤, 사람이 재개해야 함 · ${n.title}${n.reason ? ` (${n.reason})` : ''}`;
  return `${n.kind === 'done' ? '끝남' : '실패'} · ${n.title}${n.reason ? ` (${n.reason})` : ''}`;
}

export function tryOutLine(s: TryOutState): string {
  const why = (s.reason ? STOPPED[s.reason] : undefined) ?? s.note;
  return `${s.kind === 'web' ? '웹' : '앱'} ${s.status}${s.url ? ` ${s.url}` : ''}${why ? ` — ${why}` : ''}`;
}

/** 이벤트 한 줄: 엔진이 적어 보낸 글(까닭, 설명, 에이전트의 말)은 그대로 싣는다 */
export function eventLine(e: HqEvent): string {
  switch (e.type) {
    case 'run.status':
      return `상태: ${STATUS[e.status]}${e.reason ? ` (${e.reason})` : ''}`;
    case 'gate.waiting':
      return `${GATE[e.gate]} 기다림${e.reason ? ` (${e.reason})` : ''}`;
    case 'gate.decided':
      return `${GATE[e.gate]}: ${e.action}${e.by === 'session' ? ` (위임받은 세션${e.note ? `: ${e.note}` : ''})` : ''}`;
    case 'run.delegate':
      return e.delegated ? (e.all ? '결재를 붙인 세션에 전부 맡김 (머지·PR·취소까지)' : '결재를 붙인 세션에 맡김') : '결재 위임을 거둠';
    case 'agent.message':
      return `${e.agent}: ${e.text}`;
    default: {
      // 나머지는 종류와 글 칸만 (이 화면은 그림이 없다)
      const text = Object.entries(e)
        .filter(([k, v]) => k !== 'type' && typeof v === 'string')
        .map(([, v]) => v as string);
      return `${e.type}${text.length ? ` ${text.join(' · ')}` : ''}`;
    }
  }
}

export class PlainUi {
  /** 화면에 보인 줄 */
  readonly lines: string[] = [];

  constructor(private readonly t: Transport) {}

  #say(line: string): void {
    this.lines.push(line);
  }

  /** 서비스가 알려 온 것 */
  receive(p: Push): void {
    if (p.type === 'notice') this.#say(`알림: ${noticeLine(p.notice)}`);
    else if (p.type === 'attention') this.#say(`확인할 것 ${p.waiting.length}건`);
    else if (p.type === 'tryout') this.#say(`미리 보기: ${tryOutLine(p.state)}`);
    else if (p.type === 'log') this.#say(`기록: ${p.message}`);
    else if (p.type === 'event') this.#say(`${p.event.runId} ${eventLine(p.event.event)}`);
  }

  /** 서비스를 부르고, 거절되면 그 까닭을 보여 준다 */
  async #do<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M> | null> {
    try {
      return await this.t.call(method, params);
    } catch (e) {
      this.#say(`안 됨: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  async addProject(dir: string, config: unknown = {}): Promise<string | null> {
    const draft = await this.#do('projects.inspect', { path: dir });
    if (!draft) return null;
    if (draft.existing) this.#say(`이미 있는 프로젝트: ${draft.existing}`);
    const p = await this.#do('projects.add', { repoPath: draft.repoPath, id: draft.id, config });
    if (p) this.#say(`프로젝트 추가: ${p.id}`);
    return p?.id ?? null;
  }

  /** after: 이 작업이 끝나 반영된 뒤에 시작 */
  async start(projectId: string, goal: string, after?: string): Promise<string | null> {
    const run = await this.#do('runs.create', { projectId, goal, ...(after ? { after } : {}) });
    if (run) this.#say(`작업 시작: ${run.id} ${goalHeadline(run.goal)}${run.afterRunId ? ` (${run.afterRunId} 다음)` : ''}`);
    return run?.id ?? null;
  }

  /** 앞 작업을 기다리지 않고 지금 시작 */
  async startNow(runId: string): Promise<boolean> {
    const run = await this.#do('runs.startNow', { runId });
    if (run) this.#say(`기다리지 않고 시작: ${run.id}`);
    return run !== null;
  }

  async todo(): Promise<string[]> {
    const waiting = (await this.#do('runs.attention', {})) ?? [];
    for (const w of waiting) this.#say(`할 일: ${GATE[w.gate]} · ${w.title}`);
    return waiting.map((w) => w.runId);
  }

  /** 작업 하나를 자세히 */
  async show(runId: string): Promise<RunDetail | null> {
    const d = await this.#do('runs.get', { runId });
    if (!d) return null;
    this.#say(`${d.run.id} [${STATUS[d.run.status]}] ${goalHeadline(d.run.goal)}`);
    const g = d.gateView;
    if (g?.gate === 'design') {
      this.#say(`  계획 ${g.round}번째 · 브랜치 ${g.branch.name}`);
      for (const c of g.design.criteria) this.#say(`  기준 ${c.id}: ${c.desc}`);
      for (const q of g.design.openQuestions) this.#say(`  질문 ${q.id}: ${q.question} (제안: ${q.proposal})`);
    } else if (g?.gate === 'final') {
      this.#say(`  ${g.info.branch} → ${g.info.defaultBranch} · 커밋 ${g.info.commits}개${g.info.risky.length ? ` · 조심할 파일 ${g.info.risky.join(', ')}` : ''}`);
    } else if (g?.gate === 'escalation') {
      this.#say(`  도움 요청: ${g.reason ?? g.info.kind} · 고를 수 있는 것: ${g.info.options.join(', ')}`);
    }
    if (d.tryOut) this.#say(`  미리 보기: ${tryOutLine(d.tryOut)}`);
    return d;
  }

  async approvePlan(runId: string): Promise<boolean> {
    return (await this.#do('runs.decide', { runId, gate: 'design', decision: { action: 'approve' } })) !== null;
  }

  async accept(runId: string): Promise<boolean> {
    return (await this.#do('runs.decide', { runId, gate: 'final', decision: { action: 'merge' } })) !== null;
  }

  async help(runId: string, action: Exclude<EscalationAction, 'redesign'>): Promise<boolean> {
    return (await this.#do('runs.decide', { runId, gate: 'escalation', decision: { action } })) !== null;
  }

  async stop(runId: string): Promise<void> {
    const r = await this.#do('runs.cancel', { runId });
    if (r) this.#say(`그만두기: ${r.state}`);
  }

  async preview(runId: string): Promise<void> {
    const s = await this.#do('runs.tryOut', { runId });
    if (s) this.#say(`미리 보기: ${tryOutLine(s)}`);
  }

  async stopPreview(runId: string): Promise<void> {
    await this.#do('runs.stopTryOut', { runId });
  }
}
