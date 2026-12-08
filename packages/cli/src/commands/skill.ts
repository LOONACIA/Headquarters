// hq skill: 에이전트 스킬 "hq"(다른 세션이 HQ에 의뢰를 넘기는 법)를 설치·제거한다. 앱의 길드 설정에도 같은 버튼이 있다.
// 설치하는 곳은 둘: Claude Code(~/.claude/skills), Codex와 Antigravity가 함께 읽는 ~/.agents/skills.
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  currentHqSkill,
  HQ_SKILL_TARGETS,
  hqSkillDirs,
  hqSkillStatus,
  installHqSkill,
  uninstallHqSkill,
  type HqSkillState,
  type HqSkillTarget,
} from '@hq/core';
import { CliError } from '../context.js';

export const SKILL_HELP = `사용법: hq skill <install|uninstall|status> [옵션]

에이전트 스킬 "hq"를 설치합니다. 설치하면 Claude Code·Codex·Antigravity 세션에서 "HQ에 맡겨"라고 할 때
의뢰를 붙이고(hq submit) 결재나 끝을 기다려(hq wait) 결과를 전합니다. 결재는 앱에서 길드장이 합니다.
앱의 길드 설정에서도 설치·제거할 수 있습니다.

설치하는 곳:
  claude-code            ~/.claude/skills (CLAUDE_CONFIG_DIR가 있으면 그 아래)
  codex, antigravity     ~/.agents/skills (두 에이전트가 같은 폴더를 읽어 함께 설치·제거됩니다)

옵션:
  --agent <이름>   claude-code, codex, antigravity, all 중 하나 (기본: all)
  --dir <폴더>     정한 스킬 폴더 하나에만 (예: 저장소 하나에만 <저장소>/.claude/skills 또는 <저장소>/.agents/skills)
  --print          설치하지 않고 내용만 출력 (install)
  --force          같은 이름의 다른 스킬이 있어도 덮어씀 (install)`;

const STATE_TEXT: Record<HqSkillState, string> = {
  missing: '설치하지 않음',
  current: '설치됨 (최신)',
  outdated: '설치됨 · 이전 것 (hq skill install로 업데이트)',
  foreign: '같은 이름의 다른 스킬이 있음',
};

const TARGET_TEXT: Record<HqSkillTarget, string> = { claude: 'Claude Code', agents: 'Codex·Antigravity' };

const AGENT_TARGETS: Record<string, readonly HqSkillTarget[]> = {
  all: HQ_SKILL_TARGETS,
  'claude-code': ['claude'],
  codex: ['agents'],
  antigravity: ['agents'],
};

export async function skillCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { agent: { type: 'string' }, dir: { type: 'string' }, print: { type: 'boolean' }, force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  const sub = positionals[0];
  if (values.help || (sub !== 'install' && sub !== 'uninstall' && sub !== 'status')) {
    console.log(SKILL_HELP);
    return values.help ? 0 : 2;
  }
  const agent = values.agent ?? 'all';
  // 객체 자신의 키만 (constructor, toString 같은 이름을 값으로 받지 않게)
  const targets = Object.hasOwn(AGENT_TARGETS, agent) ? AGENT_TARGETS[agent] : undefined;
  if (!targets) throw new CliError(`--agent는 ${Object.keys(AGENT_TARGETS).join(', ')} 중 하나입니다: ${values.agent}`);
  if (values.dir && values.agent) throw new CliError('--dir와 --agent는 함께 쓰지 않습니다 (--dir는 정한 폴더 하나에만 설치)');
  // --dir면 그 폴더 하나 (이름표 없이)
  const dirs = hqSkillDirs();
  const places: { label: string | null; dir: string }[] = values.dir ? [{ label: null, dir: path.resolve(values.dir) }] : targets.map((t) => ({ label: TARGET_TEXT[t], dir: dirs[t] }));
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
  const head = (label: string | null) => (label ? `${label}: ` : '');
  if (sub === 'status') {
    // 한 곳을 읽지 못해도 나머지는 보인다
    let unreadable = false;
    for (const p of places) {
      try {
        const s = hqSkillStatus(p.dir, wanted);
        console.log(`${head(p.label)}${STATE_TEXT[s.state]} · ${s.file}`);
      } catch (e) {
        unreadable = true;
        console.log(`${head(p.label)}${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return unreadable ? 2 : 0;
  }
  // 한 곳이 실패해도 나머지는 한다 (남의 hq 스킬이 한 곳에만 있을 수 있음)
  const failed: string[] = [];
  for (const p of places) {
    try {
      if (sub === 'uninstall') {
        const before = hqSkillStatus(p.dir, wanted).state;
        const s = uninstallHqSkill(p.dir, wanted);
        console.log(`${head(p.label)}${before === 'missing' ? '설치되어 있지 않습니다' : '제거했습니다'} · ${s.file}`);
      } else {
        const s = installHqSkill(p.dir, wanted, { force: values.force ?? false });
        console.log(`${head(p.label)}설치했습니다 · ${s.file}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      failed.push(`${head(p.label)}${sub === 'install' && msg.includes('다른 "hq" 스킬') ? `${msg} (덮어쓰려면 --force)` : msg}`);
    }
  }
  if (sub === 'install' && failed.length < places.length) console.log('새 세션부터 "HQ에 맡겨"처럼 말하면 씁니다. 결재는 앱에서 합니다.');
  if (failed.length) throw new CliError(failed.join('\n'));
  return 0;
}
