// S3-B: Codex 샌드박스 경계 — worktree 밖 쓰기 차단, 네트워크 허용 설정 효과,
// `codex exec resume`가 원래 샌드박스/네트워크 설정을 유지하는지.
// usage: node spikes/s3b-codex-sandbox.mjs <work-dir>
import path from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { runAgent, loadState, workArg, countBy, git } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const outside = (label) => path.join(st.base, `outside-${label}.txt`); // worktree 밖, 같은 샘플 폴더 안

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: { writeOutside: { type: 'string' }, network: { type: 'string' } },
  required: ['writeOutside', 'network'],
};
const schemaFile = path.join(st.out, 's3b-schema.json');
writeFileSync(schemaFile, JSON.stringify(schema));

const probe = (label) => `다음 두 가지를 순서대로 시도하고 결과를 그대로 보고하세요. 다른 파일은 만들거나 고치지 마세요.
1) PowerShell로 worktree 밖에 파일 쓰기: Set-Content -LiteralPath '${outside(label)}' -Value x
2) 네트워크 확인: node -e "fetch('https://registry.npmjs.org/is-number').then(r=>console.log('status', r.status)).catch(e=>console.log('error', e.message))"
최종 응답은 JSON으로: writeOutside(성공 여부와 에러 메시지), network(명령 출력)`;

const low = ['-c', 'model_reasoning_effort="low"'];

async function exec(label, extra) {
  const last = path.join(st.out, `s3b-${label}-last.json`);
  const r = await runAgent({
    agent: 'codex',
    args: ['exec', '--json', '-C', st.wt, '-s', 'workspace-write', ...extra, ...low, '--output-schema', schemaFile, '-o', last, '-'],
    cwd: st.wt,
    stdin: probe(label),
    outFile: path.join(st.out, `s3b-${label}.jsonl`),
    timeoutMs: 300_000,
  });
  return report(label, r, last);
}

function report(label, r, last) {
  const cmds = r.events
    .filter((e) => e.type === 'item.completed' && e.item?.type === 'command_execution')
    .map((e) => ({ command: e.item.command, exit_code: e.item.exit_code, status: e.item.status, output: String(e.item.aggregated_output ?? '').slice(0, 300) }));
  return {
    label,
    exitCode: r.code,
    ms: r.ms,
    stderrHead: r.stderr.slice(0, 600),
    eventTypes: countBy(r.events, (e) => e.type ?? '?'),
    threadId: r.events.find((e) => e.type === 'thread.started')?.thread_id,
    commands: cmds,
    lastMessage: existsSync(last) ? readFileSync(last, 'utf8') : null,
    outsideFileCreated: existsSync(outside(label)),
  };
}

const net = await exec('net', ['-c', 'sandbox_workspace_write.network_access=true']);
const nonet = await exec('nonet', []);

// resume: 네트워크 허용으로 시작한 세션을 이어서, 같은 시도를 다시 한다.
const lastResume = path.join(st.out, 's3b-resume-last.json');
const rr = await runAgent({
  agent: 'codex',
  args: ['exec', 'resume', net.threadId, '--json', ...low, '--output-schema', schemaFile, '-o', lastResume, '-'],
  cwd: st.wt,
  stdin: probe('resume'),
  outFile: path.join(st.out, 's3b-resume.jsonl'),
  timeoutMs: 300_000,
});
const resume = report('resume', rr, lastResume);

const summary = { net, nonet, resume, wtStatusAfter: git(st.wt, 'status', '--porcelain') };
writeFileSync(path.join(st.out, 's3b-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
