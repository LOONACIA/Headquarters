// 녹화한 JSONL을 그대로 다시 내보내는 가짜 CLI (어댑터 통합 테스트용).
// usage: node fake-cli.mjs <fixture.jsonl> [--fake-chunk=N] [--fake-delay=ms] [--fake-hang] [--fake-exit=code]
//                          [--fake-record=<file>] [--fake-grandchild=<pidfile>] [--fake-stderr=<text>] ...어댑터 인자
// - --fake-chunk: 출력을 N바이트씩 잘라 보낸다 (한글 글자 중간에서도 자름)
// - --fake-hang: 출력 뒤 끝나지 않는다 (시간 제한·취소 테스트)
// - --fake-record: 받은 인자와 stdin, 일부 환경 변수를 JSON으로 저장한다
// - --fake-grandchild: 오래 사는 손자 프로세스를 띄우고 그 PID를 파일에 쓴다 (트리 종료 테스트)
// - 인자에 `-o <file>`이 있으면 마지막 agent_message 텍스트를 그 파일에 쓴다 (Codex 흉내)
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const [fixturePath, ...rest] = process.argv.slice(2);
const opt = (name) => rest.find((a) => a.startsWith(`--fake-${name}=`))?.split('=').slice(1).join('=');
const flag = (name) => rest.includes(`--fake-${name}`);
const chunk = Number(opt('chunk') ?? 0);
const delay = Number(opt('delay') ?? 0);
const exitCode = Number(opt('exit') ?? 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let stdin = '';
process.stdin.setEncoding('utf8');
for await (const d of process.stdin) stdin += d;

const record = opt('record');
if (record) {
  const adapterArgs = rest.filter((a) => !a.startsWith('--fake-'));
  writeFileSync(record, JSON.stringify({ args: adapterArgs, stdin, cwd: process.cwd(), env: { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null, ORCA_TEST: process.env.ORCA_TEST ?? null, HQ_GUILD_AGENT: process.env.HQ_GUILD_AGENT ?? null } }));
}

const grandchildPidFile = opt('grandchild');
if (grandchildPidFile) {
  const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore' });
  writeFileSync(grandchildPidFile, String(g.pid));
}

const stderrText = opt('stderr');
if (stderrText) process.stderr.write(`${stderrText}\n`);

const data = fixturePath && fixturePath !== '-' ? readFileSync(fixturePath) : Buffer.alloc(0);
if (chunk > 0) {
  for (let i = 0; i < data.length; i += chunk) {
    process.stdout.write(data.subarray(i, i + chunk));
    if (delay) await sleep(delay);
  }
} else {
  process.stdout.write(data);
}

const oIndex = rest.indexOf('-o');
if (oIndex >= 0 && rest[oIndex + 1]) {
  const lines = data.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const last = lines.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').pop();
  if (last) writeFileSync(rest[oIndex + 1], last.item.text);
}

if (flag('hang')) await new Promise(() => setInterval(() => {}, 1000));
process.exitCode = exitCode;
