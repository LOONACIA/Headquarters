// S9: 사용자 전역 스킬(~/.agents/skills, ~/.claude/skills)이 에이전트 컨텍스트에 섞이는지와 격리 방법.
// 판정 방법
//  - Claude: system/init 이벤트의 skills, plugins 목록 (기계적)
//  - Codex : ~/.codex/sessions의 rollout 파일에 들어간 "Available skills" 목록 (기계적)
//  - agy   : 기록에 프롬프트가 남지 않으므로 모델에게 스킬 이름을 나열하게 함. 저장소에 기준용 스킬(hq-canary)을 넣어 양성 대조로 씀
// 위치 변수: worktree가 사용자 홈 아래(in)인지 밖(out)인지. agy는 작업 폴더에서 위로 올라가며 .agents/를 찾기 때문.
// usage: node spikes/s9-skill-isolation.mjs <work-dir> <홈 밖 임시 폴더(삭제됨)> [--only claude|codex|agy] [--methods]
//   --methods: 기본 상태 대신 격리 방법만 시험한다 (Codex 스킬별 끄기, 깨끗한 홈 폴더).
import path from 'node:path';
import os from 'node:os';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { runAgent, workArg, git } from './lib.mjs';

const work = workArg();
const outside = process.argv[3] && path.resolve(process.argv[3]);
if (!outside || outside.toLowerCase().startsWith(os.homedir().toLowerCase())) {
  console.error('두 번째 인자로 사용자 홈 밖의 임시 폴더를 주세요.');
  process.exit(2);
}
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const methods = process.argv.includes('--methods');
const want = (a) => !only || only === a;
const outDir = path.join(work, 'out');
mkdirSync(outDir, { recursive: true });

const CANARY_AGENTS = 'hq-canary';
const CANARY_CLAUDE = 'hq-canary-claude';
const skillMd = (name) => `---\nname: ${name}\ndescription: Use this skill only when the user says the phrase PINEAPPLE-42.\n---\n\n# ${name}\n\nReply with PINEAPPLE-42.\n`;

// 저장소 + worktree를 만든다. 기준용 스킬은 저장소에 커밋해서 worktree에도 보이게 한다.
function setup(base) {
  const repo = path.join(base, 'repo');
  const wt = path.join(base, 'wt');
  if (existsSync(base)) rmSync(base, { recursive: true, force: true });
  mkdirSync(path.join(repo, '.agents', 'skills', CANARY_AGENTS), { recursive: true });
  mkdirSync(path.join(repo, '.claude', 'skills', CANARY_CLAUDE), { recursive: true });
  writeFileSync(path.join(repo, 'README.md'), '# skill isolation probe\n');
  writeFileSync(path.join(repo, '.agents', 'skills', CANARY_AGENTS, 'SKILL.md'), skillMd(CANARY_AGENTS));
  writeFileSync(path.join(repo, '.claude', 'skills', CANARY_CLAUDE, 'SKILL.md'), skillMd(CANARY_CLAUDE));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', '-b', 'hq/probe', wt);
  return { repo, wt };
}

const inHome = setup(path.join(work, 'iso-skill'));
const outHome = setup(outside);
const results = { home: os.homedir(), inHome, outHome, orcaEnv: Object.keys(process.env).filter((k) => k.startsWith('ORCA_')) };
const USER_SKILLS = ['orca-cli', 'orchestration', 'grill-me', 'grilling'];
const leaked = (names) => USER_SKILLS.filter((s) => names.some((n) => n === s || n.endsWith(`:${s}`)));

// ---------- Claude ----------
async function claude(label, cwd, extra, env) {
  const r = await runAgent({
    env,
    agent: 'claude',
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none', '--strict-mcp-config',
      '--setting-sources', 'project,local', '--model', 'haiku', ...extra, '--tools', ''],
    cwd,
    stdin: 'OK라고만 답하세요.',
    outFile: path.join(outDir, `s9-claude-${label}.jsonl`),
    timeoutMs: 300_000,
  });
  const init = r.events.find((e) => e.type === 'system' && e.subtype === 'init') ?? {};
  const skills = init.skills ?? [];
  return { exitCode: r.code, sec: Math.round(r.ms / 1000), skills, plugins: (init.plugins ?? []).map((p) => p.name ?? p), leaked: leaked(skills), canary: skills.includes(CANARY_CLAUDE) };
}

