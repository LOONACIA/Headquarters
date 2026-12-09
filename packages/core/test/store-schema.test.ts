// DB 판 막기 (설계 결정 63): 옛 판 코드는 새 판 DB를 열지 않고, 연 뒤 판이 오르면 새 단계를 시작하지 않는다
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { NewerSchemaError, SCHEMA_VERSION, Store } from '@hq/core';
import { DESIGN, harness } from './harness.js';

/** 다른 프로세스(새로 빌드한 hq·앱)가 마이그레이션을 더해 판을 올린 것처럼: 다른 연결로 열 하나를 더하고 판을 올린다 */
function bumpFromOutside(file: string, to = SCHEMA_VERSION + 1): void {
  const db = new Database(file);
  db.exec('ALTER TABLE runs ADD COLUMN newer_column TEXT');
  db.pragma(`user_version = ${to}`);
  db.close();
}

describe('DB 판 막기', () => {
  it('코드보다 높은 판의 DB는 열지 않고 아무것도 바꾸지 않는다', () => {
    const h = harness();
    const file = path.join(h.t.hqHome, 'hq.db');
    const run = h.engine.createRun('sample', '수량 세기');
    h.store.close();
    bumpFromOutside(file);

    expect(() => Store.open(file)).toThrow(NewerSchemaError);
    const db = new Database(file, { readonly: true });
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION + 1);
    expect(db.prepare('SELECT status FROM runs WHERE id = ?').get(run.id)).toEqual({ status: 'queued' });
    db.close();
    // 테스트 정리(afterEach)가 닫을 수 있게 같은 판으로 되돌려 다시 연다
    const fix = new Database(file);
    fix.pragma(`user_version = ${SCHEMA_VERSION}`);
    fix.close();
    h.reopen();
  });

  it('연 뒤에 다른 프로세스가 판을 올리면 엔진은 새 단계를 시작하지 않는다', async () => {
    const h = harness();
    const run = h.engine.createRun('sample', '수량 세기');
    expect(h.store.newerSchema()).toBeNull();
    bumpFromOutside(path.join(h.t.hqHome, 'hq.db'));

    expect(h.store.newerSchema()).toBe(SCHEMA_VERSION + 1);
    await expect(h.engine.advance(run.id)).rejects.toThrow(NewerSchemaError);
    // 준비 단계도 시작하지 않았고, 소유권도 남기지 않았다
    expect(h.store.listStages(run.id)).toEqual([]);
    expect(h.store.getRun(run.id)).toMatchObject({ status: 'queued', ownerPid: null });
    expect(h.claude.requests).toHaveLength(0);
  });

  it('단계 사이에 판이 오르면 도는 단계는 끝내고 다음 단계를 시작하지 않는다', async () => {
    let file = '';
    const h = harness({
      design: (_req, call) => {
        // 설계를 하는 동안 다른 프로세스가 판을 올린다
        if (call === 1) bumpFromOutside(file);
        return { structured: DESIGN };
      },
    });
    file = path.join(h.t.hqHome, 'hq.db');
    const run = h.engine.createRun('sample', '수량 세기');

    await expect(h.engine.advance(run.id)).rejects.toThrow(NewerSchemaError);
    // 설계는 끝까지 갔고(결재 대기), 그 뒤로 아무 단계도 없다
    expect(h.store.getRun(run.id)?.status).toBe('awaiting_design_approval');
    expect(h.store.listStages(run.id).map((s) => `${s.kind}:${s.status}`)).toEqual(['prepare:succeeded', 'design:succeeded']);
    expect(h.store.getRun(run.id)?.ownerPid).toBeNull();
  });
});
