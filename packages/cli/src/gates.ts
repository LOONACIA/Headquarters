// 터미널 게이트 (설계 결정 30: 터미널에서 바로 묻고, 긴 답변은 편집기로).
// 결정은 engine.submitDecision()으로 저장하고, 실제 반영은 다음 advance()에서 한다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface, type Interface } from 'node:readline/promises';
import { branchSyntaxProblem, criteriaOfStep, describeNaming, type DesignDecision, type Engine, type EscalationAction, type EscalationGateInfo, type GateKind, type Run, type VerifyResult } from '@hq/core';
import { openEditor } from './context.js';
import { displayWidth, padDisplay } from './commands/doctor.js';

export type GateAnswer = 'submitted' | 'later';

/** 테스트에서 입력과 출력을 바꿔 끼우기 위한 입출력 */
export interface GateIO {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  interactive: boolean;
  /** 줄 편집과 raw 모드 (실제 터미널일 때만) */
  terminal?: boolean;
}

const processIO = (): GateIO => ({ input: process.stdin, output: process.stdout, interactive: process.stdin.isTTY === true, terminal: process.stdout.isTTY === true });

/** 입력이 닫히면(Ctrl+C, EOF) 기다리던 질문을 끝내기 위한 신호 */
const closedSignals = new WeakMap<Interface, AbortSignal>();

export interface GateOptions {
  /** 개발용: 설계를 묻지 않고 승인 */
  autoApproveDesign?: boolean;
  /** 개발용: 최종 결재를 묻지 않고 처리 */
  autoFinal?: 'merge' | 'pr' | 'cancel';
}

const rule = (title: string) => `\n━━ ${title} ${'━'.repeat(Math.max(4, 60 - displayWidth(title)))}`;

/**
 * signal: 다른 곳에서 실행 상태가 바뀌면(hq cancel 등) 묻던 것을 그만둔다. 그때는 'later'를 돌려준다.
 */
export async function handleGate(engine: Engine, run: Run, gate: GateKind, options: GateOptions, io: GateIO = processIO(), signal?: AbortSignal): Promise<GateAnswer> {
  const say: Say = (...lines) => io.output.write(`${lines.join('\n')}\n`);
  if (gate === 'design' && options.autoApproveDesign) {
    say('\n(자동) 설계 승인');
    engine.submitDecision(run.id, 'design', { action: 'approve' });
    return 'submitted';
  }
  if (gate === 'final' && options.autoFinal && !run.statusReason) {
    say(`\n(자동) 최종 결재: ${options.autoFinal}`);
    engine.submitDecision(run.id, 'final', { action: options.autoFinal });
    return 'submitted';
  }
  if (!io.interactive) {
    say(`\n입력을 받을 수 없어(터미널 아님) ${gate} 게이트에서 멈춥니다.`);
    return 'later';
  }
  const rl = createInterface({ input: io.input, output: io.output, terminal: io.terminal ?? false });
  const closed = new AbortController();
  closedSignals.set(rl, closed.signal);
  rl.on('close', () => closed.abort());
  rl.on('SIGINT', () => rl.close());
  const stop = () => rl.close();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    if (gate === 'design') return await designGate(engine, run, rl, say);
    if (gate === 'final') return await finalGate(engine, run, rl, say);
    return await escalationGate(engine, run, rl, say);
  } catch (e) {
    // Ctrl+C 또는 입력 종료
    const code = (e as { code?: string }).code;
    if (code === 'ABORT_ERR' || code === 'ERR_USE_AFTER_CLOSE') {
      if (!signal?.aborted) say('\n(입력이 닫혀 게이트에서 멈춥니다)');
      return 'later';
    }
    throw e;
  } finally {
    signal?.removeEventListener('abort', stop);
    rl.close();
  }
}

type Say = (...lines: string[]) => void;

async function ask(rl: Interface, q: string): Promise<string> {
  const signal = closedSignals.get(rl);
  return (await rl.question(q, signal ? { signal } : {})).trim();
}

