import { randomBytes } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { servePipe } from '../src/pipe-hub.js';

const TOKEN = 'a'.repeat(48);
const servers: net.Server[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(() => r(null)));
});

async function hub() {
  const name = `hq-test-${randomBytes(6).toString('hex')}`;
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  const server = net.createServer();
  servers.push(server);
  const h = servePipe(server, {
    token: TOKEN,
    version: '1',
    log: () => {},
    onMessage: (conn, msg) => conn.write({ id: msg.id, result: 'ok' }),
  });
  await new Promise<void>((r) => server.listen(pipe, () => r()));
  return { pipe, ...h };
}

/** 줄들을 보내고 받은 줄을 모은다 */
async function client(pipe: string, lines: string[]) {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect(pipe);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
  socket.setEncoding('utf8');
  let buf = '';
  socket.on('data', (d) => (buf += d));
  socket.on('error', () => {});
  const closed = new Promise<true>((r) => socket.once('close', () => r(true)));
  for (const l of lines) socket.write(`${l}\n`);
  return {
    received: () => buf.split('\n').filter(Boolean),
    closed: (ms = 3_000) => Promise.race([closed, new Promise<false>((r) => setTimeout(() => r(false), ms))]),
    end: () => socket.end(),
  };
}

describe('엔진 파이프의 인사 (Everyone이 읽는 파이프라 보안 경계)', () => {
  it('인사를 마치지 않은 연결은 응답도 알림도 받지 못하고 끊기며, 그래도 엔진은 계속 받는다', async () => {
    const h = await hub();
    const request = JSON.stringify({ id: 1, method: 'runs.list', params: {} });
    const bad = [
      request, // 인사 없이 요청
      '{"hello":null}',
      '{"hello":"x"}',
      '{"hello":{}}',
      '[]',
      '"str"',
      'not json',
      JSON.stringify({ hello: { token: 'b'.repeat(48), version: '1' } }), // 같은 길이의 틀린 토큰
      JSON.stringify({ hello: { token: '가'.repeat(48), version: '1' } }), // 글자 수는 같고 바이트 수가 다른 토큰
      JSON.stringify({ hello: { token: TOKEN.slice(1), version: '1' } }),
    ];
    // 아무것도 보내지 않은 연결도 알림을 받으면 안 된다
    const silent = await client(h.pipe, []);
    for (const first of bad) {
      const c = await client(h.pipe, [first, request]);
      h.broadcast({ push: { type: 'log', message: first } });
      expect(await c.closed(), first).toBe(true);
      expect(c.received(), first).toEqual([]);
    }
    const good = await client(h.pipe, [JSON.stringify({ hello: { token: TOKEN, version: '1' } }), request]);
    await expect.poll(() => good.received().length).toBe(2);
    h.broadcast({ push: { type: 'log', message: 'after' } });
    await expect.poll(() => good.received().length).toBe(3);
    expect(good.received().map((l) => JSON.parse(l))).toEqual([{ ready: true }, { id: 1, result: 'ok' }, { push: { type: 'log', message: 'after' } }]);
    await new Promise((r) => setTimeout(r, 200));
    expect(silent.received()).toEqual([]);
    expect(await good.closed(100)).toBe(false);
    good.end();
    silent.end();
  }, 30_000);
});
