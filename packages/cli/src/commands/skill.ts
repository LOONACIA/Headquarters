// hq skill: Claude Code 스킬 "hq"(다른 세션이 HQ에 의뢰를 넘기는 법)를 설치·제거한다. 앱의 길드 설정에도 같은 버튼이 있다.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { currentHqSkill, defaultSkillsDir, hqSkillStatus, installHqSkill, uninstallHqSkill, type HqSkillState } from '@hq/core';
import { CliError } from '../context.js';

export const SKILL_HELP = `사용법: hq skill <install|uninstall|status> [옵션]

Claude Code 스킬 "hq"를 설치합니다. 설치하면 Claude Code 세션에서 "HQ에 맡겨"라고 할 때
의뢰를 붙이고(hq submit) 결재나 끝을 기다려(hq wait) 결과를 전합니다. 결재는 앱에서 길드장이 합니다.
앱의 길드 설정에서도 설치·제거할 수 있습니다.

옵션:
  --dir <폴더>   스킬 폴더 (기본: ~/.claude/skills, CLAUDE_CONFIG_DIR가 있으면 그 아래. 저장소 하나에만: <저장소>/.claude/skills)
  --print        설치하지 않고 내용만 출력 (install)
  --force        같은 이름의 다른 스킬이 있어도 덮어씀 (install)`;

const STATE_TEXT: Record<HqSkillState, string> = {
  missing: '설치하지 않음',
  current: '설치됨 (최신)',
  outdated: '설치됨 · 이전 것 (hq skill install로 업데이트)',
  foreign: '같은 이름의 다른 스킬이 있음',
};

export async function skillCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { dir: { type: 'string' }, print: { type: 'boolean' }, force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  const sub = positionals[0];
  if (values.help || (sub !== 'install' && sub !== 'uninstall' && sub !== 'status')) {
    console.log(SKILL_HELP);
    return values.help ? 0 : 2;
  }
  const dir = values.dir ? path.resolve(values.dir) : defaultSkillsDir();
  let wanted: string;
  try {
    wanted = currentHqSkill();
  } catch (e) {
    throw new CliError(e instanceof Error ? e.message : String(e));
  }
  if (sub === 'install' && values.print) {
    console.log(wanted);
    return 0;
  }
  try {
    if (sub === 'status') {
      const s = hqSkillStatus(dir, wanted);
      console.log(`${STATE_TEXT[s.state]}: ${s.file}`);
      return 0;
    }
    if (sub === 'uninstall') {
      const before = hqSkillStatus(dir, wanted).state;
      const s = uninstallHqSkill(dir, wanted);
      console.log(before === 'missing' ? `설치되어 있지 않습니다: ${s.file}` : `제거했습니다: ${s.file}`);
      return 0;
    }
    const s = installHqSkill(dir, wanted, { force: values.force ?? false });
    console.log(`설치했습니다: ${s.file}`);
    console.log('새 Claude Code 세션부터 "HQ에 맡겨"처럼 말하면 씁니다. 결재는 앱에서 합니다.');
    return 0;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new CliError(sub === 'install' && msg.includes('다른 "hq" 스킬') ? `${msg} (덮어쓰려면 --force)` : msg);
  }
}
