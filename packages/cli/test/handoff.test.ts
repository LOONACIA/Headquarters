// hq submit / hq wait: 다른 에이전트가 의뢰를 넘기고 기다리는 길 (진행은 열린 앱, 결재는 길드장)
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appPaths, gitRaw, GUILD_AGENT_ENV, markDesktopAlive, parseProjectConfig, Store, type RunBrief } from '@hq/core';
import { mainRepoRoot, resolveProject } from '../src/context.js';
import { makeTempRepo, type TempRepo } from '@hq/core/testing';
import { reached, submitCommand, waitCommand } from '../src/commands/handoff.js';
import { appCommand, appEnv } from '../src/commands/app.js';

let t: TempRepo;
let out: string[];
const saved = { home: process.env.HQ_HOME, guild: process.env[GUILD_AGENT_ENV] };

beforeEach(() => {
  t = makeTempRepo({ 'README.md': '# 샘플\n' });
  process.env.HQ_HOME = t.hqHome;
  delete process.env[GUILD_AGENT_ENV];
  const store = Store.open(appPaths(t.hqHome).db);
  store.insertProject({ id: 'sample', name: 'sample', repoPath: t.repo, defaultBranch: 'main', config: parseProjectConfig({}) });
  store.close();
  out = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
});

afterEach(() => {
  vi.restoreAllMocks();
  if (saved.home === undefined) delete process.env.HQ_HOME;
  else process.env.HQ_HOME = saved.home;
  if (saved.guild === undefined) delete process.env[GUILD_AGENT_ENV];
  else process.env[GUILD_AGENT_ENV] = saved.guild;
  t.cleanup();
});

const lastJson = <T>() => JSON.parse(out.at(-1) as string) as T;
const withStore = <T>(f: (s: Store) => T): T => {
  const s = Store.open(appPaths(t.hqHome).db);
  try {
    return f(s);
  } finally {
    s.close();
  }
};

describe('hq submit', () => {
  it('접수만 하고 id를 준다. 앱이 열려 있는지도 알린다', async () => {
    expect(await submitCommand(['--project', 'sample', '--json', '안내 파일을 만들어 줘'])).toBe(0);
    const a = lastJson<{ id: string; status: string; appRunning: boolean }>();
    expect(a).toMatchObject({ status: 'queued', appRunning: false, projectId: 'sample' });
    expect(withStore((s) => s.getRun(a.id))).toMatchObject({ status: 'queued', ownerPid: null, goal: '안내 파일을 만들어 줘' });

    withStore((s) => markDesktopAlive(s, 1234));
    expect(await submitCommand(['--project', 'sample', '--json', '둘째 의뢰'])).toBe(0);
    expect(lastJson<{ appRunning: boolean }>().appRunning).toBe(true);
  });

  it('현재 폴더가 등록된 거래처가 아니면 거래처가 하나뿐이어도 붙이지 않는다', async () => {
    // 테스트는 이 저장소(Headquarters)에서 돈다. 임시 앱 데이터에는 sample 하나뿐
    await expect(submitCommand(['의뢰'])).rejects.toThrow(/거래처로 등록되어 있지 않습니다/);
    expect(withStore((s) => s.listRuns())).toEqual([]);
  });

  it('연결된 작업 사본(git worktree) 안이면 원래 저장소의 거래처로 찾는다', () => {
    const wt = path.join(t.root, '작업 사본');
    gitRaw(t.repo, ['worktree', 'add', '-q', '-b', 'side', wt]);
    expect(withStore((s) => resolveProject(s, undefined, wt, { strict: true }).id)).toBe('sample');
    expect(mainRepoRoot(wt)?.toLowerCase()).toBe(path.resolve(t.repo).toLowerCase());
    expect(mainRepoRoot(t.repo)?.toLowerCase()).toBe(path.resolve(t.repo).toLowerCase());
  });

  it('HQ가 띄운 에이전트 안에서는 거절한다 (에이전트가 의뢰를 또 붙이지 않게)', async () => {
    process.env[GUILD_AGENT_ENV] = 'implement';
    await expect(submitCommand(['--project', 'sample', '의뢰'])).rejects.toThrow(/에이전트\(implement\) 안에서는/);
    expect(withStore((s) => s.listRuns())).toEqual([]);
  });
});

type Waited = RunBrief & { reached: boolean };
/** 앱이 진행해 결재에 닿은 것처럼: 상태를 옮기고 결재 대기 기록을 남긴다 (엔진의 core.move처럼) */
const toGate = (id: string, status: 'awaiting_design_approval' | 'awaiting_final_approval', gate: 'design' | 'final') =>
  withStore((s) => {
    s.updateRun(id, { status });
    s.insertEvent(id, { type: 'gate.waiting', gate, round: 1 });
  });

