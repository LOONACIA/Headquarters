#!/usr/bin/env node
// hq: Headquarters 개발용 CLI (개발 단계 ②). 최종 데스크톱 앱은 같은 엔진(@hq/core)을 쓴다.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appDataRoot, GUILD_AGENT_ENV } from '@hq/core';
import { agentRun } from './commands/agent-run.js';
import { cancelCommand } from './commands/cancel.js';
import { decideCommand, gateCommand } from './commands/delegate.js';
import { appCommand } from './commands/app.js';
import { doctor } from './commands/doctor.js';
import { submitCommand, waitCommand } from './commands/handoff.js';
import { projectCommand } from './commands/project.js';
import { pruneCommand } from './commands/prune.js';
import { skillCommand } from './commands/skill.js';
import { usageCommand } from './commands/usage.js';
import { resumeCommand, runCommand } from './commands/run.js';
import { listCommand, logCommand, statusCommand } from './commands/status.js';
import { CliError } from './context.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

interface Command {
  name: string;
  summary: string;
  /** 구현 예정 마일스톤. 구현되면 run을 채운다 */
  milestone?: string;
  run?: (args: string[]) => Promise<number>;
}

const COMMANDS: Command[] = [
  { name: 'doctor', summary: '세 CLI의 설치·버전, Codex 샌드박스, git 긴 경로, Chrome, gh 상태를 확인한다 (--codex-sandbox로 샌드박스 설정 변경)', run: doctor },
  { name: 'agent-run', summary: '(디버그) 어댑터 하나를 단독으로 실행한다', run: agentRun },
  { name: 'project', summary: '프로젝트 등록과 설정 (add, list, show, edit)', run: projectCommand },
  { name: 'run', summary: '목표(의뢰)를 받아 파이프라인을 실행한다. 게이트에서는 터미널로 묻는다', run: runCommand },
  { name: 'resume', summary: '중단되거나 게이트에서 멈춘 실행을 이어 간다', run: resumeCommand },
  { name: 'app', summary: '데스크톱 앱을 연다 (이미 열려 있으면 창을 앞으로). --quit이면 끈다', run: appCommand },
  { name: 'submit', summary: '의뢰를 붙이기만 한다. 진행은 열린 앱이, 결재는 길드장이 앱에서 (다른 에이전트가 일을 넘길 때. --delegate면 그 세션이 결재를 대신)', run: submitCommand },
  { name: 'wait', summary: '의뢰가 결재를 기다리거나 끝날 때까지 기다렸다가 요약을 출력한다 (결재는 하지 않음)', run: waitCommand },
  { name: 'gate', summary: '지금 기다리는 결재의 내용(의뢰서·감정서·호출 까닭)과 위임 상태를 본다 (읽기만)', run: gateCommand },
  { name: 'decide', summary: '결재를 위임받은 세션이 사람 대신 결재한다 (hq submit --delegate로 붙인 의뢰만. 머지·PR·취소는 --delegate-all일 때만)', run: decideCommand },
  { name: 'status', summary: '실행 하나의 상태, 단계, 에이전트 실행 기록', run: statusCommand },
  { name: 'list', summary: '최근 실행 목록', run: listCommand },
  { name: 'log', summary: '실행 이벤트를 본다 (--follow로 실시간)', run: logCommand },
  { name: 'cancel', summary: '실행을 취소한다 (다른 터미널에서 진행 중이어도, 자식 프로세스 트리 종료)', run: cancelCommand },
  { name: 'usage', summary: '세 에이전트의 구독 사용량(5시간·주간 비율과 리셋 시각)을 본다. 토큰을 쓰지 않음', run: usageCommand },
  { name: 'skill', summary: '에이전트 스킬 "hq"를 설치·제거한다 (Claude Code·Codex·Antigravity 세션이 HQ에 의뢰를 넘기는 법. hq skill install)', run: skillCommand },
  { name: 'prune', summary: '끝난 실행에 남은 worktree를 정리한다 (기본은 미리 보기, --yes로 제거)', run: pruneCommand },
];

