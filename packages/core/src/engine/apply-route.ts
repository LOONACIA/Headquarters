// 검사·감정 결과의 라우팅(route.ts의 결정)을 상태 전이로 옮긴다 (설계 3.2절). 단계로 나눈 의뢰의 다음 단계도 여기서 연다.
import type { CheckVerdict } from '../checks.js';
import type { VerifyResult } from '../schemas.js';
import type { ImplementInput, Run } from '../store.js';
import type { RouteDecision } from './route.js';
import type { AdvanceResult } from './types.js';
import type { EngineCore } from './core.js';
import { squashStep } from './step-commits.js';

/**
 * 라우팅 결과를 상태로 옮긴다 (설계 3.2절). 트랜잭션 안에서 부른다.
 * 다음 단계에 넘길 입력(실패 항목, 스펙 결함, blocked 이유)은 stage_input에 둔다.
 */
export function applyRoute(
  core: EngineCore,
  run: Run,
  decision: RouteDecision,
  source: { kind: 'checks'; checks: CheckVerdict[] } | { kind: 'verify'; results: VerifyResult[]; reportPath: string },
): AdvanceResult | undefined {
  const roles = run.config.roles;
  // 새 검사·검증 결과가 나왔으니 "통과하지 못한 채 최종 게이트로 보냄" 표시는 지운다 (다시 보내면 그때 다시 단다)
  const { verify: _v, finalUnpassed: _u, ...rest } = run.stageInput;
  switch (decision.action) {
    case 'final': {
      const ref = source.kind === 'verify' ? { ref: source.reportPath } : {};
      // 합격한 단계는 구현 커밋 하나와 기록 커밋 하나로 정리한다 (재시도로 쌓인 커밋을 되감음)
      const tidy = squashStep(core, run);
      const cur: Run = { ...run, ...tidy };
      // 단계로 나눈 의뢰: 이 단계를 잠그고(합격 회차를 남김) 다음 단계는 새 세션으로. 마지막 단계면 최종 결재로 (설계 3.3절)
      const steps = cur.stepCount > 1 ? core.stepProgress(cur).map((p, i) => (i === cur.step - 1 ? { ...p, passedRound: cur.verifyRound } : p)) : tidy.steps;
      if (steps && cur.step < cur.stepCount) {
        const next = cur.step + 1;
        const head = cur.lastAppCommit as string;
        core.emit(run.id, { type: 'artifact.handoff', from: roles.verify, to: roles.implement, artifact: 'report', fromRole: 'verify', toRole: 'implement', ...ref });
        core.move(
          run,
          'implementing',
          { ...tidy, step: next, steps: [...steps, { base: head, start: head, passedRound: null }], implRetries: 0, implSessionId: null, stageInput: rest },
          `단계 ${cur.step}/${cur.stepCount} 합격. 다음 단계(${next}/${cur.stepCount})를 구현합니다`,
        );
        return undefined;
      }
      core.emit(run.id, { type: 'artifact.handoff', from: roles.verify, to: 'guild-master', artifact: 'report', fromRole: 'verify', ...ref });
      core.move(run, 'awaiting_final_approval', { ...tidy, stageInput: rest, ...(steps ? { steps } : {}) });
      return undefined;
    }
    case 'reverify': {
      const blocked = source.kind === 'verify' ? source.results.filter((x) => x.verdict === 'blocked').map((x) => ({ id: x.id, reason: x.reason })) : [];
      core.log(run.id, 'info', `판단할 수 없는 기준(${decision.blocked.join(', ')})이 있어 검증을 한 번 더 합니다`);
      core.move(run, 'verifying', { verifyRound: run.verifyRound + 1, reverifiedAttempt: run.implAttempt, stageInput: { ...rest, verify: { blocked } } });
      return undefined;
    }
    case 'redesign': {
      const specDefects = source.kind === 'verify' ? source.results.filter((x) => x.verdict === 'fail' && x.defect === 'spec') : [];
      core.emit(run.id, { type: 'artifact.handoff', from: roles.verify, to: roles.design, artifact: 'report', fromRole: 'verify', toRole: 'design', ...(source.kind === 'verify' ? { ref: source.reportPath } : {}) });
      core.move(
        run,
        'designing',
        { designRound: run.designRound + 1, designReturns: run.designReturns + 1, stageInput: { ...rest, design: { specDefects, feedback: '' } } },
        `스펙 결함: ${decision.specDefects.join(', ')}`,
      );
      return undefined;
    }
    case 'retry_implement': {
      const implement: ImplementInput =
        source.kind === 'checks'
          ? { kind: 'checks', checks: source.checks }
          : { kind: 'verify', failures: source.results.filter((x) => x.verdict === 'fail' && x.defect === 'implementation') };
      core.emit(run.id, {
        type: 'artifact.handoff',
        from: source.kind === 'checks' ? 'checks' : roles.verify,
        to: roles.implement,
        artifact: source.kind === 'checks' ? 'check_result' : 'report',
        ...(source.kind === 'checks' ? {} : { fromRole: 'verify' as const }),
        toRole: 'implement',
        ...(source.kind === 'verify' ? { ref: source.reportPath } : {}),
      });
      core.move(
        run,
        'implementing',
        { implRetries: run.implRetries + 1, stageInput: { ...rest, implement } },
        `구현 재시도 ${run.implRetries + 1}/${run.config.maxImplRetries}: ${decision.failures.join(', ')}`,
      );
      return undefined;
    }
    case 'escalate':
      return core.escalate(run, decision.reason, source.kind);
  }
}
