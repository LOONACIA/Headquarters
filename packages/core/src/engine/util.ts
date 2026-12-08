// 엔진 모듈들이 함께 쓰는 작은 함수와 값 (상태 없음).
import { showFileAt } from '../git.js';
import type { Criterion, ProjectConfig, StepPlan } from '../schemas.js';
import type { Run } from '../store.js';
import type { ApprovedSpec } from './types.js';

/** 설계 복귀 최대 횟수 (설계 3.1절) */
export const MAX_DESIGN_RETURNS = 1;

/**
 * e2e 기준을 무엇으로 확인하는지 (설계 7.2절): 개발 서버가 있으면 브라우저(web), 없고 데스크톱 앱이 있으면 UI Automation(desktop, Windows만).
 * 둘 다 있으면 개발 서버를 쓴다(전처럼). 없으면 e2e 기준을 쓸 수 없다
 */
export function e2eTarget(config: Pick<ProjectConfig, 'devServer' | 'desktopApp'>, platform: NodeJS.Platform = process.platform): 'web' | 'desktop' | null {
  if (config.devServer) return 'web';
  if (config.desktopApp && platform === 'win32') return 'desktop';
  return null;
}

export const isAbort = (e: unknown) => (e as { name?: string })?.name === 'AbortError';
export const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

export const trimTail = (s: string, n: number) => (s.length > n ? s.slice(-n) : s);
/** 검사 결과에 남기는 출력 끝부분 (구현 재시도 프롬프트에 넣음) */
export const RETRY_TAIL_CHARS = 4_000;

/**
 * 승인된 의뢰서. 2026-12-08부터는 DB(runs.approved_spec_json)에 있고, 그 전 의뢰는 대상 저장소 기록 폴더의 커밋에서 읽는다.
 * 승인 전이면 null. 예전 의뢰인데 커밋을 찾지 못하면(브랜치를 지움 등) 예외
 */
export function approvedSpecOf(run: Pick<Run, 'approvedSpec' | 'runDir' | 'lastAppCommit'>, repo: string): ApprovedSpec | null {
  if (run.approvedSpec) return run.approvedSpec;
  if (!run.runDir || !run.lastAppCommit) return null;
  return readSpec(repo, run.lastAppCommit, run.runDir);
}

/** 예전 의뢰: 커밋에 있는 승인된 spec.md와 acceptance.json (runDir은 저장소 기준 기록 폴더) */
export function readSpec(cwd: string, commit: string, runDir: string): ApprovedSpec {
  const spec = showFileAt(cwd, commit, `${runDir}/spec.md`);
  const acceptance = showFileAt(cwd, commit, `${runDir}/acceptance.json`);
  if (spec === null || acceptance === null) throw new Error(`승인된 spec을 찾을 수 없습니다: ${runDir}`);
  const a = JSON.parse(acceptance) as { criteria: Criterion[]; designRound?: number; steps?: StepPlan[]; splitReason?: string };
  return { specMarkdown: spec, criteria: a.criteria, designRound: a.designRound ?? 0, steps: a.steps ?? [], splitReason: a.splitReason ?? '' };
}

/**
 * 말 뒤에 붙은 구조화 출력(JSON)을 떼어 낸다. agy는 "…제출합니다.{"results":…}"처럼 말과 JSON을 한 메시지로 보낸다.
 * prose는 JSON 앞의 말('' 가능), hasJson은 JSON이 있었는지
 */
export function splitTrailingJson(text: string): { prose: string; hasJson: boolean } {
  const t = text.trim().replace(/\n?```\s*$/, '');
  for (let i = 0, tries = 0; i < t.length && tries < 40; i++) {
    const ch = t[i];
    if (ch !== '{' && ch !== '[') continue;
    tries++;
    try {
      JSON.parse(t.slice(i));
    } catch {
      continue;
    }
    return { prose: t.slice(0, i).replace(/```(?:json)?\s*$/, '').trim(), hasJson: true };
  }
  return { prose: text.trim(), hasJson: false };
}

export function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
