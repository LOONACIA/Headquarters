// hq experiment / hq experiment report: 파이프라인과 단독 실행 비교 (설계 13절, ②계획 M6).
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AGENT_IDS, experimentResult, isTerminal, SOLO_AGENTS, STATUS_LABEL, type ExperimentResult, type RunMetrics, type Store } from '@hq/core';
import { CliError, openContext, openEngine, resolveProject, resolveRun } from '../context.js';
import { padDisplay } from './doctor.js';
import { drive, gateOptions, readGoal } from './run.js';

export const EXPERIMENT_HELP = `사용법:
  hq experiment [옵션] "<목표>"           파이프라인을 끝까지 실행한 뒤, 같은 base에서 단독 실행으로 같은 목표를 처리해 비교
  hq experiment --from <실행 ID> [옵션]    설계가 승인된 파이프라인 실행으로 단독 실행만
  hq experiment report [단독 실행 ID...]   비교 표 (ID를 생략하면 최근 단독 실행 전부)

단독 실행은 원래 목표만 받습니다(명세와 완료 기준은 주지 않음). 채점은 사람이 승인한 완료 기준으로,
파이프라인과 같은 정해진 검사와 같은 검증 에이전트가 합니다. 단독 실행은 재시도하지 않고, 머지하지 않으며 브랜치만 남깁니다.
단독 실행이 중단되면 hq resume <ID>로 이어 간 뒤 hq experiment report <ID>로 비교합니다.

옵션:
  --project <ID>            프로젝트 (기본: 현재 폴더의 저장소)
  --goal-file <파일>        목표 파일
  --from <ID>               이미 실행한 파이프라인 실행에서 시작
  --solo-agent <에이전트>   단독 실행 에이전트: ${SOLO_AGENTS.join(' | ')} (기본 claude-code)
  --auto-approve-design     (개발용) 설계를 묻지 않고 승인
  --auto-final <값>         (개발용) 파이프라인 최종 결재: merge | pr | cancel
  --json                    이벤트를 JSON 줄로 출력

report 옵션:
  --project <ID>    그 프로젝트의 단독 실행만
  --limit <N>       최근 N개 (기본 20)
  --csv <파일>      CSV로도 저장 (UTF-8 BOM, 엑셀에서 바로 열림)
  --markdown <파일> 마크다운으로도 저장 (실험마다 표 하나, 여러 건이면 맨 위에 합계)
  --json            JSON으로 출력`;

export async function experimentCommand(argv: string[]): Promise<number> {
  if (argv[0] === 'report') return reportCommand(argv.slice(1));
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      'goal-file': { type: 'string' },
      from: { type: 'string' },
      'solo-agent': { type: 'string' },
      'auto-approve-design': { type: 'boolean' },
      'auto-final': { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(EXPERIMENT_HELP);
    return 0;
  }
  const agent = values['solo-agent'] ?? 'claude-code';
  if (!(SOLO_AGENTS as readonly string[]).includes(agent)) throw new CliError(`--solo-agent는 ${SOLO_AGENTS.join(', ')} 중 하나`);
  const gates = gateOptions(values);
  const json = values.json ?? false;
  const ctx = openContext();
  try {
    const engine = openEngine(ctx);
    let pipelineId: string;
    if (values.from) {
      if (positionals.length) throw new CliError('--from과 목표를 함께 줄 수 없습니다');
      pipelineId = resolveRun(ctx.store, values.from).id;
    } else {
      const goal = readGoal(positionals, values['goal-file']);
      if (!goal) {
        console.error(`목표가 없습니다.\n\n${EXPERIMENT_HELP}`);
        return 2;
      }
      const project = resolveProject(ctx.store, values.project);
      const run = engine.createRun(project.id, goal);
      pipelineId = run.id;
      console.log(`실험 1/2 — 파이프라인 실행 ${run.id} · 프로젝트 ${project.id} (${project.repoPath})`);
      console.log(`다른 터미널에서 보기: hq log ${run.id} --follow\n`);
      await drive(ctx, engine, run.id, gates, json);
      const after = ctx.store.getRun(run.id)!;
      if (!after.runDir) {
        console.log('\n설계가 승인되지 않아 단독 실행을 하지 않습니다 (채점할 완료 기준이 없음).');
        return 1;
      }
      if (!isTerminal(after.status)) {
        console.log(`\n파이프라인이 아직 끝나지 않았습니다 (${STATUS_LABEL[after.status]}). 끝낸 뒤 단독 실행을 이어 가세요: hq experiment --from ${run.id}`);
        return 3;
      }
    }
    const solo = engine.createSoloRun(pipelineId, { agent });
    console.log(`\n실험 2/2 — 단독 실행 ${solo.id} (${agent}) · 같은 base ${solo.baseCommit?.slice(0, 7)}, 채점 기준은 ${pipelineId}에서 승인된 것`);
    console.log(`다른 터미널에서 보기: hq log ${solo.id} --follow\n`);
    const code = await drive(ctx, engine, solo.id, gates, json);
    if (isTerminal(ctx.store.getRun(solo.id)!.status)) {
      console.log('');
      printComparison(experimentResult(ctx.store, solo.id));
    }
    return code;
  } finally {
    ctx.store.close();
  }
}

