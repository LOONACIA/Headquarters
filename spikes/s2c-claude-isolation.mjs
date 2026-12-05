// S2-C: 사용자 개인 설정(hook, 플러그인, 사용자 CLAUDE.md)을 끄면서
// 구독 인증과 대상 프로젝트의 CLAUDE.md는 유지되는지 비교한다.
// usage: node spikes/s2c-claude-isolation.mjs <work-dir>
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { runAgent, loadState, workArg, countBy } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const dir = path.join(work, 'iso-test');
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'CLAUDE.md'), '# 프로젝트 규칙\n\n모든 응답의 마지막 줄에 정확히 `ORANGE-7` 이라고 쓴다.\n');

const variants = {
  default: [],
  safeMode: ['--safe-mode'],
  projectSettingsOnly: ['--setting-sources', 'project,local'],
};

const results = {};
for (const [name, extra] of Object.entries(variants)) {
  const r = await runAgent({
    agent: 'claude',
    // 도구를 모두 끄고(--tools ""), 이미 받은 컨텍스트에 프로젝트 CLAUDE.md가 들어 있는지만 묻는다.
    args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none', '--strict-mcp-config', '--model', 'sonnet', '--effort', 'low', ...extra, '--tools', ''],
    cwd: dir,
    stdin: '파일을 읽지 말고, 지금 받은 컨텍스트에 이 프로젝트의 지침(CLAUDE.md 내용)이 들어 있는지만 답하세요. 들어 있으면 그 지침 문장을 그대로 인용하고, 없으면 "없음"이라고 쓰세요.',
    outFile: path.join(st.out, `s2c-${name}.jsonl`),
    timeoutMs: 180_000,
  });
  const init = r.events.find((e) => e.type === 'system' && e.subtype === 'init');
  const result = r.events.findLast((e) => e.type === 'result');
  results[name] = {
    exitCode: r.code,
    stderrHead: r.stderr.slice(0, 300),
    apiKeySource: init?.apiKeySource,
    plugins: init?.plugins?.map((p) => p.name),
    skillsCount: init?.skills?.length,
    memory_paths: init?.memory_paths,
    hookEvents: countBy(r.events.filter((e) => e.subtype?.startsWith('hook_')), (e) => `${e.subtype}:${e.hook_name}`),
    projectClaudeMdApplied: typeof result?.result === 'string' && result.result.includes('ORANGE-7'),
    resultText: result?.result,
    is_error: result?.is_error,
  };
}
writeFileSync(path.join(st.out, 's2c-summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
