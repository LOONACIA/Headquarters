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

async function hub(onScreens?: (screens: number[]) => void) {
  const name = `hq-test-${randomBytes(6).toString('hex')}`;
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  const server = net.createServer();
  servers.push(server);
  const h = servePipe(server, {
    token: TOKEN,
    version: '1',
    log: () => {},
    onMessage: (conn, msg) => conn.write({ id: msg.id, result: 'ok' }),
    ...(onScreens ? { onScreens } : {}),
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

describe('붙은 화면 (떼어 돈 엔진이 스스로 끝나기·알림을 정함)', () => {
  it('인사를 마치고 pid를 준 연결만 화면이고, 끊기면 빠진다', async () => {
    const seen: number[][] = [];
    const h = await hub((s) => seen.push(s));
    const hello = (screen: unknown, token = TOKEN) => JSON.stringify({ hello: { token, version: '1', screen } });
    // 토큰이 틀리면 pid를 줘도 화면이 아니다
    const wrong = await client(h.pipe, [hello(111, 'b'.repeat(48))]);
    expect(await wrong.closed()).toBe(true);
    // pid가 아닌 값은 화면이 아닌 연결 (요청은 할 수 있음). 인사는 첫 줄만 보므로 값마다 연결을 따로
    const odd = await Promise.all(['222', -1, 0, 1.5, 2 ** 53, null].map((v) => client(h.pipe, [hello(v)])));
    const plain = await client(h.pipe, [JSON.stringify({ hello: { token: TOKEN, version: '1' } })]);
    const a = await client(h.pipe, [hello(333)]);
    const b = await client(h.pipe, [hello(444)]);
    await expect.poll(() => [...odd, plain, a, b].every((c) => c.received().length === 1)).toBe(true);
    expect(h.screens().sort()).toEqual([333, 444]);
    a.end();
    await expect.poll(() => h.screens()).toEqual([444]);
    b.end();
    await expect.poll(() => h.screens()).toEqual([]);
    expect(seen.at(-1)).toEqual([]);
    expect(seen.flat().every((pid) => pid === 333 || pid === 444)).toBe(true);
    for (const c of odd) c.end();
    plain.end();
  }, 30_000);
});

describe('붙은 트레이 (설계 결정 60: 트레이가 붙은 엔진은 끄기를 누를 때까지 산다)', () => {
  it('인사에 pid를 준 트레이는 화면으로 세지 않고, pid가 아닌 값은 트레이가 아니며, 끊기면 빠진다', async () => {
    const seen: number[][] = [];
    const h = await hub((s) => seen.push(s));
    const hello = (tray: unknown, token = TOKEN, extra: object = {}) => JSON.stringify({ hello: { token, version: '1', tray, ...extra } });
    const wrong = await client(h.pipe, [hello(111, 'b'.repeat(48))]);
    expect(await wrong.closed()).toBe(true);
    const odd = await Promise.all(['222', -1, 0, 1.5, 2 ** 53, null].map((v) => client(h.pipe, [hello(v)])));
    const t = await client(h.pipe, [hello(555)]);
    // 화면이라고도 하면 화면 (트레이로 세어 엔진이 화면 없이 사는 일이 없게)
    const both = await client(h.pipe, [hello(666, TOKEN, { screen: 777 })]);
    await expect.poll(() => [...odd, t, both].every((c) => c.received().length === 1)).toBe(true);
    expect(h.trays()).toEqual([555]);
    expect(h.screens()).toEqual([777]);
    t.end();
    await expect.poll(() => h.trays()).toEqual([]);
    expect(seen.flat().every((pid) => pid === 777)).toBe(true);
    for (const c of odd) c.end();
    both.end();
  }, 30_000);
});
