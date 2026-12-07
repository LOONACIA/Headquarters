// hq submit / hq wait: 다른 에이전트(길드장의 Claude Code 세션 등)가 HQ에 의뢰를 넘기고 결과를 기다리는 길.
// submit은 접수만 한다. 진행은 열려 있는 데스크톱 앱이 맡고, 결재는 길드장이 앱에서 한다(이 명령은 결재하지 않는다).
import { parseArgs } from 'node:util';
import { desktopAlive, GUILD_AGENT_ENV, runBrief, STATUS_LABEL, type Run, type RunBrief } from '@hq/core';
import { CliError, openContext, openEngine, resolveProject, resolveRun } from '../context.js';
import { readGoal } from './run.js';

export const SUBMIT_HELP = `사용법: hq submit [옵션] "<의뢰>"

의뢰를 게시판에 붙이기만 합니다. 진행은 열려 있는 데스크톱 앱이 몇 초 안에 맡고(앱이 닫혀 있으면 열 때),
설계 결재와 최종 결재는 길드장이 앱에서 합니다. 다른 에이전트가 HQ에 일을 넘길 때 씁니다.
의뢰는 위치 인자, --goal-file, stdin 순서로 찾습니다.

옵션:
  --project <ID>      거래처 (기본: 현재 폴더의 저장소. 등록되지 않은 저장소면 거절)
  --goal-file <파일>  의뢰 파일
  --json              {"id", "projectId", "status", "appRunning"}를 출력`;

export const WAIT_HELP = `사용법: hq wait [실행 ID] [옵션]

의뢰가 결재를 기다리거나(--until gate) 끝날 때까지(--until end) 기다렸다가 요약을 출력합니다.
결재는 하지 않습니다. ID를 생략하면 끝나지 않은 가장 최근 실행입니다.

옵션:
  --until <gate|next|end>
                      gate(기본): 결재 대기·길드장 호출·끝 중 먼저 오는 것 (지금 결재를 기다리는 중이면 바로)
                      next: 지금 기다리는 결재는 건너뛰고(길드장이 앱에서 결정한 뒤) 다음 결재나 끝
                      end: 끝날 때까지 (최종 결재도 지나서)
                      이미 결정했지만 아직 반영 전인 결재는 어느 쪽이든 기다림
  --timeout <초>      이만큼만 기다림 (주지 않으면 끝없이). 넘으면 요약을 출력하고 종료 코드 3.
                      0이면 기다리지 않고 지금 상태만
  --json              요약을 JSON으로

종료 코드: 0 도달, 3 시간 초과(아직 진행 중), 1 오류`;

const POLL_MS = 2_000;

function refuseInsideGuild(): void {
  const role = process.env[GUILD_AGENT_ENV];
  if (role) throw new CliError(`HQ 길드원(${role}) 안에서는 의뢰를 붙일 수 없습니다. 맡은 일은 직접 하세요`);
}

export async function submitCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { project: { type: 'string' }, 'goal-file': { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(SUBMIT_HELP);
    return 0;
  }
  refuseInsideGuild();
  const goal = readGoal(positionals, values['goal-file']);
  if (!goal) {
    console.error(`의뢰가 없습니다.\n\n${SUBMIT_HELP}`);
    return 2;
  }
  const ctx = openContext();
  try {
    const project = resolveProject(ctx.store, values.project, process.cwd(), { strict: true });
    const run = openEngine(ctx).createRun(project.id, goal);
    const appRunning = desktopAlive(ctx.store) !== null;
    if (values.json) {
      console.log(JSON.stringify({ id: run.id, projectId: project.id, status: run.status, appRunning }));
      return 0;
    }
    console.log(`의뢰 ${run.id}를 붙였습니다 · 거래처 ${project.id}`);
    console.log(
      appRunning
        ? '열려 있는 앱이 몇 초 안에 맡아 진행합니다. 결재는 앱에서 합니다.'
        : '앱이 열려 있지 않습니다. 앱을 열면 맡아 진행합니다 (npm run desktop). 결재는 앱에서 합니다.',
    );
    console.log(`기다리기: hq wait ${run.id}`);
    return 0;
  } finally {
    ctx.store.close();
  }
}

