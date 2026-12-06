// 프로젝트 등록 제안 (②계획 M5): 가짜 Claude로 호출 방식과 정리 규칙 확인
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { suggestProjectConfig } from '@hq/core';
import { FakeAdapter } from '@hq/core/testing';

const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-제안-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('suggestProjectConfig', () => {
  it('읽기 전용으로 저장소에서 실행하고, 규칙에 맞지 않는 항목은 이유와 함께 뺀다', async () => {
    const claude = new FakeAdapter('claude-code', () => ({
      structured: {
        setupCommand: ' npm ci ',
        checks: [
          { name: 'test', command: 'npm test', why: 'node --test' },
          { name: 'type check', command: 'npx tsc --noEmit', why: '타입' },
          { name: 'test', command: 'npm run test:unit', why: '겹침' },
        ],
        devServer: { command: 'npm run dev -- --port 5199 --strictPort', url: 'localhost:5199' },
        desktopApp: { command: ' dotnet run --project src/App --no-build ' },
        notes: '확인할 점',
      },
    }));
    const r = await suggestProjectConfig({ adapter: claude, repo: path.join(dir, '샘플'), logDir: path.join(dir, 'logs') });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.suggestion).toMatchObject({
      setupCommand: 'npm ci',
      checks: [{ name: 'test', command: 'npm test', why: 'node --test' }],
      devServer: null,
      desktopApp: { command: 'dotnet run --project src/App --no-build' },
      notes: '확인할 점',
    });
    expect(r.suggestion.dropped).toHaveLength(3);
    expect(r.suggestion.dropped.join('\n')).toMatch(/type check[\s\S]*test: 이름이 겹침[\s\S]*개발 서버/);

    const req = claude.requests[0]!;
    expect(req).toMatchObject({ role: 'design', access: 'read-only', cwd: path.join(dir, '샘플'), logName: 'project-suggest' });
    expect(req.prompt).toContain('저장소 "샘플"');
    expect(req.prompt).toContain('--strictPort');
    expect(req.outputSchema).toMatchObject({ type: 'object', additionalProperties: false });
  });

  it('개발 서버가 맞으면 그대로, 설치할 것이 없으면 null', async () => {
    const claude = new FakeAdapter('claude-code', () => ({
      structured: { setupCommand: '', checks: [], devServer: { command: 'node serve.mjs 5199', url: 'http://localhost:5199/' }, desktopApp: null, notes: '' },
    }));
    const r = await suggestProjectConfig({ adapter: claude, repo: dir, logDir: path.join(dir, 'logs2') });
    expect(r.ok && r.suggestion).toMatchObject({ setupCommand: null, devServer: { command: 'node serve.mjs 5199', url: 'http://localhost:5199/' } });
  });

  it('사용 한도와 오류는 ok: false', async () => {
    const limited = new FakeAdapter('claude-code', () => ({ outcome: 'limit', limit: { detail: '5시간 한도', resetAt: 1 } }));
    expect(await suggestProjectConfig({ adapter: limited, repo: dir, logDir: dir })).toMatchObject({ ok: false, error: '5시간 한도', limit: { resetAt: 1 } });
    const broken = new FakeAdapter('claude-code', () => ({ structured: { checks: 'x' } }));
    expect(await suggestProjectConfig({ adapter: broken, repo: dir, logDir: dir })).toMatchObject({ ok: false, error: expect.stringContaining('스키마') });
  });
});