async function reportCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { project: { type: 'string' }, limit: { type: 'string' }, csv: { type: 'string' }, markdown: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(EXPERIMENT_HELP);
    return 0;
  }
  const { store } = openContext();
  try {
    const results = collect(store, positionals, values.project, Number(values.limit ?? 20));
    if (values.csv) {
      writeFileSync(values.csv, `﻿${toCsv(results)}`);
      if (!values.json) console.log(`CSV 저장: ${values.csv} (${results.length}건)\n`);
    }
    if (values.markdown) {
      writeFileSync(values.markdown, toMarkdown(results));
      if (!values.json) console.log(`마크다운 저장: ${values.markdown} (${results.length}건)\n`);
    }
    if (values.json) {
      console.log(JSON.stringify(results, null, 2));
      return 0;
    }
    if (results.length === 0) {
      console.log('단독 실행이 없습니다. hq experiment "<목표>"로 시작하세요.');
      return 0;
    }
    for (const x of results) {
      printComparison(x);
      console.log('');
    }
    if (results.length > 1) printTotals(results);
    return 0;
  } finally {
    store.close();
  }
}

function collect(store: Store, ids: string[], projectId: string | undefined, limit: number): ExperimentResult[] {
  const runs = ids.length
    ? ids.map((id) => {
        const full = store.resolveRunId(id);
        if (!full) throw new CliError(`실행을 찾을 수 없거나 여러 개입니다: ${id}`);
        const run = store.getRun(full)!;
        if (run.kind === 'solo') return run;
        // 파이프라인 ID를 주면 그 실행에서 만든 단독 실행들
        const solos = store.listSoloRuns({ limit: 500 }).filter((s) => s.specFrom === run.id);
        if (!solos.length) throw new CliError(`${run.id}에서 만든 단독 실행이 없습니다`);
        return solos;
      })
    : store.listSoloRuns({ ...(projectId ? { projectId } : {}), limit });
  return runs.flat().map((r) => experimentResult(store, r.id));
}

// ---------- 표 ----------
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}초`;
  if (s < 3600) return `${Math.floor(s / 60)}분 ${s % 60}초`;
  return `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
}

function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function score(m: RunMetrics | null): string {
  if (!m?.criteria) return '채점 못 함';
  const { pass, total } = m.criteria;
  return `${pass}/${total} (${Math.round((m.passRate ?? 0) * 100)}%)`;
}

const yes = (b: boolean | null, label = '같음') => (b === null ? '확인 못 함' : b ? `${label} ✓` : '다름 ✗');

type SummaryRow = [label: string, pipeline: string, solo: string];

