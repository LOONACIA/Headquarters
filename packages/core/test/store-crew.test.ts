// 의뢰를 맡은 길드원(crew): 의뢰 기록에 남아 앱을 다시 열어도 의뢰 도중에 길드원이 바뀌지 않는다
import { parseProjectConfig, Store } from '@hq/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('의뢰의 길드원 구성', () => {
  let store: Store;
  const config = parseProjectConfig({ checks: [] });

  beforeEach(() => {
    store = Store.open(':memory:');
    store.insertProject({ id: 'p', name: 'p', repoPath: 'p', defaultBranch: 'main', config });
  });

  afterEach(() => store.close());

  it('고른 길드원은 저장되고 고치면 바뀐다. 고르지 않은 의뢰는 비어 있다', () => {
    store.insertRun({ id: 'picked', projectId: 'p', goal: 'g', config, crew: { design: 'design#2', verify: 'verify' } });
    store.insertRun({ id: 'auto', projectId: 'p', goal: 'g', config });
    expect(store.getRun('picked')?.crew).toEqual({ design: 'design#2', verify: 'verify' });
    expect(store.getRun('auto')?.crew).toEqual({});

    store.updateRun('auto', { crew: { design: 'design', implement: 'implement#1', verify: 'verify#3' } });
    expect(store.getRun('auto')?.crew).toEqual({ design: 'design', implement: 'implement#1', verify: 'verify#3' });
  });

  it('그 직무의 길드원 키만 남긴다 (다른 직무의 길드원, 모르는 키, 글자가 아닌 값은 버림)', () => {
    const crew = { design: 'implement#1', implement: 'implement#0', verify: 'verify#12', extra: 'design', ...{ x: 1 } };
    store.insertRun({ id: 'mixed', projectId: 'p', goal: 'g', config, crew: crew as never });
    expect(store.getRun('mixed')?.crew).toEqual({ verify: 'verify#12' });
  });
});
