// 데스크톱 앱(길드 본부)을 개발 모드로 연다.
// usage: node scripts/desktop.mjs [--fake] [--home <폴더>]
//   --fake  가짜 에이전트(HQ_FAKE_AGENTS=1). 진짜 에이전트를 부르지 않고 화면을 확인할 때
//   --home  앱 데이터 폴더 (기본: %APPDATA%\Headquarters)
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import electron from 'electron';

const { values } = parseArgs({ options: { fake: { type: 'boolean', default: false }, home: { type: 'string' } } });
const env = { ...process.env };
if (values.fake) env.HQ_FAKE_AGENTS = '1';
if (values.home) env.HQ_HOME = values.home;
const desktop = fileURLToPath(new URL('../packages/desktop', import.meta.url));
const child = spawn(electron, [desktop], { env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
