// 화면을 갈아끼워도 엔진·서비스는 그대로: 세계관 없는 최소 화면(PlainUi)으로 처음부터 끝까지 돌린다.
// - 이 화면은 서비스 규약만 쓴다 (import는 core/test/boundary.test.ts가 본다)
// - 서비스가 화면에 건넨 모든 것(결과, 거절 까닭, 알림)과 이 화면이 보인 줄에 길드 세계관 낱말이 없다
// 여기서 실패하면 엔진·서비스가 화면 컨셉에 기대고 있다는 뜻이다: 화면이 아니라 엔진 쪽을 고친다.
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appPaths, Store } from '@hq/core';
import { makeTempRepo } from '@hq/core/testing';
import { createFakeAgents, HqService, type MethodName, type Params, type Push, type Result } from '@hq/service';
import { WORLD_WORDS } from '../../core/test/world-words.js';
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
    skillsDir: path.join(t.root, 'claude-skills'),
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
  it('등록 → 계획 확인 → 미리 보기 → 반영 확인 → 끝남. 거절 까닭은 엔진의 글 그대로', async () => {
    const { t, ui, handed, idle, status } = setup();
    const port = 20000 + Math.floor(Math.random() * 20000);
    const url = `http://127.0.0.1:${port}/`;

    const projectId = await ui.addProject(t.repo, { devServer: { command: `node serve.mjs ${port}`, url } });
    expect(projectId).not.toBeNull();
    // 엔진이 거절하면 그 까닭을 그대로 보여 준다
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

    const screen = ui.lines.join('\n');
    expect(screen).toMatch(/안 됨: 이미 등록된 저장소입니다/);
    expect(screen).toMatch(/안 됨: .*nope/);
    expect(screen).toMatch(/알림: 계획 확인 · 안내 파일을 만들어 줘/);
    expect(screen).toMatch(/미리 보기: 웹 stopped .* — 확인을 마쳐서 껐습니다/);
    expect(screen).toMatch(/알림: 끝남 · 안내 파일을 만들어 줘/);
    expect(screen).toMatch(/\[끝남\]/);

    expect(leaks(handed.map((x) => JSON.stringify(x)))).toEqual([]);
    expect(leaks(ui.lines)).toEqual([]);
  });

  it('도움 요청 → 같은 단계 다시 → 그만두기. 도움 요청 까닭도 엔진의 글 그대로', async () => {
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
    // 끝난 작업에는 다시 할 수 없다: 엔진의 거절 까닭
    expect(await ui.approvePlan(second)).toBe(false);

    const screen = ui.lines.join('\n');
    expect(screen).toMatch(/알림: 도움 요청 · 도구가 멈추는 작업|알림: 도움 요청 · \[호출\] 도구가 멈추는 작업/);
    expect(screen).toMatch(/도움 요청: .*실패/);
    expect(screen).toMatch(/그만두기: cancelled/);
    expect(screen).toMatch(/\[그만둠\]|상태: 그만둠/);
    expect(screen).toMatch(/안 됨: /);

    expect(leaks(handed.map((x) => JSON.stringify(x)))).toEqual([]);
    expect(leaks(ui.lines)).toEqual([]);
  });
});
