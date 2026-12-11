// hq status / hq list / hq log
import { parseArgs } from 'node:util';
import { AFTER_BROKEN_TEXT, afterState, gateOf, isTerminal, listAttachments, prOutcome, PR_OUTCOME_LABEL, RUN_STATUSES, STAGE_LABEL, STATUS_LABEL, type ResumeChoices, type Run, type RunStatus, type Store } from '@hq/core';
import { CliError, openContext, openEngine, resolveRun } from '../context.js';
import { clock, formatStored, PR_STATE_TEXT } from '../format.js';
import { displayWidth, padDisplay } from './doctor.js';

/** 실행 상태 이름. PR로 납품한 완료 실행은 PR 결과로 (검수 중, 돌려보냄 등) */
const statusLabel = (run: Run, now = Date.now()) => {
  const outcome = prOutcome(run, now);
  return outcome ? PR_OUTCOME_LABEL[outcome] : STATUS_LABEL[run.status];
};

/** 앞 실행의 차례 (차례 잇기, 설계 결정 62) */
function afterText(store: Store, afterRunId: string): string {
  const s = afterState(store.getRun(afterRunId));
  if (s.kind === 'waiting') return s.on === 'pr' ? 'PR이 머지되기를 기다림' : '끝나고 머지되기를 기다림';
  if (s.kind === 'ready') return '머지됨';
  return `머지되지 않고 끝남 (${AFTER_BROKEN_TEXT[s.why]})`;
}

const secs = (ms: number | null | undefined) => (ms == null ? '' : `${(ms / 1000).toFixed(1)}초`);

function truncate(s: string, width: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  if (displayWidth(one) <= width) return one;
  let out = '';
  for (const ch of one) {
    if (displayWidth(`${out}${ch}…`) > width) break;
    out += ch;
  }
  return `${out}…`;
}

export const STATUS_HELP = `사용법: hq status [실행 ID] [--json]

실행 하나의 상태, 단계, 에이전트 실행 기록을 봅니다. ID를 생략하면 끝나지 않은 가장 최근 실행입니다.`;

export async function statusCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(STATUS_HELP);
    return 0;
  }
  const ctx = openContext();
  const { store } = ctx;
  try {
    const run = resolveRun(store, positionals[0]);
    // 사용 한도로 쉬면 다른 에이전트로 지금 재개할 때 고를 수 있는 것 (설계 결정 64, 엔진이 정하고 준비되지 않은 에이전트는 뺌)
    const choices = run.status === 'paused_usage_limit' ? await openEngine(ctx).resumeChoices(run.id) : null;
    if (values.json) {
      console.log(JSON.stringify({ run, stages: store.listStages(run.id), attempts: store.listAttempts(run.id), ...(choices ? { resumeChoices: choices } : {}) }, null, 2));
      return 0;
    }
    printStatus(store, run, choices, ctx.paths.run(run.id).attachments);
    return 0;
  } finally {
    store.close();
  }
}

const ESCALATION_KIND_LABEL: Record<NonNullable<Run['escalation']>['kind'], string> = {
  stage_error: '작업 오류 반복',
  checks: '정해진 검사 실패',
  verify: '검증 실패',
  merge: '완료 처리(머지·PR) 실패',
  after: '앞 실행이 머지되지 않고 끝남',
};

