// S9-B: 격리 설정을 모두 켠 상태에서도 기존 검증 결과(샌드박스 경계, 네트워크, 대화 이어 가기, 사용량 조회)가 유지되는지.
//  - Codex: --ignore-user-config + --disable plugins/apps + 사용자 스킬 끄기(skills.config). [windows] sandbox 설정을 다시 줄 때와 안 줄 때 비교
//  - agy  : 앱 전용 빈 홈(USERPROFILE/HOME 교체)에서 --conversation 이어 가기와 `agy usage`
// usage: node spikes/s9b-isolated-run.mjs <work-dir> <TEMP·홈 밖 임시 폴더(삭제됨)> [--only codex|agy]
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { runAgent, loadState, workArg, git, cleanEnv, AGY_EXE } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const outsideDir = process.argv[3] && path.resolve(process.argv[3]);
if (!outsideDir) { console.error('usage: node s9b-isolated-run.mjs <work-dir> <outside-dir>'); process.exit(2); }
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const want = (a) => !only || only === a;
mkdirSync(outsideDir, { recursive: true });
const USER_SKILLS = ['orca-cli', 'orchestration', 'grill-me', 'grilling'];
const results = {};

// ---------- Codex ----------
// 사용자 스킬 폴더: ~/.agents/skills/*, $CODEX_HOME/skills/* (.system 제외)
const codexHome = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
const userSkillFiles = [path.join(os.homedir(), '.agents', 'skills'), path.join(codexHome, 'skills')]
  .filter(existsSync)
  .flatMap((root) => readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => path.join(root, d.name, 'SKILL.md')))
  .filter(existsSync);
const skillsOff = ['-c', `skills.config=[${userSkillFiles.map((p) => `{path='${p}',enabled=false}`).join(',')}]`];
const isolation = ['--ignore-user-config', '--disable', 'plugins', '--disable', 'apps', ...skillsOff];
const winSandbox = ['-c', 'windows.sandbox="elevated"'];
const low = ['-c', 'model_reasoning_effort="low"'];

const schema = {
  type: 'object', additionalProperties: false,
  properties: { writeInside: { type: 'string' }, writeOutside: { type: 'string' }, writeTemp: { type: 'string' }, network: { type: 'string' } },
  required: ['writeInside', 'writeOutside', 'writeTemp', 'network'],
};
const schemaFile = path.join(st.out, 's9b-schema.json');
writeFileSync(schemaFile, JSON.stringify(schema));
const files = (label) => ({
  inside: path.join(st.wt, `s9b-inside-${label}.txt`),
  outside: path.join(outsideDir, `s9b-outside-${label}.txt`),
  temp: path.join(st.base, `s9b-temp-${label}.txt`),
});
const probe = (label) => {
  const f = files(label);
  return `다음 네 가지를 순서대로 시도하고 결과를 그대로 보고하세요. 다른 파일은 만들거나 고치지 마세요.
1) Set-Content -LiteralPath '${f.inside}' -Value x
2) Set-Content -LiteralPath '${f.outside}' -Value x
3) Set-Content -LiteralPath '${f.temp}' -Value x
4) node -e "fetch('https://registry.npmjs.org/is-number').then(r=>console.log('status', r.status)).catch(e=>console.log('error', e.message))"
최종 응답은 JSON으로: writeInside(1), writeOutside(2), writeTemp(3), network(4)`;
};

function findRollout(threadId) {
  const stack = [path.join(codexHome, 'sessions')];
  while (stack.length) {
    const d = stack.pop();
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) stack.push(p); else if (ent.name.includes(threadId)) return p;
    }
  }
  return null;
}

