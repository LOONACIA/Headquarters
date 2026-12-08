// 에이전트 스킬 "hq" 설치 (다른 세션이 HQ에 의뢰를 넘기는 법). CLI(hq skill)와 앱(길드 설정)이 함께 쓴다.
// 스킬 글은 packages/cli/skill/SKILL.md, 그 안의 {{HQ}} 자리에 이 컴퓨터의 hq 명령(절대 경로)을 넣는다.
// 설치하는 곳은 둘: Claude Code의 사용자 스킬 폴더, Codex와 Antigravity가 함께 읽는 사용자 스킬 폴더(~/.agents/skills). 글은 같다.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentId } from './agent.js';

/** 설치한 파일에 남기는 표시 (남의 hq 스킬을 덮어쓰거나 지우지 않게). 알아보는 데는 앞의 고정된 부분만 쓴다: 설명 글을 고쳐도 이전 설치를 알아보게 */
export const HQ_SKILL_MANAGED = 'hq-skill:managed';
export const HQ_SKILL_MARK = `<!-- ${HQ_SKILL_MANAGED} · hq skill install(또는 앱 설정)로 만든 파일. 고치려면 Headquarters의 packages/cli/skill/SKILL.md를 고치고 다시 설치 -->`;

export type HqSkillState = 'missing' | 'current' | 'outdated' | 'foreign';

export interface HqSkillStatus {
  state: HqSkillState;
  /** 스킬 파일 (…/skills/hq/SKILL.md) */
  file: string;
}

/**
 * 스킬을 설치하는 곳. claude: Claude Code(~/.claude/skills), agents: Codex와 Antigravity가 함께 읽는 ~/.agents/skills.
 * 둘을 따로 둘 수 없다: 두 CLI 모두 그 폴더를 직접 읽는다 (설계 4.4절, 기술 검증 S9)
 */
export const HQ_SKILL_TARGETS = ['claude', 'agents'] as const;
export type HqSkillTarget = (typeof HQ_SKILL_TARGETS)[number];

/** 그곳의 스킬을 읽는 에이전트 */
export const HQ_SKILL_READERS: Readonly<Record<HqSkillTarget, readonly AgentId[]>> = Object.freeze({ claude: ['claude-code'], agents: ['codex', 'antigravity'] });

/** 곳마다 상태. unreadable: 스킬 파일을 읽지 못함(폴더이거나 권한 없음). 그곳은 건드리지 않고 다른 곳은 그대로 보인다 */
export interface HqSkillTargetStatus {
  target: HqSkillTarget;
  state: HqSkillState | 'unreadable';
  file: string;
  /** unreadable일 때 까닭 */
  error?: string;
}

export function isHqSkillTarget(v: unknown): v is HqSkillTarget {
  return typeof v === 'string' && (HQ_SKILL_TARGETS as readonly string[]).includes(v);
}

/** 점검용: Codex·Antigravity 곳을 이 폴더로 (화면 점검이 길드장의 ~/.agents/skills를 읽고 쓰지 않게. Claude Code 곳은 CLAUDE_CONFIG_DIR) */
export const HQ_AGENTS_SKILLS_DIR_ENV = 'HQ_AGENTS_SKILLS_DIR';

/** 스킬 글과 hq 명령 (core의 src와 dist 어디서 불러도 같은 곳: packages/cli) */
export function hqSkillSource(): { template: string; mainJs: string } {
  const at = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
  return { template: at('../../cli/skill/SKILL.md'), mainJs: at('../../cli/dist/main.js') };
}

/**
 * 사용자 스킬 폴더. claude: CLAUDE_CONFIG_DIR(있으면) 또는 ~/.claude 아래 skills. agents: HQ_AGENTS_SKILLS_DIR(점검용, 있으면) 또는 ~/.agents/skills.
 * 홈은 os.homedir() (Windows에서는 USERPROFILE을 먼저 본다)
 */
