// 데스크톱 앱 E2E 러너: 앱과 분리된 Node 프로세스에서 돈다 (runner.ts와 같은 까닭: 검증자가 쓴 코드를 시간 제한을 두고 돌린다).
// 앱은 엔진(desktop.ts)이 작업 개체 안에서 숨은 데스크톱에 띄워 두고, 이 러너는 UI Automation 도우미(uia-helper.ts)를 띄워 그 앱 창에 붙는다.
// 러너 하나가 앱 하나를 맡는다: 첫 화면 뜨기(snapshot) 또는 테스트 하나(run).
//
// stdin: DesktopRunnerInput(JSON). stdout 마지막 줄: `HQ_RESULT <JSON>`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import vm from 'node:vm';
// 타입만 가져온다: 이 파일을 Node 타입 제거로 소스 그대로 실행할 수 있게 (상대 경로 .js를 .ts로 찾지 못함)
import type { DesktopRunnerInput, DesktopSnapshotOutput, RunnerTestResult } from './protocol.js';

/** protocol.ts의 RESULT_MARKER, ATTACH_FAILED와 같아야 한다 */
const RESULT_MARKER = 'HQ_RESULT ';
const ATTACH_FAILED = '앱 창을 잡지 못했습니다: ';

const MAX_LIST = 20;
const MAX_TEXT = 1_500;
/** WPF 테스트 뒤에 남기는 UIA 트리 글 길이 */
const TREE_AFTER_TEST = 6_000;
/** 첫 화면 뜨기: 창이 생긴 뒤 주 창을 다시 고르기까지 (window.ts와 같음), 트리가 멈추기를 기다리는 최대 시간 (desktop.ts의 시간 제한 "창 기다림 + 60초" 안) */
const SNAPSHOT_SETTLE = 2_000;
const SNAPSHOT_STABLE_MAX = 5_000;
const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 도우미가 거절한 요청 (요소를 못 찾음, 누를 수 없는 요소 등). 테스트 오류 이름으로 보인다 */
class UiaError extends Error {
  override name = 'UiaError';
}

type Reply = { ok: boolean; error?: string; [k: string]: unknown };

/** UIA 도우미: JSON 한 줄 요청, JSON 한 줄 응답 (id로 짝을 짓는다) */
class Helper {
  readonly #p;
  readonly #waiting = new Map<number, (r: Reply) => void>();
  #n = 0;
  #dead: string | null = null;
  #err = '';

