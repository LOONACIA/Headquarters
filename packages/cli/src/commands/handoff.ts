// hq submit / hq wait: 다른 에이전트(길드장의 Claude Code 세션 등)가 HQ에 의뢰를 넘기고 결과를 기다리는 길.
// submit은 접수만 한다. 진행은 열려 있는 데스크톱 앱이 맡고, 결재는 길드장이 앱에서 한다(이 명령은 결재하지 않는다).
// --delegate로 붙이면 그 세션이 hq gate·hq decide로 결재를 대신한다 (설계 결정 56, commands/delegate.ts).
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AttachmentError, desktopAlive, listAttachments, GUILD_AGENT_ENV, PR_OUTCOME_LABEL, runBrief, screenOpen, STATUS_LABEL, type Run, type RunBrief } from '@hq/core';
import { CliError, openContext, openEngine, resolveProject, resolveRun } from '../context.js';
import { parseRolesOption, readGoal, rolesLine } from './run.js';

export const SUBMIT_HELP = `사용법: hq submit [옵션] "<의뢰>"

의뢰를 게시판에 붙이기만 합니다. 진행은 열려 있는 데스크톱 앱이 몇 초 안에 맡고(앱이 닫혀 있으면 열 때),
설계 결재와 최종 결재는 길드장이 앱에서 합니다. 다른 에이전트가 HQ에 일을 넘길 때 씁니다.
의뢰는 위치 인자, --goal-file, stdin 순서로 찾습니다.

옵션:
  --project <ID>      거래처 (기본: 현재 폴더의 저장소. 등록되지 않은 저장소면 거절)
  --goal-file <파일>  의뢰 파일
  --roles <역할=에이전트,…>
                      이 의뢰만 거래처 설정과 다르게 맡길 역할 (예: verify=antigravity)
                      역할: design, implement, verify · 에이전트: claude-code, codex, antigravity
  --delegate          결재 위임: 붙인 세션이 사람 대신 결재한다 (hq gate로 읽고 hq decide로 정함).
                      사용자에게 확인받았을 때만. 머지·PR·취소는 여전히 사람이 앱에서 하고, 앱에서 거둘 수 있다
  --delegate-all      결재 전부 맡김: --delegate에 더해 취소와, 조건이 맞을 때 거래처의 완료 방식(머지나 PR)까지
                      세션이 한다. 조건(모든 기준 합격, 주의할 파일·충돌 없음 등)은 앱이 확인한다. 사용자가 그렇게 허락했을 때만
  --after <실행 ID>   차례 잇기: 같은 거래처의 이 의뢰가 머지된 뒤에 그 위에서 시작한다 (PR로 끝나면 PR이 머지된 뒤).
                      그때까지 접수 상태로 기다리고, 앞 의뢰가 머지되지 않고 끝나면 길드장을 부른다(앞 의뢰 없이 시작·철회).
                      앞 의뢰가 이미 철회·실패했으면 거절. 짧게 줄인 ID도 됨
  --attach <경로>     참고 자료(파일·폴더)를 붙인다. 여러 번 줄 수 있다. 붙일 때 앱 데이터로 복사해 두고
                      설계·구현·검증 담당 모두 읽기만 한다 (저장소 밖 자료, 의뢰 글에 넣기 어려운 큰 원본·그림 등)
  --json              {"id", "projectId", "status", "appRunning", "screenOpen", "roles", "delegated", "delegatedAll", "after", "attachments"}를 출력`;

