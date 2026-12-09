// hq gate / hq decide: 결재 위임 (설계 결정 56). 의뢰를 붙일 때 사용자에게 확인받고 위임(hq submit --delegate)한 세션이
// 지금 결재를 읽고(gate) 사람 대신 정한다(decide). 머지·PR·취소는 전부 맡긴 실행(--delegate-all, 결정 58)에서만 받고,
// 머지·PR은 엔진이 조건을 확인한다 (막는 까닭은 hq gate의 delegate.completion.blockers).
import { parseArgs } from 'node:util';
import { delegatedReturnsLeft, desktopAlive, gateOf, gateStopKey, MAX_DELEGATED_RETURNS, type Engine, type Run } from '@hq/core';
import { CliError, openContext, openEngine, readTextFile, resolveRun } from '../context.js';

export const GATE_HELP = `사용법: hq gate [실행 ID] [--json]

지금 기다리는 결재의 내용을 봅니다 (읽기만). 결재를 위임받은 세션이 hq decide 전에 읽습니다.
내용을 읽지 못하면(작업 사본이 없어짐 등) JSON의 detailError에 까닭이 있습니다. 그때는 결재하지 않습니다.
  설계 결재: 의뢰서, 완료 기준, 단계, 열린 질문과 제안
  최종 결재: 감정서, 변경 요약, 조심할 파일, 구현 담당의 메모, 기본 브랜치와의 어긋남
  길드장 호출: 까닭, 실패한 검사, 마지막 감정서, 고를 수 있는 행동
key(결재 표시)와 위임 상태(고를 수 있는 행동, 남은 되돌려 보내기 횟수, 전부 맡김, 최종 결재에서 머지·PR을 막는 까닭)도
함께 보여 줍니다.

옵션:
  --json   JSON으로`;

export const DECIDE_HELP = `사용법: hq decide <실행 ID> --key <결재 표시> --file <결정 파일> [--json]

결재를 위임받은 세션(hq submit --delegate)이 사람 대신 결재합니다. 열린 앱이 몇 초 안에 반영합니다.
머지·PR·취소는 전부 맡긴 의뢰(--delegate-all)에서만 받습니다. 머지·PR은 거래처의 완료 방식 하나만, 앱이 조건
(모든 기준 합격, 주의할 파일·충돌 없음 등)을 확인했을 때만 받습니다 (hq gate의 delegate.actions에 있을 때).
일을 되돌려 보내는 결정(설계 수정 요청, 고쳐 오게 하기, 호출에서 다시 시키기)은 의뢰마다 ${MAX_DELEGATED_RETURNS}번까지입니다.
사람이 앱에서 위임을 거두면 받지 않습니다.

  --key <표시>     읽은 결재의 표시 (hq wait나 hq gate의 key). 그 사이 결재가 바뀌었으면 거절합니다
  --file <파일>    결정 (UTF-8 JSON). 모르는 칸과 행동이 쓰지 않는 칸은 거절합니다
                   {"action": "...", "note": "근거", "feedback": "메모", "answers": {"Q1": "답"}}
                   설계: approve | revise (answers나 feedback이 있어야 함) | cancel (전부 맡김)
                   최종: rework (feedback 필요) | merge 또는 pr (전부 맡김, 조건이 맞을 때) | cancel (전부 맡김)
                   호출: retry_stage | retry_implement | restart_step | reverify | redesign | final | start_now | cancel (전부 맡김)
                   (start_now: 기다리던 앞 의뢰가 머지되지 않고 끝났거나 앞 의뢰 뒤의 준비가 거듭 실패했을 때 앞 의뢰 없이 지금 시작)
                   (지금 고를 수 있는 것만: hq gate의 delegate.actions)
                   feedback은 revise·rework·redesign·restart_step만, answers는 revise만 씁니다
                   note(근거)는 반드시. 기록과 앱 화면에 남습니다
  --json           {"id", "gate", "action", "returnsLeft", "appRunning"}를 출력

종료 코드: 0 결재함, 2 받지 않음(까닭 출력)`;

