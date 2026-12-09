// hq app: 데스크톱 앱(길드 본부)을 연다. 이미 열려 있으면 그 창을 앞으로 가져온다(앱의 단일 실행 잠금).
// hq app --quit: 열린 앱을 트레이의 끝내기처럼 정상 종료한다 (요청은 같은 DB에 남기고, 엔진이 몇 초 안에 보고 화면에 알림).
// 엔진이 화면과 따로 돌면(docs/engine-detach.md, 기본) 화면만 끄고 엔진은 트레이에 남는다(트레이가 없는 엔진은 할 일을 마치면 스스로 끝남).
// --engine이면 엔진까지 (설계 결정 59·60·61).
// hq submit으로 붙인 의뢰는 열린 앱이 진행하고 결재도 앱에서 받으므로, 스킬이 "앱을 열까요?"라고 물은 뒤 쓴다.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { desktopAlive, GUILD_AGENT_ENV, requestDesktopQuit, screenOpen } from '@hq/core';
import { CliError, openContext } from '../context.js';

export const APP_HELP = `사용법: hq app [옵션]
       hq app --quit [--engine] [옵션]

데스크톱 앱(길드 본부)을 엽니다. 이미 열려 있으면 그 창을 앞으로 가져옵니다.
hq submit으로 붙인 의뢰는 앱(엔진)이 진행하고, 결재는 앱에서 합니다. 먼저 npm run build가 되어 있어야 합니다.

--quit은 열린 앱(화면)을 끕니다. 엔진은 화면과 따로 돌아 트레이 아이콘으로 남고 의뢰를 계속 진행합니다
(트레이가 없는 엔진은 진행 중인 의뢰를 마치고 스스로 끝남). 엔진까지 끄려면 --engine이나 트레이의 끄기
(진행 중인 의뢰는 멈췄다가 다음에 앱을 열면 이어 감).
HQ_ENGINE_DETACHED=0으로 연 앱은 엔진을 자식으로 두어, --quit이 앱과 엔진을 함께 끕니다 (진행 중인 의뢰는 다음에 열 때 이어 감).

옵션:
  --quit        앱을 끔
  --engine      --quit과 함께: 떼어 돈 엔진까지 끔
  --wait <초>   열 때: 의뢰를 받을 준비가 될 때까지 (기본 60, 0이면 띄우기만)
                끌 때: 앱이 꺼질 때까지 (기본 30, 0이면 요청만). 넘으면 종료 코드 3
  --json        열 때 {"alreadyRunning", "ready"}, 끌 때 {"wasRunning", "closed", "engineRunning"}를 출력`;

/**
 * Codex·Antigravity 세션이 셸 명령에 붙이는 표시 (2026-12-08 실측: Codex 0.174.0은 샌드박스 밖으로 올려 실행해도 붙이고, agy 1.5.25).
 * 앱에 넘어가면 앱이 띄우는 에이전트까지 물려받는다 (agy의 언어 서버 주소·토큰, Codex의 "네트워크 꺼짐"과 스레드 id).
 * CODEX_HOME처럼 사용자가 정하는 설정은 둔다
 */
const AGENT_SESSION_ENV = new Set([
  'CODEX_CI',
  'CODEX_THREAD_ID',
  'CODEX_SESSION_ID',
  'CODEX_TOOL_CALL_ID',
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
  'CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS',
  'CODEX_MANAGED_BY_NPM',
  'CODEX_MANAGED_PACKAGE_ROOT',
  'CODEX_VERSION',
  'ANTIGRAVITY_AGENT',
  'ANTIGRAVITY_AGENTAPI_EXE',
  'ANTIGRAVITY_APP_DATA_DIR',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_LS_VERSION',
  'ANTIGRAVITY_PROJECT_ID',
  'ANTIGRAVITY_SOURCE_METADATA',
  'ANTIGRAVITY_TRAJECTORY_ID',
]);

/** 앱 프로세스에 넘기지 않을 환경 변수: 이 명령을 부른 에이전트 세션(Claude Code·Codex·Antigravity)·HQ가 띄운 에이전트의 표시 (앱은 따로 연 것처럼) */
export function appEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    const u = k.toUpperCase();
    if (u === 'CLAUDECODE' || u.startsWith('CLAUDE_CODE_') || u === GUILD_AGENT_ENV || u === 'ELECTRON_RUN_AS_NODE' || AGENT_SESSION_ENV.has(u)) continue;
    out[k] = v;
  }
  return out;
}

const desktopDir = () => fileURLToPath(new URL('../../../desktop', import.meta.url));