export const WAIT_HELP = `사용법: hq wait [실행 ID] [옵션]

의뢰가 결재를 기다리거나(--until gate) 끝날 때까지(--until end) 기다렸다가 요약을 출력합니다.
결재는 하지 않습니다. ID를 생략하면 끝나지 않은 가장 최근 실행입니다.

사람이 봐야 하는 멈춤(stop)에서도 돌아옵니다: 결재 대기(gate), 사용 한도로 멈췄는데 재개 시각을 모름(paused),
앱이 닫혀 진행하지 않음(app_closed), 앱은 열렸는데 아무도 진행하지 않음(stalled).

옵션:
  --until <gate|next|end>
                      gate(기본): 끝, 또는 멈춤 중 먼저 오는 것 (지금 멈춰 있으면 바로)
                      next: 지금의 멈춤은 건너뛰고(길드장이 앱에서 결정한 뒤) 다음 멈춤이나 끝
                      end: 끝, 또는 결재가 아닌 멈춤 (최종 결재도 지나서)
                      이미 결정했지만 아직 반영 전인 결재는 어느 쪽이든 기다림
  --after <멈춤 표시> 이 멈춤(전에 받은 stop.key)은 건너뜀. 시간 초과 뒤 다시 불러도 기준이 같게 (에이전트용)
  --timeout <초>      이만큼만 기다림 (주지 않으면 끝없이). 넘으면 요약을 출력하고 종료 코드 3.
                      0이면 기다리지 않고 지금 상태만
  --json              요약을 JSON으로

종료 코드: 0 도달, 3 시간 초과(아직 진행 중), 2 잘못된 인자나 없는 의뢰, 1 그 밖의 오류`;

const POLL_MS = 2_000;

function refuseInsideGuild(): void {
  const role = process.env[GUILD_AGENT_ENV];
  if (role) throw new CliError(`HQ가 띄운 에이전트(${role}) 안에서는 의뢰를 붙일 수 없습니다. 맡은 일은 직접 하세요`);
}

export async function submitCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      'goal-file': { type: 'string' },
      roles: { type: 'string' },
      delegate: { type: 'boolean' },
      'delegate-all': { type: 'boolean' },
      after: { type: 'string' },
      attach: { type: 'string', multiple: true },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(SUBMIT_HELP);
    return 0;
  }
  refuseInsideGuild();
  const roles = parseRolesOption(values.roles);
  const goal = readGoal(positionals, values['goal-file']);
  if (!goal) {
    console.error(`의뢰가 없습니다.\n\n${SUBMIT_HELP}`);
    return 2;
  }
  const ctx = openContext();
  try {
    const project = resolveProject(ctx.store, values.project, process.cwd(), { strict: true });
    const delegatedAll = values['delegate-all'] === true;
    const delegated = values.delegate === true || delegatedAll;
    if (values.after !== undefined && !values.after.trim()) throw new CliError('--after에 앞 의뢰의 실행 ID를 주세요');
    // 상대 경로는 명령을 부른 폴더 기준. 빈 값은 거절한다 (path.resolve('')는 지금 폴더라, 빈 변수가 저장소 전체를 붙이게 됨)
    if ((values.attach ?? []).some((a) => !a.trim())) throw new CliError('--attach에 붙일 파일이나 폴더의 경로를 주세요 (빈 값)');
    const attachments = (values.attach ?? []).map((a) => path.resolve(a));
    let run: Run;
    try {
      run = openEngine(ctx).createRun(project.id, goal, { ...(roles ? { roles } : {}), delegated, delegatedAll, ...(values.after ? { after: values.after } : {}), ...(attachments.length ? { attachments } : {}) });
    } catch (e) {
      // 앞 의뢰를 받지 않음 (없음, 다른 거래처, 이미 머지되지 않고 끝남): 잘못된 인자
      if (values.after && e instanceof Error && e.message.startsWith('앞 실행')) throw new CliError(e.message);
      // 붙일 자료가 없거나 너무 큼: 잘못된 인자
      if (e instanceof AttachmentError) throw new CliError(e.message);
      throw e;
    }
    const attached = listAttachments(ctx.paths.run(run.id).attachments).map((a) => (a.kind === 'dir' ? `${a.name}/` : a.name));
    const after = run.afterRunId ? runBrief(ctx.store, run).after : null;
    const alive = desktopAlive(ctx.store);
    const appRunning = alive !== null;
    // 엔진을 화면과 떼어 돌리면 엔진만 돌고 화면은 닫혀 있을 수 있다: 진행은 하지만 결재하려면 화면을 연다
    const screen = screenOpen(alive);
    if (values.json) {
      console.log(JSON.stringify({ id: run.id, projectId: project.id, status: run.status, appRunning, screenOpen: screen, roles: run.config.roles, delegated, delegatedAll, after: run.afterRunId, attachments: attached }));
      return 0;
    }
    console.log(`의뢰 ${run.id}를 붙였습니다 · 거래처 ${project.id}${roles ? ` · ${rolesLine(run)}` : ''}`);
    if (attached.length) console.log(`첨부 자료 ${attached.length}개: ${attached.join(', ')}`);
    if (delegatedAll) console.log(`결재를 이 세션에 전부 맡겼습니다: hq gate로 읽고 hq decide로 정합니다 (취소와, 조건이 맞으면 ${run.config.completion === 'pr' ? 'PR' : '머지'}까지).`);
    else if (delegated) console.log('결재를 이 세션에 맡겼습니다: hq gate로 읽고 hq decide로 정합니다 (머지·PR·취소는 앱에서).');
    if (after?.state === 'waiting') console.log(`앞 의뢰 ${after.id}${after.on === 'pr' ? '의 PR' : ''}이(가) 머지되면 그 위에서 시작합니다. 그때까지 접수 상태로 기다립니다.`);
    console.log(
      !appRunning
        ? '앱이 열려 있지 않습니다. 앱을 열면 맡아 진행합니다 (npm run desktop). 결재는 앱에서 합니다.'
        : after?.state === 'waiting'
          ? '열려 있는 앱이 앞 의뢰가 머지되는 대로 맡아 진행합니다. 결재는 앱에서 합니다.'
        : screen
          ? '열려 있는 앱이 몇 초 안에 맡아 진행합니다. 결재는 앱에서 합니다.'
          : '앱의 엔진이 몇 초 안에 맡아 진행합니다. 결재는 앱에서 합니다 (화면은 닫혀 있음: hq app으로 엶).',
    );
    console.log(`기다리기: hq wait ${run.id}`);
    return 0;
  } finally {
    ctx.store.close();
  }
}

