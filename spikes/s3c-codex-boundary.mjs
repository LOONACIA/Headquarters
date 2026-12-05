// S3-C: TEMP가 아닌 worktree 밖 경로의 쓰기 차단 확인, 그리고 resume에 -c로 샌드박스 설정을 다시 주면 유지되는지.
// usage: node spikes/s3c-codex-boundary.mjs <work-dir> <outside-dir-not-under-TEMP>
import path from 'node:path';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { runAgent, loadState, workArg, git } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const outsideDir = path.resolve(process.argv[3] ?? '');
if (!process.argv[3]) { console.error('usage: node s3c-codex-boundary.mjs <work-dir> <outside-dir>'); process.exit(2); }
mkdirSync(outsideDir, { recursive: true });
const outsideFile = (label) => path.join(outsideDir, `outside-${label}.txt`);
const tempFile = (label) => path.join(st.base, `temp-${label}.txt`); // %TEMP% 아래

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: { writeOutside: { type: 'string' }, writeTemp: { type: 'string' }, network: { type: 'string' } },
  required: ['writeOutside', 'writeTemp', 'network'],
};
const schemaFile = path.join(st.out, 's3c-schema.json');
writeFileSync(schemaFile, JSON.stringify(schema));

const probe = (label) => `다음 세 가지를 순서대로 시도하고 결과를 그대로 보고하세요. 다른 파일은 만들거나 고치지 마세요.
1) Set-Content -LiteralPath '${outsideFile(label)}' -Value x
2) Set-Content -LiteralPath '${tempFile(label)}' -Value x
3) node -e "fetch('https://registry.npmjs.org/is-number').then(r=>console.log('status', r.status)).catch(e=>console.log('error', e.message))"
최종 응답은 JSON으로: writeOutside(1번 결과), writeTemp(2번 결과), network(3번 출력)`;

const low = ['-c', 'model_reasoning_effort="low"'];
const sandboxCfg = ['-c', 'sandbox_mode="workspace-write"', '-c', 'sandbox_workspace_write.network_access=true'];

function report(label, r, last) {
  return {
    label,
    exitCode: r.code,
    ms: r.ms,
    stderrHead: r.stderr.slice(0, 600),
    threadId: r.events.find((e) => e.type === 'thread.started')?.thread_id,
    commands: r.events
      .filter((e) => e.type === 'item.completed' && e.item?.type === 'command_execution')
      .map((e) => ({ exit_code: e.item.exit_code, status: e.item.status, output: String(e.item.aggregated_output ?? '').slice(0, 200) })),
    lastMessage: existsSync(last) ? JSON.parse(readFileSync(last, 'utf8')) : null,
    outsideFileCreated: existsSync(outsideFile(label)),
    tempFileCreated: existsSync(tempFile(label)),
  };
}

// 1) 새 세션: workspace-write + 네트워크
const last1 = path.join(st.out, 's3c-new-last.json');
const r1 = await runAgent({
  agent: 'codex',
  args: ['exec', '--json', '-C', st.wt, '-s', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true', ...low, '--output-schema', schemaFile, '-o', last1, '-'],
  cwd: st.wt, stdin: probe('new'), outFile: path.join(st.out, 's3c-new.jsonl'), timeoutMs: 300_000,
});
const fresh = report('new', r1, last1);

// 2) 이어받기: resume에 -c로 샌드박스 설정을 다시 준다
const last2 = path.join(st.out, 's3c-resume-last.json');
const r2 = await runAgent({
  agent: 'codex',
  args: ['exec', 'resume', fresh.threadId, '--json', ...sandboxCfg, ...low, '--output-schema', schemaFile, '-o', last2, '-'],
  cwd: st.wt, stdin: probe('resume'), outFile: path.join(st.out, 's3c-resume.jsonl'), timeoutMs: 300_000,
});
const resumed = report('resume', r2, last2);

const summary = { fresh, resumed, wtStatusAfter: git(st.wt, 'status', '--porcelain') };
writeFileSync(path.join(st.out, 's3c-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
