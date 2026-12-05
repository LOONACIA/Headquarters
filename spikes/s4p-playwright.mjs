// S4-P: Playwright 방식 E2E 검증의 전체 흐름.
//  1) 앱이 개발 서버(데모)를 띄운다.
//  2) 검증자(agy, 읽기 전용)가 E2E 기준별 Playwright 테스트 본문을 구조화 출력으로 낸다.
//  3) 앱이 별도 프로세스(s4p-runner.mjs)에서 테스트를 실행하고 스크린샷을 모은다.
//  4) 같은 검증자 대화를 이어서(--conversation) 실행 결과를 주고, 기준별 판정·결함 분류를 받는다.
// usage: node spikes/s4p-playwright.mjs <work-dir> [port]
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { runAgent, loadState, workArg, countBy, git } from './lib.mjs';
import { startDemoServer } from './demo-server.mjs';

// 앱이 하는 일: 개발 서버의 초기 화면 DOM을 떠서 검증자에게 준다 (검증자는 브라우저·URL 도구를 못 쓸 수 있다).
async function snapshotDom(url) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'load' });
    return (await page.content()).slice(0, 20_000);
  } finally {
    await browser.close();
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
const work = workArg();
const st = loadState(work);
const port = Number(process.argv[3] ?? 5181);
const t0 = Date.now();

const server = await startDemoServer(st.wt, port);
const url = server.url;
const shotsDir = path.join(st.out, 's4p-shots');
const dom = await snapshotDom(url);

const criteria = [
  ['E2E-1', "상품 A 1개를 담고 '정액 3,000원 할인' 쿠폰을 적용하면 총액이 7,000원으로 표시된다."],
  ['E2E-2', "상품 A 1개와 상품 B 1개를 담고 '정률 10% 할인' 쿠폰을 적용하면 할인 1,500원, 총액 13,500원으로 표시된다."],
  ['E2E-3', "E2E-2 상태에서 '쿠폰 제거'를 누르면 할인이 0원, 총액이 15,000원으로 돌아온다."],
  ['E2E-4', "상품 C 1개(2,000원)만 담고 '정액 3,000원 할인' 쿠폰을 적용하면 총액이 0원으로 표시된다."],
];
const criteriaText = criteria.map(([id, d]) => `- ${id}: ${d}`).join('\n');

const settings = JSON.stringify({ permissions: { deny: ['write_file(*)', 'command(*)'], allow: ['read_url(localhost)'] } });
const baseArgs = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-medium', '--settings', settings];
const userLine = (content) => JSON.stringify({ event: 'user', message: { content } }) + '\n';

function summarize(r) {
  const result = r.events.findLast((e) => e.event === 'result')?.result;
  const done = r.events.filter((e) => e.event === 'step_update' && e.step_update?.step_type === 'tool' && e.step_update?.state !== 'ACTIVE');
  return {
    exitCode: r.code,
    sec: Math.round(r.ms / 1000),
    status: result?.status,
    conversationId: r.events.find((e) => e.event === 'init')?.conversation_id,
    structured: result?.structured_output,
    toolCounts: countBy(done, (e) => `${e.step_update.tool_name}:${e.step_update.state}`),
    toolErrors: done.filter((e) => e.step_update.tool_info?.error).map((e) => ({ tool: e.step_update.tool_name, error: e.step_update.tool_info.error.message?.slice(0, 200) })).slice(0, 5),
    usage: result?.usage,
    stderr: r.stderr.slice(0, 600),
  };
}

// --- 1차: 테스트 작성 ---
const testsSchema = {
  type: 'object',
  properties: {
    tests: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, code: { type: 'string' } }, required: ['id', 'code'] } },
    notes: { type: 'string' },
  },
  required: ['tests', 'notes'],
};
const writePrompt = `당신은 검증 담당 에이전트입니다. 앱이 ${url} 에 개발 서버를 띄워 두었습니다.
아래 E2E 완료 기준마다 Playwright 테스트 코드를 작성하세요. 테스트는 앱이 대신 실행합니다.
- 화면 구조는 아래 "초기 화면 DOM"을 보고 파악하세요(앱이 페이지를 열어 뜬 스냅샷). 저장소 파일은 읽기 도구로 볼 수 있습니다.
- 파일을 쓰거나 셸 명령을 실행하지 마세요(권한이 없습니다).
- 각 테스트의 code는 \`async function (page, assert)\`의 본문입니다. page는 Playwright Page이고, 이미 ${url} 로 이동해 로드가 끝난 상태입니다. assert는 Node의 assert/strict입니다. import 문은 쓰지 마세요.
- 기준이 기대하는 화면 값을 assert로 확인하세요. 금액은 화면에 표시된 문자열(예: '7,000')로 비교하세요.
- 테스트마다 페이지가 새로 열리므로 서로 상태를 공유하지 않습니다. 앞선 상태가 필요한 기준은 그 상태를 테스트 안에서 다시 만드세요.
- 스크린샷은 테스트가 끝난 뒤 앱이 자동으로 찍습니다.

완료 기준:
${criteriaText}

초기 화면 DOM:
\`\`\`html
${dom}
\`\`\`

최종 응답은 JSON으로: tests 배열(id, code), notes`;