/** `!`를 입력하면 편집기로 받는다 */
async function askLong(rl: Interface, q: string, file: string, header: string): Promise<string> {
  const a = await ask(rl, q);
  if (a !== '!') return a;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${header.split('\n').map((l) => `# ${l}`).join('\n')}\n# '#'으로 시작하는 줄은 무시합니다. 저장하고 닫으세요.\n\n`);
  openEditor(file);
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .join('\n')
    .trim();
}

async function designGate(engine: Engine, run: Run, rl: Interface, say: Say): Promise<GateAnswer> {
  const gate = engine.designForGate(run.id);
  if (!gate) throw new Error('설계 출력이 없습니다');
  const { design, round } = gate;
  const specFile = path.join(engine.paths.run(run.id).gate, `spec-r${round}.md`);
  let branch = gate.branch.name;

  const show = () => {
    say(rule(`설계 결재${round > 1 ? ` (${round}회차)` : ''} · run ${run.id}`));
    say(`의뢰: ${run.goal}`);
    say(`브랜치: ${branch}${gate.branch.fixed ? ' (이미 만든 브랜치)' : branch === gate.branch.name ? `  · 규칙: ${describeNaming(gate.branch.naming)}` : ' (고침)'}`);
    say(`spec: ${specFile}`);
    const line = (c: (typeof design.criteria)[number]) => say(`  ${c.id.padEnd(5)} ${padDisplay(`[${c.verify}]`, 8)} ${c.desc}`);
    if (design.steps.length > 1) {
      // 단계로 나눈 의뢰 (설계 3.3절): 나눈 이유와 단계별 기준
      say(`\n${design.steps.length}단계로 나눔: ${design.splitReason || '(이유 없음)'}`);
      if (gate.lock) {
        const { passed, restart } = gate.lock;
        say(
          restart <= passed
            ? `⚠ 합격한 단계 ${restart}의 기준이 바뀌었습니다. 승인하면 단계 ${restart}부터 다시 구현합니다`
            : `합격한 단계(${passed === 1 ? '1' : `1~${passed}`})는 그대로 두고, 단계 ${restart}부터 다시 구현합니다`,
        );
      }
      design.steps.forEach((s, i) => {
        const cs = criteriaOfStep(design.criteria, i + 1);
        say(`\n단계 ${i + 1}. ${s.name}: ${s.goal} (기준 ${cs.length})`);
        cs.forEach(line);
      });
    } else {
      say(`\n완료 기준 (${design.criteria.length})`);
      design.criteria.forEach(line);
    }
    if (design.openQuestions.length) {
      say(`\n열린 질문 (${design.openQuestions.length}) — 승인하면 제안안대로 진행합니다`);
      for (const q of design.openQuestions) say(`  ${q.id}  ${q.question}\n      제안: ${q.proposal}`);
    }
    say(`\n[a] 승인  [r] 답변·수정 요청  [v] spec 보기${gate.branch.fixed ? '' : '  [b] 브랜치 이름 바꾸기'}  [c] 취소  [q] 나중에`);
  };
  show();
  for (;;) {
    const c = (await ask(rl, '> ')).toLowerCase();
    if (c === 'a') {
      const d: DesignDecision = branch === gate.branch.name ? { action: 'approve' } : { action: 'approve', branch };
      engine.submitDecision(run.id, 'design', d);
      return 'submitted';
    }
    if (c === 'v') {
      say(`\n${design.specMarkdown}\n`);
      show();
      continue;
    }
    if (c === 'b' && !gate.branch.fixed) {
      const b = await ask(rl, `새 브랜치 이름 (전체, 지금: ${branch}): `);
      if (!b) continue;
      const problem = branchSyntaxProblem(b) ?? engine.checkBranch(run.id, b);
      if (problem) say(`쓸 수 없는 이름입니다: ${problem}`);
      else branch = b;
      show();
      continue;
    }
    if (c === 'c') {
      if ((await ask(rl, '의뢰를 철회(취소)할까요? (y/N) ')).toLowerCase() === 'y') {
        engine.submitDecision(run.id, 'design', { action: 'cancel' });
        return 'submitted';
      }
      continue;
    }
    if (c === 'q') return 'later';
    if (c === 'r') {
      const answers: Record<string, string> = {};
      const gateDir = engine.paths.run(run.id).gate;
      for (const q of design.openQuestions) {
        say(`\n${q.id}  ${q.question}\n    제안: ${q.proposal}`);
        const a = await askLong(rl, '    답변 (Enter=제안 채택, !=편집기): ', path.join(gateDir, `answer-r${round}-${q.id}.md`), `${q.id} ${q.question}\n제안: ${q.proposal}`);
        if (a) answers[q.id] = a;
      }
      const feedback = await askLong(rl, '\n수정 요청 (Enter=없음, !=편집기): ', path.join(gateDir, `feedback-r${round}.md`), `설계 수정 요청${round > 1 ? ` (${round}회차)` : ''}`);
      if (Object.keys(answers).length === 0 && !feedback) {
        say('답변과 수정 요청이 없습니다. 승인하려면 a를 누르세요.');
        continue;
      }
      engine.submitDecision(run.id, 'design', { action: 'revise', answers, feedback });
      say('다시 설계합니다.');
      return 'submitted';
    }
    say('a, r, v, b, c, q 중에서 고르세요');
  }
}