  constructor(exe: string) {
    this.#p = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    readline.createInterface({ input: this.#p.stdout }).on('line', (l) => {
      let m: Reply & { id?: number };
      try {
        m = JSON.parse(l) as Reply & { id?: number };
      } catch {
        return;
      }
      const f = m.id === undefined ? undefined : this.#waiting.get(m.id);
      if (f && m.id !== undefined) {
        this.#waiting.delete(m.id);
        f(m);
      }
    });
    this.#p.stderr.setEncoding('utf8').on('data', (d: string) => (this.#err = (this.#err + d).slice(-2_000)));
    this.#p.stdin.on('error', () => {});
    const die = (why: string) => {
      this.#dead ??= why;
      for (const f of this.#waiting.values()) f({ ok: false, error: why });
      this.#waiting.clear();
    };
    this.#p.on('error', (e) => die(`UI Automation 도우미를 띄우지 못했습니다: ${e.message}`));
    this.#p.on('close', (code) => die(`UI Automation 도우미가 끝났습니다 (종료 코드 ${code})${this.#err.trim() ? `: ${this.#err.trim().slice(-500)}` : ''}`));
  }

  async call(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.#dead) throw new Error(this.#dead);
    const id = ++this.#n;
    const r = await new Promise<Reply>((resolve) => {
      this.#waiting.set(id, resolve);
      this.#p.stdin.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
    if (!r.ok) throw new UiaError(String(r.error ?? '알 수 없는 오류'));
    const { ok: _ok, id: _id, ...rest } = r;
    return rest;
  }

  close(): void {
    this.#p.stdin.end();
    // 막힌 요청(모달 대화 상자 등)이 있어도 기다리지 않는다
    setTimeout(() => this.#p.kill(), 2_000).unref();
  }
}

/**
 * 테스트 코드에 넘기는 assert: runner.ts와 같다. 테스트 코드는 vm 컨텍스트(다른 realm)에서 돌아
 * 코드 안의 `[]`·`{}`와 러너가 돌려준 배열·객체의 프로토타입이 다르다. 깊은 비교 전에 두 값을 이 realm으로 복사한다
 */
function realmSafeAssert(): typeof assert {
  const here = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    try {
      return structuredClone(v);
    } catch {
      return v;
    }
  };
  const safe = ((value: unknown, message?: string | Error) => assert(value, message)) as typeof assert;
  Object.assign(safe, assert);
  const target = safe as unknown as Record<string, unknown>;
  for (const k of ['deepEqual', 'deepStrictEqual', 'notDeepEqual', 'notDeepStrictEqual', 'partialDeepStrictEqual']) {
    const f = (assert as unknown as Record<string, unknown>)[k];
    if (typeof f === 'function') target[k] = (a: unknown, b: unknown, m?: unknown) => (f as (...x: unknown[]) => void)(here(a), here(b), m);
  }
  return safe;
}

type Sel = string | { id?: string; name?: string; nameContains?: string; type?: string; window?: string; index?: number };
type Wait = { timeoutMs?: number };

/** 테스트 코드가 쓰는 app. 선택자(sel)는 AutomationId 문자열이거나 {id, name, nameContains, type, window, index} */
function appApi(h: Helper, shot: (name: string) => string) {
  const wait = (o: Wait | undefined, fallback?: number) => (o?.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : fallback !== undefined ? { timeoutMs: fallback } : {});
  return Object.freeze({
    find: (sel: Sel, o?: Wait) => h.call('find', { sel, ...wait(o) }),
    waitFor: (sel: Sel, o?: Wait) => h.call('find', { sel, ...wait(o, 10_000) }),
    waitGone: async (sel: Sel, o?: Wait) => void (await h.call('gone', { sel, ...wait(o) })),
    count: async (sel: Sel) => (await h.call('count', { sel })).count as number,
    exists: async (sel: Sel) => ((await h.call('count', { sel })).count as number) > 0,
    text: async (sel: Sel, o?: Wait) => (await h.call('text', { sel, ...wait(o) })).text as string,
    click: async (sel: Sel, o?: Wait) => void (await h.call('click', { sel, ...wait(o) })),
    fill: async (sel: Sel, text: string, o?: Wait) => void (await h.call('fill', { sel, text: String(text), ...wait(o) })),
    select: async (sel: Sel, option: string, o?: Wait) => (await h.call('select', { sel, option: String(option), ...wait(o) })).text as string,
    check: async (sel: Sel, on = true, o?: Wait) => void (await h.call('check', { sel, on: !!on, ...wait(o) })),
    press: async (key: string, sel?: Sel) => void (await h.call('press', { key: String(key), ...(sel !== undefined ? { sel } : {}) })),
    dialog: (o?: Wait) => h.call('dialog', wait(o)),
    windows: async () => (await h.call('windows')).windows as Record<string, unknown>[],
    close: async (window?: string) => void (await h.call('close', window ? { window } : {})),
    tree: async () => (await h.call('tree', { maxChars: 20_000 })).text as string,
    screenshot: async (name: string) => void (await h.call('shot', { file: shot(name) })),
  });
}

/** settleMs: 창이 생긴 뒤 그만큼 기다려 주 창을 다시 고른다 (첫 화면 뜨기. 시작 화면 뒤 주 창) */
async function attach(h: Helper, input: DesktopRunnerInput, settleMs = 0): Promise<Record<string, unknown>> {
  try {
    return await h.call('attach', { job: input.app.job, desktop: input.app.desktop ?? '', launcherPid: input.app.launcherPid, timeoutMs: input.windowTimeoutMs, settleMs });
  } catch (e) {
    throw new Error(`${ATTACH_FAILED}${(e as Error).message}`);
  }
}

async function snapshot(input: Extract<DesktopRunnerInput, { mode: 'snapshot' }>): Promise<DesktopSnapshotOutput | { attachError: string }> {
  const h = new Helper(input.helper);
  try {
    let a: Record<string, unknown>;
    try {
      a = await attach(h, input, SNAPSHOT_SETTLE);
    } catch (e) {
      return { attachError: (e as Error).message.slice(ATTACH_FAILED.length) };
    }
    // 첫 화면이 다 그려질 때까지 (불러오는 중 화면을 뜨지 않게): 트리가 0.5초 사이에 바뀌지 않으면. 늘 바뀌는 화면(시계 등)은 끝에 뜬 것
    let t = await h.call('tree', { maxChars: input.maxChars });
    for (const end = Date.now() + SNAPSHOT_STABLE_MAX; Date.now() < end; ) {
      await new Promise((r) => setTimeout(r, 500));
      const again = await h.call('tree', { maxChars: input.maxChars });
      const same = again.text === t.text;
      t = again;
      if (same) break;
    }
    let screenshot: string | null = null;
    try {
      mkdirSync(path.dirname(input.shotFile), { recursive: true });
      await h.call('shot', { file: input.shotFile });
      screenshot = input.shotFile;
    } catch {
      // 그림을 못 찍어도 트리로 테스트를 쓸 수 있다
    }
    // 기다리는 동안 주 창이 바뀌었을 수 있다 (시작 화면이 닫힘): 트리·그림과 같은 지금의 주 창
    let main: Record<string, unknown> = a;
    try {
      main = ((await h.call('windows')).windows as Record<string, unknown>[]).find((w) => w.main === true) ?? a;
    } catch {
      // 트리는 떴으니 붙을 때의 창 정보로
    }
    return {
      title: String(main.title ?? ''),
      width: Number(main.width ?? 0),
      height: Number(main.height ?? 0),
      readyMs: Number(a.readyMs ?? 0),
      tree: String(t.text ?? ''),
      truncated: t.truncated === true,
      screenshot,
      wpf: main.wpf === true,
    };
  } finally {
    h.close();
  }
}

async function runTest(input: Extract<DesktopRunnerInput, { mode: 'run' }>): Promise<RunnerTestResult> {
  mkdirSync(input.shotsDir, { recursive: true });
  const t = input.test;
  const logs: string[] = [];
  const h = new Helper(input.helper);
  const t0 = Date.now();
  let error: string | null = null;
  let attached = false;
  let wpf = false;
  // 테스트가 await하지 않은 호출의 실패: 러너가 죽어 다른 테스트 결과까지 잃지 않게 이 테스트의 오류로 남긴다
  let stray: unknown;
  let strayed = false;
  const onStray = (e: unknown) => {
    if (!strayed) [stray, strayed] = [e, true];
  };
  process.on('unhandledRejection', onStray);
  process.on('uncaughtException', onStray);
  try {
    wpf = (await attach(h, input)).wpf === true;
    attached = true;
    let shots = 0;
    const app = appApi(h, (name) => path.join(input.shotsDir, `${t.id}-${++shots}-${String(name).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40)}.png`));
    const testAssert = realmSafeAssert();
    // 테스트 코드에는 app, assert, 타이머, console만 보인다 (process, require, import()는 없음)
    const sandbox = vm.createContext({
      app,
      assert: testAssert,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      console: { log: (...a: unknown[]) => logs.length < MAX_LIST && logs.push(clip(a.map(String).join(' '), 300)) },
    });
    const fn = vm.runInContext(`(async function (app, assert) {\n${t.code}\n})`, sandbox, { filename: `${t.id}.js`, timeout: 1_000 }) as (a: typeof app, b: typeof assert) => Promise<void>;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      fn(app, testAssert),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`테스트 시간 초과 (${input.testTimeoutMs}ms)`)), input.testTimeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
  } catch (e) {
    const err = e as { name?: string; message?: string };
    error = attached ? clip(`${err?.name ?? 'Error'}: ${String(err?.message ?? e)}`) : clip(String(err?.message ?? e));
  }
  const durationMs = Date.now() - t0;
  let screenshot: string | null = null;
  if (attached) {
    // 테스트가 끝난 직후의 주 창 (앱이 끝났거나 창을 닫았으면 없음)
    const file = path.join(input.shotsDir, `${t.id}.png`);
    try {
      const s = await Promise.race([h.call('shot', { file }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('시간 초과')), 10_000).unref())]);
      screenshot = file;
      // 붙을 때의 창이 시작 화면(WPF가 아님)이었어도 테스트 뒤의 주 창이 WPF면 그림이 비어 있다
      if (s.wpf === true) wpf = true;
    } catch {
      // 스크린샷 실패는 결과에 영향 없음
    }
  }
  // WPF는 숨은 데스크톱에서 그림이 비므로 판정할 때 볼 화면 글을 남긴다
  let uiTree: string | undefined;
  if (attached && wpf) {
    try {
      const r = await Promise.race([h.call('tree', { maxChars: TREE_AFTER_TEST }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('시간 초과')), 10_000).unref())]);
      uiTree = `${String(r.text ?? '')}${r.truncated === true ? '\n(길어서 뒷부분을 잘랐습니다)' : ''}`;
    } catch {
      // 없어도 결과에 영향 없음
    }
  }
  // 거부는 다음 틱에 알려진다. 그림·트리를 뜨는 동안 끝난 것까지 본다 (아직 답이 없는 호출은 보지 않음)
  await new Promise((r) => setImmediate(r));
  if (error === null && strayed) {
    const err = stray as { name?: string; message?: string };
    error = clip(`${err?.name ?? 'Error'}: ${String(err?.message ?? stray)} (await하지 않은 호출에서 남)`);
  }
  h.close();
  return { id: t.id, pass: error === null, error, durationMs, screenshot, consoleErrors: [], logs, ...(uiTree ? { uiTree } : {}) };
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as DesktopRunnerInput;
  const out = input.mode === 'snapshot' ? await snapshot(input) : await runTest(input);
  process.stdout.write(`\n${RESULT_MARKER}${JSON.stringify(out)}\n`);
  // 도우미가 늦게 끝나도 기다리지 않는다
  process.exit(0);
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  process.exit(1);
});
