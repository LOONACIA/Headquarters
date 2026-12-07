// hq app: 데스크톱 앱(길드 본부)을 연다. 이미 열려 있으면 그 창을 앞으로 가져온다(앱의 단일 실행 잠금).
// hq submit으로 붙인 의뢰는 열린 앱이 진행하고 결재도 앱에서 받으므로, 스킬이 "앱을 열까요?"라고 물은 뒤 쓴다.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { desktopAlive, GUILD_AGENT_ENV } from '@hq/core';
import { CliError, openContext } from '../context.js';

export const APP_HELP = `사용법: hq app [옵션]

데스크톱 앱(길드 본부)을 엽니다. 이미 열려 있으면 그 창을 앞으로 가져옵니다.
hq submit으로 붙인 의뢰는 열린 앱이 진행하고, 결재도 앱에서 합니다. 먼저 npm run build가 되어 있어야 합니다.

옵션:
  --wait <초>   앱이 의뢰를 받을 준비가 될 때까지 기다림 (기본 60, 0이면 띄우기만). 넘으면 종료 코드 3
  --json        {"alreadyRunning", "ready"}를 출력`;

/** 앱 프로세스에 넘기지 않을 환경 변수: 이 명령을 부른 Claude Code 세션·HQ가 띄운 에이전트의 표시 (앱은 따로 연 것처럼) */
export function appEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    const u = k.toUpperCase();
    if (u === 'CLAUDECODE' || u.startsWith('CLAUDE_CODE_') || u === GUILD_AGENT_ENV || u === 'ELECTRON_RUN_AS_NODE') continue;
    out[k] = v;
  }
  return out;
}

const desktopDir = () => fileURLToPath(new URL('../../../desktop', import.meta.url));

export async function appCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { wait: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(APP_HELP);
    return 0;
  }
  const role = process.env[GUILD_AGENT_ENV];
  if (role) throw new CliError(`HQ가 띄운 에이전트(${role} 역할) 안에서는 앱을 열 수 없습니다`);
  const waitSec = values.wait === undefined ? 60 : Number(values.wait);
  if (!Number.isFinite(waitSec) || waitSec < 0) throw new CliError('--wait는 0 이상의 초');

  const desktop = desktopDir();
  const built = path.join(desktop, 'dist', 'main', 'main.js');
  if (!existsSync(built)) throw new CliError(`데스크톱 앱이 빌드되지 않았습니다: ${built} (npm run build)`);
  let electron: string;
  try {
    electron = createRequire(path.join(desktop, 'package.json'))('electron') as string;
  } catch {
    throw new CliError('electron을 찾지 못했습니다 (npm install)');
  }

  const ctx = openContext();
  try {
    const alreadyRunning = desktopAlive(ctx.store) !== null;
    // 이미 열려 있어도 띄운다: 새 프로세스는 단일 실행 잠금에 막혀 바로 끝나고, 열린 창이 앞으로 온다
    const child = spawn(electron, [desktop], { detached: true, stdio: 'ignore', env: appEnv(process.env) });
    child.on('error', () => {});
    child.unref();
    let ready = alreadyRunning;
    const deadline = Date.now() + waitSec * 1000;
    while (!ready && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      ready = desktopAlive(ctx.store) !== null;
    }
    if (values.json) console.log(JSON.stringify({ alreadyRunning, ready }));
    else if (alreadyRunning) console.log('앱이 이미 열려 있어 창을 앞으로 가져왔습니다.');
    else if (ready) console.log('앱을 열었습니다. 붙인 의뢰를 맡아 진행합니다.');
    else console.log(waitSec === 0 ? '앱을 띄웠습니다.' : `앱을 띄웠지만 ${waitSec}초 안에 준비되지 않았습니다. 창을 확인해 주세요.`);
    return ready || waitSec === 0 ? 0 : 3;
  } finally {
    ctx.store.close();
  }
}
