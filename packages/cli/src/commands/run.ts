// hq run / hq resume: 파이프라인을 게이트, 일시정지, 종료 상태까지 진행한다 (설계 11절).
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { AGENT_IDS, driveRun, LeaseError, NewerSchemaError, RUN_ROLES, STATUS_LABEL, type DriveStop, type Engine, type RoleOverride, type Run, type RunRole } from '@hq/core';
import { CliError, openContext, openEngine, readTextFile, resolveProject, resolveRun, type Context } from '../context.js';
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
  --roles <역할=에이전트,…>
                           이 실행만 프로젝트 설정과 다르게 맡길 역할 (예: verify=antigravity)
                           역할: design, implement, verify · 에이전트: claude-code, codex, antigravity
  --auto-approve-design    (개발용) 설계를 묻지 않고 승인
  --auto-final <값>        (개발용) 최종 결재를 묻지 않고 처리: merge | pr | cancel
  --json                   이벤트를 JSON 줄로 출력`;

/** --roles design=codex,verify=antigravity → 실행 하나만 바꿀 역할 (구현을 맡을 수 있는지는 엔진이 본다) */
export function parseRolesOption(v: string | undefined): RoleOverride | undefined {
  if (v === undefined) return undefined;
  const out: RoleOverride = {};
  for (const part of v.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [role, agent, ...rest] = part.split('=').map((s) => s.trim());
    if (!role || !agent || rest.length) throw new CliError(`--roles 형식: design=codex,verify=antigravity (받은 것: ${part})`);
    if (!(RUN_ROLES as readonly string[]).includes(role)) throw new CliError(`--roles: 모르는 역할 ${role} (${RUN_ROLES.join(', ')} 중 하나)`);
    if (!(AGENT_IDS as readonly string[]).includes(agent)) throw new CliError(`--roles: 모르는 에이전트 ${agent} (${AGENT_IDS.join(', ')} 중 하나)`);
    out[role as RunRole] = agent;
  }
  if (!Object.keys(out).length) throw new CliError('--roles에 바꿀 역할이 없습니다 (예: verify=antigravity)');
  return out;
}

/** 실행이 쓰는 역할 배정 한 줄 (--roles를 줬을 때 확인용) */
export function rolesLine(run: Run): string {
  const r = run.config.roles;
  return `설계 ${r.design} · 구현 ${r.implement} · 검증 ${r.verify}`;
}

export const RESUME_HELP = `사용법: hq resume [실행 ID] [옵션]

중단되었거나 게이트에서 멈춘 실행을 이어 갑니다. ID를 생략하면 끝나지 않은 가장 최근 실행입니다.
ID는 앞부분이나 끝부분만 써도 됩니다.

옵션:
  --agent <에이전트>       사용 한도로 쉬는 실행을 이 에이전트에게 맡겨 지금 재개 (재개 시각을 기다리지 않음)
                           고를 수 있는 에이전트는 hq status <실행 ID>에 나옵니다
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
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...COMMON, project: { type: 'string' }, 'goal-file': { type: 'string' }, roles: { type: 'string' } } });
  if (values.help) {
    console.log(RUN_HELP);
    return 0;
  }
  const roles = parseRolesOption(values.roles);
  const goal = readGoal(positionals, values['goal-file']);
  if (!goal) {
    console.error(`목표가 없습니다.\n\n${RUN_HELP}`);
    return 2;
  }
  const ctx = openContext();
  try {
    const project = resolveProject(ctx.store, values.project);
    const engine = openEngine(ctx);
    const run = engine.createRun(project.id, goal, roles ? { roles } : {});
    console.log(`실행 ${run.id} 시작 · 프로젝트 ${project.id} (${project.repoPath})${roles ? ` · ${rolesLine(run)}` : ''}`);
    console.log(`다른 터미널에서 보기: hq log ${run.id} --follow\n`);
    return await drive(ctx, engine, run.id, gateOptions(values), values.json ?? false);
  } finally {
    ctx.store.close();
  }
}

