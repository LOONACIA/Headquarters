// 엔진 테스트 공용 도구: 한글 경로 임시 저장소 + 가짜 에이전트 3종
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach } from 'vitest';
import {
  appPaths,
  Engine,
  parseProjectConfig,
  Store,
  type AgentRunRequest,
  type DesignOutput,
  type AppWindowDriver,
  type E2eDriver,
  type PrDriver,
  type HqEvent,
  type ImplementOutput,
  type ProjectConfig,
  type VerifyOutput,
} from '@hq/core';
import { FakeAdapter, makeTempRepo, type FakeHandler, type TempRepo } from '@hq/core/testing';

export const SAMPLE: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'cart', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2),
  'src/cart.js': 'export function total(items) {\n  return items.reduce((s, i) => s + i.price * i.qty, 0);\n}\n',
  'test/cart.test.js':
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\n\ntest('total', () => {\n  assert.equal(total([{ price: 2, qty: 3 }]), 6);\n});\n",
  'AGENTS.md': '# 지침\n\n테스트는 node --test로 실행합니다.\n',
};

export const DESIGN: DesignOutput = {
  slug: 'item-count',
  branchPrefix: null,
  specMarkdown: '# 상품 개수\n\n## 목표\n\n장바구니의 전체 수량을 돌려주는 `itemCount`를 추가한다.\n',
  criteria: [
    { id: 'AC-1', desc: 'itemCount(items)는 qty 합계를 돌려준다', verify: 'test', step: 1 },
    { id: 'AC-2', desc: '기존 total 동작은 바뀌지 않는다', verify: 'review', step: 1 },
  ],
  steps: [],
  splitReason: '',
  openQuestions: [],
  commit: { title: 'feat(cart): 장바구니 상품 개수', recordPrefix: 'chore(hq):', language: 'ko', guide: '`type(scope): 메시지` 형식, 메시지는 한국어. 예: `feat(cart): itemCount 추가`' },
};

export const IMPLEMENTED: ImplementOutput = {
  summary: 'itemCount 추가',
  commitTitle: 'feat(cart): itemCount 추가',
  commitBody: '장바구니 전체 수량을 돌려주는 itemCount를 추가했습니다.',
  filesChanged: ['src/cart.js', 'test/cart.test.js'],
  testsAdded: ['test/cart.test.js'],
  commandsRun: ['npm.cmd test'],
  criteria: [
    { id: 'AC-1', status: 'done', note: '' },
    { id: 'AC-2', status: 'done', note: '' },
  ],
  concerns: [],
};

export const PASS: VerifyOutput = {
  results: [
    { id: 'AC-1', verdict: 'pass', defect: 'none', reason: '테스트가 있음', evidence: ['test/cart.test.js'] },
    { id: 'AC-2', verdict: 'pass', defect: 'none', reason: 'total은 그대로', evidence: ['src/cart.js'] },
  ],
  notes: '',
};

/** Codex가 하는 일: itemCount와 테스트 추가 */
export function implementItemCount(req: AgentRunRequest): void {
  const cart = path.join(req.cwd, 'src', 'cart.js');
  // 재시도에서 다시 불려도 같은 결과 (이미 구현했으면 그대로)
  if (readFileSync(cart, 'utf8').includes('itemCount')) return;
  writeFileSync(cart, `${readFileSync(cart, 'utf8')}\nexport function itemCount(items) {\n  return items.reduce((s, i) => s + i.qty, 0);\n}\n`);
  const t = path.join(req.cwd, 'test', 'cart.test.js');
  writeFileSync(
    t,
    readFileSync(t, 'utf8').replace("import { total } from '../src/cart.js';", "import { itemCount, total } from '../src/cart.js';") +
      "\ntest('itemCount', () => {\n  assert.equal(itemCount([{ price: 1, qty: 2 }, { price: 5, qty: 3 }]), 5);\n});\n",
  );
}

export interface Harness {
  t: TempRepo;
  store: Store;
  engine: Engine;
  claude: FakeAdapter;
  codex: FakeAdapter;
  agy: FakeAdapter;
  events: HqEvent[];
  reopen(): Engine;
}

const open: Harness[] = [];

export function harness(
  handlers: { design?: FakeHandler; implement?: FakeHandler; verify?: FakeHandler } = {},
  config: Partial<ProjectConfig> = {},
  files: Record<string, string> = SAMPLE,
  extra: { e2e?: E2eDriver; pr?: PrDriver; appWindow?: AppWindowDriver } = {},
): Harness {
  const t = makeTempRepo(files);
  const dbFile = path.join(t.hqHome, 'hq.db');
  let store = Store.open(dbFile);
  const paths = appPaths(t.hqHome);
  const claude = new FakeAdapter('claude-code', handlers.design ?? ((req) => ({ structured: DESIGN, events: [{ type: 'activity', activity: 'reading', detail: `Read ${path.join(req.cwd, 'src', 'cart.js')}` }] })));
  const codex = new FakeAdapter(
    'codex',
    handlers.implement ??
      (() => ({
        structured: IMPLEMENTED,
        act: implementItemCount,
        events: [
          { type: 'tool', name: 'command', status: 'started', activity: 'testing', detail: 'npm.cmd test' },
          { type: 'tool', name: 'file_change', status: 'started', activity: 'editing', detail: 'src/cart.js' },
          { type: 'file_change', paths: ['src/cart.js'] },
          { type: 'message', text: '구현을 마쳤습니다.' },
          { type: 'message', text: '{"summary":"itemCount 추가"}' },
        ],
      })),
  );
  const agy = new FakeAdapter('antigravity', handlers.verify ?? (() => ({ structured: PASS })));
  const adapters = { 'claude-code': claude, codex, antigravity: agy };
  store.insertProject({
    id: 'sample',
    name: 'sample',
    repoPath: t.repo,
    defaultBranch: 'main',
    config: parseProjectConfig({ checks: [{ name: 'test', command: 'node --test' }], ...config }),
  });
  const events: HqEvent[] = [];
  const make = () => {
    const engine = new Engine({ store, adapters, paths, isAlive: (pid) => pid === process.pid, ...(extra.e2e ? { e2e: extra.e2e } : {}), ...(extra.pr ? { pr: extra.pr } : {}), ...(extra.appWindow ? { appWindow: extra.appWindow } : {}) });
    engine.onEvent((e) => events.push(e.event));
    return engine;
  };
  const h: Harness = {
    t,
    store,
    engine: make(),
    claude,
    codex,
    agy,
    events,
    reopen: () => {
      store.close();
      store = Store.open(dbFile);
      h.store = store;
      h.engine = make();
      return h.engine;
    },
  };
  open.push(h);
  return h;
}

afterEach(() => {
  for (const x of open.splice(0)) {
    x.store.close();
    x.t.cleanup();
  }
});

export function summarize(events: HqEvent[]): string[] {
  return events.flatMap((e) => {
    switch (e.type) {
      case 'run.status':
        return [`status:${e.status}`];
      case 'stage.started':
        return [`start:${e.stage}`];
      case 'stage.ended':
        return [`end:${e.stage}:${e.outcome}`];
      case 'gate.waiting':
        return [`gate:${e.gate}`];
      case 'gate.decided':
        return [`decided:${e.gate}:${e.action}`];
      case 'artifact.handoff':
        return [`handoff:${e.artifact}:${e.from}>${e.to}`];
      case 'check.result':
        return [`${e.baseline ? 'baseline' : 'check'}:${e.name}:${e.passed}`];
      case 'verify.result':
        return [`verify:${e.pass}/${e.fail}/${e.blocked}`];
      default:
        return [];
    }
  });
}

