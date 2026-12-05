// 터미널 게이트 (②계획: 터미널에서 바로 묻고, 긴 답변은 편집기로).
// 결정은 engine.submitDecision()으로 저장하고, 실제 반영은 다음 advance()에서 한다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface, type Interface } from 'node:readline/promises';
import type { DesignDecision, Engine, GateKind, Run, VerifyResult } from '@hq/core';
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
  autoFinal?: 'merge' | 'cancel';
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const rule = (title: string) => `\n━━ ${title} ${'━'.repeat(Math.max(4, 60 - displayWidth(title)))}`;

export async function handleGate(engine: Engine, run: Run, gate: GateKind, options: GateOptions, io: GateIO = processIO()): Promise<GateAnswer> {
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
  try {
    if (gate === 'design') return await designGate(engine, run, rl, say);
    if (gate === 'final') return await finalGate(engine, run, rl, say);
    return await escalationGate(engine, run, rl, say);
  } catch (e) {
    // Ctrl+C 또는 입력 종료
    const code = (e as { code?: string }).code;
    if (code === 'ABORT_ERR' || code === 'ERR_USE_AFTER_CLOSE') {
      say('\n(입력이 닫혀 게이트에서 멈춥니다)');
      return 'later';
    }
    throw e;
  } finally {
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
  let slug = design.slug;

  const show = () => {
    say(rule(`설계 결재 (${round}회차) · run ${run.id}`));
    say(`의뢰: ${run.goal}`);
    say(`slug: ${slug}  → 브랜치 hq/<날짜>-${slug}`);
    say(`spec: ${specFile}`);
    say(`\n완료 기준 (${design.criteria.length})`);
    for (const c of design.criteria) say(`  ${c.id.padEnd(5)} ${padDisplay(`[${c.verify}]`, 8)} ${c.desc}`);
    if (design.openQuestions.length) {
      say(`\n열린 질문 (${design.openQuestions.length}) — 승인하면 제안안대로 진행합니다`);
      for (const q of design.openQuestions) say(`  ${q.id}  ${q.question}\n      제안: ${q.proposal}`);
    }
    say('\n[a] 승인  [r] 답변·수정 요청  [v] spec 보기  [s] slug 바꾸기  [c] 취소  [q] 나중에');
  };
  show();
  for (;;) {
    const c = (await ask(rl, '> ')).toLowerCase();
    if (c === 'a') {
      const d: DesignDecision = slug === design.slug ? { action: 'approve' } : { action: 'approve', slug };
      engine.submitDecision(run.id, 'design', d);
      return 'submitted';
    }
    if (c === 'v') {
      say(`\n${design.specMarkdown}\n`);
      show();
      continue;
    }
    if (c === 's') {
      const s = await ask(rl, `새 slug (영어 소문자 kebab-case, 지금: ${slug}): `);
      if (s && SLUG_RE.test(s) && s.length <= 48) slug = s;
      else if (s) say('형식이 맞지 않습니다 (예: login-lockout)');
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
      const feedback = await askLong(rl, '\n수정 요청 (Enter=없음, !=편집기): ', path.join(gateDir, `feedback-r${round}.md`), `설계 수정 요청 (${round}회차)`);
      if (Object.keys(answers).length === 0 && !feedback) {
        say('답변과 수정 요청이 없습니다. 승인하려면 a를 누르세요.');
        continue;
      }
      engine.submitDecision(run.id, 'design', { action: 'revise', answers, feedback });
      say('다시 설계합니다.');
      return 'submitted';
    }
    say('a, r, v, s, c, q 중에서 고르세요');
  }
}

async function finalGate(engine: Engine, run: Run, rl: Interface, say: Say): Promise<GateAnswer> {
  const info = engine.finalGateInfo(run.id);
  const report = info.report as { results?: VerifyResult[]; notes?: string; verifier?: { model?: string } } | undefined;
  say(rule(`최종 결재 · run ${run.id}`));
  if (run.statusReason) say(`! ${run.statusReason}\n`);
  say(`브랜치 ${info.branch} (커밋 ${info.commits}개, base ${info.base.slice(0, 7)} → ${info.head.slice(0, 7)})`);
  say(info.stat);
  if (report?.results) {
    say(`\n감정서 (검증 ${run.verifyRound}회차${report.verifier?.model ? `, ${report.verifier.model}` : ''})`);
    for (const r of report.results) say(`  ${r.verdict === 'pass' ? '✓' : '✗'} ${r.id.padEnd(5)} ${r.verdict.padEnd(7)} ${r.reason}`);
    if (report.notes) say(`  메모: ${report.notes}`);
  }
  if (info.risky.length) say(`\n⚠ 위험할 수 있는 파일: ${info.risky.join(', ')}`);
  say(`\n[m] ${run.config.completion === 'pr' ? 'PR 만들기' : '기본 브랜치에 머지'}  [d] diff 보기  [c] 취소  [q] 나중에`);
  for (;;) {
    const c = (await ask(rl, '> ')).toLowerCase();
    if (c === 'm') {
      engine.submitDecision(run.id, 'final', { action: 'merge' });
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
    if (c === 'q') return 'later';
    say('m, d, c, q 중에서 고르세요');
  }
}

async function escalationGate(engine: Engine, run: Run, rl: Interface, say: Say): Promise<GateAnswer> {
  say(rule(`길드장 호출 · run ${run.id}`));
  say(`이유: ${run.statusReason ?? '(없음)'}`);
  if (run.worktreePath) say(`worktree: ${run.worktreePath}`);
  say(`기록: hq status ${run.id}, hq log ${run.id}`);
  say('\n(M3에서 재시도·재검증·재설계를 고를 수 있게 됩니다)');
  say('[c] 취소  [q] 나중에');
  for (;;) {
    const c = (await ask(rl, '> ')).toLowerCase();
    if (c === 'c') {
      engine.submitDecision(run.id, 'escalation', { action: 'cancel' });
      return 'submitted';
    }
    if (c === 'q') return 'later';
  }
}
