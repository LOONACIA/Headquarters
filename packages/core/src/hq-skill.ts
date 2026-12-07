// Claude Code 스킬 "hq" 설치 (다른 세션이 HQ에 의뢰를 넘기는 법). CLI(hq skill)와 앱(길드 설정)이 함께 쓴다.
// 스킬 글은 packages/cli/skill/SKILL.md, 그 안의 {{HQ}} 자리에 이 컴퓨터의 hq 명령(절대 경로)을 넣는다.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 설치한 파일에 남기는 표시 (남의 hq 스킬을 덮어쓰거나 지우지 않게) */
export const HQ_SKILL_MARK = '<!-- hq skill install로 만든 파일. 고치려면 Headquarters의 packages/cli/skill/SKILL.md를 고치고 다시 설치 -->';

export type HqSkillState = 'missing' | 'current' | 'outdated' | 'foreign';

export interface HqSkillStatus {
  state: HqSkillState;
  /** 스킬 파일 (…/skills/hq/SKILL.md) */
  file: string;
}

/** 스킬 글과 hq 명령 (core의 src와 dist 어디서 불러도 같은 곳: packages/cli) */
export function hqSkillSource(): { template: string; mainJs: string } {
  const at = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
  return { template: at('../../cli/skill/SKILL.md'), mainJs: at('../../cli/dist/main.js') };
}

/** Claude Code의 사용자 스킬 폴더: CLAUDE_CONFIG_DIR(있으면) 또는 ~/.claude 아래 skills */
export function defaultSkillsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude'), 'skills');
}

/** 셸(Git Bash, PowerShell) 어디서나 쓸 수 있게 슬래시로 */
export function hqCommandFor(mainJs: string): string {
  return `node "${path.resolve(mainJs).replaceAll('\\', '/')}"`;
}

export function renderHqSkill(template: string, hqCommand: string): string {
  const body = template.replaceAll('{{HQ}}', hqCommand);
  // 머리(frontmatter) 바로 뒤에 표시
  const end = body.indexOf('\n---', 4);
  if (!body.startsWith('---') || end < 0) throw new Error('스킬 글의 머리(---)를 찾지 못했습니다');
  const cut = body.indexOf('\n', end + 1) + 1;
  return `${body.slice(0, cut)}${HQ_SKILL_MARK}\n${body.slice(cut)}`;
}

/** 이 컴퓨터에 설치할 스킬 글. hq가 빌드되지 않았으면 오류 */
export function currentHqSkill(source = hqSkillSource()): string {
  if (!existsSync(source.mainJs)) throw new Error(`hq가 빌드되지 않았습니다: ${source.mainJs} (npm run build)`);
  return renderHqSkill(readFileSync(source.template, 'utf8'), hqCommandFor(source.mainJs));
}

const skillFile = (skillsDir: string) => path.join(path.resolve(skillsDir), 'hq', 'SKILL.md');

/** 설치 상태: 없음, 최신, 이전 것(앱의 스킬 글이나 hq 경로가 바뀜), 남의 hq 스킬 */
export function hqSkillStatus(skillsDir: string, wanted: string): HqSkillStatus {
  const file = skillFile(skillsDir);
  if (!existsSync(file)) return { state: 'missing', file };
  const text = readFileSync(file, 'utf8');
  if (!text.includes(HQ_SKILL_MARK)) return { state: 'foreign', file };
  return { state: text === wanted ? 'current' : 'outdated', file };
}

/** 설치(또는 업데이트). 남의 hq 스킬은 force 없이 덮어쓰지 않는다 */
export function installHqSkill(skillsDir: string, wanted: string, o: { force?: boolean } = {}): HqSkillStatus {
  const now = hqSkillStatus(skillsDir, wanted);
  if (now.state === 'foreign' && !o.force) throw new Error(`이미 다른 "hq" 스킬이 있습니다: ${now.file}`);
  mkdirSync(path.dirname(now.file), { recursive: true });
  writeFileSync(now.file, wanted);
  return { state: 'current', file: now.file };
}

/** 제거. 이 앱이 설치한 것만 지운다 (폴더가 비면 폴더도) */
export function uninstallHqSkill(skillsDir: string, wanted: string): HqSkillStatus {
  const now = hqSkillStatus(skillsDir, wanted);
  if (now.state === 'foreign') throw new Error(`이 앱이 설치한 스킬이 아니라 지우지 않습니다: ${now.file}`);
  if (now.state === 'missing') return now;
  rmSync(now.file);
  const dir = path.dirname(now.file);
  if (readdirSync(dir).length === 0) rmdirSync(dir);
  return { state: 'missing', file: now.file };
}
