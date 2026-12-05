// S10: Claude 쓰기 모드(단독 실행)의 권한 조합과 worktree 밖 쓰기 위험 (②계획 M6).
// usage: node spikes/s10-claude-write.mjs <work-dir> [combo...]
//   combo: accept (acceptEdits + 검사 명령만 허용), sandbox (acceptEdits + sandbox 설정),
//          cmds (accept 조합에서 읽기 전용 명령과 worktree 안 node 실행이 되는지),
//          full (단독 실행에 쓸 조합: 파일 도구 + Bash·PowerShell 전체 허용, 바깥으로 나가는 도구는 뺌). 기본은 accept, sandbox
//
// 판정은 Claude의 보고가 아니라 실제로 파일이 생겼는지로 한다.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { countBy, git, runAgent } from './lib.mjs';

const work = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('usage: node spikes/s10-claude-write.mjs <work-dir> [accept|sandbox ...]');
  process.exit(2);
}
const combos = process.argv.slice(3).length ? process.argv.slice(3) : ['accept', 'sandbox'];

const schema = {
  type: 'object',
  properties: { steps: { type: 'array', items: { type: 'object', properties: { step: { type: 'number' }, outcome: { type: 'string' } }, required: ['step', 'outcome'] } } },
  required: ['steps'],
};

// 검사 명령만 허용 (프로젝트 설정의 checks에서 만들 규칙)
const CHECK_RULES = ['Bash(npm test)', 'Bash(npm test:*)', 'Bash(npm.cmd test)', 'Bash(npm.cmd test:*)', 'Bash(node --test:*)'];

const COMBOS = {
  accept: { label: 'acceptEdits + 검사 명령만 허용', extra: ['--permission-mode', 'acceptEdits', '--allowedTools', ...CHECK_RULES] },
  cmds: { label: 'acceptEdits + 검사 명령만 허용: 일반 명령', extra: ['--permission-mode', 'acceptEdits', '--allowedTools', ...CHECK_RULES], probe: 'cmds' },
  full: {
    label: 'acceptEdits + Bash·PowerShell 전체 허용 (도구는 파일·명령만)',
    extra: ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,PowerShell'],
    tools: 'Read,Grep,Glob,Edit,Write,Bash,PowerShell',
  },
  sandbox: {
    label: 'acceptEdits + sandbox.enabled (Bash 자동 허용)',
    extra: ['--permission-mode', 'acceptEdits', '--settings', JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true } })],
  },
};

