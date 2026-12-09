// 화면을 갈아끼워도 엔진·서비스는 그대로: 세계관 없는 최소 화면(PlainUi)으로 처음부터 끝까지 돌린다.
// - 이 화면은 서비스 규약만 쓴다 (import는 core/test/boundary.test.ts가 본다)
// - 서비스가 화면에 건넨 모든 것(결과, 거절 까닭, 알림)과 이 화면이 보인 줄에 길드 세계관 낱말이 없다
// 여기서 실패하면 엔진·서비스가 화면 컨셉에 기대고 있다는 뜻이다: 화면이 아니라 엔진 쪽을 고친다.
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appPaths, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents, HqService, type MethodName, type Params, type Push, type Result } from '@hq/service';
import { WORLD_WORDS } from './world-words.js';
import { PlainUi, type Transport } from '../src/index.js';

beforeAll(() => {
  process.env.HQ_FAKE_DELAY_MS = '0';
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

// 작은 개발 서버 (미리 보기용)
const SERVE = `import { createServer } from 'node:http';
createServer((q, s) => s.end('ok')).listen(Number(process.argv[2]), '127.0.0.1');
`;

/** 서비스를 같은 프로세스에 띄우고, 서비스가 화면에 건넨 것을 모두 적어 둔다 */
function setup() {
  const t = makeTempRepo({ 'README.md': '# 샘플\n', 'serve.mjs': SERVE });
  const paths = appPaths(t.hqHome);
  const store = Store.open(paths.db);
  const handed: unknown[] = [];
  let ui: PlainUi | null = null;
  const service = new HqService({
    store,
    paths,
    adapters: createFakeAgents(),
    version: '0.0.0-test',
    fakeAgents: true,
    concurrency: 1,
    push: (p: Push) => {
      handed.push(p);
      ui?.receive(p);
    },
    engine: { isAlive: (pid: number) => pid === process.pid },
    skillsDirs: { claude: path.join(t.root, 'claude-skills'), agents: path.join(t.root, 'agents-skills') },
  });
  const transport: Transport = {
    async call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
      try {
        const r = await service.call(method, params);
        handed.push(r);
        return r;
      } catch (e) {
        handed.push({ error: e instanceof Error ? e.message : String(e) });
        throw e;
      }
    },
  };
  ui = new PlainUi(transport);
  cleanups.push(async () => {
    await service.close();
    store.close();
    t.cleanup();
  });
  const idle = () => service.driver.whenIdle();
  const status = async (runId: string) => (await service.call('runs.get', { runId })).run.status;
  return { t, ui, handed, idle, status, service };
}

/** 세계관 낱말이 하나라도 나오면 어디서 나왔는지 보여 준다 */
function leaks(texts: string[]): string[] {
  return texts.flatMap((s) => WORLD_WORDS.filter((w) => s.includes(w)).map((w) => `${w}: ${s.slice(0, 200)}`));
}

describe('세계관 없는 최소 화면으로 끝까지', { timeout: 90_000 }, () => {
  it('등록 → 계획 확인 → 미리 보기 → 반영 확인 → 끝남', async () => {
    const { t, ui, handed, idle, status } = setup();
    const port = 20000 + Math.floor(Math.random() * 20000);
    const url = `http://127.0.0.1:${port}/`;

    const projectId = await ui.addProject(t.repo, { devServer: { command: `node serve.mjs ${port}`, url } });
    expect(projectId).not.toBeNull();
    // 엔진이 거절하면 null
    expect(await ui.addProject(t.repo)).toBeNull();
    expect(await ui.start('nope', '없는 프로젝트에 붙이기')).toBeNull();

    const runId = (await ui.start(projectId!, '안내 파일을 만들어 줘'))!;
    await idle();
    expect(await ui.todo()).toEqual([runId]);
    expect((await ui.show(runId))?.gateView?.gate).toBe('design');
    expect(await ui.approvePlan(runId)).toBe(true);
    await idle();
    expect((await ui.show(runId))?.gateView?.gate).toBe('final');

    await ui.preview(runId);
    for (let i = 0; i < 100 && (await ui.show(runId))?.tryOut?.status !== 'running'; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await ui.show(runId))?.tryOut?.status).toBe('running');
    // 반영을 확인하면 엔진이 미리 보기를 먼저 끈다 (화면이 따로 끄지 않아도)
    expect(await ui.accept(runId)).toBe(true);
    await idle();
    expect(await status(runId)).toBe('done');
    await ui.show(runId);

    expect(leaks(handed.map((x) => JSON.stringify(x)))).toEqual([]);
    expect(leaks(ui.lines)).toEqual([]);
  });

  it('도움 요청 → 같은 작업 다시 → 그만두기', async () => {
    const { t, ui, handed, idle, status } = setup();
    const projectId = (await ui.addProject(t.repo))!;

    const runId = (await ui.start(projectId, '[호출] 도구가 멈추는 작업'))!;
    await idle();
    await ui.approvePlan(runId);
    await idle();
    expect(await status(runId)).toBe('escalated');
    const d = await ui.show(runId);
    expect(d?.gateView?.gate).toBe('escalation');
    expect(await ui.help(runId, 'retry_stage')).toBe(true);
    await idle();
    expect(await status(runId)).toBe('awaiting_final_approval');
    await ui.stop(runId);
    expect(await status(runId)).toBe('cancelled');

    // 계획 확인에서 그만두기
    const second = (await ui.start(projectId, '두 번째 작업'))!;
    await idle();
    await ui.stop(second);
    expect(await status(second)).toBe('cancelled');
    // 끝난 작업에는 다시 할 수 없다
    expect(await ui.approvePlan(second)).toBe(false);

    expect(leaks(handed.map((x) => JSON.stringify(x)))).toEqual([]);
    expect(leaks(ui.lines)).toEqual([]);
  });

  it('앞 작업 뒤에 잇기: 기다림 → 앞 작업을 그만두면 도움 요청 → 지금 시작, 기다리지 않고 시작', async () => {
    const { t, ui, handed, idle, status, service } = setup();
    const projectId = (await ui.addProject(t.repo))!;

    const first = (await ui.start(projectId, '첫 작업'))!;
    const next = (await ui.start(projectId, '이어지는 작업', first))!;
    await idle();
    // 앞 작업이 계획 확인에서 멈춰 있는 동안 뒤 작업은 접수 상태 그대로 기다린다
    expect(await status(first)).toBe('awaiting_design_approval');
    expect(await status(next)).toBe('queued');
    expect((await service.call('runs.get', { runId: next })).after).toMatchObject({ runId: first, state: 'waiting', on: 'run' });
    // 그만둔(반영되지 않은) 작업 뒤에는 붙일 수 없다
    await ui.stop(first);
    expect(await ui.start(projectId, '그만둔 작업 뒤', first)).toBeNull();
    // 앞 작업이 끝난 이벤트 뒤에 깨운다 (엔진의 쓰기가 끝난 다음 틱)
    await new Promise((r) => setImmediate(r));
    await idle();
    expect(await status(next)).toBe('escalated');
    expect((await ui.show(next))?.gateView).toMatchObject({ gate: 'escalation', info: { kind: 'after', options: ['start_now', 'cancel'] } });
    expect(await ui.help(next, 'start_now')).toBe(true);
    await idle();
    expect(await status(next)).toBe('awaiting_design_approval');
    await ui.stop(next);

    // 앞 작업을 기다리지 않고 시작
    const lead = (await ui.start(projectId, '또 다른 앞 작업'))!;
    const tail = (await ui.start(projectId, '또 다른 뒤 작업', lead))!;
    await idle();
    expect(await status(tail)).toBe('queued');
    expect(await ui.startNow(tail)).toBe(true);
    await idle();
    expect(await status(tail)).toBe('awaiting_design_approval');
    expect(await ui.startNow(tail)).toBe(false);

    expect(leaks(handed.map((x) => JSON.stringify(x)))).toEqual([]);
    expect(leaks(ui.lines)).toEqual([]);
  });
});
