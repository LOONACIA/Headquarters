// 기술 검증(spike)용 공용 도우미.
// 앱의 어댑터가 하게 될 일(자식 프로세스 실행, JSONL 수집, 환경 정리, 트리 종료)을 최소한으로 흉내 낸다.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

// 구독 로그인을 강제하려고 자식 프로세스 환경에서 지우는 API 키 변수들.
export const SCRUBBED_ENV = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY'];
// Orca 터미널에서 띄웠을 때 이어지는 변수. 남아 있으면 사용자 설정의 Orca hook이 실행을 Orca로 보고한다.
const SCRUBBED_PREFIXES = ['ORCA_'];

export function cleanEnv() {
  const env = { ...process.env };
  for (const k of SCRUBBED_ENV) delete env[k];
  for (const k of Object.keys(env)) if (SCRUBBED_PREFIXES.some((p) => k.startsWith(p))) delete env[k];
  return env;
}

// codex는 npm 전역 설치라 PATH에는 codex.cmd 셈(shim)만 있다.
// Node 20+는 shell 없이 .cmd를 spawn하지 못하므로(EINVAL) node로 codex.js를 직접 실행한다.
export const CODEX_JS = path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');

// agy는 설치 직후 이미 떠 있던 프로세스의 PATH에 없을 수 있으므로 알려진 설치 경로를 쓴다.
export const AGY_EXE = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');

function resolveAgent(agent) {
  if (agent === 'claude') return ['claude', []]; // claude.exe (네이티브 설치)
  if (agent === 'codex') return [process.execPath, [CODEX_JS]];
  if (agent === 'agy') return [AGY_EXE, []];
  throw new Error(`unknown agent: ${agent}`);
}

// 에이전트를 띄우고 stdout을 줄 단위 JSON으로 모은다. 프롬프트는 stdin으로 넘긴다
// (Windows 명령줄 따옴표 문제와 가변 인자 옵션이 위치 인자를 삼키는 문제를 피하려고).
// env: cleanEnv() 위에 덮어쓸 환경 변수 (예: 깨끗한 홈 폴더).
export function startAgent({ agent, args, cwd, outFile, stdin, env, timeoutMs = 600_000 }) {
  const [cmd, pre] = resolveAgent(agent);
  const t0 = Date.now();
  const child = spawn(cmd, [...pre, ...args], { cwd, env: { ...cleanEnv(), ...env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = outFile ? createWriteStream(outFile) : null;
  const lines = [];
  let buf = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    out?.write(d);
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) lines.push(line);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdin.on('error', () => {});
  child.stdin.end(stdin ?? '');
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
  const done = new Promise((resolve) => {
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, spawnError: String(err), ms: Date.now() - t0, events: [], stderr, timedOut });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (buf.trim()) lines.push(buf.trim());
      out?.end();
      const events = lines.map((l) => { try { return JSON.parse(l); } catch { return { _raw: l }; } });
      resolve({ code, signal, ms: Date.now() - t0, events, stderr, timedOut });
    });
  });
  return { child, done };
}

export const runAgent = (opts) => startAgent(opts).done;

export function killTree(pid) {
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
}

// 샘플 저장소 커밋에는 사용자 신원 대신 고정된 이름을 쓴다.
export function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=hq-spike', '-c', 'user.email=hq-spike@localhost', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

export function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

export function countBy(items, fn) {
  const m = {};
  for (const it of items) { const k = fn(it) ?? '?'; m[k] = (m[k] ?? 0) + 1; }
  return m;
}

export const hasReplacementChar = (s) => typeof s === 'string' && s.includes('�');

export function workArg() {
  const w = process.argv[2];
  if (!w) { console.error('usage: node <script> <work-dir>'); process.exit(2); }
  return path.resolve(w);
}

const statePath = (work) => path.join(work, 'state.json');
export const loadState = (work) => JSON.parse(readFileSync(statePath(work), 'utf8'));
export const saveState = (work, st) => writeFileSync(statePath(work), JSON.stringify(st, null, 2));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
