// 엔진 테스트용 가짜 E2E 드라이버. Chrome 없이 테스트 결과를 정한다.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { E2eCallOptions, E2eDriver, RunnerTestResult, SnapshotOutput } from '../e2e/driver.js';

export type FakeE2eHandler = (test: { id: string; code: string }, call: number) => { pass: boolean; error?: string; consoleErrors?: string[] };

export class FakeE2e implements E2eDriver {
  readonly snapshots: string[] = [];
  readonly runs: { url: string; tests: { id: string; code: string }[]; shotsDir: string }[] = [];

  constructor(
    private handler: FakeE2eHandler = () => ({ pass: true }),
    private readonly html = '<!doctype html><html><body><button id="remove">쿠폰 제거</button><strong id="total">0</strong></body></html>',
  ) {}

  setHandler(h: FakeE2eHandler): void {
    this.handler = h;
  }

  async snapshot(url: string, _o: E2eCallOptions & { maxChars: number }): Promise<SnapshotOutput> {
    this.snapshots.push(url);
    return { title: '가짜 화면', html: this.html, truncated: false, consoleErrors: [] };
  }

  async run(url: string, tests: readonly { id: string; code: string }[], o: E2eCallOptions & { shotsDir: string; testTimeoutMs: number }): Promise<RunnerTestResult[]> {
    this.runs.push({ url, tests: [...tests], shotsDir: o.shotsDir });
    const call = this.runs.length;
    mkdirSync(o.shotsDir, { recursive: true });
    return tests.map((t) => {
      const r = this.handler(t, call);
      const screenshot = path.join(o.shotsDir, `${t.id}.png`);
      writeFileSync(screenshot, 'fake-png');
      return { id: t.id, pass: r.pass, error: r.pass ? null : (r.error ?? 'AssertionError: 값이 다름'), durationMs: 5, screenshot, consoleErrors: r.consoleErrors ?? [], logs: [] };
    });
  }
}
