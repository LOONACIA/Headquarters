// hq run / hq resume: 파이프라인을 게이트, 일시정지, 종료 상태까지 진행한다 (②계획 M2).
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { LeaseError, STATUS_LABEL, type Engine, type Run } from '@hq/core';
import { CliError, openContext, openEngine, resolveProject, resolveRun, type Context } from '../context.js';
import { formatStored } from '../format.js';
import { handleGate, type GateIO, type GateOptions } from '../gates.js';

export const RUN_HELP = `사용법: hq run [옵션] "<목표>"

목표(의뢰)를 받아 설계 → 설계 결재 → 구현 → 검사 → 검증 → 최종 결재 → 머지를 진행합니다.
목표는 위치 인자, --goal-file, stdin 순서로 찾습니다. 게이트에서는 터미널로 묻습니다.
Ctrl+C를 누르면 실행 중인 에이전트를 멈추고, 나중에 hq resume으로 이어 갈 수 있습니다.
사용 한도에 걸리면 재개 시각까지 기다렸다가 이어 갑니다(시각을 모르면 멈춤).
다른 터미널에서 hq cancel로 취소할 수 있습니다.

옵션:
  --project <ID>           프로젝트 (기본: 현재 폴더의 저장소)
  --goal-file <파일>       목표 파일
  --auto-approve-design    (개발용) 설계를 묻지 않고 승인
  --auto-final <값>        (개발용) 최종 결재를 묻지 않고 처리: merge | pr | cancel
  --json                   이벤트를 JSON 줄로 출력`;

export const RESUME_HELP = `사용법: hq resume [실행 ID] [옵션]

중단되었거나 게이트에서 멈춘 실행을 이어 갑니다. ID를 생략하면 끝나지 않은 가장 최근 실행입니다.
ID는 앞부분이나 끝부분만 써도 됩니다.

옵션:
  --auto-approve-design    (개발용) 설계를 묻지 않고 승인
  --auto-final <값>        (개발용) merge | pr | cancel
  --json                   이벤트를 JSON 줄로 출력`;

const COMMON = {
  'auto-approve-design': { type: 'boolean' },
  'auto-final': { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

export function gateOptions(values: { 'auto-approve-design'?: boolean; 'auto-final'?: string }): GateOptions {
  const autoFinal = values['auto-final'];
  if (autoFinal !== undefined && autoFinal !== 'merge' && autoFinal !== 'pr' && autoFinal !== 'cancel') throw new CliError('--auto-final은 merge, pr, cancel 중 하나');
  return { ...(values['auto-approve-design'] ? { autoApproveDesign: true } : {}), ...(autoFinal ? { autoFinal } : {}) };
}

export async function runCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...COMMON, project: { type: 'string' }, 'goal-file': { type: 'string' } } });
  if (values.help) {
    console.log(RUN_HELP);
    return 0;
  }
  const goal = readGoal(positionals, values['goal-file']);
  if (!goal) {
    console.error(`목표가 없습니다.\n\n${RUN_HELP}`);
    return 2;
  }
  const ctx = openContext();
  try {
    const project = resolveProject(ctx.store, values.project);
    const engine = openEngine(ctx);
    const run = engine.createRun(project.id, goal);
    console.log(`실행 ${run.id} 시작 · 프로젝트 ${project.id} (${project.repoPath})`);
    console.log(`다른 터미널에서 보기: hq log ${run.id} --follow\n`);
    return await drive(ctx, engine, run.id, gateOptions(values), values.json ?? false);
  } finally {
    ctx.store.close();
  }
}

/** 목표: 위치 인자, --goal-file, stdin 순서. 없으면 빈 문자열 */
export function readGoal(positionals: string[], goalFile: string | undefined): string {
  let goal = positionals.join(' ');
  if (!goal && goalFile) goal = readFileSync(goalFile, 'utf8');
  if (!goal && !process.stdin.isTTY) goal = readFileSync(0, 'utf8');
  return goal.trim();
}

export async function resumeCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: COMMON });
  if (values.help) {
    console.log(RESUME_HELP);
    return 0;
  }
  const ctx = openContext();
  try {
    const run = resolveRun(ctx.store, positionals[0]);
    console.log(`실행 ${run.id} 이어 가기 · 현재 상태: ${STATUS_LABEL[run.status]}${run.statusReason ? ` — ${run.statusReason}` : ''}\n`);
    if (['done', 'failed', 'cancelled'].includes(run.status)) {
      console.log('이미 끝난 실행입니다.');
      return run.status === 'done' ? 0 : 1;
    }
    return await drive(ctx, openEngine(ctx), run.id, gateOptions(values), values.json ?? false);
  } finally {
    ctx.store.close();
  }
}

