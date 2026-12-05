// hq cancel: 실행 취소 (설계 11절, ②계획 M5).
// 진행 중인 프로세스가 없으면 바로 취소하고, 있으면 요청을 남긴 뒤 그 프로세스가 멈출 때까지 기다린다.
import { parseArgs } from 'node:util';
import { STATUS_LABEL, isTerminal, type Run } from '@hq/core';
import { CliError, openContext, openEngine, resolveRun } from '../context.js';

export const CANCEL_HELP = `사용법: hq cancel [실행 ID] [옵션]

실행을 취소합니다(의뢰 철회). 다른 터미널에서 진행 중이면 그 프로세스에 요청을 남기고,
그 프로세스가 에이전트·검사·개발 서버의 프로세스 트리를 끝낸 뒤 취소합니다.
worktree는 정리하고 브랜치는 남깁니다. ID를 생략하면 끝나지 않은 가장 최근 실행입니다.

옵션:
  --wait <초>   진행 중인 프로세스가 멈출 때까지 기다리는 시간 (기본 60, 0이면 요청만 남김)`;

const POLL_MS = 500;

export async function cancelCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { wait: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(CANCEL_HELP);
    return 0;
  }
  const waitSec = values.wait === undefined ? 60 : Number(values.wait);
  if (!Number.isFinite(waitSec) || waitSec < 0) throw new CliError('--wait는 0 이상의 초');
  const ctx = openContext();
  try {
    const run = resolveRun(ctx.store, positionals[0]);
    const engine = openEngine(ctx);
    let r = engine.requestCancel(run.id);
    if (r.state === 'finished') {
      console.log(`이미 끝난 실행입니다: ${run.id} (${STATUS_LABEL[r.status]})`);
      return r.status === 'cancelled' ? 0 : 1;
    }
    if (r.state === 'cancelled') return done(ctx.store.getRun(run.id) as Run);
    console.log(`실행 ${run.id}를 진행 중인 프로세스(pid ${r.ownerPid ?? '?'})에 취소를 요청했습니다.`);
    if (waitSec === 0) return 0;
    console.log('그 프로세스가 에이전트를 멈추고 취소할 때까지 기다립니다…');
    const deadline = Date.now() + waitSec * 1000;
    while (Date.now() < deadline) {
      await new Promise((res) => setTimeout(res, POLL_MS));
      const now = ctx.store.getRun(run.id) as Run;
      if (isTerminal(now.status)) return done(now);
      // 진행하던 프로세스가 사라졌으면(죽음, 게이트에서 대기) 여기서 취소한다
      r = engine.requestCancel(run.id);
      if (r.state === 'cancelled') return done(ctx.store.getRun(run.id) as Run);
    }
    console.log(`${waitSec}초 안에 멈추지 않았습니다. 요청은 남아 있어 그 프로세스가 멈추면 취소됩니다 (hq status ${run.id})`);
    return 1;
  } finally {
    ctx.store.close();
  }
}

function done(run: Run): number {
  if (run.status !== 'cancelled') {
    console.log(`취소하기 전에 실행이 끝났습니다: ${STATUS_LABEL[run.status]}${run.statusReason ? ` — ${run.statusReason}` : ''}`);
    return 1;
  }
  console.log(`취소했습니다: ${run.id}${run.statusReason ? ` (${run.statusReason})` : ''}`);
  if (run.branch) console.log(`브랜치 ${run.branch}는 남겨 두었습니다. 필요 없으면: git branch -D ${run.branch}`);
  return 0;
}
