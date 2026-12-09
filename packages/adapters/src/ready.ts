// 설치·버전 확인 (hq doctor, AgentAdapter.checkReady).
import { spawn } from 'node:child_process';
import { cleanEnv, type Launch, type ReadyStatus } from '@hq/core';

export interface CommandOutput {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** 짧은 명령을 실행해 출력을 모은다 (셸 없이, 시간 제한 있음). */
export function runCommand(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<CommandOutput> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (r: CommandOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? cleanEnv(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (e) => done({ code: null, stdout, stderr, error: e.message }));
    child.on('close', (code) => done({ code, stdout, stderr }));
    const timer = setTimeout(() => {
      child.kill();
      done({ code: null, stdout, stderr, error: `시간 초과 (${options.timeoutMs ?? 30_000}ms)` });
    }, options.timeoutMs ?? 30_000);
  });
}

export const VERSION_RE = /\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.]+)?/;

/** `<launch> --version`으로 설치 여부와 버전을 확인한다. */
export async function probeVersion(launch: Launch, args: readonly string[] = ['--version']): Promise<ReadyStatus> {
  const r = await runCommand(launch.command, [...launch.args, ...args]);
  const path = launch.args[0] ?? launch.command;
  if (r.error) return { ok: false, path, detail: r.error };
  const text = `${r.stdout}\n${r.stderr}`.trim();
  const version = VERSION_RE.exec(text)?.[0];
  if (r.code !== 0 || !version) return { ok: false, path, detail: text.slice(0, 300) || `종료 코드 ${r.code}` };
  return { ok: true, version, path, detail: r.stdout.trim().split('\n')[0] ?? '' };
}

/** 기술 검증(docs/validation.md 1절)에서 확인한 CLI 버전. 다르면 격리와 출력 형식을 다시 점검하라고 알린다. */
export const VERIFIED_VERSIONS: Readonly<Record<string, string>> = Object.freeze({
  'claude-code': '2.1.337',
  codex: '0.172.0',
  antigravity: '1.5.25',
});