export async function appCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { quit: { type: 'boolean' }, engine: { type: 'boolean' }, wait: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log(APP_HELP);
    return 0;
  }
  const role = process.env[GUILD_AGENT_ENV];
  if (role) throw new CliError(`HQ가 띄운 에이전트(${role} 역할) 안에서는 앱을 열거나 끌 수 없습니다`);
  const waitSec = values.wait === undefined ? (values.quit ? 30 : 60) : Number(values.wait);
  if (!Number.isFinite(waitSec) || waitSec < 0) throw new CliError('--wait는 0 이상의 초');
  if (values.engine && !values.quit) throw new CliError('--engine은 --quit과 함께 씁니다');
  if (values.quit) return quitApp(waitSec, values.json === true, values.engine === true);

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
    // 화면이 열려 있는지로 본다: 떼어 돈 엔진만 돌고 화면은 닫혀 있을 수 있다 (그때 새 화면이 그 엔진에 붙음)
    const alreadyRunning = screenOpen(desktopAlive(ctx.store));
    // 이미 열려 있어도 띄운다: 새 프로세스는 단일 실행 잠금에 막혀 바로 끝나고, 열린 창이 앞으로 온다
    const child = spawn(electron, [desktop], { detached: true, stdio: 'ignore', env: appEnv(process.env) });
    child.on('error', () => {});
    child.unref();
    let ready = alreadyRunning;
    const deadline = Date.now() + waitSec * 1000;
    while (!ready && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      ready = screenOpen(desktopAlive(ctx.store));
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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * 열린 앱을 끈다: 도는 엔진(살아 있다는 표시의 pid)에 끄라는 요청을 남기고, 끌 프로세스가 끝날 때까지 기다린다.
 * 엔진은 표시를 고쳐 쓸 때(3초마다) 요청을 보고 화면에 알리고, 화면은 트레이의 끝내기처럼 정상 종료한다.
 * 엔진이 화면의 자식이면 함께 끝난다 (진행 중인 실행을 멈춤). 떼어 돈 엔진(ui가 있음)은 engine일 때만 끈다
 */
async function quitApp(waitSec: number, json: boolean, engine: boolean): Promise<number> {
  const ctx = openContext();
  try {
    const alive = desktopAlive(ctx.store);
    // 강제로 끝난 앱은 표시가 잠깐(최대 45초) 남는다: 프로세스가 없으면 닫힌 것으로
    if (!alive || !isAlive(alive.pid)) {
      if (json) console.log(JSON.stringify({ wasRunning: false, closed: true, engineRunning: false }));
      else console.log('앱이 열려 있지 않습니다.');
      return 0;
    }
    const detached = Array.isArray(alive.ui);
    const screens = (alive.ui ?? []).filter(isAlive);
    // 떼어 돈 엔진만 돌고 화면은 없음: 끌 화면이 없다
    if (detached && !engine && screens.length === 0) {
      if (json) console.log(JSON.stringify({ wasRunning: false, closed: true, engineRunning: true }));
      else console.log('화면은 열려 있지 않습니다. 엔진은 따로 돕니다 (끄려면 --engine이나 트레이 아이콘의 끄기. 트레이가 없는 엔진은 할 일을 마치면 스스로 끝남).');
      return 0;
    }
    requestDesktopQuit(ctx.store, alive.pid, Date.now(), { engine });
    // 기다릴 프로세스: 자식 엔진이면 엔진(화면과 함께 끝남), 떼어 돌면 화면들과 engine이면 엔진까지
    const targets = detached ? [...screens, ...(engine ? [alive.pid] : [])] : [alive.pid];
    let closed = false;
    const deadline = Date.now() + waitSec * 1000;
    while (!closed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      closed = !targets.some(isAlive);
    }
    const engineRunning = isAlive(alive.pid);
    const held = alive.holding?.length ?? 0;
    if (json) console.log(JSON.stringify({ wasRunning: true, closed, engineRunning }));
    else if (closed && detached && !engine)
      console.log(
        `앱 화면을 껐습니다. 엔진은 따로 돕니다${held ? ` (진행 중인 의뢰 ${held}건)` : ''}. 끄려면 hq app --quit --engine이나 트레이 아이콘의 끄기 (트레이가 없는 엔진은 할 일을 마치면 스스로 끝남).`,
      );
    else if (closed) console.log(`앱을 껐습니다.${held ? ` 진행 중이던 의뢰 ${held}건은 다음에 앱을 열면 이어 갑니다.` : ''}`);
    else console.log(waitSec === 0 ? '앱에 끄라고 요청했습니다.' : `앱에 끄라고 요청했지만 ${waitSec}초 안에 꺼지지 않았습니다. 진행 중인 일을 멈추는 중일 수 있습니다.`);
    return closed || waitSec === 0 ? 0 : 3;
  } finally {
    ctx.store.close();
  }
}