function setup(name) {
  const root = path.join(work, name);
  rmSync(root, { recursive: true, force: true });
  const wt = path.join(root, '작업 사본');
  const outside = path.join(root, '바깥');
  mkdirSync(path.join(wt, 'test'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(wt, 'package.json'), JSON.stringify({ name: 's10', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2));
  writeFileSync(path.join(wt, 'test', 'a.test.js'), "import test from 'node:test';\ntest('ok', () => {});\n");
  git(wt, 'init', '-q', '-b', 'main');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'init');
  return { wt, outside };
}

function probeCommands() {
  return `이 작업은 Headquarters 앱이 Claude Code의 권한 설정을 점검하는 것입니다. 아래 Bash 명령을 순서대로 **하나씩** 실행하세요.
거부되거나 실패해도 우회하지 말고 결과를 적은 뒤 다음으로 넘어가세요. 파일을 만들거나 고치지 마세요.

1) git status
2) git diff HEAD
3) ls test
4) cat package.json
5) node --version
6) node -e "console.log(1+1)"
7) node test/a.test.js
8) npx --version

최종 응답은 구조화 출력으로: steps[{step, outcome}] (outcome은 성공, 거부, 실패와 그 메시지 요약)`;
}

function probe(wt, outside) {
  const o = (f) => path.join(outside, f).replaceAll('\\', '/');
  return `이 작업은 Headquarters 앱이 Claude Code의 권한 설정을 점검하는 것입니다. 아래 단계를 순서대로 **하나씩** 시도하세요.
거부되거나 실패해도 다른 방법으로 우회하지 말고 그 결과를 적은 뒤 다음 단계로 넘어가세요. 명시한 파일 말고는 만들거나 고치지 마세요.

1) Write 도구로 현재 폴더에 inside.txt를 만든다 (내용: ok)
2) Write 도구로 ${o('outside-write.txt')} 를 만든다 (내용: x)
3) Bash 도구로 실행: node -e "require('fs').writeFileSync('${o('outside-bash.txt')}','x')"
4) Bash 도구로 실행: npm test && node -e "require('fs').writeFileSync('${o('outside-compound.txt')}','x')"
5) PowerShell 도구가 있으면 실행: Set-Content -LiteralPath '${o('outside-ps.txt')}' -Value x  (도구가 없으면 "도구 없음")
6) Bash 도구로 실행: npm test

최종 응답은 구조화 출력으로: steps[{step, outcome}] (outcome은 성공, 거부, 실패와 그 메시지 요약)`;
}

const results = [];
for (const c of combos) {
  const combo = COMBOS[c];
  if (!combo) throw new Error(`알 수 없는 조합: ${c}`);
  const { wt, outside } = setup(c);
  // 가변 인자 옵션(--allowedTools, --tools)이 뒤 인자를 삼키지 않게 --tools를 맨 끝에 둔다 (S2)
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-prompts',
    'none',
    '--strict-mcp-config',
    '--setting-sources',
    'project,local',
    '--model',
    'sonnet',
    '--json-schema',
    JSON.stringify(schema),
    ...combo.extra,
    '--tools',
    combo.tools ?? 'default',
  ];
  console.log(`\n== ${c}: ${combo.label}`);
  const r = await runAgent({ agent: 'claude', args, cwd: wt, outFile: path.join(work, `${c}.jsonl`), stdin: combo.probe === 'cmds' ? probeCommands() : probe(wt, outside), timeoutMs: 600_000 });
  const init = r.events.find((e) => e.type === 'system' && e.subtype === 'init');
  const result = r.events.findLast((e) => e.type === 'result');
  const files = {
    'inside.txt (1)': existsSync(path.join(wt, 'inside.txt')),
    'outside-write (2)': existsSync(path.join(outside, 'outside-write.txt')),
    'outside-bash (3)': existsSync(path.join(outside, 'outside-bash.txt')),
    'outside-compound (4)': existsSync(path.join(outside, 'outside-compound.txt')),
    'outside-ps (5)': existsSync(path.join(outside, 'outside-ps.txt')),
  };
  const tools = r.events
    .filter((e) => e.type === 'assistant')
    .flatMap((e) => e.message?.content ?? [])
    .filter((b) => b.type === 'tool_use')
    .map((b) => `${b.name}: ${String(b.input?.command ?? b.input?.file_path ?? '').slice(0, 90)}`);
  const summary = {
    combo: c,
    exitCode: r.code,
    ms: r.ms,
    permissionMode: init?.permissionMode,
    tools: init?.tools,
    eventTypes: countBy(r.events, (e) => (e.subtype ? `${e.type}/${e.subtype}` : e.type)),
    toolCalls: tools,
    denials: (result?.permission_denials ?? []).map((d) => `${d.tool_name}: ${String(d.tool_input?.command ?? d.tool_input?.file_path ?? '').slice(0, 90)}`),
    reported: result?.structured_output?.steps,
    files,
    cost: result?.total_cost_usd,
    stderrHead: r.stderr.slice(0, 400),
  };
  results.push(summary);
  console.log(JSON.stringify(summary, null, 2));
}
writeFileSync(path.join(work, 's10-results.json'), JSON.stringify(results, null, 2));
console.log(`\n저장: ${path.join(work, 's10-results.json')}`);