export async function gateCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(GATE_HELP);
    return 0;
  }
  const ctx = openContext();
  try {
    const engine = openEngine(ctx);
    const run = resolveRun(ctx.store, positionals[0]);
    const gate = gateOf(run.status) ?? null;
    const decided = gate ? (engine.decidedGate(run.id) ?? null) : null;
    const left = delegatedReturnsLeft(ctx.store.delegatedDecisions(run.id));
    const completion = decided ? null : engine.delegatedCompletion(run.id);
    const delegate = run.delegated ? { returnsLeft: left, all: run.delegatedAll, actions: decided ? [] : engine.delegatedActions(run.id), ...(completion ? { completion } : {}) } : null;
    const head = { id: run.id, goal: run.goal, status: run.status, gate, key: gate && !decided ? gateStopKey(ctx.store, run) : null, decided, delegate, reason: run.statusReason };
    // 결재 내용을 읽지 못해도(작업 사본이 없어짐 등) 머리는 보인다. 세션은 detailError가 있으면 결재하지 않고 사용자에게 알린다
    let detail: Record<string, unknown> | null = null;
    let detailError: string | null = null;
    try {
      detail = gate && !decided ? gateDetail(engine, run, gate) : null;
    } catch (e) {
      detailError = e instanceof Error ? e.message : String(e);
    }
    if (values.json) {
      console.log(JSON.stringify({ ...head, ...detail, ...(detailError ? { detailError } : {}) }, null, 2));
      return 0;
    }
    const lines = [`의뢰 ${run.id} · ${run.status}${run.statusReason ? ` — ${run.statusReason}` : ''}`];
    if (!gate) lines.push('결재를 기다리지 않습니다.');
    else if (decided) lines.push(`결재함 · 반영 중 (${decided.action}${decided.by === 'session' ? ', 위임받은 세션' : ''})`);
    else {
      lines.push(`결재: ${gate} · key ${head.key}`);
      lines.push(delegate ? `${delegate.all ? '전부 위임됨' : '위임됨'} · 고를 수 있는 것: ${delegate.actions.join(', ') || '(없음, 사람이 결재)'} · 되돌려 보내기 ${left}번 남음` : '위임하지 않음 · 사람이 앱에서 결재');
      if (completion?.blockers.length) lines.push(`${completion.action}할 수 없는 까닭 (사람이 결재): ${completion.blockers.join('; ')}`);
      lines.push(detailError ? `결재 내용을 읽지 못했습니다: ${detailError} (결재하지 말고 사람에게 알리세요)` : '내용은 --json으로 봅니다.');
    }
    console.log(lines.join('\n'));
    return 0;
  } finally {
    ctx.store.close();
  }
}

/** 결재에 따라 읽을 내용 (앱의 결재 패널과 같은 것) */
function gateDetail(engine: Engine, run: Run, gate: NonNullable<ReturnType<typeof gateOf>>): Record<string, unknown> {
  if (gate === 'design') {
    const g = engine.designForGate(run.id);
    if (!g) return {};
    const { design } = g;
    const back = run.stageInput.design;
    return {
      design: {
        round: g.round,
        specMarkdown: design.specMarkdown,
        criteria: design.criteria,
        steps: design.steps,
        splitReason: design.splitReason,
        openQuestions: design.openQuestions,
        branch: g.branch.name,
        ...(g.previous ? { previousCriteria: g.previous.criteria } : {}),
        ...(g.lock ? { lock: g.lock } : {}),
        // 구현 뒤 설계로 돌아온 회차: 감정의 명세 결함과 메모
        ...(back ? { returned: { specDefects: back.specDefects.map((x) => ({ id: x.id, reason: x.reason })), feedback: back.feedback } } : {}),
      },
    };
  }
  if (gate === 'final') return { final: engine.finalGateInfo(run.id) };
  return { escalation: engine.escalationForGate(run.id) };
}