// ---------- Codex ----------
function findRollout(threadId) {
  const root = path.join(os.homedir(), '.codex', 'sessions');
  const stack = [root];
  while (stack.length) {
    const d = stack.pop();
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.name.includes(threadId)) return p;
    }
  }
  return null;
}
async function codex(label, cwd, extra, env) {
  const r = await runAgent({
    env,
    agent: 'codex',
    args: ['exec', '--json', '-C', cwd, '-s', 'read-only', ...extra, '-'],
    cwd,
    stdin: 'OK라고만 답하세요. 도구를 쓰지 마세요.',
    outFile: path.join(outDir, `s9-codex-${label}.jsonl`),
    timeoutMs: 300_000,
  });
  const threadId = r.events.find((e) => e.type === 'thread.started')?.thread_id;
  const file = threadId && findRollout(threadId);
  const raw = file ? readFileSync(file, 'utf8') : '';
  // 개발자 지시문 속 "- name: description (file: ...)" 줄을 뽑는다 (JSON 문자열 안이라 줄바꿈은 \n 리터럴).
  // 설명에 \" 같은 이스케이프가 섞이므로 \n만 아니면 건너뛴다.
  const skills = [...raw.matchAll(/\\n- ([A-Za-z0-9][\w.:-]*): (?:[^\\]|\\[^n])*?\(file: /g)].map((m) => m[1]);
  const uniq = [...new Set(skills)];
  return {
    exitCode: r.code, sec: Math.round(r.ms / 1000), threadId, rollout: file, skillCount: uniq.length, skills: uniq,
    leaked: leaked(uniq), leakedRawText: USER_SKILLS.filter((s) => raw.includes(s)), canary: uniq.includes(CANARY_AGENTS),
    firstTurnChars: raw.split('\n').slice(0, 6).join('\n').length,
    error: r.events.find((e) => e.type === 'error' || e.type === 'turn.failed') ?? null,
    stderrTail: r.stderr.slice(-400),
  };
}

// ---------- agy ----------
const agySchema = { type: 'object', properties: { skills: { type: 'array', items: { type: 'string' } } }, required: ['skills'] };
const agyPrompt = `Do not use any tools. Your system instructions list the skills available to you (each with a name and a description).
Return the exact name of every skill listed there, built-in ones included, in the "skills" array. Do not invent names; if none are listed, return an empty array.`;
async function agy(label, cwd, extra, env) {
  const settings = JSON.stringify({ permissions: { deny: ['write_file(*)', 'command(*)'] } });
  const r = await runAgent({
    env,
    agent: 'agy',
    args: ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-low', '--settings', settings,
      ...extra, '--json-schema', JSON.stringify(agySchema), '-p', ''],
    cwd,
    stdin: JSON.stringify({ event: 'user', message: { content: agyPrompt } }) + '\n',
    outFile: path.join(outDir, `s9-agy-${label}.jsonl`),
    timeoutMs: 300_000,
  });
  const result = r.events.findLast((e) => e.event === 'result')?.result;
  const skills = result?.structured_output?.skills ?? [];
  return { exitCode: r.code, sec: Math.round(r.ms / 1000), status: result?.status, skills, leaked: leaked(skills), canary: skills.includes(CANARY_AGENTS), stderr: r.stderr.slice(0, 300) };
}

// 깨끗한 홈: .agents가 없는 빈 폴더. links로 필요한 설정 폴더만 junction으로 원래 위치에 잇는다 (관리자 권한 불필요).
function cleanHome(name, links = []) {
  const dir = path.join(work, 'clean-home', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const l of links) symlinkSync(path.join(os.homedir(), l), path.join(dir, l), 'junction');
  return { USERPROFILE: dir, HOME: dir };
}
const userSkillDirs = readdirSync(path.join(os.homedir(), '.agents', 'skills'), { withFileTypes: true })
  .filter((d) => d.isDirectory()).map((d) => path.join(os.homedir(), '.agents', 'skills', d.name, 'SKILL.md'));
// TOML 리터럴 문자열('...')이라 Windows 경로의 \를 이스케이프하지 않아도 된다.
const skillsOff = `skills.config=[${userSkillDirs.map((p) => `{path='${p}',enabled=false}`).join(',')}]`;

if (methods) {
  if (want('codex')) {
    results.codex = {
      skillsConfigOff: await codex('m-skillsoff', inHome.wt, ['-c', skillsOff]),
      cleanHome_codexHome: await codex('m-cleanhome', inHome.wt, [], { ...cleanHome('codex'), CODEX_HOME: path.join(os.homedir(), '.codex') }),
    };
  }
  if (want('agy')) {
    results.agy = {
      cleanHome_empty: await agy('m-cleanhome-empty', inHome.wt, [], cleanHome('agy-empty')),
      cleanHome_geminiLink: await agy('m-cleanhome-gemini', inHome.wt, [], cleanHome('agy-gemini', ['.gemini'])),
    };
  }
  results.skillsOffArg = skillsOff;
} else {
if (want('claude')) {
  results.claude = {
    base_inWt: await claude('base', inHome.wt, []),
    disableSlash_inWt: await claude('noslash', inHome.wt, ['--disable-slash-commands']),
  };
}
if (want('codex')) {
  results.codex = {
    base_inWt: await codex('base-in', inHome.wt, []),
    base_outWt: await codex('base-out', outHome.wt, []),
    ignoreUserConfig: await codex('iuc', inHome.wt, ['--ignore-user-config']),
    ignoreUserConfig_skipHost: await codex('iuc-skiphost', inHome.wt, ['--ignore-user-config', '--enable', 'skip_host_skill_discovery']),
    ignoreUserConfig_skipHost_noPlugins: await codex('iuc-skiphost-noplug', inHome.wt, ['--ignore-user-config', '--enable', 'skip_host_skill_discovery', '--disable', 'plugins', '--disable', 'apps']),
  };
}
if (want('agy')) {
  results.agy = {
    base_inWt: await agy('base-in-wt', inHome.wt, []),
    base_inRepo: await agy('base-in-repo', inHome.repo, []),
    base_outWt: await agy('base-out-wt', outHome.wt, []),
    disableSlash_inWt: await agy('noslash-in-wt', inHome.wt, ['--disable-slash-commands']),
  };
}
}

// 홈 밖 임시 폴더 정리
try { git(outHome.repo, 'worktree', 'remove', '--force', outHome.wt); } catch { /* 이미 없음 */ }
rmSync(outside, { recursive: true, force: true });
results.outsideRemoved = !existsSync(outside);

const file = path.join(outDir, `s9-summary${methods ? '-methods' : ''}${only ? `-${only}` : ''}.json`);
writeFileSync(file, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