function comparisonSummary(x: ExperimentResult): { title: string; goal: string; grading: string; rows: SummaryRow[]; notes: string[] } {
  const p = x.pipeline;
  const s = x.solo;
  const verifier = s.verifier ?? p?.verifier;
  const dash = (m: RunMetrics | null, f: (m: RunMetrics) => string) => (m ? f(m) : '-');
  const checks = (m: RunMetrics) => (m.checksPassed === null ? '-' : m.checksPassed ? '통과' : '실패');
  const cost = (m: RunMetrics) => {
    const known = m.agents.filter((a) => a.costUsd !== null);
    return known.length ? `$${known.reduce((t, a) => t + (a.costUsd ?? 0), 0).toFixed(2)} (${known.map((a) => a.agent).join(', ')}만)` : '-';
  };
  return {
    title: `비교: 파이프라인 ${p?.runId ?? '(없음)'} ↔ 단독 ${s.runId} (${x.soloAgent})`,
    goal: x.goal.split('\n')[0]!,
    grading: `승인된 완료 기준 r${s.specRound ?? '?'} (${s.criteria?.total ?? p?.criteria?.total ?? '?'}개, 기준 ${yes(x.sameSpec)}) · 검증 ${verifier ? `${verifier.agent} (${verifier.models.join(', ') || '모델 모름'})` : '-'} ${yes(x.sameVerifier)} · 격리 ${yes(x.sameIsolation)}`,
    rows: [
      ['상태', dash(p, (m) => STATUS_LABEL[m.status]), STATUS_LABEL[s.status]],
      ['기준 통과', score(p), score(s)],
      ['  fail · blocked', dash(p, (m) => (m.criteria ? `${m.criteria.fail} · ${m.criteria.blocked}` : '-')), s.criteria ? `${s.criteria.fail} · ${s.criteria.blocked}` : '-'],
      ['정해진 검사 (마지막)', dash(p, checks), checks(s)],
      ['구현 회차 (재시도)', dash(p, (m) => `${m.implAttempts} (${m.implRetries})`), `${s.implAttempts} (재시도 없음)`],
      ['설계 복귀', dash(p, (m) => String(m.designReturns)), '-'],
      ['검증 회차', dash(p, (m) => String(m.verifyRounds)), String(s.verifyRounds)],
      ['사람 결정 (길드장 호출)', dash(p, (m) => `${m.decisions} (${m.escalations})`), `${s.decisions} (${s.escalations})`],
      ['실행 시간 (대기 제외)', dash(p, (m) => duration(m.activeMs)), duration(s.activeMs)],
      ['비용 (알려 준 것만)', dash(p, cost), cost(s)],
    ],
    notes: x.notes,
  };
}

export function printComparison(x: ExperimentResult): void {
  const { title, goal, grading, rows, notes } = comparisonSummary(x);
  console.log(`━━ ${title}`);
  console.log(`의뢰: ${goal}`);
  console.log(`채점: ${grading}`);
  const W = 24;
  const C = 22;
  const row = (label: string, a: string, b: string) => console.log(`${padDisplay(label, W)}${padDisplay(a, C)}${b}`);
  console.log('');
  row('', '파이프라인', `단독 (${x.soloAgent})`);
  for (const cells of rows) row(...cells);

  console.log('\n에이전트별: 호출 · 시간 · 비용 · 토큰 입력(캐시)/출력');
  for (const [label, m] of [['파이프라인', x.pipeline], ['단독', x.solo]] as const) {
    if (!m) continue;
    m.agents.forEach((a, i) => {
      const c = a.costUsd !== null ? `$${a.costUsd.toFixed(2)}` : '-';
      console.log(
        `  ${padDisplay(i === 0 ? label : '', 11)}${padDisplay(a.agent, 13)}${padDisplay(a.roles.join(','), 16)}${padDisplay(`${a.calls}회`, 6)}${padDisplay(duration(a.durationMs), 11)}${padDisplay(c, 8)}${tokens(a.inputTokens)}(${tokens(a.cachedInputTokens)})/${tokens(a.outputTokens)}`,
      );
    });
  }
  for (const n of notes) console.log(`※ ${n}`);
}

function totalsSummary(results: ExperimentResult[]): { count: number; rows: SummaryRow[] } {
  const avg = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? `${Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100)}% (${v.length}건)` : '-';
  };
  const full = (pick: (r: ExperimentResult) => RunMetrics | null) => results.filter((r) => pick(r)?.criteria && pick(r)!.criteria!.pass === pick(r)!.criteria!.total).length;
  return {
    count: results.length,
    rows: [
      ['평균 기준 통과율', avg(results.map((r) => r.pipeline?.passRate ?? null)), avg(results.map((r) => r.solo.passRate))],
      ['모든 기준 통과', `${full((r) => r.pipeline)}건`, `${full((r) => r.solo)}건`],
    ],
  };
}

