// 프로젝트 등록과 설정 바꾸기: 화면(CLI, 앱)이 받은 값을 검사해 저장한다. 검사 규칙은 여기 하나다.
// 저장소(Store)는 검사하지 않고 받으므로 화면은 store.insertProject·updateProject를 바로 부르지 않는다.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { rolesProblem } from './agent.js';
import { defaultBranch, isGitRepo, repoRoot } from './git.js';
import { detectProjectConfig, type ProjectDetection } from './project-detect.js';
import { PROJECT_ID_PATTERN, projectIdFrom } from './project-id.js';
import { formatZodError, ProjectConfigSchema, type ProjectConfig } from './schemas.js';
import type { Project, Store } from './store.js';

/** 받은 값이 잘못됨 (화면은 이 글을 그대로 보여 주면 된다) */
export class ProjectInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectInputError';
  }
}

/** 저장소 폴더를 보고 정한 등록 값 */
export interface ProjectDraft {
  repoPath: string;
  /** 제안하는 프로젝트 ID (겹치지 않게) */
  id: string;
  name: string;
  defaultBranch: string;
  /** 이미 등록된 프로젝트 ID */
  existing: string | null;
  /** 저장소 파일만 보고 바로 추정한 설치 명령·검사·개발 서버 (detect를 주었고 아직 등록하지 않은 저장소만) */
  detected?: ProjectDetection;
}

/**
 * 폴더가 git 저장소면 등록할 값을 정한다 (저장소 안의 하위 폴더를 주어도 저장소 맨 위로).
 * detect: 아직 등록하지 않은 저장소면 파일만 보고 설정을 추정해 함께 준다 (에이전트를 부르지 않음)
 */
export function inspectRepo(store: Store, dir: string, o: { detect?: boolean } = {}): ProjectDraft {
  const abs = path.resolve(dir);
  if (!existsSync(abs) || !isGitRepo(abs)) throw new ProjectInputError(`git 저장소가 아닙니다: ${abs}`);
  const repoPath = path.resolve(repoRoot(abs));
  const existing = store.findProjectByRepo(repoPath)?.id ?? null;
  return {
    repoPath,
    id: projectIdFrom(repoPath, (x) => store.getProject(x) !== undefined),
    name: path.basename(repoPath),
    defaultBranch: defaultBranch(repoPath),
    existing,
    ...(o.detect && !existing ? { detected: detectProjectConfig(repoPath) } : {}),
  };
}

/** 프로젝트 설정을 검사한다: 형식, 역할 배정 (작업 사본에 쓰지 못하는 에이전트는 구현을 맡지 못함) */
export function checkProjectConfig(input: unknown): ProjectConfig {
  const parsed = ProjectConfigSchema.safeParse(input ?? {});
  if (!parsed.success) throw new ProjectInputError(`설정이 올바르지 않습니다: ${formatZodError(parsed.error)}`);
  const roles = rolesProblem(parsed.data.roles);
  if (roles) throw new ProjectInputError(`역할 배정: ${roles}`);
  const names = parsed.data.checks.map((c) => c.name);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new ProjectInputError(`검사 이름이 겹칩니다: ${dup}`);
  return parsed.data;
}

export interface ProjectInput {
  /** 저장소 폴더 (하위 폴더여도 된다) */
  repoPath: string;
  /** 없으면 저장소 이름에서 만든다 */
  id?: string;
  /** 없으면 저장소의 기본 브랜치 */
  defaultBranch?: string;
  config: unknown;
}

/** 새 프로젝트 ID로 쓸 수 없으면 그 까닭 */
export function projectIdProblem(store: Store, id: string): string | null {
  if (!PROJECT_ID_PATTERN.test(id)) return `프로젝트 ID는 영어 소문자, 숫자, -만 (32자 이내): ${id}`;
  if (store.getProject(id)) return `이미 있는 프로젝트 ID입니다: ${id}`;
  return null;
}

export function registerProject(store: Store, input: ProjectInput): Project {
  const draft = inspectRepo(store, input.repoPath);
  if (draft.existing) throw new ProjectInputError(`이미 등록된 저장소입니다: ${draft.existing}`);
  const id = input.id ?? draft.id;
  const problem = projectIdProblem(store, id);
  if (problem) throw new ProjectInputError(problem);
  const config = checkProjectConfig(input.config);
  return store.insertProject({ id, name: draft.name, repoPath: draft.repoPath, defaultBranch: input.defaultBranch || draft.defaultBranch, config });
}

/**
 * 설정을 바꾼다. 이미 시작한 실행에는 적용되지 않는다.
 * merge(기본): 준 항목만 바꾸고 나머지는 그대로. replace: 준 설정으로 통째로 바꾼다 (빠진 항목은 기본값)
 */
export function updateProjectSettings(store: Store, id: string, patch: { config?: unknown; defaultBranch?: string }, mode: 'merge' | 'replace' = 'merge'): Project {
  const cur = store.getProject(id);
  if (!cur) throw new ProjectInputError(`없는 프로젝트입니다: ${id}`);
  const given = patch.config && typeof patch.config === 'object' ? (patch.config as Record<string, unknown>) : {};
  const config = checkProjectConfig(mode === 'replace' ? given : { ...cur.config, ...given });
  return store.updateProject(id, { config, ...(patch.defaultBranch ? { defaultBranch: patch.defaultBranch } : {}) });
}