describe('hq wait', () => {
  it('앱이 닫혀 있으면 바로 돌아와 알림(app_closed). 열려 있으면 --timeout 0은 지금 상태만(3), 결재에 닿으면 0', async () => {
    await submitCommand(['--project', 'sample', '--json', '의뢰']);
    const { id } = lastJson<{ id: string }>();
    expect(await waitCommand([id, '--timeout', '0', '--json'])).toBe(0);
    expect(lastJson<Waited>()).toMatchObject({ id, reached: true, waitingForApp: true, appRunning: false, stop: { kind: 'app_closed' } });

    withStore((s) => markDesktopAlive(s, 1234));
    expect(await waitCommand([id, '--timeout', '0', '--json'])).toBe(3);
    expect(lastJson<Waited>()).toMatchObject({ reached: false, waitingForApp: true, appRunning: true, stop: null });

    toGate(id, 'awaiting_design_approval', 'design');
    expect(await waitCommand([id, '--timeout', '5', '--json'])).toBe(0);
    expect(lastJson<Waited>()).toMatchObject({ reached: true, gate: 'design', decided: false, stop: { kind: 'gate' } });
    // 끝날 때까지는 결재를 지나 기다린다
    expect(await waitCommand([id, '--until', 'end', '--timeout', '0', '--json'])).toBe(3);
    // next: 지금 기다리는 설계 결재는 건너뛴다
    expect(await waitCommand([id, '--until', 'next', '--timeout', '1', '--json'])).toBe(3);
    expect(lastJson<Waited>()).toMatchObject({ reached: false, gate: 'design' });
    await expect(waitCommand([id, '--until', 'next', '--after', 'x'])).rejects.toThrow(/함께 쓰지 않습니다/);
  });

  it('--after: 알린 멈춤은 건너뛰고, 그 사이 온 다음 결재에서 멈춘다 (시간 초과 뒤 다시 불러도 같은 기준)', async () => {
    withStore((s) => markDesktopAlive(s, 1234));
    await submitCommand(['--project', 'sample', '--json', '의뢰']);
    const { id } = lastJson<{ id: string }>();
    toGate(id, 'awaiting_design_approval', 'design');
    await waitCommand([id, '--timeout', '0', '--json']);
    const designKey = lastJson<Waited>().stop?.key as string;
    expect(designKey).toMatch(/^gate:design:/);

    const waiting = waitCommand([id, '--after', designKey, '--timeout', '20', '--json']);
    await new Promise((r) => setTimeout(r, 500));
    // 길드장이 앱에서 승인 → (구현·감정) → 최종 결재
    withStore((s) => s.insertEvent(id, { type: 'gate.decided', gate: 'design', round: 1, action: 'approve' }));
    toGate(id, 'awaiting_final_approval', 'final');
    expect(await waiting).toBe(0);
    expect(lastJson<Waited>()).toMatchObject({ reached: true, gate: 'final', stop: { kind: 'gate' } });
    // 시간 초과로 다시 부르는 사이에 최종 결재가 왔어도, 같은 --after면 바로 알린다 (예전 --until next는 건너뛰었음)
    expect(await waitCommand([id, '--after', designKey, '--timeout', '1', '--json'])).toBe(0);
    expect(lastJson<Waited>()).toMatchObject({ gate: 'final' });
  });

  it('도달 판정: 끝은 언제나, 멈춤은 --after와 다를 때, end는 결재가 아닌 멈춤만', () => {
    const b = (x: Partial<RunBrief>) => ({ finished: false, stop: null, ...x }) as RunBrief;
    const gate = (key: string) => ({ kind: 'gate' as const, key });
    expect(reached(b({}), 'gate')).toBe(false);
    expect(reached(b({ finished: true }), 'end', 'x')).toBe(true);
    expect(reached(b({ stop: gate('g1') }), 'gate')).toBe(true);
    expect(reached(b({ stop: gate('g1') }), 'gate', 'g1')).toBe(false);
    expect(reached(b({ stop: gate('g2') }), 'next', 'g1')).toBe(true);
    expect(reached(b({ stop: gate('g1') }), 'end')).toBe(false);
    expect(reached(b({ stop: { kind: 'app_closed', key: 'app_closed' } }), 'end')).toBe(true);
    expect(reached(b({ stop: { kind: 'stalled', key: 's' } }), 'gate', 's')).toBe(false);
  });
});

describe('hq app', () => {
  it('앱에는 부른 쪽(에이전트 세션·HQ가 띄운 에이전트)의 표시를 넘기지 않는다 (사용자 설정은 둔다)', () => {
    const env = appEnv({ PATH: 'p', HQ_HOME: 'h', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', claude_code_sse_port: '1', CLAUDE_CONFIG_DIR: 'c', HQ_GUILD_AGENT: 'design', ELECTRON_RUN_AS_NODE: '1' });
    expect(env).toEqual({ PATH: 'p', HQ_HOME: 'h', CLAUDE_CONFIG_DIR: 'c' });
    // Codex·Antigravity 세션이 명령에 붙이는 것 (앱이 띄우는 agy가 사용자 세션의 언어 서버를, Codex가 "네트워크 꺼짐"을 물려받지 않게)
    const fromAgents = appEnv({ CODEX_HOME: 'ch', CODEX_THREAD_ID: 't', codex_sandbox_network_disabled: '1', CODEX_CI: '1', ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1', ANTIGRAVITY_CSRF_TOKEN: 's' });
    expect(fromAgents).toEqual({ CODEX_HOME: 'ch' });
  });

  it('에이전트 안에서는 열기도 끄기도 거절', async () => {
    process.env[GUILD_AGENT_ENV] = 'verify';
    await expect(appCommand([])).rejects.toThrow(/에이전트\(verify 역할\) 안에서는 앱을 열거나 끌 수 없습니다/);
    await expect(appCommand(['--quit'])).rejects.toThrow(/에이전트\(verify 역할\) 안에서는 앱을 열거나 끌 수 없습니다/);
  });
});
