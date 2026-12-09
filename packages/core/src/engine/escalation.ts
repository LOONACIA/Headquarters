// 사람에게 넘긴 실행 (설계 3.2절 끝): 고를 수 있는 행동, 호출 화면에 보여 줄 것, 고른 행동 반영.
import { existsSync } from 'node:fs';
import { commitAll } from '../git.js';
import type { ImplementInput, Run } from '../store.js';
import { commitBody, commitTitle } from '../commit-message.js';
import type { AdvanceResult, EscalationAction, EscalationDecision, EscalationGateInfo } from './types.js';
import { MAX_DESIGN_RETURNS } from './util.js';
import type { EngineCore } from './core.js';
import { cancelReason, decidedBy } from './delegate.js';
import { abortSync } from './stage-complete.js';
import { canRestartStep, restartStep, squashStep } from './step-commits.js';

export function applyEscalationDecision(core: EngineCore, run: Run): AdvanceResult | undefined {
  const pending = core.store.pendingDecision(run.id, 'escalation', run.implAttempt);
  if (!pending) return core.waiting(run, 'escalation');
  core.store.consumeDecision(pending.id);
  const d = pending.decision as EscalationDecision;
  core.emit(run.id, { type: 'gate.decided', gate: 'escalation', round: run.implAttempt, action: d.action, ...decidedBy(pending) });
  if (d.action === 'cancel') return core.cancel(run, cancelReason(pending, '사람에게 넘긴 실행을 취소'));
  // 누가 정했나 (사유에 남긴다): 결재를 위임받은 세션이 정했으면 그렇게 적는다 (설계 결정 56)
  const who = pending.by === 'session' ? '결재를 위임받은 세션이' : '사람이';
  // 사람이 다시 시킨 단계는 오류 자동 재시도를 처음부터 센다
  const floor = core.store.lastStage(run.id)?.id ?? 0;
  const { verify: _v, implement: _i, design: _d, ...rest } = run.stageInput;
  const lastChecks = core.store.lastStage(run.id, 'checks');
  const report = core.lastReport(run);
  switch (d.action) {
    case 'start_now': {
      // 앞 실행이 머지되지 않고 끝남 (차례 잇기, 설계 결정 62): 앞 실행을 떼고 지금의 기본 브랜치에서 준비부터
      core.move(run, 'queued', { afterRunId: null, stageFloor: floor }, `${who} 앞 실행${run.afterRunId ? ` ${run.afterRunId}` : ''} 없이 시작시킴`);
      return undefined;
    }
    case 'retry_stage': {
      // 게이트에서 넘어왔으면(승인할 설계가 없음) 그 앞 단계부터
      const from = run.escalation?.from ?? 'implementing';
      const target = from === 'awaiting_design_approval' ? 'designing' : from === 'awaiting_final_approval' ? 'completing' : from;
      core.move(run, target, { stageFloor: floor }, `${who} 같은 작업을 다시 시킴`);
      return undefined;
    }
    case 'retry_implement': {
      const failedChecks = lastChecks?.round === run.implAttempt && lastChecks.status === 'failed' ? (lastChecks.output ?? []).filter((c) => !c.passed) : [];
      const implement: ImplementInput = failedChecks.length
        ? { kind: 'checks', checks: failedChecks }
        : // 사람이 시킨 재시도: fail 항목은 결함 종류와 상관없이 넘긴다. blocked는 넘기지 않는다 (설계 6절)
          { kind: 'verify', failures: (report?.results ?? []).filter((x) => x.verdict === 'fail') };
      core.move(run, 'implementing', { implRetries: run.implRetries + 1, stageFloor: floor, stageInput: { ...rest, implement } }, `${who} 구현 재시도를 시킴`);
      return undefined;
    }
    case 'restart_step': {
      const failedChecks = lastChecks?.round === run.implAttempt && lastChecks.status === 'failed' ? (lastChecks.output ?? []).filter((c) => !c.passed) : [];
      const failures = failedChecks.length ? [] : (report?.results ?? []).filter((x) => x.verdict === 'fail');
      const restarted = restartStep(core, run);
      const stepped = run.stepCount > 1;
      core.move(
        run,
        'implementing',
        {
          implRetries: 0,
          implSessionId: null,
          stageFloor: floor,
          ...restarted,
          stageInput: { ...rest, implement: { kind: 'restart', feedback: d.feedback?.trim() ?? '', checks: failedChecks, failures } },
        },
        stepped ? `${who} 단계 ${run.step}을 처음부터 다시 시킴` : `${who} 구현을 처음부터 다시 시킴`,
      );
      return undefined;
    }
    case 'reverify': {
      const blocked = (report?.results ?? []).filter((x) => x.verdict === 'blocked').map((x) => ({ id: x.id, reason: x.reason }));
      core.move(run, 'verifying', { verifyRound: run.verifyRound + 1, reverifiedAttempt: run.implAttempt, stageFloor: floor, stageInput: { ...rest, ...(blocked.length ? { verify: { blocked } } : {}) } }, `${who} 재검증을 시킴`);
      return undefined;
    }
    case 'redesign': {
      const specDefects = (report?.results ?? []).filter((x) => x.verdict === 'fail' && x.defect === 'spec');
      core.move(
        run,
        'designing',
        { designRound: run.designRound + 1, designReturns: run.designReturns + 1, stageFloor: floor, stageInput: { ...rest, design: { specDefects, feedback: d.feedback?.trim() ?? '' } } },
        `${who} 재설계를 시킴`,
      );
      return undefined;
    }
    case 'final': {
      abortSync(core, run);
      commitHookRejected(core, run, who);
      // 통과하지 못한 채 보내도 이 단계의 커밋은 정리한다 (합격한 단계와 같은 모양)
      const tidy = squashStep(core, core.mustRun(run.id));
      const { sync: _s, ...kept } = rest;
      // 단계로 나눈 의뢰를 중간 단계에서 보내면 뒤 단계는 구현하지 않은 상태다 (일부 납품 기능은 두지 않음, 설계 3.3절)
      const left = run.step < run.stepCount ? `단계 ${run.step}/${run.stepCount}에서 멈춰 뒤 단계는 구현하지 않음` : '';
      // 검사·검증에서 넘어왔으면 통과하지 못한 구현이다 (머지 실패에서 넘어왔으면 최종 결재에 왔을 때 그대로)
      const unpassed = run.escalation?.kind === 'checks' || run.escalation?.kind === 'verify';
      const why = [unpassed || run.stageInput.finalUnpassed ? '검사나 검증을 통과하지 못한 상태' : '', left].filter(Boolean).join(', ');
      core.move(run, 'awaiting_final_approval', { ...tidy, stageInput: { ...kept, ...(unpassed ? { finalUnpassed: true as const } : {}) } }, `${who} 최종 결재로 보냄${why ? ` (${why})` : ''}`);
      return undefined;
    }
  }
}