export interface DriveOptions {
  /** 사용 한도 재개 시각 뒤에 더 기다리는 시간 (테스트용, 기본은 엔진 값) */
  resumeMarginMs?: number;
  /** 게이트 입출력 (테스트용) */
  gateIO?: GateIO;
}

/**
 * advance → 게이트면 묻고 → 다시 advance.
 * 사용 한도는 재개 시각까지 기다렸다가 이어 간다 (설계 11절).
 * 종료, 재개 시각을 모르는 일시정지, 중단, '나중에'에서 돌아온다.
 */
export async function drive(ctx: Pick<Context, 'store'>, engine: Engine, runId: string, gates: GateOptions, json: boolean, options: DriveOptions = {}): Promise<number> {
  const off = engine.onEvent((e) => {
    if (json) console.log(JSON.stringify({ id: e.id, ts: e.ts, ...e.event }));
    else {
      const line = formatStored(e);
      if (line) console.log(line);
    }
  });
  const controller = new AbortController();
  let interrupts = 0;
  const onSigint = () => {
    interrupts++;
    if (interrupts === 1) {
      console.error('\n중단하는 중… 실행 중인 에이전트를 멈춥니다 (한 번 더 누르면 바로 종료)');
      controller.abort();
    } else process.exit(130);
  };
  process.on('SIGINT', onSigint);
  try {
    for (;;) {
      let r;
      try {
        r = await engine.advance(runId, { signal: controller.signal });
      } catch (e) {
        if (e instanceof LeaseError) throw new CliError(e.message, 1);
        throw e;
      }
      const run = ctx.store.getRun(runId) as Run;
      if (r.interrupted) {
        console.log(`\n중단했습니다. 이어 가려면: hq resume ${runId}`);
        return 130;
      }
      if (r.gate) {
        // 게이트에서 묻는 동안에는 Ctrl+C를 readline이 받는다.
        // 그사이 다른 곳에서 상태가 바뀌면(hq cancel) 묻기를 그만두고 다시 advance한다.
        process.off('SIGINT', onSigint);
        const changed = new AbortController();
        const watch = setInterval(() => {
          if (ctx.store.getRun(runId)?.status !== run.status) changed.abort();
        }, 1_000);
        let answer: Awaited<ReturnType<typeof handleGate>> = 'later';
        try {
          answer = await handleGate(engine, run, r.gate, gates, options.gateIO, changed.signal);
        } catch (e) {
          if (!changed.signal.aborted) throw e;
        } finally {
          clearInterval(watch);
          process.on('SIGINT', onSigint);
        }
        if (changed.signal.aborted) {
          console.log('\n다른 곳에서 실행 상태가 바뀌었습니다.');
          continue;
        }
        if (answer === 'later') {
          console.log(`\n게이트에서 멈췄습니다. 이어 가려면: hq resume ${runId}`);
          return 3;
        }
        continue;
      }
      if (run.status === 'paused_usage_limit') {
        if (!run.pausedUntil) {
          console.log(`\n사용 한도로 멈췄습니다. 재개 시각을 몰라 자동으로 이어 가지 않습니다. 한도가 풀리면: hq resume ${runId}`);
          return 3;
        }
        console.log(`\n사용 한도로 멈췄습니다. ${new Date(run.pausedUntil).toLocaleString()}에 자동으로 이어 갑니다 (Ctrl+C: 그만 기다리기, 나중에 hq resume ${runId})`);
        const w = await engine.waitForResume(runId, { signal: controller.signal, ...(options.resumeMarginMs !== undefined ? { marginMs: options.resumeMarginMs } : {}) });
        if (w === 'aborted') {
          console.log(`\n기다리기를 그만두었습니다. 이어 가려면: hq resume ${runId}`);
          return 130;
        }
        continue;
      }
      printSummary(run);
      return run.status === 'done' ? 0 : 1;
    }
  } finally {
    off();
    process.off('SIGINT', onSigint);
  }
}

function printSummary(run: Run): void {
  console.log(`\n실행 ${run.id}: ${STATUS_LABEL[run.status]}${run.statusReason ? ` — ${run.statusReason}` : ''}`);
  if (run.prUrl) console.log(`PR: ${run.prUrl}`);
  if (run.branch) console.log(`브랜치: ${run.branch}${run.runDir ? `, 기록: ${run.runDir}` : ''}`);
  if (run.kind === 'solo') console.log(`단독 실행 (${run.soloAgent}) · 채점 기준: ${run.specFrom}에서 승인된 것 · 비교 표: hq experiment report ${run.id}`);
}
