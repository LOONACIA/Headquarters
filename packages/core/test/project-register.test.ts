// 프로젝트 등록·설정 바꾸기 규칙은 엔진 하나에 있다 (CLI와 앱이 함께 씀). 저장소(Store)는 검사하지 않는다
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectRepo, ProjectInputError, projectIdProblem, registerProject, Store, updateProjectSettings } from '@hq/core';
import { makeTempRepo, type TempRepo } from '@hq/core/testing';

const open: { t: TempRepo; store: Store }[] = [];
afterEach(() => {
  for (const o of open.splice(0)) {
    o.store.close();
    o.t.cleanup();
  }
});

function setup() {
  const t = makeTempRepo({ 'README.md': '# 샘플\n', 'src/a.js': 'export {};\n' });
  const store = Store.open(path.join(t.hqHome, 'hq.db'));
  open.push({ t, store });
  return { t, store };
}

describe('프로젝트 등록', () => {
  it('저장소 하위 폴더를 주어도 저장소 맨 위로 등록하고, 같은 저장소는 다시 받지 않는다', () => {
    const { t, store } = setup();
    const draft = inspectRepo(store, path.join(t.repo, 'src'));
    expect(draft).toMatchObject({ repoPath: path.resolve(t.repo), defaultBranch: 'main', existing: null });
    // detect를 주면 파일만 보고 추정한 설정도 함께 (등록한 저장소는 추정하지 않음)
    expect(draft.detected).toBeUndefined();
    expect(inspectRepo(store, t.repo, { detect: true }).detected).toBeDefined();
    const p = registerProject(store, { repoPath: path.join(t.repo, 'src'), config: {} });
    expect(p).toMatchObject({ id: draft.id, repoPath: path.resolve(t.repo) });
    expect(inspectRepo(store, t.repo).existing).toBe(p.id);
    expect(inspectRepo(store, t.repo, { detect: true }).detected).toBeUndefined();
    expect(() => registerProject(store, { repoPath: t.repo, id: 'other', config: {} })).toThrow(/이미 등록된 저장소/);
  });

  it('잘못된 값은 ProjectInputError로 거절한다: git 저장소 아님, ID 형식·중복, 설정 형식, 읽기 전용 에이전트에게 구현', () => {
    const { t, store } = setup();
    const notRepo = path.join(t.hqHome, 'plain');
    mkdirSync(notRepo, { recursive: true });
    expect(() => registerProject(store, { repoPath: notRepo, config: {} })).toThrow(ProjectInputError);
    expect(() => registerProject(store, { repoPath: t.repo, id: 'Bad ID', config: {} })).toThrow(/영어 소문자/);
    expect(() => registerProject(store, { repoPath: t.repo, config: { checks: 'npm test' } })).toThrow(/설정이 올바르지 않습니다/);
    expect(() => registerProject(store, { repoPath: t.repo, config: { roles: { design: 'claude-code', implement: 'antigravity', verify: 'codex' } } })).toThrow(/역할 배정/);
    expect(() => registerProject(store, { repoPath: t.repo, config: { checks: [{ name: 'test', command: 'npm test' }, { name: 'test', command: 'npm run lint' }] } })).toThrow(/검사 이름이 겹칩니다: test/);
    expect(store.listProjects()).toHaveLength(0);
    registerProject(store, { repoPath: t.repo, id: 'taken', config: {} });
    expect(projectIdProblem(store, 'taken')).toMatch(/이미 있는 프로젝트 ID/);
    expect(projectIdProblem(store, 'fresh')).toBeNull();
  });
});

describe('프로젝트 설정 바꾸기', () => {
  it('merge는 준 항목만, replace는 통째로 바꾼다. 검사는 등록과 같다', () => {
    const { t, store } = setup();
    registerProject(store, { repoPath: t.repo, id: 'p', config: { setupCommand: 'npm ci', checks: [{ name: 'test', command: 'npm test' }] } });
    expect(updateProjectSettings(store, 'p', { config: { setupCommand: null } }).config).toMatchObject({ setupCommand: null, checks: [{ name: 'test' }] });
    expect(updateProjectSettings(store, 'p', { config: { setupCommand: 'npm i' } }, 'replace').config).toMatchObject({ setupCommand: 'npm i', checks: [] });
    expect(updateProjectSettings(store, 'p', { defaultBranch: 'dev' }).defaultBranch).toBe('dev');
    expect(() => updateProjectSettings(store, 'p', { config: { roles: { design: 'codex', implement: 'antigravity', verify: 'codex' } } })).toThrow(/역할 배정/);
    expect(() => updateProjectSettings(store, 'nope', { config: {} })).toThrow(/없는 프로젝트/);
  });
});
