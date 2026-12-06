// 대상 저장소·PR로 나가는 글에서 이 컴퓨터의 경로(사용자 이름이 든 앱 데이터·홈 폴더)를 가린다
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, localPathMasker, repoPathMasker } from '@hq/core';
import { DESIGN, harness, PASS } from './harness.js';

describe('경로 가리기', () => {
  const m = localPathMasker(
    [
      { path: 'C:\\Users\\gildong\\AppData\\Roaming\\Headquarters', label: '<앱 데이터>' },
      { path: 'C:\\Users\\gildong', label: '~' },
    ],
    { caseInsensitive: true },
  );

  it('\\, /, JSON 안의 \\\\, Git Bash의 /c/…, 대소문자를 가리지 않고 긴 경로부터', () => {
    expect(m.text('C:\\Users\\gildong\\AppData\\Roaming\\Headquarters\\runs\\x\\shot.png')).toBe('<앱 데이터>\\runs\\x\\shot.png');
    expect(m.text('c:/users/GILDONG/appdata/roaming/headquarters/runs/x')).toBe('<앱 데이터>/runs/x');
    expect(m.text('"C:\\\\Users\\\\gildong\\\\.nuget\\\\packages"')).toBe('"~\\\\.nuget\\\\packages"');
    expect(m.text('at /c/Users/gildong/src/a.js:3')).toBe('at ~/src/a.js:3');
    expect(m.text('C:\\Users\\gildong 와 C:\\Users\\gildong2')).toBe('~ 와 C:\\Users\\gildong2');
    expect(m.text('L:\\Projects\\shop\\src\\a.js')).toBe('L:\\Projects\\shop\\src\\a.js');
  });

  it('객체 안의 글은 모두, 원본은 그대로', () => {
    const o = { a: ['C:\\Users\\gildong\\x', 3, null], b: { c: 'C:/Users/gildong/AppData/Roaming/Headquarters/y' } };
    expect(m.deep(o)).toEqual({ a: ['~\\x', 3, null], b: { c: '<앱 데이터>/y' } });
    expect(o.a[0]).toBe('C:\\Users\\gildong\\x');
  });

  it('드라이브 하나나 빈 경로는 가리지 않는다', () => {
    const r = localPathMasker([{ path: 'C:\\', label: 'X' }, { path: '', label: 'Y' }]);
    expect(r.text('C:\\Windows')).toBe('C:\\Windows');
  });
});

describe('저장소에 커밋하는 기록과 PR 본문', { timeout: 30_000 }, () => {
  it('명세·기준·감정 보고서에서 작업 사본·앱 데이터·홈 경로를 가리고, 앱(DB)에는 실제 경로를 남긴다', async () => {
    let hqHome = '';
    const shot = () => path.join(hqHome, 'runs', 'x', 'e2e', 'round-1', 'AC-1.png');
    const h = harness({
      design: (req) => ({ structured: { ...DESIGN, specMarkdown: `${DESIGN.specMarkdown}\n참고: ${path.join(req.cwd, 'src', 'cart.js')}\n` } }),
      verify: () => ({ structured: { ...PASS, results: PASS.results.map((r) => ({ ...r, evidence: [...r.evidence, shot()] })) } }),
    });
    hqHome = h.t.hqHome;
    const run = h.engine.createRun('sample', `수량 세기 (로그: ${path.join(h.t.hqHome, 'logs')})`);
    await h.engine.advance(run.id);
    h.engine.submitDecision(run.id, 'design', { action: 'approve' });
    await h.engine.advance(run.id);
    const r = h.store.getRun(run.id)!;
    const show = (f: string) => git(h.t.repo, 'show', `${r.branch}:${r.runDir}/${f}`);
    const committed = ['spec.md', 'acceptance.json', 'report-1.json'].map(show).join('\n');
    const lower = committed.toLowerCase();
    for (const p of [h.t.hqHome, r.worktreePath as string]) {
      expect(lower).not.toContain(p.toLowerCase());
      expect(lower).not.toContain(JSON.stringify(p).slice(1, -1).toLowerCase());
    }
    expect(show('spec.md')).toContain(`참고: <작업 사본>${path.sep}src${path.sep}cart.js`);
    expect(JSON.parse(show('report-1.json')).results[0].evidence).toEqual(['test/cart.test.js', path.join('<앱 데이터>', 'runs', 'x', 'e2e', 'round-1', 'AC-1.png')]);
    expect(JSON.parse(show('acceptance.json')).goal).toBe(`수량 세기 (로그: ${path.join('<앱 데이터>', 'logs')})`);
    // 앱 안에는 실제 경로: 감정서 화면이 그림을 연다
    const stored = h.store.lastSucceededStage(run.id, 'verify')?.output as { results: { evidence: string[] }[] };
    expect(stored.results[0]?.evidence).toContain(shot());
    expect(readFileSync(path.join(r.worktreePath as string, r.runDir as string, 'report-1.json'), 'utf8')).not.toContain(JSON.stringify(h.t.hqHome).slice(1, -1));
  });

  it('repoPathMasker는 홈 아래의 앱 데이터를 홈보다 먼저 가린다', () => {
    const m = repoPathMasker({ appRoot: '/home/gildong/.config/hq', home: '/home/gildong', worktree: '/home/gildong/.config/hq/worktrees/p/r1' });
    expect(m.text('/home/gildong/.config/hq/worktrees/p/r1/src/a.js /home/gildong/.config/hq/runs/r1 /home/gildong/x')).toBe('<작업 사본>/src/a.js <앱 데이터>/runs/r1 ~/x');
  });
});
