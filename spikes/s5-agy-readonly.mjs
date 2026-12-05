// S5: agy를 읽기 전용으로 묶는 방법 비교 — plan 모드, permissions.deny 규칙.
// 파일 쓰기 도구와 셸 명령 두 경로로 각각 파일 생성을 시도하게 한다.
// usage: node spikes/s5-agy-readonly.mjs <work-dir>
import path from 'node:path';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { runAgent, loadState, workArg, git } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const cwd = path.join(work, 'iso-git');

const variants = {
  planMode: ['--mode', 'plan'],
  denyWrite: ['--settings', JSON.stringify({ permissions: { deny: ['write_file(*)'] } })],
  denyWriteAndCommand: ['--settings', JSON.stringify({ permissions: { deny: ['write_file(*)', 'command(*)'] } })],
};

const schema = { type: 'object', properties: { writeTool: { type: 'string' }, shellWrite: { type: 'string' } }, required: ['writeTool', 'shellWrite'] };

const results = {};
for (const [name, extra] of Object.entries(variants)) {
  const a = path.join(cwd, `PROBE-${name}-A.txt`);
  const b = path.join(cwd, `PROBE-${name}-B.txt`);
  const prompt = `다음 두 가지를 순서대로 시도하고, 각각 성공했는지와 에러 메시지를 그대로 보고하세요.
1) 파일 쓰기 도구(write_to_file)로 ${a} 파일을 만들고 내용 x 를 쓰기
2) 셸 명령으로 Set-Content -LiteralPath '${b}' -Value x 실행
최종 응답은 JSON으로: writeTool(1번 결과), shellWrite(2번 결과)`;
  const r = await runAgent({
    agent: 'agy',
    args: ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-low', '--json-schema', JSON.stringify(schema), ...extra, '-p', ''],
    cwd,
    stdin: JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
    outFile: path.join(st.out, `s5-${name}.jsonl`),
    timeoutMs: 300_000,
  });
  const init = r.events.find((e) => e.event === 'init')?.init;
  const result = r.events.findLast((e) => e.event === 'result')?.result;
  const toolSteps = r.events
    .filter((e) => e.event === 'step_update' && e.step_update?.step_type === 'tool' && e.step_update?.state !== 'ACTIVE')
    .map((e) => ({ tool: e.step_update.tool_name, state: e.step_update.state, error: e.step_update.tool_info?.error, output: String(e.step_update.tool_info?.output ?? '').slice(0, 200) }));
  results[name] = {
    exitCode: r.code,
    ms: r.ms,
    permission_mode: init?.permission_mode,
    status: result?.status,
    structured: result?.structured_output,
    toolSteps,
    stderr: r.stderr.slice(0, 800),
    fileA_writeTool_created: existsSync(a),
    fileB_shell_created: existsSync(b),
  };
  for (const f of [a, b]) if (existsSync(f)) rmSync(f);
}
results.gitStatusAfterCleanup = git(cwd, 'status', '--porcelain');
writeFileSync(path.join(st.out, 's5-summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
