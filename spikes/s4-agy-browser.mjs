// S4: agy 무인 브라우저 검증 — 로컬 데모 화면을 브라우저 도구로 조작·스크린샷하고,
// 의도적으로 넣은 결함을 잡아내는지, 두 번째 실행에서도 Chrome "허용" 클릭이 필요한지 확인한다.
// 전제: Chrome 144+ 실행 중, chrome://inspect/#remote-debugging 에서 원격 디버깅 허용.
// usage: node spikes/s4-agy-browser.mjs <work-dir> [port] [--slash] [--only-a]
//   --slash : 프롬프트를 `/browser `로 시작한다 (무인 모드에서도 슬래시 명령이 실행되는지 확인).
//   --only-a: 첫 번째(검증) 실행만 한다.
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { runAgent, loadState, workArg, countBy } from './lib.mjs';
import { startDemoServer } from './demo-server.mjs';

const work = workArg();
const st = loadState(work);
const port = Number(process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 5179);
const url = `http://localhost:${port}/`;
const useSlash = process.argv.includes('--slash');
const onlyA = process.argv.includes('--only-a');
const tag = useSlash ? '-slash' : '';
const asTask = (text) => (useSlash ? `/browser ${text}` : text);

const server = await startDemoServer(st.wt, port);
console.error(`[S4] 데모 서버: ${url}`);

const settings = JSON.stringify({ permissions: { deny: ['write_file(*)', 'command(*)'] } });
const baseArgs = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-medium', '--settings', settings];
const userLine = (content) => JSON.stringify({ event: 'user', message: { content } }) + '\n';
const MEDIA = /[A-Za-z]:[\\/][^"\s]+?\.(png|jpe?g|webp|mp4|webm)/gi;

function summarize(r) {
  const init = r.events.find((e) => e.event === 'init')?.init;
  const result = r.events.findLast((e) => e.event === 'result')?.result;
  const done = r.events.filter((e) => e.event === 'step_update' && e.step_update?.step_type === 'tool' && e.step_update?.state !== 'ACTIVE');
  const raw = r.events.map((e) => JSON.stringify(e)).join('\n');
  return {
    exitCode: r.code,
    ms: r.ms,
    timedOut: r.timedOut,
    status: result?.status,
    structured: result?.structured_output,
    responseHead: typeof result?.response === 'string' ? result.response.slice(0, 600) : undefined,
    usage: result?.usage,
    toolCounts: countBy(done, (e) => `${e.step_update.tool_name}:${e.step_update.state}`),
    toolErrors: done.filter((e) => e.step_update.tool_info?.error).map((e) => ({ tool: e.step_update.tool_name, error: e.step_update.tool_info.error.message?.slice(0, 300) })).slice(0, 8),
    subagents: r.events.filter((e) => e.step_update?.subagent_info).map((e) => e.step_update.subagent_info).slice(0, 3),
    mediaPaths: [...new Set(raw.match(MEDIA) ?? [])].slice(0, 20),
    stderr: r.stderr.slice(0, 1500),
    permission_mode: init?.permission_mode,
  };
}

const reportSchema = {
  type: 'object',
  properties: {
    results: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, pass: { type: 'boolean' }, evidence: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'pass', 'evidence', 'reason'] } },
    notes: { type: 'string' },
  },
  required: ['results', 'notes'],
};

const verifyPrompt = `당신은 검증 담당 에이전트입니다. 브라우저 도구로 ${url} 의 장바구니 화면을 직접 조작해서, 아래 완료 기준을 만족하는지 확인하세요.
- 각 기준을 확인하기 전에 '초기화' 버튼을 누르세요.
- 각 기준을 확인한 직후 화면 스크린샷을 찍으세요.
- 코드를 수정하거나 셸 명령을 실행하지 마세요(권한도 없습니다). 화면에 보이는 값으로만 판정하세요.

완료 기준:
- E2E-1: 상품 A 1개를 담고 '정액 3,000원 할인' 쿠폰을 적용하면 총액이 7,000원으로 표시된다.
- E2E-2: 상품 A 1개와 상품 B 1개를 담고 '정률 10% 할인' 쿠폰을 적용하면 할인 1,500원, 총액 13,500원으로 표시된다.
- E2E-3: E2E-2 상태에서 '쿠폰 제거'를 누르면 할인이 0원, 총액이 15,000원으로 돌아온다.
- E2E-4: 상품 C 1개(2,000원)만 담고 '정액 3,000원 할인' 쿠폰을 적용하면 총액이 0원으로 표시된다.

최종 응답은 JSON으로: results 배열(id, pass, evidence는 스크린샷 파일 경로나 관찰한 화면 값, reason), notes`;

console.error(`[S4-A${tag}] 시작 — Chrome에 허용 창이 뜨면 60초 안에 "허용"을 누르세요.`);
const a = summarize(await runAgent({
  agent: 'agy',
  args: [...baseArgs, '--json-schema', JSON.stringify(reportSchema), '-p', ''],
  cwd: st.wt,
  stdin: userLine(asTask(verifyPrompt)),
  outFile: path.join(st.out, `s4a${tag}-agy-browser.jsonl`),
  timeoutMs: 600_000,
}));
console.error(`[S4-A${tag}] 끝 (${Math.round(a.ms / 1000)}초, status=${a.status})`);

let b = null;
if (!onlyA) {
  console.error(`[S4-B${tag}] 두 번째 실행 — 허용 창이 다시 뜨면 누르지 마세요(무인 가능 여부 확인).`);
  b = summarize(await runAgent({
    agent: 'agy',
    args: [...baseArgs, '--json-schema', JSON.stringify({ type: 'object', properties: { total: { type: 'string' }, screenshot: { type: 'string' } }, required: ['total', 'screenshot'] }), '-p', ''],
    cwd: st.wt,
    stdin: userLine(asTask(`브라우저 도구로 ${url} 를 열고 스크린샷을 한 장 찍은 뒤, 화면의 '총액' 값과 스크린샷 경로를 JSON으로 보고하세요. 셸 명령은 실행하지 마세요.`)),
    outFile: path.join(st.out, `s4b${tag}-agy-browser.jsonl`),
    timeoutMs: 300_000,
  }));
  console.error(`[S4-B${tag}] 끝 (${Math.round(b.ms / 1000)}초, status=${b.status})`);
}

server.close();
const summary = { url, slash: useSlash, a_verify: a, b_secondRun: b };
writeFileSync(path.join(st.out, `s4${tag}-summary.json`), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
