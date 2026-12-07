// 단계의 커밋 정리와 되감기 (2026-12-07 결정): 단계를 마칠 때 구현 커밋 하나와 기록 커밋 하나로 묶고, 처음부터 다시 할 때 구현 시작점으로 되감는다.
import { existsSync } from 'node:fs';
import { commitTree, git, gitRaw, headCommit, isAncestor, removeUntracked, treeOf, treeWithEntry } from '../git.js';
import type { ImplementOutput } from '../schemas.js';
import type { Run, StepProgress } from '../store.js';
import { commitBody, commitTitle } from '../commit-message.js';
import { oneLine } from './util.js';
import type { EngineCore } from './core.js';

/** 앱 기록 폴더. 단계 커밋을 정리하거나 되감을 때 코드와 나눈다 */
const RECORD_DIR = '.headquarters';

/**
 * 이 단계의 구현을 시작한 커밋. 단계 1은 의뢰서 커밋, 그 뒤 단계는 앞 단계를 마친 커밋.
 * 이 칸이 생기기 전에 시작한 의뢰의 단계 1은 브랜치의 첫 커밋(의뢰서 커밋)으로 본다
 */
function stepStart(core: EngineCore, run: Run, wt: string): string | undefined {
  const p = core.stepProgress(run)[run.step - 1];
  if (!p) return undefined;
  if (p.start) return p.start;
  if (run.step > 1) return p.base;
  const first = gitRaw(wt, ['rev-list', '--reverse', '--first-parent', `${p.base}..HEAD`]);
  return first.code === 0 ? first.stdout.split('\n')[0]?.trim() || undefined : undefined;
}

/**
 * 이 단계의 커밋을 되감거나 다시 묶을 수 있으면 그 시작점. 작업 사본이 있고, 이 단계를 시작한 뒤 기본 브랜치를 합치지 않았어야 한다.
 * 합쳤으면 되감을 때 합친 다른 작업의 변경까지 빠진다 (머지 직전에만 생기는 드문 경우라 그때는 커밋을 그대로 쌓는다)
 */
function rewindableStart(core: EngineCore, run: Run): { wt: string; start: string } | undefined {
  const wt = run.worktreePath;
  if (!run.branch || !wt || !existsSync(wt)) return undefined;
  const start = stepStart(core, run, wt);
  if (!start || !isAncestor(wt, start, 'HEAD')) return undefined;
  const merges = gitRaw(wt, ['rev-list', '--merges', '-n', '1', `${start}..HEAD`]);
  return merges.code === 0 && merges.stdout.trim() === '' ? { wt, start } : undefined;
}

/** 이 단계를 시작한 뒤 기본 브랜치를 합친 커밋이 있는지 (있으면 rewindableStart가 막아 단계를 마칠 때 커밋을 정리하지 않는다) */
export function stepHasMerge(core: EngineCore, run: Run): boolean {
  const wt = run.worktreePath;
  const from = core.stepProgress(run)[run.step - 1]?.base ?? run.baseCommit;
  if (!wt || !existsSync(wt) || !from) return false;
  const merges = gitRaw(wt, ['rev-list', '--merges', '-n', '1', `${from}..HEAD`]);
  return merges.code === 0 && merges.stdout.trim() !== '';
}

export function canRestartStep(core: EngineCore, run: Run): boolean {
  return rewindableStart(core, run) !== undefined;
}

/** 단계의 기록 커밋 메시지: 그 사이 기록 폴더에서 바뀐 것(감정 보고서, 의뢰서 수정)을 적는다 */
function stepRecordMessage(core: EngineCore, run: Run, wt: string, from: string, to: string): string {
  const changed = gitRaw(wt, ['diff', '--name-only', from, to, '--', RECORD_DIR]).stdout.split('\n').filter(Boolean);
  const report = changed.some((f) => /\/report-\d+\.json$/.test(f));
  const spec = changed.some((f) => /\/(spec\.md|acceptance\.json)$/.test(f));
  if (!report) return core.recordMessage(run, { kind: 'spec', revised: true }, ['design']);
  return core.recordMessage(run, { kind: 'verify', withSpec: spec }, spec ? ['design'] : []);
}

/** 마지막 구현이 쓴 커밋 제목과 본문으로 만든 구현 커밋 메시지 */
function lastImplementMessage(core: EngineCore, run: Run): string {
  const last = core.store
    .listStages(run.id)
    .filter((s) => s.kind === 'implement' && s.status === 'succeeded')
    .at(-1);
  const out = (last?.output ?? null) as Partial<ImplementOutput> | null;
  return core.commitMessage(run, { title: commitTitle(out?.commitTitle ?? '') || core.commitStyle(run).title, body: commitBody(out?.commitBody ?? ''), roles: ['implement'] });
}

