// 앱 서비스: 화면이 부르는 메서드를 가짜 에이전트와 임시 저장소로 끝까지 확인한다 (③ U1). 화면(장면 모델)은 데스크톱 테스트가 본다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CODEX_SANDBOX_SETTING_KEY, WindowsSandboxSelector, type WindowsSandbox } from '@hq/adapters';
import { appPaths, desktopAlive, Engine, gitRaw, runBrief, Store, type Run } from '@hq/core';
import { FakeAdapter, makeTempRepo } from '@hq/core/testing';
import { createFakeAgents } from '../src/fake-agents.js';
import { HqService } from '../src/service.js';
import type { Push } from '../src/protocol/rpc.js';

beforeAll(() => {
  process.env.HQ_FAKE_DELAY_MS = '0';
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** concurrency: 'setting'이면 앱 설정을 따른다(앱과 같음). 없으면 1 (순서가 정해져야 하는 테스트) */
function setup(o: { concurrency?: number | 'setting'; adapters?: ReturnType<typeof createFakeAgents> } = {}) {
  const t = makeTempRepo({ 'README.md': '# 샘플\n' });
  const paths = appPaths(t.hqHome);
  const store = Store.open(paths.db);
  const pushes: Push[] = [];
  const service = new HqService({
    store,
    paths,
    adapters: o.adapters ?? createFakeAgents(),
    version: '0.0.0-test',
    fakeAgents: true,
    ...(o.concurrency === 'setting' ? {} : { concurrency: o.concurrency ?? 1 }),
    push: (p) => pushes.push(p),
    engine: { isAlive: (pid: number) => pid === process.pid },
    // 길드장의 ~/.claude를 건드리지 않게
    skillsDir: path.join(t.root, 'claude-skills'),
  });
  cleanups.push(async () => {
    await service.close();
    store.close();
    t.cleanup();
  });
  const events = (runId: string) => pushes.flatMap((p) => (p.type === 'event' && p.event.runId === runId ? [p.event.event] : []));
  return { t, store, paths, service, pushes, events };
}

async function addProject(service: HqService, repo: string) {
  const draft = await service.call('projects.inspect', { path: repo });
  return service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
}

describe('앱 서비스', { timeout: 60_000 }, () => {
  it('등록 → 설계 결재 → 최종 결재 → 머지 (진행기가 게이트까지 진행)', async () => {
    const { t, service, pushes, events } = setup();
    const info = await service.call('app.info', {});
    expect(info).toMatchObject({ fakeAgents: true, concurrency: 1 });

    const draft = await service.call('projects.inspect', { path: t.repo });
    expect(draft).toMatchObject({ existing: null, defaultBranch: 'main', name: '샘플 저장소' });
    expect(draft.id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    const suggestion = await service.call('projects.suggest', { repoPath: draft.repoPath });
    expect(suggestion.ok).toBe(true);
    const project = await service.call('projects.add', { repoPath: draft.repoPath, id: draft.id, config: {} });
    expect((await service.call('projects.inspect', { path: t.repo })).existing).toBe(project.id);
    await expect(service.call('projects.add', { repoPath: draft.repoPath, id: 'other', config: {} })).rejects.toThrow(/이미 등록된/);

    const run = await service.call('runs.create', { projectId: project.id, goal: '가짜 파일을 만들어 줘' });
    await service.driver.whenIdle();

    let detail = await service.call('runs.get', { runId: run.id });
    expect(detail.run.status).toBe('awaiting_design_approval');
    expect(detail.gate).toBe('design');
    expect(detail.driving).toBeNull();
    expect(detail.gateView).toMatchObject({ gate: 'design', round: 1 });
    if (detail.gateView?.gate !== 'design') throw new Error('설계 결재가 아님');
    expect(detail.gateView.design.openQuestions.map((q) => q.id)).toEqual(['Q1']);
    expect((await service.call('runs.artifact', { runId: run.id, kind: 'spec' }))?.text).toContain('가짜 의뢰서');

    // 진행기 알림: queued → running → null
    const driving = pushes.flatMap((p) => (p.type === 'driver' && p.runId === run.id ? [p.driving] : []));
    expect(driving).toEqual(['queued', 'running', null]);
    expect(events(run.id).some((e) => e.type === 'gate.waiting' && e.gate === 'design')).toBe(true);

    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    detail = await service.call('runs.get', { runId: run.id });
    expect(detail.run.status).toBe('awaiting_final_approval');
    if (detail.gateView?.gate !== 'final') throw new Error('최종 결재가 아님');
    expect(detail.gateView.info).toMatchObject({ completion: 'merge', remote: null, commits: expect.any(Number) });
    expect(detail.gateView.info.stat).toContain('hq-fake.md');

    const report = await service.call('runs.artifact', { runId: run.id, kind: 'report' });
    expect(report?.name).toBe('report-1.json');
    expect(JSON.parse(report?.text ?? '{}')).toMatchObject({ verdict: 'pass' });
    const diff = await service.call('runs.artifact', { runId: run.id, kind: 'diff' });
    expect(diff?.text).toContain('+# 가짜 구현');
    expect(diff?.text).not.toContain('.headquarters');

    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
    await service.driver.whenIdle();
    detail = await service.call('runs.get', { runId: run.id });
    expect(detail.run.status).toBe('done');
    expect(detail.gateView).toBeNull();
    expect(existsSync(path.join(t.repo, 'hq-fake.md'))).toBe(true);
    // 머지 커밋 제목은 설계 담당(가짜)이 정한 것
    expect(gitRaw(t.repo, ['log', '--merges', '--format=%s']).stdout.trim()).toBe('feat: 가짜 의뢰 처리');

    // 저장된 이벤트는 알림으로 보낸 것과 같다 (화면이 다시 열어도 같은 기록으로 복원한다)
    const stored = await service.call('runs.events', { runId: run.id });
    expect(stored.length).toBe(events(run.id).length);
    const list = await service.call('runs.list', {});
    expect(list.map((r) => r.run.id)).toEqual([run.id]);
  });

  it('머지하려고 기본 브랜치를 합친 의뢰: 변경 탭과 넘기기 요약의 diffBase에는 합쳐 들어온 남의 변경이 섞이지 않는다', async () => {
    const { t, store, service } = setup();
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '가짜 파일을 만들어 줘' });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    // 그사이 다른 작업이 main에 들어옴 → 머지할 때 먼저 합친다 (충돌 없음)
    writeFileSync(path.join(t.repo, 'OTHER.md'), '다른 작업\n');
    gitRaw(t.repo, ['add', 'OTHER.md']);
    gitRaw(t.repo, ['commit', '-q', '-m', '다른 작업']);
    const other = gitRaw(t.repo, ['rev-parse', 'HEAD']).stdout.trim();
    await service.call('runs.decide', { runId: run.id, gate: 'final', decision: { action: 'merge' } });
    await service.driver.whenIdle();
    const done = store.getRun(run.id);
    expect(done?.status).toBe('done');
    // 처음 base부터 보면 다른 작업이 끼어 있다
    expect(gitRaw(t.repo, ['diff', '--name-only', done?.baseCommit as string, done?.lastAppCommit as string]).stdout).toContain('OTHER.md');

    const diff = await service.call('runs.artifact', { runId: run.id, kind: 'diff' });
    expect(diff?.text).toContain('+# 가짜 구현');
    expect(diff?.text).not.toContain('OTHER.md');
    const brief = runBrief(store, done as Run);
    expect(brief.diffBase).toBe(other);
    expect(gitRaw(t.repo, ['log', '--format=%s', `${brief.diffBase}..${brief.lastAppCommit}`]).stdout).not.toContain('다른 작업');
  });

  it('수정 요청은 다시 설계하고, 철회하면 cancelled', async () => {
    const { t, service } = setup();
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '고칠 의뢰' });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'revise', answers: { Q1: 'fake.md로 해 주세요' }, feedback: '파일 이름을 바꿔 주세요' } });
    await service.driver.whenIdle();
    const detail = await service.call('runs.get', { runId: run.id });
    expect(detail.gateView).toMatchObject({ gate: 'design', round: 2 });
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'cancel' } });
    await service.driver.whenIdle();
    expect((await service.call('runs.get', { runId: run.id })).run.status).toBe('cancelled');
    await expect(service.call('runs.resume', { runId: run.id })).rejects.toThrow(/이미 끝난/);
  });

  it('밖(hq submit)에서 붙인 의뢰: 앱이 맡아 설계 결재까지, 앱이 살아 있다는 표시는 닫으면 지움', async () => {
    const { t, store, paths, service, pushes } = setup();
    const project = await addProject(service, t.repo);
    // 다른 프로세스처럼: 같은 DB를 따로 연 엔진으로 접수만 (진행기는 모름)
    const other = Store.open(paths.db);
    cleanups.push(() => other.close());
    const run = new Engine({ store: other, paths, adapters: {} }).createRun(project.id, '밖에서 붙인 의뢰');
    expect(service.driver.state(run.id)).toBeNull();

    service.watchHandoffs(100);
    expect(desktopAlive(store)?.pid).toBe(process.pid);
    // 붙인 지 2초가 지나야 맡는다
    for (let i = 0; i < 100 && service.driver.state(run.id) === null && store.getRun(run.id)?.status === 'queued'; i++) await new Promise((r) => setTimeout(r, 100));
    await service.driver.whenIdle();
    expect(store.getRun(run.id)?.status).toBe('awaiting_design_approval');
    expect(pushes.some((p) => p.type === 'log' && p.message.includes(`밖에서 만든 실행을 맡았습니다`) && p.message.includes(run.id))).toBe(true);
    // 앱이 맡아 진행한 의뢰는 다시 맡지 않는다 (결재를 기다리는 동안)
    await new Promise((r) => setTimeout(r, 300));
    expect(service.driver.state(run.id)).toBeNull();

    await service.close();
    expect(desktopAlive(store)).toBeNull();
  });

  it('Claude Code 스킬: 상태 → 설치 → 제거 (임시 폴더)', async () => {
    const { t, service } = setup();
    const file = path.join(t.root, 'claude-skills', 'hq', 'SKILL.md');
    expect(await service.call('skill.status', {})).toEqual({ state: 'missing', file });
    expect(await service.call('skill.install', {})).toEqual({ state: 'current', file });
    expect(readFileSync(file, 'utf8')).toMatch(/HQ 명령: `node ".+main\.js"`/);
    expect((await service.call('skill.status', {})).state).toBe('current');
    expect(await service.call('skill.uninstall', {})).toEqual({ state: 'missing', file });
    expect(existsSync(file)).toBe(false);
  });

  it('진행 중 철회: 에이전트를 멈추고 cancelled', async () => {
    const agents = createFakeAgents();
    agents['claude-code'] = new FakeAdapter('claude-code', () => ({ hang: true }));
    const { t, service, events } = setup({ adapters: agents });
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '오래 걸리는 의뢰' });
    for (let i = 0; i < 100 && !events(run.id).some((e) => e.type === 'stage.started' && e.stage === 'design'); i++) await new Promise((r) => setTimeout(r, 20));
    const r = await service.call('runs.cancel', { runId: run.id });
    expect(['requested', 'cancelled']).toContain(r.state);
    await service.driver.whenIdle();
    expect((await service.call('runs.get', { runId: run.id })).run.status).toBe('cancelled');
  });

  it('동시 진행 수를 넘는 의뢰는 순서를 기다린다 (다른 거래처)', async () => {
    const { t, service, pushes } = setup({ concurrency: 1 });
    const other = makeTempRepo({ 'README.md': '# 둘째\n' });
    cleanups.push(() => other.cleanup());
    const p1 = await addProject(service, t.repo);
    const p2 = await addProject(service, other.repo);
    const a = await service.call('runs.create', { projectId: p1.id, goal: '첫 의뢰' });
    const b = await service.call('runs.create', { projectId: p2.id, goal: '둘째 의뢰' });
    const list = await service.call('runs.list', {});
    expect(list.find((x) => x.run.id === b.id)?.driving).toBe('queued');
    expect(list.find((x) => x.run.id === a.id)?.driving).toBe('running');
    await service.driver.whenIdle();
    const states = await service.call('runs.list', {});
    expect(states.every((x) => x.run.status === 'awaiting_design_approval' && x.driving === null)).toBe(true);
    // 둘째 의뢰는 첫 의뢰가 게이트에 닿은 뒤에 시작했다 (게이트에서 기다리는 동안에는 자리를 비켜 준다)
    const order = pushes.flatMap((p) => (p.type === 'driver' && p.driving !== 'queued' ? [`${p.runId === a.id ? 'a' : 'b'}:${p.driving ?? 'idle'}`] : []));
    expect(order).toEqual(['a:running', 'a:idle', 'b:running', 'b:idle']);
  });

  it('동시 진행: 기본은 제한 없음, 길드 설정에서 제한하면 저장되고 바로 적용된다', async () => {
    const { t, store, paths, service } = setup({ concurrency: 'setting' });
    expect((await service.call('app.info', {})).concurrency).toBeNull();
    for (const bad of [0, 11, 1.5]) await expect(service.call('app.setConcurrency', { concurrency: bad })).rejects.toThrow(/1~10건/);

    // 1건으로 제한: 둘째 의뢰는 순서를 기다림 → 제한을 풀면 바로 시작
    expect(await service.call('app.setConcurrency', { concurrency: 1 })).toEqual({ concurrency: 1 });
    const project = await addProject(service, t.repo);
    const a = await service.call('runs.create', { projectId: project.id, goal: '첫 의뢰' });
    const b = await service.call('runs.create', { projectId: project.id, goal: '둘째 의뢰' });
    expect([service.driver.state(a.id), service.driver.state(b.id)]).toEqual(['running', 'queued']);
    await service.call('app.setConcurrency', { concurrency: null });
    expect(service.driver.state(b.id)).toBe('running');
    await service.driver.whenIdle();
    expect([store.getRun(a.id)?.status, store.getRun(b.id)?.status]).toEqual(['awaiting_design_approval', 'awaiting_design_approval']);

    // 저장된 설정은 앱을 다시 열어도 그대로
    await service.call('app.setConcurrency', { concurrency: 3 });
    const again = new HqService({ store, paths, adapters: createFakeAgents(), version: '0.0.0-test', push: () => {}, engine: { isAlive: (pid: number) => pid === process.pid } });
    cleanups.push(() => again.close());
    expect((await again.call('app.info', {})).concurrency).toBe(3);
  });

  it('Codex 샌드박스: 길드 설정을 저장하고 다시 점검한다. 가짜 길드원 모드에서는 null', async () => {
    const { store, paths, service } = setup();
    expect(await service.call('codex.sandbox', {})).toBeNull();
    const probed: WindowsSandbox[] = [];
    const codexSandbox = new WindowsSandboxSelector({
      launch: { command: 'x', args: [] },
      codexHome: paths.root,
      platform: 'win32',
      setting: () => store.getSetting(CODEX_SANDBOX_SETTING_KEY),
      elevatedInstalled: () => false,
      probe: async (m) => (probed.push(m), m === 'mxc' ? { ok: false, detail: '이 Windows에서 지원하지 않음' } : { ok: true }),
    });
    const real = new HqService({ store, paths, adapters: createFakeAgents(), version: '0.0.0-test', push: () => {}, codexSandbox, engine: { isAlive: (pid: number) => pid === process.pid } });
    cleanups.push(() => real.close());

    const auto = await real.call('codex.sandbox', {});
    expect(auto).toMatchObject({ setting: 'auto', mode: null, denyRead: false, secretPaths: [], advice: expect.stringContaining('codex sandbox setup --elevated') });
    expect(auto?.checks.map((c) => c.mode)).toEqual(['mxc', 'elevated']);
    await expect(real.call('codex.setSandbox', { setting: 'full' as never })).rejects.toThrow(/auto, mxc, elevated, unelevated/);

    expect(await real.call('codex.setSandbox', { setting: 'unelevated' })).toMatchObject({ setting: 'unelevated', mode: 'unelevated', denyRead: false });
    expect(store.getSetting(CODEX_SANDBOX_SETTING_KEY)).toBe('unelevated');
    await real.call('codex.sandbox', {});
    expect(probed).toEqual(['mxc', 'unelevated']);
    await real.call('codex.sandbox', { refresh: true });
    expect(probed).toEqual(['mxc', 'unelevated', 'unelevated']);
  });

  it('같은 거래처의 의뢰도 서로 기다리지 않고, 각자 시작할 때의 최신 기본 브랜치에서 갈라진다', async () => {
    const { t, store, service } = setup({ concurrency: 2 });
    const project = await addProject(service, t.repo);
    const a = await service.call('runs.create', { projectId: project.id, goal: '첫 의뢰' });
    const b = await service.call('runs.create', { projectId: project.id, goal: '둘째 의뢰' });
    await service.driver.whenIdle();
    const main0 = gitRaw(t.repo, ['rev-parse', 'main']).stdout.trim();
    expect(store.getRun(a.id)?.status).toBe('awaiting_design_approval');
    expect(store.getRun(b.id)?.status).toBe('awaiting_design_approval');
    expect(store.getRun(b.id)?.baseCommit).toBe(main0);

    await service.call('runs.decide', { runId: a.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: a.id, gate: 'final', decision: { action: 'merge' } });
    await service.driver.whenIdle();
    expect(store.getRun(a.id)?.status).toBe('done');
    const main1 = gitRaw(t.repo, ['rev-parse', 'main']).stdout.trim();
    expect(main1).not.toBe(main0);

    // 나중에 올린 의뢰는 그때의 최신 기본 브랜치(첫 의뢰의 머지 커밋)에서 시작한다
    const c = await service.call('runs.create', { projectId: project.id, goal: '셋째 의뢰' });
    await service.driver.whenIdle();
    expect(store.getRun(c.id)?.baseCommit).toBe(main1);

    // 먼저 갈라진 둘째 의뢰의 최종 결재는 기본 브랜치가 앞으로 간 것을 알려 준다 (P24)
    await service.call('runs.decide', { runId: b.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    const d = await service.call('runs.get', { runId: b.id });
    expect(d.gateView?.gate).toBe('final');
    if (d.gateView?.gate === 'final') expect(d.gateView.info.behind).toBeGreaterThan(0);
  });

  it('결재했지만 차례를 기다리는 의뢰는 결재 패널 대신 결재함으로 보이고, 두 번 결재할 수 없다', async () => {
    const { t, service } = setup();
    const project = await addProject(service, t.repo);
    const a = await service.call('runs.create', { projectId: project.id, goal: '첫 의뢰' });
    await service.driver.whenIdle();
    // 진행기가 다른 의뢰를 돌리는 동안 결재한 것과 같다 (아직 이 의뢰를 잡지 않음)
    service.engine.submitDecision(a.id, 'design', { action: 'approve' });
    const d = await service.call('runs.get', { runId: a.id });
    expect(d.run.status).toBe('awaiting_design_approval');
    expect(d).toMatchObject({ gate: null, gateView: null, decided: { gate: 'design', action: 'approve' } });
    expect((await service.call('runs.list', {}))[0]).toMatchObject({ gate: null, decided: { action: 'approve' } });
    await expect(service.call('runs.decide', { runId: a.id, gate: 'design', decision: { action: 'revise', answers: {}, feedback: '다시' } })).rejects.toThrow(/이미 결재/);
    service.driver.ensure(a.id);
    await service.driver.whenIdle();
    const after = await service.call('runs.get', { runId: a.id });
    expect(after).toMatchObject({ gate: 'final', run: { status: 'awaiting_final_approval' } });
    expect(after.decided).toBeUndefined();
  });

  it('결재했지만 반영되기 전에 앱을 닫았으면, 다시 열 때 그 결재대로 이어 간다', async () => {
    const { t, store, service } = setup();
    const project = await addProject(service, t.repo);
    const a = await service.call('runs.create', { projectId: project.id, goal: '첫 의뢰' });
    await service.driver.whenIdle();
    service.engine.submitDecision(a.id, 'design', { action: 'approve' });
    // 진행기가 이 결재를 모른다 = 결재한 뒤 반영되기 전에 앱을 닫았다가 다시 엶
    expect(service.resumeUnfinished()).toEqual([a.id]);
    await service.driver.whenIdle();
    expect(store.getRun(a.id)?.status).toBe('awaiting_final_approval');
  });

  it('의뢰 여러 건을 한 번에 붙이면 순서대로 접수하고, 서로 기다리지 않고 함께 시작한다', async () => {
    const { t, store, service } = setup({ concurrency: 3 });
    const project = await addProject(service, t.repo);
    const runs = await service.call('runs.createMany', { projectId: project.id, goals: ['  첫 의뢰 ', '', '둘째 의뢰', '셋째 의뢰'] });
    expect(runs.map((r) => r.goal)).toEqual(['첫 의뢰', '둘째 의뢰', '셋째 의뢰']);
    await service.driver.whenIdle();
    const [a, b, c] = runs.map((r) => store.getRun(r.id));
    // 서로 기다리지 않는다: 동시 진행 수(3) 안에서 함께 설계까지 가고, 모두 같은 base에서 갈라진다
    expect([a?.status, b?.status, c?.status]).toEqual(['awaiting_design_approval', 'awaiting_design_approval', 'awaiting_design_approval']);
    expect(new Set([a?.baseCommit, b?.baseCommit, c?.baseCommit]).size).toBe(1);
    await expect(service.call('runs.createMany', { projectId: project.id, goals: [' ', ''] })).rejects.toThrow(/만들 목표가 없습니다/);
    await expect(service.call('runs.createMany', { projectId: project.id, goals: Array.from({ length: 21 }, (_, i) => `의뢰 ${i}`) })).rejects.toThrow(/20건까지/);
    await expect(service.call('runs.createMany', { projectId: 'nope', goals: ['x'] })).rejects.toThrow(/없는 프로젝트/);
  });

  it('장부: 의뢰마다 결과·회차·결재 수·시간 (오래된 것부터)', async () => {
    const { t, service } = setup();
    const project = await addProject(service, t.repo);
    const a = await service.call('runs.create', { projectId: project.id, goal: '[불합격] 첫 의뢰' });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: a.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: a.id, gate: 'final', decision: { action: 'merge' } });
    await service.driver.whenIdle();
    const b = await service.call('runs.create', { projectId: project.id, goal: '둘째 의뢰' });
    await service.driver.whenIdle();
    await service.call('runs.cancel', { runId: b.id });
    const rows = await service.call('projects.ledger', { projectId: project.id });
    expect(rows.map((r) => [r.runId, r.status])).toEqual([
      [a.id, 'done'],
      [b.id, 'cancelled'],
    ]);
    expect(rows[0]).toMatchObject({ criteria: { pass: 2, total: 2 }, implAttempts: 2, verifyRounds: 2, decisions: 2, escalations: 0, costUsd: null });
    expect(rows[0]?.activeMs).toBeGreaterThanOrEqual(0);
    expect(rows[0]?.gateWaitMs).toBeGreaterThanOrEqual(0);
    expect(rows[1]).toMatchObject({ criteria: null, implAttempts: 0, decisions: 0 });
    expect(await service.call('projects.ledger', {})).toHaveLength(2);
  });

  it('앱을 다시 열면 결재를 기다리지 않는 끝나지 않은 실행을 이어 간다', async () => {
    const { t, store, service } = setup();
    const project = await addProject(service, t.repo);
    // 진행기 없이 엔진으로만 만든 실행 (앱이 꺼져 있던 상황)
    const queued = service.engine.createRun(project.id, '꺼져 있을 때 들어온 의뢰');
    expect(service.resumeUnfinished()).toEqual([queued.id]);
    await service.driver.whenIdle();
    expect(store.getRun(queued.id)?.status).toBe('awaiting_design_approval');
    // 게이트에서 기다리는 실행은 다시 열어도 진행하지 않는다
    expect(service.resumeUnfinished()).toEqual([]);
  });

  it('거래처 설정 고치기: 준 항목만 바뀌고, 이미 접수한 의뢰는 접수 때 설정 그대로', async () => {
    const { t, service } = setup();
    const project = await addProject(service, t.repo);
    const before = await service.call('runs.create', { projectId: project.id, goal: '고치기 전 의뢰' });
    await service.driver.whenIdle();
    const updated = await service.call('projects.update', {
      id: project.id,
      config: { checks: [{ name: 'test', command: 'npm test' }], completion: 'pr', maxImplRetries: 1, devServer: { command: 'node serve.mjs', url: 'http://127.0.0.1:5199' } },
    });
    expect(updated.config).toMatchObject({ completion: 'pr', maxImplRetries: 1, checks: [{ name: 'test', command: 'npm test' }] });
    expect(updated.config.roles).toEqual(project.config.roles);
    expect(updated.config.timeouts).toEqual(project.config.timeouts);
    expect((await service.call('projects.list', {}))[0]?.config.completion).toBe('pr');
    expect((await service.call('runs.get', { runId: before.id })).run.config.completion).toBe('merge');
    await expect(service.call('projects.update', { id: project.id, config: { maxImplRetries: 99 } })).rejects.toThrow(/올바르지 않습니다/);
    await expect(service.call('projects.update', { id: 'nope', config: {} })).rejects.toThrow(/없는 프로젝트/);

    // 고급 칸: 역할 배정·모델·시간 제한 (P13 다시 봄)
    const adv = await service.call('projects.update', {
      id: project.id,
      config: { roles: { design: 'codex', implement: 'claude-code', verify: 'antigravity' }, models: { 'claude-code': 'opus' }, timeouts: { ...project.config.timeouts, implementSec: 3600 } },
    });
    expect(adv.config.roles).toEqual({ design: 'codex', implement: 'claude-code', verify: 'antigravity' });
    expect(adv.config.models).toEqual({ 'claude-code': 'opus' });
    expect(adv.config.timeouts).toEqual({ ...project.config.timeouts, implementSec: 3600 });
    expect(adv.config.completion).toBe('pr');
    // agy도 구현을 맡는다 (S11)
    expect((await service.call('projects.update', { id: project.id, config: { roles: { design: 'claude-code', implement: 'antigravity', verify: 'codex' } } })).config.roles.implement).toBe('antigravity');
    await expect(service.call('projects.update', { id: project.id, config: { timeouts: { ...project.config.timeouts, verifySec: 0 } } })).rejects.toThrow(/올바르지 않습니다/);
    expect((await service.call('projects.list', {}))[0]?.config.roles.implement).toBe('antigravity');
  });

  it('스크린샷은 실행 폴더 안의 그림만 준다', async () => {
    const { t, service } = setup();
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '스크린샷' });
    await service.driver.whenIdle();
    expect(await service.call('runs.screenshot', { runId: run.id, file: '../../hq.db' })).toBeNull();
    expect(await service.call('runs.screenshot', { runId: run.id, file: 'prompts/design-1.md' })).toBeNull();
    await expect(service.call('runs.get', { runId: 'nope' })).rejects.toThrow(/찾을 수 없습니다/);
    await expect(service.call('nope.method' as never, {} as never)).rejects.toThrow(/알 수 없는 메서드/);
  });

  it('가짜 상황 [휴식]: 사용 한도에 걸리면 쉬다가 진행기가 스스로 이어 간다', async () => {
    const { t, service, events } = setup();
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '[휴식] 쉬었다가 해 줘' });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    expect((await service.call('runs.get', { runId: run.id })).run.status).toBe('awaiting_final_approval');
    const ev = events(run.id);
    expect(ev.some((e) => e.type === 'limit.paused' && e.agent === 'codex')).toBe(true);
    expect(ev.some((e) => e.type === 'limit.resumed')).toBe(true);
  });

  it('가짜 상황 [호출]: 오류가 두 번이면 길드장 호출, "같은 단계 다시"로 이어 간다', async () => {
    const { t, service } = setup();
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '[호출] 망치가 부러지는 의뢰' });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    let detail = await service.call('runs.get', { runId: run.id });
    expect(detail.gate).toBe('escalation');
    expect(detail.gateView).toMatchObject({ gate: 'escalation' });
    await service.call('runs.decide', { runId: run.id, gate: 'escalation', decision: { action: 'retry_stage' } });
    await service.driver.whenIdle();
    detail = await service.call('runs.get', { runId: run.id });
    expect(detail.run.status).toBe('awaiting_final_approval');
    expect(detail.attempts.filter((a) => a.role === 'implement').map((a) => a.outcome)).toEqual(['agent_error', 'agent_error', 'ok']);
  });

  it('가짜 상황 [불합격]: 첫 감정에서 구현 결함 → 같은 세션으로 다시 구현 → 2회차 합격', async () => {
    const { t, store, service } = setup();
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '[불합격] 내용을 빠뜨리는 의뢰' });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    const detail = await service.call('runs.get', { runId: run.id });
    expect(detail.run).toMatchObject({ status: 'awaiting_final_approval', implAttempt: 2, implRetries: 1, verifyRound: 2, designReturns: 0 });
    const impl = detail.attempts.filter((a) => a.role === 'implement');
    expect(impl.map((a) => a.resumedSession)).toEqual([false, true]);
    const reports = store.listStages(run.id).filter((s) => s.kind === 'verify' && s.status === 'succeeded');
    expect(reports.map((s) => (s.output as { results: { verdict: string }[] }).results.map((r) => r.verdict).join(','))).toEqual(['pass,fail', 'pass,pass']);
  });

  it('가짜 상황 [복귀]: 첫 감정에서 명세 결함 → 다시 설계(바뀐 기준) → 결재 → 다시 구현 → 합격', async () => {
    const { t, service } = setup();
    const project = await addProject(service, t.repo);
    const run = await service.call('runs.create', { projectId: project.id, goal: '[복귀] 의뢰서가 모호한 의뢰' });
    await service.driver.whenIdle();
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    let detail = await service.call('runs.get', { runId: run.id });
    expect(detail.run).toMatchObject({ status: 'awaiting_design_approval', designReturns: 1, designRound: 2 });
    if (detail.gateView?.gate !== 'design') throw new Error('설계 결재가 아님');
    expect(detail.gateView.design.criteria.find((c) => c.id === 'AC-2')?.desc).toContain('목표 문장');
    expect(detail.gateView.previousCriteria?.find((c) => c.id === 'AC-2')?.desc).toBe('파일에 의뢰 내용이 들어 있다');
    expect(detail.gateView.returned).toEqual({ specDefects: [{ id: 'AC-2', reason: expect.stringContaining('정해져 있지 않아') }], feedback: '' });
    await service.call('runs.decide', { runId: run.id, gate: 'design', decision: { action: 'approve' } });
    await service.driver.whenIdle();
    detail = await service.call('runs.get', { runId: run.id });
    expect(detail.run).toMatchObject({ status: 'awaiting_final_approval', verifyRound: 2 });
    // 설계 복귀 뒤 구현은 새 세션으로
    expect(detail.attempts.filter((a) => a.role === 'implement').map((a) => a.resumedSession)).toEqual([false, false]);
  });
});