/** 목표: 위치 인자, --goal-file, stdin 순서. 없으면 빈 문자열 */
export function readGoal(positionals: string[], goalFile: string | undefined): string {
  let goal = positionals.join(' ');
  if (!goal && goalFile) goal = readTextFile(goalFile, '의뢰 파일');
  if (!goal && !process.stdin.isTTY) goal = readFileSync(0, 'utf8');
  return goal.trim();
}

export async function resumeCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { ...COMMON, agent: { type: 'string' } } });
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
    const engine = openEngine(ctx);
    // 고른 에이전트로 지금 재개 (설계 결정 64): 쉬는 역할을 넘긴 뒤 평소처럼 진행한다
    if (values.agent !== undefined) {
      try {
        const resumed = await engine.resumeWith(run.id, values.agent);
        console.log(`${values.agent}에게 맡겨 지금 재개합니다 · ${rolesLine(resumed)}\n`);
      } catch (e) {
        throw new CliError(e instanceof Error ? e.message : String(e), 1);
      }
    }
    return await drive(ctx, engine, run.id, gateOptions(values), values.json ?? false);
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
 * 엔진의 driveRun으로 진행하고, 게이트면 터미널로 묻고 다시 진행한다.
 * 사용 한도 자동 재개 같은 진행 규칙은 driveRun에 있다 (데스크톱 진행기와 같음).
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
      let stop: DriveStop;
      try {
        stop = await driveRun(engine, runId, {
          signal: controller.signal,
          ...(options.resumeMarginMs !== undefined ? { resumeMarginMs: options.resumeMarginMs } : {}),
          onWaitResume: (_run, resumeAt) =>
            console.log(`\n사용 한도로 멈췄습니다. ${new Date(resumeAt).toLocaleString()}에 자동으로 이어 갑니다 (Ctrl+C: 그만 기다리기, 나중에 hq resume ${runId})`),
        });
      } catch (e) {
        if (e instanceof LeaseError) throw new CliError(e.message, 1);
        // 진행하는 동안 새로 빌드한 hq·앱이 DB 판을 올림 (설계 결정 63): 이 hq는 새 단계를 시작하지 않는다
        if (e instanceof NewerSchemaError) throw new CliError(`${e.message}\n이어 가려면 새로 빌드한 hq로: hq resume ${runId}`, 1);
        throw e;
      }
      if (stop.kind === 'interrupted') {
        console.log(stop.waiting ? `\n기다리기를 그만두었습니다. 이어 가려면: hq resume ${runId}` : `\n중단했습니다. 이어 가려면: hq resume ${runId}`);
        return 130;
      }
      if (stop.kind === 'paused') {
        console.log(`\n사용 한도로 멈췄습니다. 재개 시각을 몰라 자동으로 이어 가지 않습니다. 한도가 풀리면: hq resume ${runId}`);
        return 3;
      }
      if (stop.kind === 'ended') {
        printSummary(stop.run);
        return stop.run.status === 'done' ? 0 : 1;
      }
      if (stop.kind === 'after') {
        // 차례 잇기 (설계 결정 62): 이 명령은 앞 실행을 기다리며 붙들고 있지 않는다
        console.log(`
앞 실행 ${stop.after}이(가) 머지되기를 기다립니다. 열린 앱이 머지된 뒤에 맡고, 앱 없이 이어 가려면 머지된 뒤 hq resume ${runId}`);
        return 3;
      }
      const { run, gate } = stop;
      // 게이트에서 묻는 동안에는 Ctrl+C를 readline이 받는다.
      // 그사이 다른 곳에서 상태가 바뀌면(hq cancel) 묻기를 그만두고 다시 진행한다.
      process.off('SIGINT', onSigint);
      const changed = new AbortController();
      const watch = setInterval(() => {
        if (ctx.store.getRun(runId)?.status !== run.status) changed.abort();
      }, 1_000);
      let answer: Awaited<ReturnType<typeof handleGate>> = 'later';
      try {
        answer = await handleGate(engine, run, gate, gates, options.gateIO, changed.signal);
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
}
