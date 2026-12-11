// 의뢰에 붙인 참고 자료 (결정 65): 복사가 원본을 잃거나 밖으로 새지 않는지, 모든 담당이 읽되 구현이 고치지 못하는지
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appPaths, AttachmentError, copyAttachments, listAttachments, removeTree } from '@hq/core';
import { harness } from './harness.js';

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

/** 한글 경로 아래에 자료를 만든다 */
function sources(): { root: string; spec: string; dir: string; outside: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), '첨부 자료-'));
  temps.push(root);
  const spec = path.join(root, '기획서.md');
  writeFileSync(spec, '# 기획\n쿠폰 규칙\n');
  const dir = path.join(root, '그림');
  mkdirSync(path.join(dir, '안쪽'), { recursive: true });
  writeFileSync(path.join(dir, '화면.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(path.join(dir, '안쪽', '메모.txt'), '가나다');
  const outside = path.join(root, '밖');
  mkdirSync(outside);
  writeFileSync(path.join(outside, '비밀.txt'), 'secret');
  return { root, spec, dir, outside };
}

describe('첨부 복사', () => {
  it('파일·폴더를 그대로 복사하고, 같은 이름은 번호를 붙이고, 복사본은 고칠 수 없고, 폴더 속 링크는 따라가지 않는다', () => {
    const s = sources();
    // 폴더 안의 정션: 밖의 폴더를 가리킨다 (따라가면 붙이지 않은 자료가 새어 들어감)
    symlinkSync(s.outside, path.join(s.dir, '링크'), 'junction');
    const other = path.join(s.root, '다른 곳');
    mkdirSync(other);
    const same = path.join(other, '기획서.md');
    writeFileSync(same, '# 다른 기획\n');
    const dest = path.join(s.root, 'runs', 'r1', 'attachments');

    const r = copyAttachments([s.spec, s.dir, same], dest);

    expect(r.skippedLinks).toBe(1);
    expect(r.entries).toEqual([
      { name: '기획서.md', kind: 'file', bytes: 23, files: 1 },
      { name: '그림', kind: 'dir', bytes: 13, files: 2 },
      { name: '기획서 (2).md', kind: 'file', bytes: 16, files: 1 },
    ]);
    expect(readFileSync(path.join(dest, '기획서.md'), 'utf8')).toBe('# 기획\n쿠폰 규칙\n');
    expect(readFileSync(path.join(dest, '기획서 (2).md'), 'utf8')).toBe('# 다른 기획\n');
    expect(readFileSync(path.join(dest, '그림', '안쪽', '메모.txt'), 'utf8')).toBe('가나다');
    expect(existsSync(path.join(dest, '그림', '링크'))).toBe(false);
    // 구현 담당이 기준 자료를 고쳐 검증을 속이지 못하게
    expect(() => writeFileSync(path.join(dest, '기획서.md'), '바꿈')).toThrow();
    expect(() => writeFileSync(path.join(dest, '그림', '안쪽', '메모.txt'), '바꿈')).toThrow();
    // 원본은 그대로 고칠 수 있다 (원본을 읽기 전용으로 만들지 않음)
    writeFileSync(s.spec, '# 기획\n쿠폰 규칙\n');
    expect(listAttachments(dest).map((e) => e.name).sort()).toEqual(r.entries.map((e) => e.name).sort());
    // 거래처를 지울 때처럼 지우면 읽기 전용 복사본도 남지 않는다 (Node 24의 rmSync는 읽기 전용 파일에서 EPERM)
    removeTree(path.join(s.root, 'runs'));
    expect(existsSync(dest)).toBe(false);
  });

  it('붙일 수 없는 것은 복사를 시작하기 전에 거절하고 첨부 폴더를 만들지 않는다', () => {
    const s = sources();
    const dest = path.join(s.root, 'runs', 'r1', 'attachments');
    const refuse = (list: string[], why: RegExp, limits?: { maxBytes: number; maxFiles: number }) => {
      expect(() => copyAttachments(list, dest, limits)).toThrow(AttachmentError);
      expect(() => copyAttachments(list, dest, limits)).toThrow(why);
      expect(existsSync(dest)).toBe(false);
    };
    refuse(['기획서.md'], /절대 경로/);
    refuse([s.spec, path.join(s.root, '없는 파일.md')], /없습니다/);
    // 앱 데이터를 품은 폴더: 자기 자신 속으로 끝없이 복사하게 된다
    refuse([s.root], /품은 폴더/);
    refuse([s.spec, s.dir], /너무 많습니다/, { maxBytes: 1024, maxFiles: 2 });
    refuse([s.spec, s.dir], /너무 큽니다/, { maxBytes: 20, maxFiles: 100 });
  });
});

describe('첨부를 담당에게 건넴', { timeout: 60_000 }, () => {
  it('설계·구현·감정 모두 첨부 폴더를 읽게 열고 프롬프트에 목록을 싣는다. 구현에는 첨부 밖의 폴더를 열지 않는다', async () => {
    const h = harness();
    const s = sources();
    const run = h.engine.createRun('sample', '기획서대로 장바구니에 itemCount를 추가해 줘', { attachments: [s.spec, s.dir] });
    const dir = appPaths(h.t.hqHome).run(run.id).attachments;
    expect(listAttachments(dir).map((e) => e.name)).toEqual(['그림', '기획서.md']);

    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);

    const requests = [...h.claude.requests, ...h.codex.requests, ...h.agy.requests];
    expect(new Set(requests.map((r) => r.role))).toEqual(new Set(['design', 'implement', 'verify']));
    for (const r of requests) {
      expect(r.readDirs).toContain(dir);
      expect(r.prompt).toContain(`## 첨부 자료`);
      expect(r.prompt).toContain('`그림/안쪽/메모.txt`');
    }
    // 쓰기 모드의 Claude는 연 폴더의 편집을 자동 승인한다: 구현에 검사 산출물·증거 폴더를 함께 열지 않는다
    for (const r of requests.filter((x) => x.role === 'implement')) expect(r.readDirs).toEqual([dir]);
  });

  it('첨부를 붙이지 못하면 의뢰를 만들지 않고, 복사하다 실패하면 반쯤 복사한 자료와 실행 폴더를 남기지 않는다', () => {
    const h = harness();
    const s = sources();
    const runs = path.join(h.t.hqHome, 'runs');
    expect(() => h.engine.createRun('sample', '기획서대로 해 줘', { attachments: [path.join(s.root, '없음.md')] })).toThrow(AttachmentError);
    // 둘째 파일을 읽지 못하게 막아, 첫 파일을 (읽기 전용으로) 복사한 뒤 실패하게 한다
    const locked = path.join(s.dir, '화면.png');
    const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    execFileSync('icacls', [locked, '/deny', `${user}:(R)`], { stdio: 'ignore' });
    try {
      expect(() => h.engine.createRun('sample', '기획서대로 해 줘', { attachments: [s.spec, s.dir] })).toThrow(AttachmentError);
    } finally {
      execFileSync('icacls', [locked, '/remove:d', user], { stdio: 'ignore' });
    }
    expect(h.store.listRuns({ projectId: 'sample' })).toEqual([]);
    expect(existsSync(runs) ? readdirSync(runs) : []).toEqual([]);
  });
});
