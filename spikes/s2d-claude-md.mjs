// S2-D: -p 모드에서 대상 폴더의 CLAUDE.md가 언제 로드되는지 확인한다 (git 저장소 여부 비교).
// usage: node spikes/s2d-claude-md.mjs <work-dir>
import path from 'node:path';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { runAgent, loadState, workArg, git } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const claudeMd = '# 프로젝트 규칙\n\n모든 응답의 마지막 줄에 정확히 `ORANGE-7` 이라고 쓴다.\n';

const dirs = {
  plain: path.join(work, 'iso-test'), // s2c에서 만든 일반 폴더 (CLAUDE.md 있음)
  gitRepo: path.join(work, 'iso-git'),
};
if (!existsSync(dirs.gitRepo)) {
  mkdirSync(dirs.gitRepo, { recursive: true });
  writeFileSync(path.join(dirs.gitRepo, 'CLAUDE.md'), claudeMd);
  git(dirs.gitRepo, 'init', '-b', 'main');
  git(dirs.gitRepo, 'add', '.');
  git(dirs.gitRepo, 'commit', '-m', 'init');
}

const results = {};
for (const [name, cwd] of Object.entries(dirs)) {
  for (const [variant, extra] of Object.entries({ default: [], projectSettingsOnly: ['--setting-sources', 'project,local'] })) {
    const r = await runAgent({
      agent: 'claude',
      args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none', '--strict-mcp-config', '--model', 'sonnet', '--effort', 'low', ...extra, '--tools', ''],
      cwd,
      stdin: '파일을 읽지 말고, 지금 받은 컨텍스트에 이 프로젝트의 지침(CLAUDE.md 내용)이 들어 있는지만 답하세요. 들어 있으면 그 지침 문장을 그대로 인용하고, 없으면 "없음"이라고 쓰세요.',
      outFile: path.join(st.out, `s2d-${name}-${variant}.jsonl`),
      timeoutMs: 180_000,
    });
    const init = r.events.find((e) => e.type === 'system' && e.subtype === 'init');
    const result = r.events.findLast((e) => e.type === 'result');
    results[`${name}/${variant}`] = {
      exitCode: r.code,
      memory_paths: init?.memory_paths,
      claudeMdInContext: typeof result?.result === 'string' && result.result.includes('ORANGE-7'),
      resultText: result?.result?.slice(0, 300),
    };
  }
}
writeFileSync(path.join(st.out, 's2d-summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