export type Until = 'gate' | 'next' | 'end';

/** 기다림이 끝나는 상태인지. skip: --until next에서 건너뛸 결재(기다리기 시작할 때 기다리던 것) */
export function reached(b: RunBrief, until: Until, skip: string | null = null): boolean {
  if (b.finished) return true;
  if (until === 'end') return false;
  // 결재를 기다리는 중이고 아직 결정하지 않은 것. 길드장 호출도 결재로 본다
  if (b.gate === null || b.decided) return false;
  return until === 'gate' || b.gateKey !== skip;
}

export async function waitCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { until: { type: 'string' }, timeout: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(WAIT_HELP);
    return 0;
  }
  const until = (values.until ?? 'gate') as Until;
  if (until !== 'gate' && until !== 'next' && until !== 'end') throw new CliError('--until은 gate, next, end 중 하나');
  const timeoutSec = values.timeout === undefined ? 0 : Number(values.timeout);
  if (!Number.isFinite(timeoutSec) || timeoutSec < 0) throw new CliError('--timeout은 0 이상의 초');
  const ctx = openContext();
  try {
    const id = resolveRun(ctx.store, positionals[0]).id;
    const deadline = values.timeout === undefined ? Number.POSITIVE_INFINITY : Date.now() + timeoutSec * 1000;
    let brief = runBrief(ctx.store, ctx.store.getRun(id) as Run);
    const skip = until === 'next' && !brief.decided ? brief.gateKey : null;
    let warnedApp = false;
    while (!reached(brief, until, skip) && Date.now() < deadline) {
      if (!values.json && !warnedApp && brief.waitingForApp && !desktopAlive(ctx.store)) {
        console.error('앱이 열려 있지 않아 의뢰가 시작되지 않습니다. 앱을 열면 진행합니다.');
        warnedApp = true;
      }
      await new Promise((r) => setTimeout(r, Math.min(POLL_MS, Math.max(0, deadline - Date.now()))));
      brief = runBrief(ctx.store, ctx.store.getRun(id) as Run);
    }
    const ok = reached(brief, until, skip);
    if (values.json) console.log(JSON.stringify({ ...brief, reached: ok, appRunning: desktopAlive(ctx.store) !== null }, null, 2));
    else printBrief(brief);
    return ok ? 0 : 3;
  } finally {
    ctx.store.close();
  }
}

const GATE_TEXT = { design: '설계 결재를 기다림 (앱에서)', final: '최종 결재를 기다림 (앱에서)', escalation: '길드장 호출 (앱에서 정해야 함)' } as const;

function printBrief(b: RunBrief): void {
  const lines = [`의뢰 ${b.id} · ${STATUS_LABEL[b.status]}${b.reason ? ` — ${b.reason}` : ''}`];
  if (b.gate) lines.push(b.decided ? '결재함 · 반영 중' : GATE_TEXT[b.gate]);
  if (b.waitingForApp) lines.push('앱이 맡기를 기다림');
  if (b.branch) lines.push(`브랜치: ${b.branch}${b.baseCommit ? ` (base ${b.baseCommit.slice(0, 7)}${b.lastAppCommit ? ` → ${b.lastAppCommit.slice(0, 7)}` : ''})` : ''}`);
  if (b.worktreePath) lines.push(`작업 사본: ${b.worktreePath}`);
  if (b.report) lines.push(`마지막 감정: ${b.report.round}회차 ${b.report.verdict} · 합격 ${b.report.pass} · 불합격 ${b.report.fail} · 감정 불가 ${b.report.blocked}`);
  if (b.prUrl) lines.push(`PR: ${b.prUrl}`);
  console.log(lines.join('\n'));
}