export type Until = 'gate' | 'next' | 'end';

/**
 * 기다림이 끝나는 상태인지. after: 이미 알린 멈춤의 key (같은 멈춤이면 계속 기다림).
 * gate·next: 끝, 또는 사람이 봐야 하는 멈춤(결재·재개 필요·앱 닫힘·진행 멈춤). end: 끝, 또는 결재가 아닌 멈춤
 */
export function reached(b: RunBrief, until: Until, after: string | null = null): boolean {
  if (b.finished) return true;
  if (!b.stop || b.stop.key === after) return false;
  return until === 'end' ? b.stop.kind !== 'gate' : true;
}

export async function waitCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { until: { type: 'string' }, after: { type: 'string' }, timeout: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    console.log(WAIT_HELP);
    return 0;
  }
  const until = (values.until ?? 'gate') as Until;
  if (until !== 'gate' && until !== 'next' && until !== 'end') throw new CliError('--until은 gate, next, end 중 하나');
  if (until === 'next' && values.after !== undefined) throw new CliError('--until next와 --after는 함께 쓰지 않습니다 (--after가 건너뛸 멈춤을 정함)');
  const timeoutSec = values.timeout === undefined ? 0 : Number(values.timeout);
  if (!Number.isFinite(timeoutSec) || timeoutSec < 0) throw new CliError('--timeout은 0 이상의 초');
  const ctx = openContext();
  try {
    const id = resolveRun(ctx.store, positionals[0]).id;
    const deadline = values.timeout === undefined ? Number.POSITIVE_INFINITY : Date.now() + timeoutSec * 1000;
    let brief = runBrief(ctx.store, ctx.store.getRun(id) as Run);
    // next: 지금의 멈춤을 건너뜀 (사람이 직접 쓸 때 편하게). 에이전트는 마지막으로 알린 멈춤을 --after로 넘긴다
    const after = values.after ?? (until === 'next' ? (brief.stop?.key ?? null) : null);
    while (!reached(brief, until, after) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, Math.min(POLL_MS, Math.max(0, deadline - Date.now()))));
      brief = runBrief(ctx.store, ctx.store.getRun(id) as Run);
    }
    const ok = reached(brief, until, after);
    if (values.json) console.log(JSON.stringify({ ...brief, reached: ok }, null, 2));
    else printBrief(brief);
    return ok ? 0 : 3;
  } finally {
    ctx.store.close();
  }
}

