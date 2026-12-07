#!/usr/bin/env node
// 서비스 서버: 시스템 Node에서 돌며 stdin/stdout JSON 줄로 화면 쪽(데스크톱 주 프로세스 등)과 주고받는다.
// 표준 출력은 프로토콜 전용이다. 다른 출력(console.log 등)은 표준 오류로 보낸다.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { CODEX_SANDBOX_SETTING_KEY, codexSandboxSelector, createAdapters } from '@hq/adapters';
import { appPaths, hiddenOnlyAppCapture, Store } from '@hq/core';
import type { MethodName, WireIn, WireOut } from './protocol/rpc.js';
import { createFakeAgents } from './fake-agents.js';
import { HqService } from './service.js';

const toErr = (...a: unknown[]) => process.stderr.write(`${a.map(String).join(' ')}\n`);
console.log = toErr;
console.info = toErr;
console.warn = toErr;

const send = (m: WireOut) => process.stdout.write(`${JSON.stringify(m)}\n`);
// 앱 버전은 띄운 쪽이 알려 준다 (없으면 이 패키지 버전)
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const version = process.env.HQ_APP_VERSION || pkg.version;

const paths = appPaths();
const store = Store.open(paths.db);
const fake = process.env.HQ_FAKE_AGENTS === '1';
// 숨긴 앱(점검·화면 보기)이면 직접 써 보기의 앱도 보이지 않는 데스크톱에서 띄우고, 감정의 앱 창 찍기도 보이는 화면에서 다시 띄우지 않는다
// (길드장 화면에 창을 띄우지 않게). HQ_QUIET만 있으면(점검의 --show) 길드장이 보겠다고 한 실행이라 보이는 화면에서 띄운다
const hidden = process.env.HQ_HIDDEN === '1';
// Codex 샌드박스는 길드 설정을 따른다. 점검에 몇 초 걸려서 시작할 때 미리 해 둔다 (실행이 기다리지 않게)
const codexSandbox = fake ? undefined : codexSandboxSelector({ setting: () => store.getSetting(CODEX_SANDBOX_SETTING_KEY) });
const service = new HqService({
  store,
  paths,
  adapters: codexSandbox ? createAdapters({ codex: { sandbox: codexSandbox }, agy: { appHome: paths.agentHome('agy') } }) : createFakeAgents(),
  ...(codexSandbox ? { codexSandbox } : {}),
  version,
  fakeAgents: fake,
  ...(hidden ? { engine: { tryOut: { hidden: true }, appWindow: hiddenOnlyAppCapture } } : {}),
  push: (push) => send({ push }),
});

let closing = false;
async function shutdown(code = 0): Promise<void> {
  if (closing) return;
  closing = true;
  try {
    await service.close();
  } finally {
    store.close();
    process.exit(code);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg: WireIn;
  try {
    msg = JSON.parse(line) as WireIn;
  } catch {
    toErr(`잘못된 요청: ${line.slice(0, 200)}`);
    return;
  }
  if ((msg.method as string) === 'app.shutdown') {
    send({ id: msg.id, result: { ok: true } });
    void shutdown(0);
    return;
  }
  service.call(msg.method as MethodName, msg.params as never).then(
    (result) => send({ id: msg.id, result: result ?? null }),
    (e: unknown) => send({ id: msg.id, error: e instanceof Error ? e.message : String(e) }),
  );
});
// 주 프로세스가 사라지면(파이프 닫힘) 진행 중인 실행을 중단하고 끝낸다. 다음에 열면 이어 간다
rl.on('close', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));

send({ ready: true });
// 끝나지 않은 의뢰는 Codex 샌드박스를 정한 뒤에 이어 간다 (실행이 그 자리에서 점검하느라 백엔드를 붙잡지 않게)
void (codexSandbox?.status() ?? Promise.resolve())
  .catch((e: unknown) => toErr(`Codex 샌드박스 점검 실패: ${e instanceof Error ? e.message : String(e)}`))
  .then(() => {
    if (closing) return;
    const resumed = service.resumeUnfinished();
    if (resumed.length) send({ push: { type: 'log', level: 'info', message: `끝나지 않은 실행 ${resumed.length}건을 이어 갑니다: ${resumed.join(', ')}` } });
    // 밖(hq submit)에서 붙인 의뢰 맡기
    service.watchHandoffs();
    service.watchPrs();
  });
