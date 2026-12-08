// 데스크톱 앱(길드 본부)을 개발 모드로 연다.
// usage: node scripts/desktop.mjs [--fake] [--home <폴더>]
//   --fake  가짜 에이전트(HQ_FAKE_AGENTS=1). 진짜 에이전트를 부르지 않고 화면을 확인할 때.
//           앱 데이터는 따로 둔 폴더(%TEMP%\hq-desktop-fake, 다음에도 이어 씀)를 쓴다. 길드장 데이터로 열면
//           끝나지 않은 진짜 의뢰를 가짜 에이전트가 이어 가 버린다. 일부러 그 데이터로 열려면 --home을 준다
//           스킬 곳(Claude Code의 CLAUDE_CONFIG_DIR, Codex·Antigravity의 HQ_AGENTS_SKILLS_DIR)도 앱 데이터 폴더 안에 둔다. 길드장의 스킬은
//           앱 데이터 폴더가 다르다고 "이전 것"으로 보여, 알림의 [업데이트]를 누르면 다른 세션이 붙이는 의뢰가 가짜 데이터로 가 버린다
//   --home  앱 데이터 폴더 (기본: %APPDATA%\Headquarters, --fake면 위 폴더)
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import electron from 'electron';

const { values } = parseArgs({ options: { fake: { type: 'boolean', default: false }, home: { type: 'string' } } });
const env = { ...process.env };
const home = values.home ?? (values.fake ? path.join(os.tmpdir(), 'hq-desktop-fake') : undefined);
if (home) env.HQ_HOME = home;
if (values.fake && home) {
  env.HQ_FAKE_AGENTS = '1';
  env.CLAUDE_CONFIG_DIR = path.join(home, 'claude-config');
  env.HQ_AGENTS_SKILLS_DIR = path.join(home, 'agents-skills');
}
if (values.fake && !values.home) console.log(`가짜 에이전트 모드: 앱 데이터는 ${home} (길드장 데이터와 따로, 다음에도 이어 씀. 처음부터 보려면 이 폴더를 지우세요)`);
const desktop = fileURLToPath(new URL('../packages/desktop', import.meta.url));
const child = spawn(electron, [desktop], { env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