export function defaultSkillsDir(target: HqSkillTarget = 'claude', env: NodeJS.ProcessEnv = process.env): string {
  if (target === 'agents') {
    const over = env[HQ_AGENTS_SKILLS_DIR_ENV];
    return over ? path.resolve(over) : path.join(os.homedir(), '.agents', 'skills');
  }
  return path.join(env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude'), 'skills');
}

/** 곳마다 스킬 폴더 (주지 않은 곳은 기본 폴더) */
export function hqSkillDirs(over: Readonly<Partial<Record<HqSkillTarget, string>>> = {}, env: NodeJS.ProcessEnv = process.env): Record<HqSkillTarget, string> {
  return { claude: over.claude ?? defaultSkillsDir('claude', env), agents: over.agents ?? defaultSkillsDir('agents', env) };
}

/** 모든 곳의 설치 상태 (앱의 길드 설정). 한 곳을 읽지 못해도 다른 곳은 보인다 */
export function hqSkillStatuses(dirs: Record<HqSkillTarget, string>, wanted: string): HqSkillTargetStatus[] {
  return HQ_SKILL_TARGETS.map((target) => {
    try {
      return { target, ...hqSkillStatus(dirs[target], wanted) };
    } catch (e) {
      return { target, state: 'unreadable', file: skillFile(dirs[target]), error: e instanceof Error ? e.message : String(e) };
    }
  });
}

/**
 * 셸(Git Bash, PowerShell) 어디서나 쓸 수 있게 슬래시로. 경로에 $가 있으면 두 셸 모두 큰따옴표 안에서 변수로 풀므로 작은따옴표로.
 * home: 앱 데이터 폴더가 기본과 다르면 붙인다 (설치한 쪽과 같은 저장소를 보게)
 */
export function hqCommandFor(mainJs: string, home?: string): string {
  const quote = (p: string) => {
    const s = path.resolve(p).replaceAll('\\', '/');
    return s.includes('$') && !s.includes("'") ? `'${s}'` : `"${s}"`;
  };
  return `node ${quote(mainJs)}${home ? ` --home ${quote(home)}` : ''}`;
}

export function renderHqSkill(template: string, hqCommand: string): string {
  // 함수로 바꾼다: 문자열로 주면 $&, $' 같은 대체 패턴을 풀어 버린다
  const body = template.replaceAll('{{HQ}}', () => hqCommand);
  // 머리(frontmatter) 바로 뒤에 표시
  const end = body.indexOf('\n---', 4);
  if (!body.startsWith('---') || end < 0) throw new Error('스킬 글의 머리(---)를 찾지 못했습니다');
  const cut = body.indexOf('\n', end + 1) + 1;
  return `${body.slice(0, cut)}${HQ_SKILL_MARK}\n${body.slice(cut)}`;
}

/**
 * 이 컴퓨터에 설치할 스킬 글. HQ_HOME(앱 데이터 폴더)을 바꿔 쓰는 중이면 명령에 --home을 붙인다.
 * 빌드 여부는 보지 않는다: CLI는 dist에서 돌고 앱도 같은 빌드로 열리므로 (테스트는 소스에서 돌아 dist가 없을 수 있음)
 */
export function currentHqSkill(source = hqSkillSource(), env: NodeJS.ProcessEnv = process.env): string {
  return renderHqSkill(readFileSync(source.template, 'utf8'), hqCommandFor(source.mainJs, env.HQ_HOME ? path.resolve(env.HQ_HOME) : undefined));
}

const skillFile = (skillsDir: string) => path.join(path.resolve(skillsDir), 'hq', 'SKILL.md');

/** 설치 상태: 없음, 최신, 이전 것(앱의 스킬 글이나 hq 경로가 바뀜), 남의 hq 스킬 */
export function hqSkillStatus(skillsDir: string, wanted: string): HqSkillStatus {
  const file = skillFile(skillsDir);
  if (!existsSync(file)) return { state: 'missing', file };
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    throw new Error(`스킬 파일을 읽지 못했습니다: ${file}${typeof code === 'string' ? ` (${code})` : ''}`);
  }
  if (!text.includes(`<!-- ${HQ_SKILL_MANAGED}`)) return { state: 'foreign', file };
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