const w = await runAgent({
  agent: 'agy',
  args: [...baseArgs, '--json-schema', JSON.stringify(testsSchema), '-p', ''],
  cwd: st.wt,
  stdin: userLine(writePrompt),
  outFile: path.join(st.out, 's4p-write.jsonl'),
  timeoutMs: 600_000,
});
const write = summarize(w);
const tests = write.structured?.tests ?? [];

// --- 2) 앱이 테스트 실행 (별도 프로세스) ---
const runnerOut = await new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(here, 's4p-runner.mjs')], { cwd: here, windowsHide: true });
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  child.on('close', (code) => resolve({ code, out, err }));
  child.stdin.end(JSON.stringify({ url, shotsDir, tests }));
});
let runResults = null;
try { runResults = JSON.parse(runnerOut.out); } catch { /* 아래 요약에 원문 남김 */ }

// --- 3차: 같은 대화를 이어 판정 ---
const reportSchema = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: ['pass', 'fail', 'blocked'] },
          defect: { type: 'string', enum: ['implementation', 'spec', 'none'] },
          reason: { type: 'string' },
        },
        required: ['id', 'verdict', 'defect', 'reason'],
      },
    },
    notes: { type: 'string' },
  },
  required: ['results', 'notes'],
};
const judgePrompt = `앱이 당신의 테스트를 실행한 결과입니다(스크린샷 경로 포함):
${JSON.stringify(runResults, null, 2)}

기준별로 판정하세요.
- verdict: pass(기준 충족), fail(제품이 기준을 어김), blocked(테스트 코드 오류나 환경 문제로 판단 불가)
- defect: fail일 때 implementation(구현이 스펙을 어김) 또는 spec(스펙 자체가 모순·누락), 그 외에는 none
- 테스트 코드 자체의 실수로 실패했다면 fail이 아니라 blocked로 하고 reason에 고칠 점을 쓰세요.
최종 응답은 JSON으로: results 배열(id, verdict, defect, reason), notes`;

const j = write.conversationId
  ? await runAgent({
    agent: 'agy',
    args: [...baseArgs, '--conversation', write.conversationId, '--json-schema', JSON.stringify(reportSchema), '-p', ''],
    cwd: st.wt,
    stdin: userLine(judgePrompt),
    outFile: path.join(st.out, 's4p-judge.jsonl'),
    timeoutMs: 600_000,
  })
  : null;
const judge = j && summarize(j);

await server.close();
const summary = {
  url,
  totalSec: Math.round((Date.now() - t0) / 1000),
  write: { ...write, structured: undefined, testIds: tests.map((t) => t.id), notes: write.structured?.notes },
  runner: { exitCode: runnerOut.code, stderr: runnerOut.err.slice(0, 800), results: runResults ?? runnerOut.out.slice(0, 800) },
  judge,
  sameConversation: judge?.conversationId === write.conversationId,
  wtStatusAfter: git(st.wt, 'status', '--porcelain'),
};
writeFileSync(path.join(st.out, 's4p-tests.json'), JSON.stringify(tests, null, 2));
writeFileSync(path.join(st.out, 's4p-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