/**
 * 단계를 마칠 때(감정 합격, 길드장이 최종 결재로 보냄) 이 단계의 커밋을 구현 커밋 하나와 기록 커밋 하나로 정리한다 (2026-12-07 길드장 결정).
 * 재시도로 쌓인 구현 커밋과 불합격 감정 보고서 커밋은 브랜치에 남지 않는다. 불합격 보고서 파일은 기록 커밋에 함께 담긴다.
 * 구현 커밋은 기록 폴더(.headquarters)를 뺀 지금 코드와 마지막 구현이 쓴 제목·본문, 기록 커밋은 이 단계의 감정 보고서와 의뢰서 수정.
 * 트리는 그대로라 작업 폴더는 건드리지 않는다. 이미 그 모양이면 커밋을 다시 만들지 않는다.
 * 되감을 수 없으면(기본 브랜치를 합침) 그대로 두고, 정리하다 실패해도 의뢰는 멈추지 않는다
 */
export function squashStep(core: EngineCore, run: Run): { lastAppCommit?: string; steps?: StepProgress[] } {
  const at = rewindableStart(core, run);
  if (!at) return {};
  const { wt, start } = at;
  try {
    const head = headCommit(wt);
    const list = git(wt, 'rev-list', '--reverse', `${start}..HEAD`).split('\n').filter(Boolean);
    if (!list.length) return {};
    const startTree = treeOf(wt, start);
    const headTree = treeOf(wt, head);
    const codeTree = treeWithEntry(wt, head, RECORD_DIR, start);
    const plan: { tree: string; message: string; code: boolean }[] = [];
    if (codeTree !== startTree) plan.push({ tree: codeTree, message: lastImplementMessage(core, run), code: true });
    if (headTree !== codeTree) plan.push({ tree: headTree, message: stepRecordMessage(core, run, wt, start, head), code: false });
    const messageOf = (c: string) => git(wt, 'log', '-1', '--format=%B', c).trim();
    const same = plan.length === list.length && plan.every((c, i) => treeOf(wt, list[i] as string) === c.tree && messageOf(list[i] as string) === c.message.trim());
    let commits: string[];
    if (same) commits = list;
    else {
      let parent = start;
      commits = plan.map((c) => (parent = commitTree(wt, c.tree, parent, c.message)));
      git(wt, 'reset', '-q', '--soft', parent);
    }
    const code = plan.findIndex((c) => c.code);
    const steps = core.stepProgress(run);
    const { commit: _old, ...current } = steps[run.step - 1] as StepProgress;
    steps[run.step - 1] = { ...current, start, ...(code >= 0 ? { commit: commits[code] as string } : {}) };
    if (!same) {
      const what = run.stepCount > 1 ? `단계 ${run.step}` : '구현';
      core.log(run.id, 'info', `${what}의 커밋 ${list.length}개를 ${commits.length ? commits.map((c, i) => `${plan[i]?.code ? '구현' : '기록'} 커밋 ${c.slice(0, 7)}`).join('와 ') : '없음'}으로 정리했습니다`);
    }
    return { lastAppCommit: commits.at(-1) ?? start, steps };
  } catch (e) {
    core.log(run.id, 'warn', `커밋을 정리하지 못해 그대로 둡니다: ${oneLine(e instanceof Error ? e.message : String(e), 300)}`);
    return {};
  }
}

/**
 * 단계를 처음부터: 브랜치를 이 단계의 구현 시작점으로 되감는다 (2026-12-07 길드장 결정). 구현 커밋은 브랜치에서 빠진다.
 * 그사이 생긴 기록(감정 보고서, 의뢰서 수정)은 기록 커밋 하나로 다시 남긴다. 설치가 만든 경로(node_modules 등)는 그대로 둔다
 */
export function restartStep(core: EngineCore, run: Run): { lastAppCommit: string; steps: StepProgress[] } {
  const { wt, start } = rewindableStart(core, run) as { wt: string; start: string };
  const head = headCommit(wt);
  const dropped = git(wt, 'rev-list', '--count', `${start}..HEAD`);
  const pathspec = ['.', ...[RECORD_DIR, ...run.setupExcludes].map((p) => `:(exclude)${p}`)];
  git(wt, 'restore', `--source=${start}`, '--staged', '--worktree', '--', ...pathspec);
  removeUntracked(wt, pathspec);
  const recordTree = treeWithEntry(wt, start, RECORD_DIR, head);
  const target = recordTree === treeOf(wt, start) ? start : commitTree(wt, recordTree, start, stepRecordMessage(core, run, wt, start, head));
  git(wt, 'reset', '-q', '--soft', target);
  const what = run.stepCount > 1 ? `단계 ${run.step}의 구현` : '구현';
  core.log(
    run.id,
    'info',
    `${what}을 되돌렸습니다: 커밋 ${dropped}개를 구현 시작점(${start.slice(0, 7)})으로 되감고${target === start ? '' : `, 검증 보고서 같은 기록은 기록 커밋 ${target.slice(0, 7)}으로 다시 남겼습니다`}. 새 대화로 처음부터 다시 맡깁니다`,
  );
  const steps = core.stepProgress(run);
  const { commit: _old, ...current } = steps[run.step - 1] as StepProgress;
  steps[run.step - 1] = { ...current, start, passedRound: null };
  return { lastAppCommit: target, steps };
}
