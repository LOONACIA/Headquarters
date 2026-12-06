// 같은 포트의 개발 서버 차례: 같은 거래처의 의뢰 여럿이 함께 감정할 때 늦게 온 쪽은 기다린다
import { describe, expect, it } from 'vitest';
import { acquireDevServerPort } from '../src/e2e/devserver.js';

const tick = () => new Promise((r) => setTimeout(r, 10));

describe('개발 서버 차례', () => {
  it('같은 포트는 앞 사용이 끝날 때까지 기다리고, 다른 포트는 기다리지 않는다', async () => {
    const waits: string[] = [];
    const first = await acquireDevServerPort('http://localhost:47111/', { onWait: () => waits.push('first') });
    const other = await acquireDevServerPort('http://127.0.0.1:47112/', { onWait: () => waits.push('other') });
    let secondGot = false;
    const second = acquireDevServerPort('http://127.0.0.1:47111/app', { onWait: () => waits.push('second') }).then((release) => {
      secondGot = true;
      return release;
    });
    await tick();
    expect(waits).toEqual(['second']);
    expect(secondGot).toBe(false);
    first();
    first(); // 두 번 불러도 한 번만 돌려준다
    const releaseSecond = await second;
    expect(secondGot).toBe(true);
    releaseSecond();
    other();
    // 모두 돌려준 뒤에는 바로 얻는다
    const again = await acquireDevServerPort('http://localhost:47111/', { onWait: () => waits.push('again') });
    again();
    expect(waits).toEqual(['second']);
  });

  it('기다리다 중단하면 AbortError, 뒤에 줄 선 쪽은 앞 사용이 끝나면 지나간다', async () => {
    const first = await acquireDevServerPort('http://localhost:47113/');
    const ac = new AbortController();
    const second = acquireDevServerPort('http://localhost:47113/', { signal: ac.signal });
    let thirdGot = false;
    const third = acquireDevServerPort('http://localhost:47113/').then((release) => {
      thirdGot = true;
      return release;
    });
    ac.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    await tick();
    expect(thirdGot).toBe(false);
    first();
    (await third)();
    expect(thirdGot).toBe(true);
    // 이미 중단된 신호로 부르면 앞 사용이 있을 때 바로 AbortError
    const holder = await acquireDevServerPort('http://localhost:47113/');
    const done = new AbortController();
    done.abort();
    await expect(acquireDevServerPort('http://localhost:47113/', { signal: done.signal })).rejects.toMatchObject({ name: 'AbortError' });
    holder();
    (await acquireDevServerPort('http://localhost:47113/'))();
  });
});