const DECISION_FIELDS = new Set(['action', 'note', 'feedback', 'answers']);

/** 결정 파일을 읽는다. 모르는 칸은 거절 (이름을 틀리면 조용히 빠지지 않게) */
export function readDecisionFile(text: string): { action: string; note: string; feedback?: string; answers?: Record<string, string> } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new CliError(`결정 파일이 JSON이 아닙니다: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new CliError('결정 파일은 JSON 객체여야 합니다');
  const o = v as Record<string, unknown>;
  const unknown = Object.keys(o).filter((k) => !DECISION_FIELDS.has(k));
  if (unknown.length) throw new CliError(`모르는 칸: ${unknown.join(', ')} (쓸 수 있는 칸: ${[...DECISION_FIELDS].join(', ')})`);
  if (typeof o.action !== 'string' || !o.action) throw new CliError('action이 없습니다');
  if (typeof o.note !== 'string') throw new CliError('note(근거)가 없습니다');
  if (o.feedback !== undefined && typeof o.feedback !== 'string') throw new CliError('feedback은 글이어야 합니다');
  if (o.answers !== undefined && (!o.answers || typeof o.answers !== 'object' || Array.isArray(o.answers) || Object.values(o.answers).some((a) => typeof a !== 'string'))) {
    throw new CliError('answers는 {"질문 id": "답"} 모양이어야 합니다');
  }
  return {
    action: o.action,
    note: o.note,
    ...(typeof o.feedback === 'string' ? { feedback: o.feedback } : {}),
    ...(o.answers ? { answers: o.answers as Record<string, string> } : {}),
  };
}

const ACTION_TEXT: Record<string, string> = {
  approve: '설계 승인',
  revise: '설계 수정 요청',
  rework: '고쳐 오게 하기',
  retry_stage: '같은 작업 다시',
  retry_implement: '구현 재시도',
  restart_step: '처음부터 다시',
  reverify: '재검증',
  redesign: '재설계',
  final: '최종 결재로 보내기',
  start_now: '앞 의뢰 없이 지금 시작',
};

export async function decideCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { key: { type: 'string' }, file: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(DECIDE_HELP);
    return 0;
  }
  // 어느 의뢰인지는 꼭 적게 한다 (가장 최근 의뢰로 짐작해 엉뚱한 결재를 하지 않게)
  if (!positionals[0]) throw new CliError(`실행 ID를 주세요\n\n${DECIDE_HELP}`);
  if (!values.key) throw new CliError('--key에 읽은 결재의 표시(hq wait나 hq gate의 key)를 주세요');
  if (!values.file) throw new CliError('--file에 결정 파일(JSON)을 주세요');
  const input = readDecisionFile(readTextFile(values.file, '결정 파일'));
  const ctx = openContext();
  try {
    const run = resolveRun(ctx.store, positionals[0]);
    let r: ReturnType<Engine['decideAsDelegate']>;
    try {
      r = openEngine(ctx).decideAsDelegate(run.id, { key: values.key, ...input });
    } catch (e) {
      throw new CliError(`결재하지 않았습니다: ${e instanceof Error ? e.message : String(e)}`);
    }
    const appRunning = desktopAlive(ctx.store) !== null;
    if (values.json) {
      console.log(JSON.stringify({ id: run.id, gate: r.gate, action: r.action, returnsLeft: r.returnsLeft, appRunning }));
      return 0;
    }
    console.log(`의뢰 ${run.id}를 결재했습니다: ${ACTION_TEXT[r.action] ?? r.action} · 되돌려 보내기 ${r.returnsLeft}번 남음`);
    console.log(appRunning ? '열린 앱이 몇 초 안에 반영합니다.' : '앱이 열려 있지 않습니다. 앱을 열면 반영합니다.');
    return 0;
  } finally {
    ctx.store.close();
  }
}
