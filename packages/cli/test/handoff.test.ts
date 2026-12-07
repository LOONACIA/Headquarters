// hq submit / hq wait: 다른 에이전트가 의뢰를 넘기고 기다리는 길 (진행은 열린 앱, 결재는 길드장)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appPaths, GUILD_AGENT_ENV, markDesktopAlive, parseProjectConfig, Store, type RunBrief } from '@hq/core';
import { makeTempRepo, type TempRepo } from '@hq/core/testing';
import { reached, submitCommand, waitCommand } from '../src/commands/handoff.js';
import { appCommand, appEnv } from '../src/commands/app.js';
import { skillCommand } from '../src/commands/skill.js';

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

  it('HQ 길드원 안에서는 거절한다 (길드원이 의뢰를 또 붙이지 않게)', async () => {
    process.env[GUILD_AGENT_ENV] = 'implement';
    await expect(submitCommand(['--project', 'sample', '의뢰'])).rejects.toThrow(/길드원\(implement\) 안에서는/);
    expect(withStore((s) => s.listRuns())).toEqual([]);
  });
});

describe('hq wait', () => {
  it('--timeout 0은 지금 상태만 (아직이면 종료 코드 3), 결재에 닿으면 0', async () => {
    await submitCommand(['--project', 'sample', '--json', '의뢰']);
    const { id } = lastJson<{ id: string }>();
    expect(await waitCommand([id, '--timeout', '0', '--json'])).toBe(3);
    expect(lastJson<RunBrief & { reached: boolean }>()).toMatchObject({ id, reached: false, waitingForApp: true, appRunning: false });

    // 앱이 진행해 설계 결재에 닿은 것처럼
    withStore((s) => s.updateRun(id, { status: 'awaiting_design_approval' }));
    expect(await waitCommand([id, '--timeout', '5', '--json'])).toBe(0);
    expect(lastJson<RunBrief & { reached: boolean }>()).toMatchObject({ reached: true, gate: 'design', decided: false });
    // 끝날 때까지는 결재를 지나 기다린다
    expect(await waitCommand([id, '--until', 'end', '--timeout', '0', '--json'])).toBe(3);
    // next: 지금 기다리는 설계 결재는 건너뛴다
    expect(await waitCommand([id, '--until', 'next', '--timeout', '1', '--json'])).toBe(3);
    expect(lastJson<RunBrief & { reached: boolean }>()).toMatchObject({ reached: false, gate: 'design' });
  });

  it('--until next: 길드장이 앱에서 결정한 뒤 다음 결재(같은 설계 결재의 다음 회차 포함)에서 멈춘다', async () => {
    await submitCommand(['--project', 'sample', '--json', '의뢰']);
    const { id } = lastJson<{ id: string }>();
    withStore((s) => s.updateRun(id, { status: 'awaiting_design_approval', designRound: 1 }));
    const waiting = waitCommand([id, '--until', 'next', '--timeout', '20', '--json']);
    await new Promise((r) => setTimeout(r, 500));
    // 앱에서 수정 요청 → 다시 설계 → 설계 결재 2회차 (사이 상태를 거치지 않은 것처럼 바로)
    withStore((s) => {
      s.insertDecision(id, 'design', 1, { action: 'revise', feedback: '고쳐 주세요' });
      s.updateRun(id, { designRound: 2 });
    });
    expect(await waiting).toBe(0);
    expect(lastJson<RunBrief & { reached: boolean }>()).toMatchObject({ reached: true, gate: 'design', decided: false });
  });

  it('도달 판정: 결정했지만 반영 전인 결재는 계속 기다리고, 끝나면 언제나 도달', () => {
    const b = (x: Partial<RunBrief>) => ({ gate: null, decided: false, finished: false, gateKey: x.gate ? `${x.gate}:1:0` : null, ...x }) as RunBrief;
    expect(reached(b({ gate: 'design' }), 'next', 'design:1:0')).toBe(false);
    expect(reached(b({ gate: 'design', gateKey: 'design:2:1' }), 'next', 'design:1:0')).toBe(true);
    expect(reached(b({ gate: 'final' }), 'next', null)).toBe(true);
    expect(reached(b({ finished: true }), 'next', 'design:1:0')).toBe(true);
    expect(reached(b({ gate: 'final' }), 'gate')).toBe(true);
    expect(reached(b({ gate: 'final', decided: true }), 'gate')).toBe(false);
    expect(reached(b({ gate: 'escalation' }), 'gate')).toBe(true);
    expect(reached(b({ gate: 'final' }), 'end')).toBe(false);
    expect(reached(b({ finished: true }), 'end')).toBe(true);
    expect(reached(b({}), 'gate')).toBe(false);
  });
});

describe('hq skill', () => {
  it('임시 폴더에 설치 → 상태 → 다시 설치 → 남의 hq 스킬은 --force 없이 덮어쓰지 않음 → 제거', async () => {
    const dir = path.join(t.root, 'skills');
    const file = path.join(dir, 'hq', 'SKILL.md');
    expect(await skillCommand(['status', '--dir', dir])).toBe(0);
    expect(out.at(-1)).toContain('설치하지 않음');
    expect(await skillCommand(['install', '--dir', dir])).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('hq skill install로 만든 파일');
    expect(text).not.toContain('{{HQ}}');
    expect(text).toMatch(/HQ 명령: `node ".+\/packages\/cli\/dist\/main\.js"`/);
    expect(await skillCommand(['status', '--dir', dir])).toBe(0);
    expect(out.at(-1)).toContain('설치됨 (최신)');
    expect(await skillCommand(['install', '--dir', dir])).toBe(0);
    writeFileSync(file, '---\nname: hq\ndescription: 다른 것\n---\n');
    await expect(skillCommand(['install', '--dir', dir])).rejects.toThrow(/이미 다른 "hq" 스킬.*--force/);
    await expect(skillCommand(['uninstall', '--dir', dir])).rejects.toThrow(/이 앱이 설치한 스킬이 아니라/);
    expect(await skillCommand(['install', '--dir', dir, '--force'])).toBe(0);
    expect(await skillCommand(['uninstall', '--dir', dir])).toBe(0);
    expect(existsSync(path.join(dir, 'hq'))).toBe(false);
  });
});

describe('hq app', () => {
  it('앱에는 부른 쪽(Claude Code 세션·길드원)의 표시를 넘기지 않는다', () => {
    const env = appEnv({ PATH: 'p', HQ_HOME: 'h', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', claude_code_sse_port: '1', CLAUDE_CONFIG_DIR: 'c', HQ_GUILD_AGENT: 'design', ELECTRON_RUN_AS_NODE: '1' });
    expect(env).toEqual({ PATH: 'p', HQ_HOME: 'h', CLAUDE_CONFIG_DIR: 'c' });
  });

  it('길드원 안에서는 거절', async () => {
    process.env[GUILD_AGENT_ENV] = 'verify';
    await expect(appCommand([])).rejects.toThrow(/길드원\(verify 역할\) 안에서는 앱을 열 수 없습니다/);
  });
});