/**
 * 커밋 훅이 막아 커밋하지 못한 구현을, 길드장이 통과하지 못한 채 최종 결재로 보내면 훅 없이 커밋한다.
 * 그대로 두면 머지·PR에서 마지막 구현이 빠진다
 */
function commitHookRejected(core: EngineCore, run: Run, who: string): void {
  const last = core.store.lastStage(run.id, 'implement');
  const out = last?.status === 'succeeded' && last.round === run.implAttempt ? last.output : null;
  if (!out?.hook || !run.worktreePath || !existsSync(run.worktreePath)) return;
  const message = core.commitMessage(run, { title: commitTitle(out.commitTitle ?? '') || core.commitStyle(run).title, body: commitBody(out.commitBody ?? ''), roles: ['implement'] });
  const commit = commitAll(run.worktreePath, message, { exclude: run.setupExcludes });
  if (!commit) return;
  core.store.updateRun(run.id, { lastAppCommit: commit });
  core.log(run.id, 'warn', `커밋 훅을 통과하지 못한 마지막 구현을 훅 없이 커밋했습니다 (${commit.slice(0, 7)}). ${who} 최종 결재로 보냈습니다`);
}

/** 길드장 호출 화면에 보여 줄 것 */
export function escalationForGate(core: EngineCore, runId: string): EscalationGateInfo {
  const run = core.mustRun(runId);
  const lastChecks = core.store.lastStage(run.id, 'checks');
  const checks =
    lastChecks?.round === run.implAttempt && lastChecks.status === 'failed'
      ? (lastChecks.output ?? []).filter((c) => !c.passed).map((c) => ({ name: c.name, exitCode: c.exitCode, newFailures: c.newFailures, logFile: c.logFile }))
      : [];
  const report = core.lastReport(run);
  return {
    kind: run.escalation?.kind ?? 'stage_error',
    from: run.escalation?.from ?? null,
    options: escalationOptions(core, runId),
    checks,
    ...(report ? { report } : {}),
    implRetries: run.implRetries,
    maxImplRetries: run.config.maxImplRetries,
    designReturns: run.designReturns,
    maxDesignReturns: MAX_DESIGN_RETURNS,
  };
}

/** 사람에게 넘긴 실행에서 지금 고를 수 있는 행동 */
export function escalationOptions(core: EngineCore, runId: string): EscalationAction[] {
  const run = core.mustRun(runId);
  if (run.status !== 'escalated') return [];
  const kind = run.escalation?.kind ?? 'stage_error';
  const out: EscalationAction[] = [];
  const routed = kind === 'checks' || kind === 'verify';
  // 앞 실행이 머지되지 않고 끝남: 앞 실행 없이 지금 시작하거나 취소만 (아직 아무 단계도 하지 않았다)
  if (kind === 'after') return ['start_now', 'cancel'];
  if (kind === 'stage_error' || kind === 'merge') out.push('retry_stage');
  // 앞 실행 뒤의 준비(PR이 머지된 원격 기본 브랜치 가져오기 등)가 거듭 실패: 앞 실행을 떼고 지금의 기본 브랜치에서 시작할 수도 있다
  if (kind === 'stage_error' && run.escalation?.from === 'queued' && run.afterRunId) out.push('start_now');
  if (routed) out.push('retry_implement');
  if (routed && canRestartStep(core, run)) out.push('restart_step');
  if (kind === 'verify') out.push('reverify');
  if (run.branch && kind !== 'merge') out.push('redesign');
  if (routed || kind === 'merge') out.push('final');
  out.push('cancel');
  return out;
}