function printStatus(store: Store, run: Run, choices: ResumeChoices | null, attachDir: string): void {
  const lines: string[] = [
    `실행 ${run.id} · 프로젝트 ${run.projectId}${run.kind === 'solo' ? ' · 단독 실행 (걷어낸 비교 실험의 기록)' : ''}`,
    `의뢰: ${run.goal}`,
    `상태: ${statusLabel(run)}${run.stepCount > 1 ? ` · 단계 ${run.step}/${run.stepCount}` : ''}${run.statusReason ? ` — ${run.statusReason}` : ''}`,
  ];
  // 기록 폴더는 2026-12-08 전 의뢰만 있다 (그 뒤로는 의뢰서와 감정 보고서를 저장소에 커밋하지 않음)
  if (run.afterRunId) lines.push(`앞 실행: ${run.afterRunId} — ${afterText(store, run.afterRunId)}${run.status === 'queued' ? ' (머지된 뒤에 그 위에서 시작)' : ''}`);
  const attached = listAttachments(attachDir);
  if (attached.length) lines.push(`첨부 자료: ${attached.map((a) => (a.kind === 'dir' ? `${a.name}/` : a.name)).join(', ')}  (${attachDir})`);
  if (run.branch) lines.push(`브랜치: ${run.branch}${run.runDir ? `  기록: ${run.runDir}` : ''}`);
  if (run.worktreePath && !isTerminal(run.status)) lines.push(`worktree: ${run.worktreePath}`);
  if (run.baseCommit) lines.push(`base: ${run.baseCommit.slice(0, 7)}  마지막 앱 커밋: ${run.lastAppCommit?.slice(0, 7) ?? '-'}`);
  // 엔진의 회차는 의뢰 전체로 이어 센 횟수다 (나눈 의뢰는 단계를 합한 값). 재시도 수만 지금 단계의 것
  lines.push(`횟수: 설계 ${run.designRound}번, 구현 ${run.implAttempt}번 (${run.stepCount > 1 ? '이번 단계 ' : ''}재시도 ${run.implRetries}/${run.config.maxImplRetries}), 검증 ${run.verifyRound}번, 설계 복귀 ${run.designReturns}번`);
  if (run.escalation) lines.push(`길드장 호출: ${ESCALATION_KIND_LABEL[run.escalation.kind]} (${STATUS_LABEL[run.escalation.from]} 중에) — hq resume ${run.id}에서 다음 행동을 고릅니다`);
  if (run.prUrl) lines.push(`PR: ${run.prUrl}${run.prState ? ` (${PR_STATE_TEXT[run.prState]}${run.prStateAt ? ` ${new Date(run.prStateAt).toLocaleString()}` : ''})` : ''}`);
  if (run.prUrl && run.prCheckError) lines.push(`PR 상태를 읽지 못함 (${run.prCheckedAt ? new Date(run.prCheckedAt).toLocaleString() : '?'}): ${run.prCheckError.split(/\r?\n/)[0]}`);
  if (run.cancelRequestedAt && !isTerminal(run.status)) lines.push(`취소 요청됨 (${new Date(run.cancelRequestedAt).toLocaleString()}) — 진행 중인 프로세스가 멈추면 취소됩니다`);
  if (run.status === 'paused_usage_limit') lines.push(run.pausedUntil ? `재개 가능: ${new Date(run.pausedUntil).toLocaleString()}` : '재개 시각을 모릅니다. 한도가 풀리면 hq resume');
  if (choices?.choices.length) {
    const list = choices.choices.map((c) => `${c.agent}${c.limitedUntil !== undefined ? ` (이 실행에서 한도에 걸림${c.limitedUntil ? `, ${new Date(c.limitedUntil).toLocaleString()}에 풀림` : ''})` : ''}${c.owner ? ' (사람이 직접 쓰는 에이전트)' : ''}`);
    lines.push(`다른 에이전트로 지금 재개: hq resume ${run.id} --agent <에이전트> — ${choices.from} 대신 ${STAGE_LABEL[choices.role]} 담당을 맡을 수 있는 에이전트: ${list.join(', ')}`);
  }
  if (run.ownerPid) lines.push(`진행 중인 프로세스: pid ${run.ownerPid}${run.heartbeatAt ? ` (heartbeat ${secs(Date.now() - run.heartbeatAt)} 전)` : ''}`);
  console.log(lines.join('\n'));

  const stages = store.listStages(run.id);
  if (stages.length) {
    console.log('\n단계');
    for (const s of stages) {
      const dur = s.endedAt ? secs(Date.parse(s.endedAt) - Date.parse(s.startedAt)) : '진행 중';
      console.log(`  ${clock(Date.parse(s.startedAt))}  ${s.kind.padEnd(9)} r${String(s.round).padEnd(2)} ${s.status.padEnd(11)} ${(s.outcome ?? '').padEnd(8)} ${dur.padStart(7)}${s.detail ? `  ${truncate(s.detail, 70)}` : ''}`);
    }
  }
  const attempts = store.db
    .prepare('SELECT agent, role, outcome, model, sandbox, session_id, duration_ms, input_tokens, cached_input_tokens, output_tokens, cost_usd, error FROM attempts WHERE run_id = ? ORDER BY id')
    .all(run.id) as Record<string, string | number | null>[];
  if (attempts.length) {
    console.log('\n에이전트 실행');
    for (const a of attempts) {
      const tokens = a.input_tokens != null ? `입력 ${Number(a.input_tokens).toLocaleString()} / 출력 ${Number(a.output_tokens ?? 0).toLocaleString()}` : '';
      const cost = a.cost_usd != null ? ` $${Number(a.cost_usd).toFixed(3)}` : '';
      console.log(
        `  ${String(a.agent).padEnd(11)} ${String(a.role).padEnd(9)} ${String(a.outcome ?? '진행 중').padEnd(11)} ${String(a.model ?? '').padEnd(22)} ${secs(a.duration_ms as number | null).padStart(7)}  ${tokens}${cost}${a.sandbox ? `  [${a.sandbox}]` : ''}`,
      );
      if (a.error) console.log(`      ${truncate(String(a.error), 100)}`);
    }
  }
  const gate = gateOf(run.status);
  const waitsAfter = run.status === 'queued' && run.afterRunId !== null && afterState(store.getRun(run.afterRunId)).kind === 'waiting';
  if (waitsAfter) console.log('\n앞 실행이 머지되면 열린 앱이 시작합니다');
  else if (gate || (!isTerminal(run.status) && !run.ownerPid)) console.log(`\n이어 가기: hq resume ${run.id}`);
}

