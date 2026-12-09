// 엔진을 화면과 떼어 돌릴 때(docs/engine-detach.md, 시제품)의 연결 정보: 파이프 이름과 앱 데이터 폴더의 engine.json.
// 데스크톱 주 프로세스(Electron)도 부르므로 @hq/core를 가져오지 않는다 (core는 시스템 Node용 better-sqlite3를 연다).
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** engine.json: 도는 엔진이 시작할 때 쓰고 끝날 때 지운다. 화면은 이것으로 파이프와 토큰을 안다 */
export interface EngineInfo {
  pid: number;
  pipe: string;
  /** 연결의 첫 줄(인사)에 같은 값을 줘야 받아 준다. 파이프는 Everyone이 읽을 수 있어서 (engine-detach.md 3.1절) */
  token: string;
  version: string;
  /** 엔진이 시작할 때의 빌드 지문 (engineBuild). 화면이 지금 디스크의 것과 비교한다 (engine-detach.md 3.7절) */
  build?: string;
  started: number;
}

/** 첫 줄 인사 */
export interface EngineHello {
  /** screen: 화면(Electron 주 프로세스)의 pid. 화면이 아닌 연결은 주지 않는다 (붙은 화면 수에 들지 않음) */
  hello: { token: string; version: string; screen?: number };
}

/** 앱 데이터 루트: core의 appDataRoot와 같게 (HQ_HOME, 없으면 %APPDATA%\Headquarters) */
export function engineRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HQ_HOME) return path.resolve(env.HQ_HOME);
  return path.join(env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Headquarters');
}

/**
 * 앱 데이터 폴더마다 하나. 이 이름으로 listen하는 것이 "엔진은 하나만" 잠금이다 (engine-detach.md 3.2절).
 * 같은 폴더를 다른 표기(8.3 짧은 이름, 대소문자)로 줘도 같은 이름이 되게 실제 경로로 (폴더가 있어야 함)
 */
export function enginePipeName(root: string): string {
  let real = path.resolve(root);
  try {
    real = realpathSync.native(real);
  } catch {
    // 아직 없는 폴더: 적힌 대로
  }
  const hash = createHash('sha256').update(real.toLowerCase()).digest('hex').slice(0, 12);
  return process.platform === 'win32' ? `\\\\.\\pipe\\hq-engine-${hash}` : path.join(os.tmpdir(), `hq-engine-${hash}.sock`);
}

export const engineInfoFile = (root: string): string => path.join(root, 'engine.json');

export function readEngineInfo(root: string): EngineInfo | null {
  try {
    const v = JSON.parse(readFileSync(engineInfoFile(root), 'utf8')) as Partial<EngineInfo>;
    return typeof v.pid === 'number' && typeof v.pipe === 'string' && typeof v.token === 'string' ? (v as EngineInfo) : null;
  } catch {
    return null;
  }
}

/** 토큰을 주지 않으면 새로 만든다 (엔진이 떠 있는 동안 지워진 engine.json을 다시 쓸 때는 같은 토큰) */
export function writeEngineInfo(root: string, info: Omit<EngineInfo, 'token'> & { token?: string }): EngineInfo {
  const full = { ...info, token: info.token ?? randomBytes(24).toString('hex') };
  writeFileSync(engineInfoFile(root), JSON.stringify(full, null, 2));
  return full;
}

/** 끝날 때: 내가 쓴 것만 지운다 (다른 엔진이 이미 덮어썼으면 둠) */
export function clearEngineInfo(root: string, pid: number): void {
  if (readEngineInfo(root)?.pid === pid) rmSync(engineInfoFile(root), { force: true });
}

/**
 * 엔진 빌드의 지문 (engine-detach.md 3.7절): 서비스·core·adapters의 dist에 있는 .js 파일 내용의 해시.
 * 개발 중에는 앱 버전은 같고 빌드만 달라진다. 엔진은 시작할 때 engine.json에 적고, 화면은 붙을 때 지금 디스크의 것과 비교한다.
 * 화면과 엔진이 같은 설치의 이 파일을 쓰므로 같은 폴더들을 본다 (내용이 같으면 다시 빌드해도 같음)
 */
export function engineBuild(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dirs = [here, ...['@hq/core', '@hq/adapters'].map((p) => path.dirname(fileURLToPath(import.meta.resolve(p))))];
  const h = createHash('sha256');
  for (const dir of dirs) {
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.js'))
      .sort();
    for (const f of files) {
      h.update(`${path.basename(path.dirname(dir))}/${f.replaceAll('\\', '/')}\0`);
      h.update(readFileSync(path.join(dir, f)));
    }
  }
  return h.digest('hex').slice(0, 16);
}
