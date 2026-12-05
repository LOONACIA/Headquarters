#!/usr/bin/env node
// hq: Headquarters 개발용 CLI (개발 단계 ②). 최종 데스크톱 앱은 같은 엔진(@hq/core)을 쓴다.
import { readFileSync } from 'node:fs';
import { appDataRoot } from '@hq/core';
import { agentRun } from './commands/agent-run.js';
import { doctor } from './commands/doctor.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

interface Command {
  name: string;
  summary: string;
  /** 구현 예정 마일스톤. 구현되면 run을 채운다 */
  milestone?: string;
  run?: (args: string[]) => Promise<number>;
}

const COMMANDS: Command[] = [
  { name: 'doctor', summary: '세 CLI의 설치·버전, git 긴 경로, Chrome, gh 상태를 확인한다', run: doctor },
  { name: 'agent-run', summary: '(디버그) 어댑터 하나를 단독으로 실행한다', run: agentRun },
  { name: 'project add|show|edit', summary: '프로젝트를 등록하고 검사·개발 서버 설정을 확정한다', milestone: 'M2' },
  { name: 'run', summary: '목표(의뢰)를 받아 파이프라인을 실행한다. 게이트에서는 터미널로 묻는다', milestone: 'M2' },
  { name: 'resume', summary: '중단되거나 게이트에서 멈춘 실행을 이어 간다', milestone: 'M2' },
  { name: 'status|list', summary: '실행 상태와 목록을 본다', milestone: 'M2' },
  { name: 'log', summary: '실행 이벤트를 본다 (--follow로 실시간)', milestone: 'M2' },
  { name: 'cancel', summary: '실행을 취소한다 (자식 프로세스 트리 종료)', milestone: 'M5' },
  { name: 'experiment', summary: '파이프라인과 단독 실행을 비교한다 (report로 결과 표)', milestone: 'M6' },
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
    '',
    `앱 데이터: ${appDataRoot()}  (HQ_HOME 환경 변수로 바꿀 수 있음)`,
  ].join('\n');
}

async function main(argv: string[]): Promise<number> {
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
  if (!known.run) {
    console.error(`아직 구현되지 않은 명령입니다: ${command} (${known.milestone ?? '?'})`);
    return 2;
  }
  return known.run(rest);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    process.exitCode = 1;
  },
);