const POSSIBLE_STATUSES = `가능한 상태: ${RUN_STATUSES.join(', ')}`;

export const LIST_HELP = `사용법: hq list [--project <ID>] [--status <상태[,상태...]>] [--limit N] [--json]

  --status   이 상태의 실행만 보여 줍니다. 쉼표로 여러 개 (예: done,cancelled)
             ${POSSIBLE_STATUSES}`;

export function parseStatusFilter(raw: string): RunStatus[] {
  const names = new Set(raw.split(',').map((name) => name.trim()).filter(Boolean));
  if (names.size === 0) {
    throw new CliError(`--status에 상태를 하나 이상 적으세요\n${POSSIBLE_STATUSES}`);
  }

  const statuses: RunStatus[] = [];
  const unknown: string[] = [];
  for (const name of names) {
    const status = RUN_STATUSES.find((value) => value === name);
    if (status) statuses.push(status);
    else unknown.push(name);
  }
  if (unknown.length) {
    throw new CliError(`알 수 없는 상태: ${unknown.join(', ')}\n${POSSIBLE_STATUSES}`);
  }
  return statuses;
}

export async function listCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { project: { type: 'string' }, status: { type: 'string' }, limit: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(LIST_HELP);
    return 0;
  }
  const statuses = values.status === undefined ? undefined : parseStatusFilter(values.status);
  const { store } = openContext();
  try {
    const runs = store.listRuns({
      ...(values.project ? { projectId: values.project } : {}),
      ...(statuses ? { statuses } : {}),
      limit: Number(values.limit ?? 20),
    });
    if (values.json) {
      console.log(JSON.stringify(runs, null, 2));
      return 0;
    }
    if (runs.length === 0) {
      console.log(statuses ? '조건에 맞는 실행이 없습니다.' : '실행이 없습니다.');
      return 0;
    }
    const now = Date.now();
    // 칸 너비는 보이는 줄에서 가장 긴 것에 맞춘다 (거래처 이름이 10칸을 넘으면 줄이 어긋났다)
    const projectWidth = Math.max(10, ...runs.map((r) => displayWidth(r.projectId)));
    const statusWidth = Math.max(...runs.map((r) => displayWidth(statusLabel(r, now))));
    for (const r of runs) {
      const t = new Date(r.updatedAt);
      const when = `${t.getMonth() + 1}/${t.getDate()} ${clock(t.getTime()).slice(0, 5)}`;
      // 단계로 나눈 의뢰는 진행 중일 때 "단계 2/3" (설계 3.3절)
      // 앞 실행을 기다리는 접수 실행은 "[뒤: 앞 실행 ID]" (차례 잇기, 설계 결정 62)
      const waiting = r.status === 'queued' && r.afterRunId !== null && afterState(store.getRun(r.afterRunId)).kind === 'waiting';
      const tag = r.kind === 'solo' ? '[단독] ' : waiting ? `[${r.afterRunId} 뒤] ` : r.stepCount > 1 && !isTerminal(r.status) ? `[${r.step}/${r.stepCount}] ` : '';
      console.log(`${r.id}  ${padDisplay(r.projectId, projectWidth)}  ${padDisplay(statusLabel(r, now), statusWidth)}  ${when.padStart(11)}  ${tag}${truncate(r.goal, 50 - tag.length)}`);
    }
    return 0;
  } finally {
    store.close();
  }
}

