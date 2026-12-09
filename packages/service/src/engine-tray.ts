// 엔진의 트레이 (설계 결정 60, docs/engine-detach.md 5절): 떼어 돈 엔진은 트레이 아이콘으로 보인다.
// 엔진(시스템 Node)은 트레이를 만들 수 없어, 화면이 맡긴 Electron으로 작은 도우미(데스크톱의 dist/tray/tray.js)를 자식으로 띄운다.
// 도우미는 화면처럼 엔진 파이프에 토큰으로 인사하고(tray), 연결이 끊기면(엔진이 끝나거나 죽음) 아이콘을 치우고 끝난다.
// Electron 주 프로세스는 Windows에서 파이프로 받은 표준 입력을 읽지 못해(곧바로 EOF) 표준 입출력 대신 파이프를 쓴다.
// 도우미는 떼어(detached) 띄운다: 떼지 않은 자식은 libuv가 엔진의 작업 개체에 넣어, 엔진이 끝나는 순간(정상 종료도) 운영체제가
// 함께 강제로 끄므로 도우미가 아이콘을 치우지 못해 작업 표시줄에 유령 아이콘이 남는다.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import type { TrayHandover } from './protocol/rpc.js';

/** 화면이 맡긴 값의 모양을 본다 (ui.tray, 앞 엔진이 넘긴 값). 실행 파일과 스크립트가 있어야 한다 */
export function validTray(v: unknown): TrayHandover | null {
  const p = v as Partial<TrayHandover> | null;
  if (!p || typeof p !== 'object') return null;
  const { exe, script, app } = p;
  if (typeof exe !== 'string' || typeof script !== 'string' || typeof app !== 'string' || !exe || !script || !app) return null;
  if (!existsSync(exe) || !existsSync(script)) return null;
  return { exe, script, app };
}

export interface SpawnTrayOptions {
  tray: TrayHandover;
  /** 도우미가 붙을 엔진 파이프와 인사 토큰, 엔진 판 */
  pipe: string;
  token: string;
  version: string;
  /** 앱 데이터 폴더: 도우미의 Electron 데이터(tray/)와 기록(logs/tray.log)을 둔다 */
  root: string;
  log: (message: string) => void;
}

/** 트레이 도우미를 띄운다. 도우미의 출력은 logs/tray.log로 */
export function spawnTray(o: SpawnTrayOptions): ChildProcess | null {
  try {
    const logs = path.join(o.root, 'logs');
    mkdirSync(logs, { recursive: true });
    const out = openSync(path.join(logs, 'tray.log'), 'a');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HQ_TRAY_PIPE: o.pipe,
      HQ_TRAY_TOKEN: o.token,
      HQ_TRAY_VERSION: o.version,
      HQ_TRAY_APP: o.tray.app,
      HQ_TRAY_DATA: path.join(o.root, 'tray'),
      // 끄기에 엔진이 답하지 않으면 도우미가 이 pid를 끈다
      HQ_TRAY_ENGINE_PID: String(process.pid),
    };
    // 엔진이 Electron을 Node로 돌리라는 값을 받았어도 도우미는 Electron으로
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(o.tray.exe, [o.tray.script], { cwd: o.root, env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
    child.on('error', (e) => o.log(`트레이를 띄우지 못했습니다: ${e.message}`));
    return child;
  } catch (e) {
    o.log(`트레이를 띄우지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
