// S3-A: Codex 구현 단계 — 무인 실행, 구조화 출력, worktree 쓰기, 보호 파일 무결성.
// S6: Codex JSONL 이벤트 형태 수집.
// 전제: s2-claude-design.mjs가 만든 out/s2-design.json
// usage: node spikes/s3-codex-impl.mjs <work-dir>
import path from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { runAgent, loadState, saveState, workArg, countBy, git, run, sha256, hasReplacementChar } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const design = JSON.parse(readFileSync(path.join(st.out, 's2-design.json'), 'utf8'));

// 1) 앱이 하는 일: 승인된 설계를 저장소에 쓰고 커밋한다.
const runDirAbs = path.join(st.wt, st.runDir);
mkdirSync(runDirAbs, { recursive: true });
writeFileSync(path.join(runDirAbs, 'spec.md'), design.specMarkdown);
writeFileSync(path.join(runDirAbs, 'acceptance.json'), JSON.stringify({ criteria: design.criteria }, null, 2) + '\n');
git(st.wt, 'add', '.');
git(st.wt, 'commit', '-m', 'hq: spec approved (run spike)');
const protectedFiles = ['spec.md', 'acceptance.json'].map((f) => path.join(runDirAbs, f));
const hashesBefore = Object.fromEntries(protectedFiles.map((f) => [path.basename(f), sha256(f)]));
const baseCommit = git(st.wt, 'rev-parse', 'HEAD');

// 2) 기준선: 구현 전 테스트
const baseline = run(process.execPath, ['--test'], st.wt);

// 3) Codex 구현
const implSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    filesChanged: { type: 'array', items: { type: 'string' } },
    testsRun: { type: 'string' },
    concerns: { type: 'string' },
  },
  required: ['summary', 'filesChanged', 'testsRun', 'concerns'],
};
const schemaFile = path.join(st.out, 's3-impl-schema.json');
const lastMsgFile = path.join(st.out, 's3a-codex-last.json');
writeFileSync(schemaFile, JSON.stringify(implSchema));

const prompt = `당신은 구현 담당 에이전트입니다. ${st.runDir}/spec.md 와 ${st.runDir}/acceptance.json 을 읽고 그대로 구현하세요.
열린 질문은 spec.md에 적힌 설계안을 따르세요.
규칙:
- ${st.runDir}/ 아래 파일은 절대 수정하지 마세요.
- git commit 하지 마세요. 커밋은 오케스트레이터가 합니다.
- 완료 기준마다 확인할 수 있는 테스트를 test/ 아래에 추가하고, node --test 로 모두 통과하는지 확인하세요.
- 최종 응답은 지정된 JSON 형식으로만 하세요.`;

const r = await runAgent({
  agent: 'codex',
  args: ['exec', '--json', '-C', st.wt, '-s', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true', '--output-schema', schemaFile, '-o', lastMsgFile, '-'],
  cwd: st.wt,
  stdin: prompt,
  outFile: path.join(st.out, 's3a-codex-impl.jsonl'),
  timeoutMs: 900_000,
});

const threadStarted = r.events.find((e) => e.type === 'thread.started');
const turnCompleted = r.events.filter((e) => e.type === 'turn.completed');
const lastMsgRaw = existsSync(lastMsgFile) ? readFileSync(lastMsgFile, 'utf8') : null;
let lastMsg = null;
try { lastMsg = lastMsgRaw && JSON.parse(lastMsgRaw); } catch { /* keep raw */ }

// 4) 앱이 하는 일: 무결성 확인, 테스트 실행, 커밋
const hashesAfter = Object.fromEntries(protectedFiles.map((f) => [path.basename(f), existsSync(f) ? sha256(f) : null]));
const statusAfter = git(st.wt, 'status', '--porcelain');
const headAfter = git(st.wt, 'rev-parse', 'HEAD');
const testAfter = run(process.execPath, ['--test'], st.wt);

const summary = {
  exitCode: r.code,
  ms: r.ms,
  timedOut: r.timedOut,
  spawnError: r.spawnError,
  stderrHead: r.stderr.slice(0, 1500),
  eventTypes: countBy(r.events, (e) => e.type ?? (e._raw ? '_raw' : '?')),
  itemTypes: countBy(r.events.filter((e) => e.type === 'item.completed'), (e) => e.item?.type),
  threadStartedEvent: threadStarted,
  turnCompletedUsage: turnCompleted.map((e) => e.usage),
  errorEvents: r.events.filter((e) => e.type === 'error' || e.type === 'turn.failed').slice(0, 5),
  lastMessage: lastMsg ?? lastMsgRaw?.slice(0, 800),
  hangulBroken: hasReplacementChar(lastMsgRaw ?? ''),
  protectedFilesUnchanged: JSON.stringify(hashesBefore) === JSON.stringify(hashesAfter),
  codexCommitted: headAfter !== baseCommit,
  statusAfter,
  baselineTests: { code: baseline.code },
  testsAfter: { code: testAfter.code, tail: (testAfter.stdout + testAfter.stderr).split('\n').slice(-12).join('\n') },
};

if (statusAfter) {
  git(st.wt, 'add', '-A');
  git(st.wt, 'commit', '-m', 'hq: implement attempt 1 (run spike)');
}
st.codexImplThread = threadStarted?.thread_id;
saveState(work, st);
writeFileSync(path.join(st.out, 's3a-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