async function finalGate(engine: Engine, run: Run, rl: Interface, say: Say): Promise<GateAnswer> {
  const info = engine.finalGateInfo(run.id);
  const report = info.report as { results?: VerifyResult[]; notes?: string; verifier?: { model?: string }; window?: { screenshot?: string; title?: string; width?: number; height?: number; blank?: boolean; contentBlank?: boolean; hiddenWpf?: boolean; error?: string; environment?: boolean } } | undefined;
  say(rule(`최종 결재 · run ${run.id}`));
  if (run.statusReason) say(`! ${run.statusReason}\n`);
  say(`브랜치 ${info.branch} (커밋 ${info.commits}개, base ${info.base.slice(0, 7)} → ${info.head.slice(0, 7)})`);
  say(info.stat);
  const verdicts = (results: VerifyResult[]) => {
    for (const r of results) say(`  ${r.verdict === 'pass' ? '✓' : '✗'} ${r.id.padEnd(5)} ${r.verdict.padEnd(7)} ${r.reason}`);
  };
  if (info.steps) {
    // 단계로 나눈 의뢰: 단계마다 마지막 감정서 (설계 3.3절)
    for (const s of info.steps) {
      const r = s.report as { results?: VerifyResult[]; notes?: string } | null;
      const state = s.passed ? '합격' : s.round === null ? '아직 구현하지 않음' : '합격하지 못함';
      say(`\n단계 ${s.step}. ${s.name} · ${state}${s.round === null ? '' : ` (검증 ${s.round}번째)`}`);
      if (r?.results) verdicts(r.results);
      if (r?.notes) say(`  메모: ${r.notes}`);
    }
  } else if (report?.results) {
    say(`\n감정서 (검증 ${run.verifyRound}번째${report.verifier?.model ? `, ${report.verifier.model}` : ''})`);
    verdicts(report.results);
    if (report.notes) say(`  메모: ${report.notes}`);
  }
  const win = report?.window;
  // 결재 화면(report.ts)과 같은 알림: 그림만 보고 판단하지 않게
  const shotNote = win?.blank ? ' · 한 가지 색뿐 (제대로 찍히지 않았을 수 있음)' : win?.hiddenWpf ? ' · WPF를 숨은 화면에서 찍음 (내용이 그려지지 않았을 수 있음)' : win?.contentBlank ? ' · 내용 칸이 한 가지 색 (제대로 찍히지 않았을 수 있음)' : '';
  if (win?.screenshot) say(`\n앱 첫 화면: ${path.join(engine.paths.run(run.id).root, win.screenshot)} ("${win.title ?? ''}" ${win.width}×${win.height})${shotNote}`);
  else if (win?.error) say(`\n앱 첫 화면을 ${win.environment ? '띄우지 못함 (앱이 아니라 이 컴퓨터의 문제)' : '찍지 못함'}: ${win.error.split('\n')[0]}`);
  if (info.risky.length) say(`\n⚠ 위험할 수 있는 파일: ${info.risky.join(', ')}`);
  if (info.synced) {
    const s = info.synced;
    const what = s.conflicts.length ? `충돌(${s.conflicts.join(', ')})을 구현 담당이 해결했고` : '합친 코드의 검사 실패를 구현 담당이 고쳤고';
    say(`\n✓ 기본 브랜치(${info.defaultBranch})의 새 커밋 ${s.behind}개를 합쳤습니다. ${what}, 검사와 검증을 다시 거쳤습니다.`);
  }
  if (info.behind > 0) {
    say(`\n⚠ 이 의뢰를 시작한 뒤 기본 브랜치(${info.defaultBranch})에 커밋 ${info.behind}개가 새로 들어왔습니다. 아직 그 커밋들과 함께 검사하지 않았습니다.`);
    if (info.conflicts === null) say('  (충돌 여부는 확인하지 못했습니다)');
    else if (info.conflicts.length) say(`  충돌하는 파일: ${info.conflicts.join(', ')}. 머지하면 기본 브랜치를 먼저 합치고 충돌은 구현 담당이 해결합니다 (검사·검증 뒤 다시 결재)`);
    else say('  충돌은 없습니다. 머지하면 기본 브랜치를 먼저 합쳐 검사를 다시 돌리고, 통과하면 그대로 머지합니다');
  }
  const def = (v: 'merge' | 'pr') => (info.completion === v ? ' (기본)' : '');
  if (info.implNotes) {
    say('\n구현 담당의 메모:');
    for (const c of info.implNotes.concerns) say(`  - ${c}`);
    for (const c of info.implNotes.unfinished) say(`  - ${c.id} (${c.status === 'partial' ? '일부' : '못 함'}) ${c.note}`);
  }
  say(`\n[m] 기본 브랜치에 머지${def('merge')}  [p] PR 만들기${def('pr')}${info.remote ? '' : ' (원격 없음)'}  [r] 고쳐 오게 하기  [d] diff 보기  [c] 취소  [q] 나중에`);
  for (;;) {
    const c = (await ask(rl, '> ')).toLowerCase();
    if (c === 'm' || c === 'p') {
      engine.submitDecision(run.id, 'final', { action: c === 'm' ? 'merge' : 'pr' });
      return 'submitted';
    }
    if (c === 'd') {
      say(`\n(worktree: ${run.worktreePath})\n  git -C "${run.worktreePath}" diff ${info.base.slice(0, 7)}..HEAD\n`);
      continue;
    }
    if (c === 'c') {
      if ((await ask(rl, '취소할까요? 브랜치는 남습니다 (y/N) ')).toLowerCase() === 'y') {
        engine.submitDecision(run.id, 'final', { action: 'cancel' });
        return 'submitted';
      }
      continue;
    }
    if (c === 'r') {
      const feedback = (await ask(rl, '고칠 점 (한 줄, 비우면 돌아감): ')).trim();
      if (!feedback) continue;
      engine.submitDecision(run.id, 'final', { action: 'rework', feedback });
      return 'submitted';
    }
    if (c === 'q') return 'later';
    say('m, p, r, d, c, q 중에서 고르세요');
  }
}

