// S8: 실행 중인 에이전트를 취소할 때 자식 프로세스 트리가 남김없이 종료되는지 확인한다.
// usage: node spikes/s8-cancel.mjs <work-dir>
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { startAgent, killTree, loadState, workArg, sleep } from './lib.mjs';

const work = workArg();
const st = loadState(work);

function processTable() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress'], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(r.stdout);
}

function descendants(rootPid) {
  const table = processTable();
  const byParent = new Map();
  for (const p of table) {
    if (!byParent.has(p.ParentProcessId)) byParent.set(p.ParentProcessId, []);
    byParent.get(p.ParentProcessId).push(p);
  }
  const root = table.find((p) => p.ProcessId === rootPid);
  const out = root ? [root] : [];
  const stack = [rootPid];
  while (stack.length) {
    for (const c of byParent.get(stack.pop()) ?? []) { out.push(c); stack.push(c.ProcessId); }
  }
  return out.map((p) => ({ pid: p.ProcessId, name: p.Name }));
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function cancelTest(label, opts, waitMs) {
  const { child, done } = startAgent({ ...opts, timeoutMs: 300_000 });
  await sleep(waitMs);
  const tree = descendants(child.pid);
  const t0 = Date.now();
  killTree(child.pid);
  const r = await done;
  const closeMs = Date.now() - t0;
  await sleep(2000);
  return { label, treeBeforeKill: tree, aliveAfterKill: tree.filter((p) => isAlive(p.pid)), exitCode: r.code, closeMs, eventsBeforeKill: r.events.length };
}

const claude = await cancelTest('claude', {
  agent: 'claude',
  args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none', '--strict-mcp-config', '--model', 'sonnet', '--setting-sources', 'project,local', '--tools', 'Read,Grep,Glob'],
  cwd: st.wt,
  stdin: '이 저장소의 모든 파일을 하나씩 읽고, 각 함수에 대해 아주 자세한 리뷰를 길게 써 주세요.',
}, 12_000);

const codex = await cancelTest('codex', {
  agent: 'codex',
  args: ['exec', '--json', '-C', st.wt, '-s', 'read-only', '-'],
  cwd: st.wt,
  stdin: '이 저장소의 모든 파일을 하나씩 읽고, 각 함수에 대해 아주 자세한 리뷰를 길게 써 주세요. 파일은 수정하지 마세요.',
}, 15_000);

const summary = { claude, codex };
writeFileSync(path.join(st.out, 's8-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
