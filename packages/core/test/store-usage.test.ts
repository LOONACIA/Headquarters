// 세션을 이어 간 호출의 토큰: 에이전트가 세션 누계를 주면(Codex exec resume) 같은 세션의 앞 호출 몫을 빼고 이 호출의 몫만 남긴다.
// 화면과 장부는 호출 기록을 더해 보이므로, 같은 세션의 기록을 더하면 그 세션이 마지막으로 알린 누계와 같아야 한다
import { parseProjectConfig, Store } from '@hq/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('세션 누계로 온 토큰', () => {
  let store: Store;
  const config = parseProjectConfig({ checks: [] });

  beforeEach(() => {
    store = Store.open(':memory:');
    store.insertProject({ id: 'p', name: 'p', repoPath: 'p', defaultBranch: 'main', config });
    store.insertRun({ id: 'r', projectId: 'p', goal: 'g', config });
  });

  afterEach(() => store.close());

  const begin = (session: string, resumed: boolean) => {
    const stage = store.startStage('r', 'implement', 1);
    const id = store.startAttempt({ stageId: stage.id, runId: 'r', agent: 'codex', role: 'implement', isolation: {}, logDir: 'l', promptFile: 'p', resumedSession: resumed });
    store.setAttemptProcess(id, { sessionId: session });
    return id;
  };
  const sumOf = (session: string) =>
    store
      .listAttempts('r')
      .filter((a) => a.sessionId === session)
      .reduce((t, a) => ({ i: t.i + (a.inputTokens ?? 0), c: t.c + (a.cachedInputTokens ?? 0), o: t.o + (a.outputTokens ?? 0) }), { i: 0, c: 0, o: 0 });

  it('같은 세션의 호출을 더하면 마지막 누계와 같다 (끊겨 usage를 못 남긴 호출의 몫은 다음 호출에 붙는다)', () => {
    // 녹화(s9b-codex-iso, …-resume)의 값: 같은 일을 이어 간 세션에 다시 시킴
    store.endAttempt(begin('s1', false), { outcome: 'ok', usage: { inputTokens: 32694, cachedInputTokens: 16256, outputTokens: 482 }, durationMs: 1 });
    store.endAttempt(begin('s1', true), { outcome: 'limit', durationMs: 1 });
    const resumed = begin('s1', true);
    store.endAttempt(resumed, { outcome: 'ok', sessionId: 's1', usage: { inputTokens: 67469, cachedInputTokens: 50048, outputTokens: 963, sessionTotal: true }, durationMs: 1 });
    // 다른 세션은 빼지 않는다
    store.endAttempt(begin('s2', false), { outcome: 'ok', usage: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 10 }, durationMs: 1 });

    expect(sumOf('s1')).toEqual({ i: 67469, c: 50048, o: 963 });
    const own = store.listAttempts('r').find((a) => a.id === resumed);
    expect([own?.inputTokens, own?.cachedInputTokens, own?.outputTokens]).toEqual([34775, 33792, 481]);
    expect(sumOf('s2')).toEqual({ i: 1000, c: 0, o: 10 });
  });

  it('누계가 아닌 usage는 그대로 남긴다 (Claude·Antigravity, 새 세션)', () => {
    store.endAttempt(begin('s1', false), { outcome: 'ok', usage: { inputTokens: 500, cachedInputTokens: 100, outputTokens: 50 }, durationMs: 1 });
    store.endAttempt(begin('s1', true), { outcome: 'ok', usage: { inputTokens: 700, cachedInputTokens: 300, outputTokens: 70 }, durationMs: 1 });
    expect(sumOf('s1')).toEqual({ i: 1200, c: 400, o: 120 });
  });
});