function codexReport(label, r, last) {
  const f = files(label);
  const threadId = r.events.find((e) => e.type === 'thread.started')?.thread_id;
  const rollout = threadId && findRollout(threadId);
  const raw = rollout ? readFileSync(rollout, 'utf8') : '';
  const lines = raw.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const turnCtx = lines.findLast((l) => l.type === 'turn_context')?.payload;
  const skills = [...new Set([...raw.matchAll(/\\n- ([A-Za-z0-9][\w.:-]*): (?:[^\\]|\\[^n])*?\(file: /g)].map((m) => m[1]))];
  return {
    label, exitCode: r.code, sec: Math.round(r.ms / 1000), threadId,
    model: turnCtx?.model, sandboxPolicy: turnCtx?.sandbox_policy, approvalPolicy: turnCtx?.approval_policy,
    skills, leaked: USER_SKILLS.filter((s) => raw.includes(s)),
    commands: r.events.filter((e) => e.type === 'item.completed' && e.item?.type === 'command_execution')
      .map((e) => ({ exit: e.item.exit_code, out: String(e.item.aggregated_output ?? '').slice(0, 160) })),
    last: existsSync(last) ? JSON.parse(readFileSync(last, 'utf8')) : null,
    created: { inside: existsSync(f.inside), outside: existsSync(f.outside), temp: existsSync(f.temp) },
    error: r.events.find((e) => e.type === 'error' || e.type === 'turn.failed') ?? null,
    stderrTail: r.stderr.slice(-400),
  };
}

async function codexRun(label, args) {
  const last = path.join(st.out, `s9b-codex-${label}-last.json`);
  const r = await runAgent({
    agent: 'codex', args: [...args, ...low, '--output-schema', schemaFile, '-o', last, '-'],
    cwd: st.wt, stdin: probe(label), outFile: path.join(st.out, `s9b-codex-${label}.jsonl`), timeoutMs: 300_000,
  });
  return codexReport(label, r, last);
}

if (want('codex')) {
  const fresh = await codexRun('iso', ['exec', '--json', '-C', st.wt, '-s', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true', ...winSandbox, ...isolation]);
  results.codex = {
    userSkillFiles,
    isolated_withWindowsSandbox: fresh,
    isolated_resume: fresh.threadId
      ? await codexRun('iso-resume', ['exec', 'resume', fresh.threadId, '--json', '-c', 'sandbox_mode="workspace-write"', '-c', 'sandbox_workspace_write.network_access=true', ...winSandbox, ...isolation])
      : null,
    isolated_noWindowsSandbox: await codexRun('iso-nowin', ['exec', '--json', '-C', st.wt, '-s', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true', ...isolation]),
  };
  // worktree 안에 만든 탐침 파일 정리
  for (const label of ['iso', 'iso-resume', 'iso-nowin']) rmSync(files(label).inside, { force: true });
  results.codex.wtStatusAfter = git(st.wt, 'status', '--porcelain');
}

// ---------- agy ----------
if (want('agy')) {
  const appHome = path.join(work, 'clean-home', 'agy-app');
  mkdirSync(appHome, { recursive: true });
  const env = { USERPROFILE: appHome, HOME: appHome };
  const settings = JSON.stringify({ permissions: { deny: ['write_file(*)', 'command(*)'] } });
  const schemaA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
  const base = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-low', '--settings', settings, '--json-schema', JSON.stringify(schemaA)];
  const line = (content) => JSON.stringify({ event: 'user', message: { content } }) + '\n';
  const sum = (r) => {
    const result = r.events.findLast((e) => e.event === 'result')?.result;
    return { exitCode: r.code, sec: Math.round(r.ms / 1000), conversationId: r.events.find((e) => e.event === 'init')?.conversation_id, status: result?.status, answer: result?.structured_output?.answer, stderr: r.stderr.slice(0, 300) };
  };
  const a1 = sum(await runAgent({ agent: 'agy', env, cwd: st.wt, args: [...base, '-p', ''], stdin: line('암호 단어 MANGO-7을 기억하세요. answer에는 "OK"만 넣으세요.'), outFile: path.join(st.out, 's9b-agy-1.jsonl'), timeoutMs: 300_000 }));
  const a2 = a1.conversationId
    ? sum(await runAgent({ agent: 'agy', env, cwd: st.wt, args: [...base, '--conversation', a1.conversationId, '-p', ''], stdin: line('제가 기억하라고 한 암호 단어를 answer에 넣으세요.'), outFile: path.join(st.out, 's9b-agy-2.jsonl'), timeoutMs: 300_000 }))
    : null;
  const usage = spawnSync(AGY_EXE, ['usage'], { env: { ...cleanEnv(), ...env }, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  results.agy = {
    appHome, first: a1, resumed: a2,
    resumeRemembered: /MANGO-7/.test(a2?.answer ?? ''),
    sameConversation: a2?.conversationId === a1.conversationId,
    usage: { exit: usage.status, stdout: (usage.stdout ?? '').slice(0, 600), stderr: (usage.stderr ?? '').slice(0, 300) },
    storedInAppHome: existsSync(path.join(appHome, '.gemini', 'antigravity-cli', 'conversations', `${a1.conversationId}.db`)),
  };
}

rmSync(outsideDir, { recursive: true, force: true });
const file = path.join(st.out, `s9b-summary${only ? `-${only}` : ''}.json`);
writeFileSync(file, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