/** 길드장 호출에서 고르는 행동: 키와 설명 */
const ESCALATION_MENU: Record<EscalationAction, { key: string; label: string }> = {
  retry_stage: { key: 's', label: '같은 작업 다시' },
  retry_implement: { key: 'i', label: '구현 재시도' },
  restart_step: { key: 'r', label: '처음부터 다시 (메모)' },
  reverify: { key: 'v', label: '재검증' },
  redesign: { key: 'd', label: '재설계 (메모)' },
  final: { key: 'f', label: '최종 결재로' },
  start_now: { key: 'n', label: '앞 실행 없이 지금 시작' },
  cancel: { key: 'c', label: '취소' },
};

const ESCALATION_KIND: Record<EscalationGateInfo['kind'], string> = {
  stage_error: '작업 오류가 반복됨',
  checks: '정해진 검사를 통과하지 못함',
  verify: '검증을 통과하지 못함',
  merge: '완료 처리(머지·PR)를 하지 못함',
  after: '앞 실행이 머지되지 않고 끝남',
};

async function escalationGate(engine: Engine, run: Run, rl: Interface, say: Say): Promise<GateAnswer> {
  const info = engine.escalationForGate(run.id);
  say(rule(`길드장 호출 · run ${run.id}`));
  say(`의뢰: ${run.goal}`);
  say(`이유: ${ESCALATION_KIND[info.kind]}${run.statusReason ? ` — ${run.statusReason}` : ''}`);
  say(`구현 재시도 ${info.implRetries}/${info.maxImplRetries}, 설계 복귀 ${info.designReturns}/${info.maxDesignReturns}`);
  if (info.checks.length) {
    say('\n실패한 검사');
    for (const c of info.checks) {
      say(`  ✗ ${c.name} (종료 코드 ${c.exitCode})${c.newFailures.length ? '' : `  로그: ${c.logFile}`}`);
      for (const f of c.newFailures.slice(0, 8)) say(`      ${f}`);
      if (c.newFailures.length > 8) say(`      …외 ${c.newFailures.length - 8}개`);
    }
  }
  if (info.kind === 'verify' && info.report) {
    say(`\n감정서 (검증 ${info.report.round}번째)`);
    for (const r of info.report.results) {
      const mark = r.verdict === 'pass' ? '✓' : r.verdict === 'blocked' ? '?' : '✗';
      say(`  ${mark} ${r.id.padEnd(5)} ${(r.verdict + (r.defect !== 'none' ? `/${r.defect}` : '')).padEnd(20)} ${r.reason}`);
    }
  }
  if (run.worktreePath) say(`\nworktree: ${run.worktreePath}`);
  say(`기록: hq status ${run.id}, hq log ${run.id}`);
  const menu = info.options.map((a) => ({ action: a, ...ESCALATION_MENU[a] }));
  say(`\n${[...menu.map((m) => `[${m.key}] ${m.label}`), '[q] 나중에'].join('  ')}`);
  for (;;) {
    const c = (await ask(rl, '> ')).toLowerCase();
    if (c === 'q') return 'later';
    const picked = menu.find((m) => m.key === c);
    if (!picked) {
      say(`${[...menu.map((m) => m.key), 'q'].join(', ')} 중에서 고르세요`);
      continue;
    }
    if (picked.action === 'cancel') {
      if ((await ask(rl, '의뢰를 철회(취소)할까요? 브랜치는 남습니다 (y/N) ')).toLowerCase() !== 'y') continue;
      engine.submitDecision(run.id, 'escalation', { action: 'cancel' });
      return 'submitted';
    }
    if (picked.action === 'redesign') {
      // 메모는 설계자에게 수정 요청으로 간다 (구현 재시도에는 메모를 받지 않음)
      const gateDir = engine.paths.run(run.id).gate;
      const feedback = await askLong(rl, '설계자에게 줄 메모 (Enter=없음, !=편집기): ', path.join(gateDir, `escalation-redesign-a${run.implAttempt}.md`), `재설계 메모 (run ${run.id})`);
      engine.submitDecision(run.id, 'escalation', feedback ? { action: 'redesign', feedback } : { action: 'redesign' });
      return 'submitted';
    }
    if (picked.action === 'restart_step') {
      // 이번 단계의 구현을 되돌리고 새 세션으로. 메모는 앞선 시도가 막힌 곳과 함께 구현 담당에게 간다
      const gateDir = engine.paths.run(run.id).gate;
      const feedback = await askLong(rl, '구현 담당에게 줄 메모 (Enter=없음, !=편집기): ', path.join(gateDir, `escalation-restart-a${run.implAttempt}.md`), `처음부터 다시 메모 (run ${run.id})`);
      engine.submitDecision(run.id, 'escalation', feedback ? { action: 'restart_step', feedback } : { action: 'restart_step' });
      return 'submitted';
    }
    engine.submitDecision(run.id, 'escalation', { action: picked.action });
    return 'submitted';
  }
}
