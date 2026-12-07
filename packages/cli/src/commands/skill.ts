// hq skill install: Claude Code 스킬(다른 세션이 HQ에 의뢰를 넘기는 법)을 설치한다.
// 스킬 글(packages/cli/skill/SKILL.md)의 {{HQ}} 자리에 이 컴퓨터의 hq 명령(절대 경로)을 넣는다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CliError } from '../context.js';

export const SKILL_HELP = `사용법: hq skill install [옵션]

Claude Code 스킬 "hq"를 설치합니다. 설치하면 Claude Code 세션에서 "HQ에 맡겨"라고 할 때
의뢰를 붙이고(hq submit) 결재나 끝을 기다려(hq wait) 결과를 전합니다. 결재는 앱에서 길드장이 합니다.

옵션:
  --dir <폴더>   스킬 폴더 (기본: ~/.claude/skills, 저장소 하나에만: <저장소>/.claude/skills)
  --print        설치하지 않고 내용만 출력
  --force        같은 이름의 다른 스킬이 있어도 덮어씀`;

/** 설치한 파일에 남기는 표시 (다시 설치할 때 남의 스킬을 덮어쓰지 않게) */
const MARK = '<!-- hq skill install로 만든 파일. 고치려면 Headquarters의 packages/cli/skill/SKILL.md를 고치고 다시 설치 -->';

/** src/commands와 dist/commands 어디서 불러도 같은 곳 */
const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export function renderSkill(template: string, hqCommand: string): string {
  const body = template.replaceAll('{{HQ}}', hqCommand);
  // 머리(frontmatter) 바로 뒤에 표시
  const end = body.indexOf('\n---', 4);
  if (!body.startsWith('---') || end < 0) throw new CliError('스킬 글의 머리(---)를 찾지 못했습니다');
  const cut = body.indexOf('\n', end + 1) + 1;
  return `${body.slice(0, cut)}${MARK}\n${body.slice(cut)}`;
}

/** 셸(Git Bash, PowerShell) 어디서나 쓸 수 있게 슬래시로 */
export function hqCommand(mainJs = here('../../dist/main.js')): string {
  return `node "${path.resolve(mainJs).replaceAll('\\', '/')}"`;
}

export async function skillCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { dir: { type: 'string' }, print: { type: 'boolean' }, force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help || positionals[0] !== 'install') {
    console.log(SKILL_HELP);
    return values.help ? 0 : 2;
  }
  const mainJs = here('../../dist/main.js');
  if (!existsSync(mainJs)) throw new CliError(`hq가 빌드되지 않았습니다: ${mainJs} (npm run build)`);
  const text = renderSkill(readFileSync(here('../../skill/SKILL.md'), 'utf8'), hqCommand(mainJs));
  if (values.print) {
    console.log(text);
    return 0;
  }
  const dir = path.join(path.resolve(values.dir ?? path.join(os.homedir(), '.claude', 'skills')), 'hq');
  const file = path.join(dir, 'SKILL.md');
  if (existsSync(file) && !values.force && !readFileSync(file, 'utf8').includes(MARK)) {
    throw new CliError(`이미 다른 "hq" 스킬이 있습니다: ${file} (덮어쓰려면 --force)`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, text);
  console.log(`설치했습니다: ${file}`);
  console.log('새 Claude Code 세션부터 "HQ에 맡겨"처럼 말하면 씁니다. 결재는 앱에서 합니다.');
  return 0;
}