function help(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length));
  const lines = COMMANDS.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}${c.milestone ? `  [${c.milestone}]` : ''}`);
  return [
    `hq ${pkg.version} — Headquarters 개발용 CLI`,
    '',
    '사용법: hq <명령> [옵션]',
    '',
    '명령:',
    ...lines,
    '',
    '공통 옵션:',
    '  -h, --help     도움말 (hq <명령> --help: 명령별 도움말)',
    '  -v, --version  버전',
    '  --home <폴더>  앱 데이터 폴더 (명령 앞에: hq --home <폴더> status). HQ_HOME과 같음',
    '',
    `앱 데이터: ${appDataRoot()}  (HQ_HOME 환경 변수로 바꿀 수 있음)`,
  ].join('\n');
}

/** HQ가 띄운 에이전트 안에서 쓸 수 있는 명령: 읽기만. 의뢰를 붙이거나 진행·결재·취소하는 명령은 막는다 */
const GUILD_ALLOWED = new Set(['status', 'list', 'log', 'usage', 'wait', 'gate', 'doctor']);

async function main(argv: string[]): Promise<number> {
  // 명령 앞의 --home: 스킬이 설치한 쪽(앱)과 같은 앱 데이터를 보게
  if (argv[0] === '--home') {
    const home = argv[1];
    if (!home) throw new CliError('--home에 폴더를 주세요');
    process.env.HQ_HOME = path.resolve(home);
    argv = argv.slice(2);
  }
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help') {
    console.log(help());
    return 0;
  }
  if (command === '-v' || command === '--version') {
    console.log(pkg.version);
    return 0;
  }
  // 'project add|show|edit' → project, 'status|list' → status, list
  const known = COMMANDS.find((c) => (c.name.split(' ')[0] ?? '').split('|').includes(command));
  if (!known) {
    console.error(`알 수 없는 명령: ${command}\n\n${help()}`);
    return 2;
  }
  const role = process.env[GUILD_AGENT_ENV];
  if (role && !GUILD_ALLOWED.has(command)) {
    throw new CliError(`HQ가 띄운 에이전트(${role} 역할) 안에서는 hq ${command}를 쓸 수 없습니다. 읽기 명령만 됩니다: ${[...GUILD_ALLOWED].join(', ')}`);
  }
  if (!known.run) {
    console.error(`아직 구현되지 않은 명령입니다: ${command} (${known.milestone ?? '?'})`);
    return 2;
  }
  try {
    return await known.run(rest);
  } catch (e) {
    const usage = parseArgsProblem(e);
    if (usage) throw new CliError(`${usage}\n도움말: hq ${command} --help`);
    throw e;
  }
}

/** node:util parseArgs의 옵션 오류(영어, 스택과 함께 나옴)를 한 줄로. 옵션 오류가 아니면 null */
function parseArgsProblem(e: unknown): string | null {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !code.startsWith('ERR_PARSE_ARGS_')) return null;
  const message = e instanceof Error ? e.message : '';
  const quoted = /'([^']+)'/.exec(message)?.[1] ?? '';
  const option = quoted.replace(/ <value>$/, '');
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') return `알 수 없는 옵션: ${option}`;
  if (code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') return `이 명령은 인자를 받지 않습니다: ${option}`;
  if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    if (/argument missing/.test(message)) return `옵션 ${option}에 값을 주세요`;
    if (/does not take an argument/.test(message)) return `값을 받지 않는 옵션입니다: ${option}`;
    if (/ambiguous/.test(message)) return `옵션 ${option}의 값이 -로 시작합니다. 값이 맞으면 ${option}=<값>으로 주세요`;
  }
  return `옵션 오류: ${message.split('\n')[0]}`;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    if (e instanceof CliError) {
      console.error(e.message);
      process.exitCode = e.exitCode;
      return;
    }
    console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    process.exitCode = 1;
  },
);