function printTotals(results: ExperimentResult[]): void {
  const { count, rows } = totalsSummary(results);
  console.log(`━━ 합계 ${count}건`);
  for (const [label, pipeline, solo] of rows) console.log(`${label}: 파이프라인 ${pipeline} · 단독 ${solo}`);
}

function mdCell(s: string): string {
  return s.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
}

function markdownTable(header: SummaryRow, rows: SummaryRow[]): string {
  const row = (cells: SummaryRow) => `| ${cells.map((cell) => mdCell(cell.trim())).join(' | ')} |`;
  return [row(header), '| --- | --- | --- |', ...rows.map(row)].join('\n');
}

export function toMarkdown(results: ExperimentResult[]): string {
  const sections = [`# 비교 실험 보고 (${results.length}건)`];
  if (results.length === 0) sections.push('단독 실행이 없습니다.');
  if (results.length > 1) {
    const { count, rows } = totalsSummary(results);
    sections.push(`## 합계 ${count}건`, markdownTable(['지표', '파이프라인', '단독'], rows));
  }
  for (const x of results) {
    const { title, goal, grading, rows, notes } = comparisonSummary(x);
    sections.push(
      `## ${mdCell(title)}`,
      `- 의뢰: ${mdCell(goal.replace(/\r$/, ''))}\n- 채점: ${mdCell(grading)}`,
      markdownTable(['항목', '파이프라인', `단독 (${x.soloAgent})`], rows),
    );
    if (notes.length) sections.push(notes.map((note) => `> ※ ${mdCell(note)}`).join('\n'));
  }
  return sections.join('\n\n') + '\n';
}

// ---------- CSV ----------
function csvField(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(results: ExperimentResult[]): string {
  const agentCols = AGENT_IDS.flatMap((a) => [`${a}_calls`, `${a}_sec`, `${a}_cost_usd`, `${a}_input_tokens`, `${a}_cached_input_tokens`, `${a}_output_tokens`]);
  const header = [
    'experiment',
    'side',
    'run_id',
    'project',
    'goal',
    'solo_agent',
    'status',
    'spec_round',
    'criteria_total',
    'pass',
    'fail',
    'blocked',
    'pass_rate',
    'checks_passed',
    'impl_attempts',
    'impl_retries',
    'design_returns',
    'verify_rounds',
    'decisions',
    'escalations',
    'active_sec',
    ...agentCols,
    'verifier',
    'verifier_models',
    'same_spec',
    'same_verifier',
    'same_isolation',
  ];
  const lines = [header.join(',')];
  for (const x of results) {
    for (const [side, m] of [['pipeline', x.pipeline], ['solo', x.solo]] as const) {
      if (!m) continue;
      const agents = AGENT_IDS.flatMap((id) => {
        const a = m.agents.find((u) => u.agent === id);
        return a ? [a.calls, Math.round(a.durationMs / 1000), a.costUsd === null ? '' : a.costUsd.toFixed(4), a.inputTokens, a.cachedInputTokens, a.outputTokens] : ['', '', '', '', '', ''];
      });
      const row = [
        x.solo.runId,
        side,
        m.runId,
        x.projectId,
        x.goal.split('\n')[0],
        x.soloAgent,
        m.status,
        m.specRound,
        m.criteria?.total,
        m.criteria?.pass,
        m.criteria?.fail,
        m.criteria?.blocked,
        m.passRate === null ? '' : m.passRate.toFixed(3),
        m.checksPassed,
        m.implAttempts,
        m.implRetries,
        m.designReturns,
        m.verifyRounds,
        m.decisions,
        m.escalations,
        Math.round(m.activeMs / 1000),
        ...agents,
        m.verifier?.agent,
        m.verifier?.models.join(' '),
        x.sameSpec,
        x.sameVerifier,
        x.sameIsolation,
      ];
      lines.push(row.map(csvField).join(','));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}