const GATE_TEXT = { design: '설계 결재를 기다림 (앱에서)', final: '최종 결재를 기다림 (앱에서)', escalation: '길드장 호출 (앱에서 정해야 함)' } as const;
const STOP_TEXT = {
  paused: '사용 한도로 멈춤 · 재개 시각을 몰라 앱에서 재개해야 함 (한도가 풀린 뒤 [이어 가기], 또는 다른 에이전트에게 맡겨 지금 이어 가기)',
  app_closed: '앱이 닫혀 있어 진행하지 않음 (hq app으로 열면 이어 감)',
  stalled: '앱은 열려 있지만 이 의뢰를 아무도 진행하지 않음 (앱의 기록을 확인)',
} as const;

function printBrief(b: RunBrief): void {
  // PR로 납품했으면 "완료" 대신 hq status·list와 같은 PR 결과 (의뢰인이 머지하기 전에는 검수 중)
  const lines = [`의뢰 ${b.id} · ${b.prOutcome ? PR_OUTCOME_LABEL[b.prOutcome] : STATUS_LABEL[b.status]}${b.reason ? ` — ${b.reason}` : ''}`];
  if (b.gate) lines.push(b.decided ? '결재함 · 반영 중' : GATE_TEXT[b.gate]);
  const stopped = b.stop !== null && b.stop.kind !== 'gate';
  if (b.stop && b.stop.kind !== 'gate') lines.push(STOP_TEXT[b.stop.kind]);
  // 앞 의뢰를 기다림 (차례 잇기, 설계 결정 62): 앱이 맡기를 기다리는 것이 아니다
  if (b.status === 'queued' && b.after?.state === 'waiting') lines.push(`앞 의뢰 ${b.after.id}${b.after.on === 'pr' ? '의 PR' : ''}이(가) 머지되기를 기다림`);
  else if (!stopped && b.waitingForApp) lines.push('앱이 맡기를 기다림');
  if (b.after && b.status !== 'queued') lines.push(`앞 의뢰: ${b.after.id}`);
  if (b.pausedUntil) lines.push(`사용 한도로 쉬는 중 · ${new Date(b.pausedUntil).toLocaleString()}쯤 스스로 재개`);
  if (b.stop) lines.push(`멈춤 표시: ${b.stop.key} (계속 기다리려면 --after에 넘김)`);
  if (b.delegate) lines.push(`결재 위임: 붙인 세션이 hq gate로 읽고 hq decide로 정할 수 있음 · 되돌려 보내기 ${b.delegate.returnsLeft}번 남음 (머지·PR·취소는 앱에서)`);
  if (b.branch) lines.push(`브랜치: ${b.branch}${b.baseCommit ? ` (base ${b.baseCommit.slice(0, 7)}${b.lastAppCommit ? ` → ${b.lastAppCommit.slice(0, 7)}` : ''})` : ''}`);
  if (b.worktreePath) lines.push(`작업 사본: ${b.worktreePath}`);
  if (b.report) lines.push(`마지막 감정 (${b.report.round}번째): ${b.report.verdict} · 합격 ${b.report.pass} · 불합격 ${b.report.fail} · 감정 불가 ${b.report.blocked}`);
  if (b.prUrl) lines.push(`PR: ${b.prUrl}`);
  console.log(lines.join('\n'));
}