export const LOG_HELP = `사용법: hq log [실행 ID] [--tail N] [--follow] [--json]

실행의 이벤트(상태, 단계, 에이전트 활동, 산출물 전달, 게이트)를 봅니다.
  --tail N       마지막 N개 이벤트만 출력 (--follow와 함께 쓰면 그 뒤로 계속 출력)
  -f, --follow   새 이벤트를 계속 출력 (실행이 끝나면 종료, Ctrl+C로 멈춤)
  --json         JSON 줄로 출력`;

const TAIL_ERROR = '--tail에는 양의 정수를 적으세요';

export function parseTail(raw: string): number {
  const tail = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(tail) || tail < 1) {
    throw new CliError(`${TAIL_ERROR} (받은 값: ${raw})`);
  }
  return tail;
}

export async function logCommand(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        tail: { type: 'string' },
        follow: { type: 'boolean', short: 'f' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    if (error instanceof TypeError && 'code' in error && typeof error.code === 'string'
      && error.code.startsWith('ERR_PARSE_ARGS_') && /^Option '--tail(?:'| )/.test(error.message)) {
      throw new CliError(`${TAIL_ERROR} (값이 없거나 올바르지 않습니다)`);
    }
    throw error;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(LOG_HELP);
    return 0;
  }
  const tail = values.tail === undefined ? undefined : parseTail(values.tail);
  const { store } = openContext();
  try {
    const run = resolveRun(store, positionals[0]);
    if (!values.json) console.log(`실행 ${run.id} · ${truncate(run.goal, 60)}\n`);
    let after = 0;
    if (tail !== undefined) {
      const row = store.db.prepare('SELECT id FROM events WHERE run_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?')
        .get(run.id, tail - 1) as { id: number } | undefined;
      if (row) after = row.id - 1;
    }
    const flush = () => {
      for (;;) {
        const batch = store.eventsAfter(run.id, after, 500);
        for (const e of batch) {
          after = e.id;
          if (values.json) console.log(JSON.stringify({ id: e.id, ts: e.ts, ...e.event }));
          else {
            const line = formatStored(e);
            if (line) console.log(line);
          }
        }
        if (batch.length < 500) return;
      }
    };
    flush();
    if (!values.follow) return 0;
    let stop = false;
    const onSigint = () => {
      stop = true;
    };
    process.on('SIGINT', onSigint);
    try {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 400));
        flush();
        const cur = store.getRun(run.id);
        if (!cur || isTerminal(cur.status)) {
          flush();
          break;
        }
      }
    } finally {
      process.off('SIGINT', onSigint);
    }
    return 0;
  } finally {
    store.close();
  }
}
