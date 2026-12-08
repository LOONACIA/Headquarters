// 대상 저장소·PR로 나가는 글에서 이 컴퓨터의 경로(사용자 이름이 든 앱 데이터·홈 폴더)를 가린다
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git, localPathMasker, repoPathMasker, type PrDriver } from '@hq/core';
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

describe('대상 저장소와 PR로 나가는 글', { timeout: 60_000 }, () => {
  it('머지 커밋(목표·완료 기준)과 PR 본문(의뢰서)에서 작업 사본·앱 데이터 경로를 가리고, 앱(DB)에는 실제 경로를 남긴다', async () => {
    let hqHome = '';
    const shot = () => path.join(hqHome, 'runs', 'x', 'e2e', 'round-1', 'AC-1.png');
    const bodies: string[] = [];
    const pr: PrDriver = {
      find: async () => null,
      create: async (req) => {
        bodies.push(readFileSync(req.bodyFile, 'utf8'));
        return 'https://github.com/example/cart/pull/1';
      },
      view: async () => ({ state: 'open', at: null }),
    };
    const h = harness(
      {
        design: (req) => {
          const file = path.join(req.cwd, 'src', 'cart.js');
          const criteria = DESIGN.criteria.map((c, i) => (i === 0 ? { ...c, desc: `${c.desc} (${file})` } : c));
          return { structured: { ...DESIGN, specMarkdown: `${DESIGN.specMarkdown}\n참고: ${file}\n`, criteria } };
        },
        verify: () => ({ structured: { ...PASS, results: PASS.results.map((r) => ({ ...r, evidence: [...r.evidence, shot()] })) } }),
      },
      {},
      undefined,
      { pr },
    );
    hqHome = h.t.hqHome;
    const bare = path.join(h.t.root, 'origin.git');
    git(h.t.root, 'init', '-q', '--bare', '-b', 'main', bare);
    git(h.t.repo, 'remote', 'add', 'origin', bare);
    git(h.t.repo, 'push', '-q', 'origin', 'main');
    const goal = `수량 세기 (로그: ${path.join(h.t.hqHome, 'logs')})`;
    const finish = async (action: 'merge' | 'pr') => {
      const run = h.engine.createRun('sample', goal);
      await h.engine.advance(run.id);
      h.engine.submitDecision(run.id, 'design', { action: 'approve' });
      expect(await h.engine.advance(run.id)).toMatchObject({ gate: 'final' });
      h.engine.submitDecision(run.id, 'final', { action });
      expect(await h.engine.advance(run.id)).toMatchObject({ status: 'done' });
      return h.store.getRun(run.id)!;
    };
    const merged = await finish('merge');
    // PR은 작업을 시작한 커밋이 원격에 있어야 만든다
    git(h.t.repo, 'push', '-q', 'origin', 'main');
    const opened = await finish('pr');
    const message = git(h.t.repo, 'log', '-1', '--format=%B', 'main');
    expect(bodies).toHaveLength(1);
    const out = `${message}\n${bodies[0]}`.toLowerCase();
    for (const p of [h.t.hqHome, merged.worktreePath as string, opened.worktreePath as string]) expect(out).not.toContain(p.toLowerCase());
    const file = `<작업 사본>${path.sep}src${path.sep}cart.js`;
    expect(message).toContain(`목표: 수량 세기 (로그: ${path.join('<앱 데이터>', 'logs')})`);
    expect(message).toContain(`- AC-1: ${DESIGN.criteria[0]?.desc} (${file})`);
    expect(bodies[0]).toContain(`참고: ${file}`);
    // 앱 안에는 실제 경로: 감정서 화면이 그림을 연다
    expect(h.store.lastSucceededStage(opened.id, 'verify')?.output.results[0]?.evidence).toContain(shot());
    expect(opened.approvedSpec?.specMarkdown).toContain(path.join(opened.worktreePath as string, 'src', 'cart.js'));
  });

  it('repoPathMasker는 홈 아래의 앱 데이터를 홈보다 먼저 가린다', () => {
    const m = repoPathMasker({ appRoot: '/home/gildong/.config/hq', home: '/home/gildong', worktree: '/home/gildong/.config/hq/worktrees/p/r1' });
    expect(m.text('/home/gildong/.config/hq/worktrees/p/r1/src/a.js /home/gildong/.config/hq/runs/r1 /home/gildong/x')).toBe('<작업 사본>/src/a.js <앱 데이터>/runs/r1 ~/x');
  });
});
