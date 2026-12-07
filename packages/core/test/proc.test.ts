import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appEnv, AsyncQueue, cleanEnv, spawnLines } from '@hq/core';

const node = process.execPath;
const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'hq-proc-한글-'));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('cleanEnv', () => {
  it('API 키와 ORCA_*를 지우고 대소문자 무시로 덮어쓴다', () => {
    const env = cleanEnv({ ANTHROPIC_API_KEY: 'a', openai_api_key: 'b', ORCA_TERMINAL: 'x', Path: 'p', UserProfile: 'old' }, { USERPROFILE: 'new' });
    expect(env).toEqual({ Path: 'p', USERPROFILE: 'new' });
  });

  // 거래처 앱(앱 창 찍기, 직접 써 보기)이 Headquarters 자신이면: HQ_HIDDEN을 물려받으면 찍을 창을 숨기고,
  // HQ_HOME이 없으면 Electron이 APPDATA를 따르지 않아 길드장 앱의 데이터와 단일 실행 잠금을 쓴다 (잠금에 막히면 길드장 앱 창을 앞으로)
  it('appEnv: 거래처 앱의 앱 데이터 폴더와 HQ_HOME은 실행 전용 폴더로, 다른 HQ_*는 넘기지 않는다', () => {
    const d = path.join(os.tmpdir(), 'run');
    const env = appEnv(d, { HQ_HIDDEN: '1', hq_home: 'h', HQ_QUIET: '1', ANTHROPIC_API_KEY: 'a', HQX: 'k', Path: 'p', appdata: 'real' });
    expect(env).toEqual({ HQX: 'k', Path: 'p', APPDATA: path.join(d, 'Roaming'), LOCALAPPDATA: path.join(d, 'Local'), HQ_HOME: path.join(d, 'hq-home') });
  });
});

describe('AsyncQueue', () => {
  it('push 전에 기다리던 소비자도 받고, close 뒤에는 끝난다', async () => {
    const q = new AsyncQueue<number>();
    const got: number[] = [];
    const reading = (async () => {
      for await (const n of q) got.push(n);
    })();
    q.push(1);
    await Promise.resolve();
    q.push(2);
    q.close();
    q.push(3);
    await reading;
    expect(got).toEqual([1, 2]);
  });
});

describe('spawnLines', () => {
  it('한글이 청크 경계에서 잘려도 줄을 온전히 받고, 원본을 파일에 남긴다', async () => {
    const dir = tmp();
    // "가나다" 줄을 1바이트씩, 사이사이 쉬면서 보낸다 → 글자 중간에서 data 이벤트가 나뉜다
    const script = `
      const buf = Buffer.from('{"t":"가나다"}\\r\\n{"t":"라마"}\\n끝줄', 'utf8');
      (async () => { for (const b of buf) { process.stdout.write(Buffer.from([b])); await new Promise(r => setTimeout(r, 1)); } })();`;
    const lines: string[] = [];
    const p = spawnLines({ command: node, args: ['-e', script], cwd: dir, stdoutFile: path.join(dir, 'out', 'o.jsonl'), onLine: (l) => lines.push(l) });
    const exit = await p.exit;
    expect(exit.code).toBe(0);
    expect(lines).toEqual(['{"t":"가나다"}', '{"t":"라마"}', '끝줄']);
    expect(readFileSync(path.join(dir, 'out', 'o.jsonl'), 'utf8')).toBe('{"t":"가나다"}\r\n{"t":"라마"}\n끝줄');
  });

  it('stdin을 넘기고 stderr를 모은다', async () => {
    const dir = tmp();
    const script = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({got:s}));console.error('경고');process.exitCode=3});`;
    const lines: string[] = [];
    const exit = await spawnLines({ command: node, args: ['-e', script], cwd: dir, stdin: '프롬프트', stderrFile: path.join(dir, 'e.log'), onLine: (l) => lines.push(l) }).exit;
    expect(JSON.parse(lines[0] as string)).toEqual({ got: '프롬프트' });
    expect(exit.code).toBe(3);
    expect(exit.stderrTail).toContain('경고');
    expect(readFileSync(path.join(dir, 'e.log'), 'utf8')).toContain('경고');
  });

  it('줄 처리 예외는 경고로 모으고 계속한다', async () => {
    const exit = await spawnLines({ command: node, args: ['-e', 'console.log("a");console.log("b")'], cwd: tmp(), onLine: (l) => { if (l === 'a') throw new Error('bad'); } }).exit;
    expect(exit.warnings).toEqual(['줄 처리 오류: bad']);
  });

  it('없는 실행 파일 → spawnError', async () => {
    const exit = await spawnLines({ command: 'hq-no-such-binary', args: [], cwd: tmp() }).exit;
    expect(exit.spawnError).toMatch(/ENOENT/);
  });

  it('시간 제한: 손자 프로세스까지 종료한다', async () => {
    const dir = tmp();
    const pidFile = path.join(dir, 'gc.pid');
    const script = `
      const { spawn } = require('node:child_process');
      const g = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 600000)'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
      setInterval(() => {}, 1000);`;
    const exit = await spawnLines({ command: node, args: ['-e', script], cwd: dir, timeoutMs: 1500 }).exit;
    expect(exit.timedOut).toBe(true);
    expect(existsSync(pidFile)).toBe(true);
    const gpid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(gpid)).toBe(false);
  }, 20_000);

  it('cancel과 AbortSignal', async () => {
    const dir = tmp();
    const p = spawnLines({ command: node, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: dir });
    const exit = await p.cancel();
    expect(exit.cancelled).toBe(true);
    expect(await p.cancel()).toBe(exit); // 여러 번 불러도 된다

    const ac = new AbortController();
    const q = spawnLines({ command: node, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: dir, signal: ac.signal });
    setTimeout(() => ac.abort(), 200);
    expect((await q.exit).cancelled).toBe(true);
  }, 20_000);

  it('이미 끝난 signal이면 바로 취소된다', async () => {
    const exit = await spawnLines({ command: node, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: tmp(), signal: AbortSignal.abort() }).exit;
    expect(exit.cancelled).toBe(true);
  }, 20_000);

  it('cwd가 한글 경로여도 된다', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, '파일.txt'), '내용');
    const lines: string[] = [];
    await spawnLines({ command: node, args: ['-e', 'console.log(require("fs").readFileSync("파일.txt","utf8"))'], cwd: dir, onLine: (l) => lines.push(l) }).exit;
    expect(lines).toEqual(['내용']);
  });
});
