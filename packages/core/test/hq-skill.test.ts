// Claude Code 스킬 "hq" 설치: 스킬 글 만들기, 상태(없음·최신·이전 것·남의 것), 설치·제거
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSkillsDir, HQ_SKILL_MARK, hqCommandFor, hqSkillSource, hqSkillStatus, installHqSkill, renderHqSkill, uninstallHqSkill } from '@hq/core';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'hq-스킬-'));
  dirs.push(d);
  return d;
};

describe('Claude Code 스킬 hq', () => {
  it('스킬 글: {{HQ}} 자리에 hq 명령, 머리 바로 뒤에 표시', () => {
    const template = readFileSync(hqSkillSource().template, 'utf8');
    const text = renderHqSkill(template, hqCommandFor('C:\\x\\hq\\dist\\main.js'));
    expect(text.startsWith('---\nname: hq\n')).toBe(true);
    expect(text).not.toContain('{{HQ}}');
    expect(text).toContain('HQ 명령: `node "C:/x/hq/dist/main.js"`');
    expect(text.split('\n---\n')[1]?.startsWith(HQ_SKILL_MARK)).toBe(true);
    expect(() => renderHqSkill('머리 없음', 'node x')).toThrow(/머리/);
  });

  it('hq 명령: 경로의 $는 작은따옴표로 (셸이 변수로 풀지 않게), 대체 패턴도 그대로, 앱 데이터 폴더는 --home', () => {
    expect(hqCommandFor('C:\\a$b\\main.js')).toBe("node 'C:/a$b/main.js'");
    expect(renderHqSkill('---\nname: hq\n---\n{{HQ}}\n', "node 'C:/x$&y/main.js'")).toContain("node 'C:/x$&y/main.js'");
    expect(hqCommandFor('C:\\hq\\main.js', 'D:\\data')).toBe('node "C:/hq/main.js" --home "D:/data"');
  });

  it('표시의 고정된 앞부분으로 알아본다 (설명 글이 바뀐 이전 설치도 "이전 것")', () => {
    const dir = tempDir();
    const wanted = renderHqSkill('---\nname: hq\n---\n본문\n', 'node "a.js"');
    mkdirSync(path.join(dir, 'hq'), { recursive: true });
    writeFileSync(path.join(dir, 'hq', 'SKILL.md'), '---\nname: hq\n---\n<!-- hq-skill:managed · 예전 설명 -->\n본문\n');
    expect(hqSkillStatus(dir, wanted).state).toBe('outdated');
  });

  it('스킬 폴더: CLAUDE_CONFIG_DIR가 있으면 그 아래, 없으면 ~/.claude 아래', () => {
    expect(defaultSkillsDir({ CLAUDE_CONFIG_DIR: 'C:\\cfg' })).toBe(path.join(path.resolve('C:\\cfg'), 'skills'));
    expect(defaultSkillsDir({})).toBe(path.join(os.homedir(), '.claude', 'skills'));
  });

  it('상태와 설치·업데이트·제거, 남의 hq 스킬은 덮어쓰거나 지우지 않는다', () => {
    const dir = tempDir();
    const v1 = renderHqSkill('---\nname: hq\ndescription: 시험\n---\n본문 {{HQ}}\n', 'node "a.js"');
    const v2 = renderHqSkill('---\nname: hq\ndescription: 시험\n---\n본문 {{HQ}}\n', 'node "b.js"');
    const file = path.join(dir, 'hq', 'SKILL.md');
    expect(hqSkillStatus(dir, v1)).toEqual({ state: 'missing', file });
    expect(installHqSkill(dir, v1)).toEqual({ state: 'current', file });
    expect(hqSkillStatus(dir, v1).state).toBe('current');
    // 앱의 스킬 글이나 hq 경로가 바뀌면 이전 것 → 다시 설치로 업데이트
    expect(hqSkillStatus(dir, v2).state).toBe('outdated');
    installHqSkill(dir, v2);
    expect(readFileSync(file, 'utf8')).toBe(v2);

    writeFileSync(file, '---\nname: hq\ndescription: 남의 것\n---\n');
    expect(hqSkillStatus(dir, v2).state).toBe('foreign');
    expect(() => installHqSkill(dir, v2)).toThrow(/이미 다른 "hq" 스킬/);
    expect(() => uninstallHqSkill(dir, v2)).toThrow(/이 앱이 설치한 스킬이 아니라/);
    expect(readFileSync(file, 'utf8')).toContain('남의 것');
    installHqSkill(dir, v2, { force: true });

    // 제거: 폴더가 비면 폴더도. 다른 파일이 있으면 폴더는 둔다
    expect(uninstallHqSkill(dir, v2)).toEqual({ state: 'missing', file });
    expect(existsSync(path.join(dir, 'hq'))).toBe(false);
    expect(uninstallHqSkill(dir, v2).state).toBe('missing');
    installHqSkill(dir, v2);
    mkdirSync(path.join(dir, 'hq', 'notes'), { recursive: true });
    uninstallHqSkill(dir, v2);
    expect(existsSync(path.join(dir, 'hq', 'notes'))).toBe(true);
  });
});
