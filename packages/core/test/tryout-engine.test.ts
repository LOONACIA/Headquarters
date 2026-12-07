// 직접 써 보기 규칙은 엔진이 지킨다: 결재를 반영하거나 취소하기 전에 끈다 (화면이 무엇이든).
// 화면이 submitDecision을 바로 불러도 advance()가 머지 전에 끄고, decide()·cancel()은 받는 즉시 끈다.
import { existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { portInUse, type TryOutState } from '@hq/core';
import { FakeE2e } from '@hq/core/testing';
import { harness, SAMPLE, type Harness } from './harness.js';

const SERVE = `import http from 'node:http';
http.createServer((req, res) => res.end('ok')).listen(Number(process.argv[2]), '127.0.0.1');
`;

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

/** 최종 결재까지 가서 개발 서버를 띄운다 */
async function tryingOut(): Promise<{ h: Harness; runId: string; port: number; worktree: string }> {
  const port = await freePort();
  const h = harness({}, { devServer: { command: `node serve.mjs ${port}`, url: `http://127.0.0.1:${port}/` } }, { ...SAMPLE, 'serve.mjs': SERVE }, { e2e: new FakeE2e() });
  const run = h.engine.createRun('sample', '수량 세기');
  await h.engine.advance(run.id);
  h.engine.submitDecision(run.id, 'design', { action: 'approve' });
  expect((await h.engine.advance(run.id)).gate).toBe('final');
  await h.engine.startTryOut(run.id);
  for (let i = 0; i < 200 && h.engine.tryOut(run.id)?.status === 'starting'; i++) await new Promise((r) => setTimeout(r, 50));
  expect(h.engine.tryOut(run.id)?.status).toBe('running');
  expect(await portInUse(`http://127.0.0.1:${port}/`)).toBe(true);
  return { h, runId: run.id, port, worktree: h.store.getRun(run.id)!.worktreePath! };
}

async function settled(h: Harness, runId: string): Promise<TryOutState | null> {
  // 끄기는 비동기: 상태가 stopped가 되고 프로세스가 끝날 때까지
  for (let i = 0; i < 100 && h.engine.tryOut(runId)?.status !== 'stopped'; i++) await new Promise((r) => setTimeout(r, 50));
  return h.engine.tryOut(runId);
}

describe('엔진이 지키는 직접 써 보기 규칙', { timeout: 60_000 }, () => {
  it('화면이 submitDecision을 바로 불러도 advance()가 머지 전에 끄고 작업 폴더를 지운다', async () => {
    const { h, runId, port, worktree } = await tryingOut();
    try {
      h.engine.submitDecision(runId, 'final', { action: 'merge' });
      const r = await h.engine.advance(runId);
      expect(r.status).toBe('done');
      expect(await settled(h, runId)).toMatchObject({ status: 'stopped', reason: 'decided' });
      expect(await portInUse(`http://127.0.0.1:${port}/`)).toBe(false);
      expect(existsSync(worktree)).toBe(false);
    } finally {
      await h.engine.closeTryOuts();
    }
  });

  it('decide()는 결재하는 즉시 끄고(진행 차례 전), 결재한 뒤에는 다시 띄우지 않는다', async () => {
    const { h, runId, port } = await tryingOut();
    try {
      await h.engine.decide(runId, 'final', { action: 'merge' });
      expect(h.engine.tryOut(runId)).toMatchObject({ status: 'stopped', reason: 'decided' });
      expect(await portInUse(`http://127.0.0.1:${port}/`)).toBe(false);
      await expect(h.engine.startTryOut(runId)).rejects.toThrow(/결재를 처리하는 중/);
      expect((await h.engine.advance(runId)).status).toBe('done');
    } finally {
      await h.engine.closeTryOuts();
    }
  });

  it('받을 수 없는 결재면 끄지 않는다', async () => {
    const { h, runId } = await tryingOut();
    try {
      await expect(h.engine.decide(runId, 'final', { action: 'rework', feedback: ' ' })).rejects.toThrow(/고칠 점/);
      expect(h.engine.tryOut(runId)?.status).toBe('running');
    } finally {
      await h.engine.closeTryOuts();
    }
  });

  it('cancel()은 끈 뒤에 취소하고 작업 폴더를 지운다', async () => {
    const { h, runId, worktree } = await tryingOut();
    try {
      expect(await h.engine.cancel(runId)).toEqual({ state: 'cancelled' });
      expect(h.engine.tryOut(runId)).toMatchObject({ status: 'stopped', reason: 'cancelled' });
      expect(h.store.getRun(runId)!.status).toBe('cancelled');
      expect(existsSync(worktree)).toBe(false);
    } finally {
      await h.engine.closeTryOuts();
    }
  });
});
