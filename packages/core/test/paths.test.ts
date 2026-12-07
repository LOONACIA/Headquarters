// HQ_HOME: 점검·에이전트가 띄우는 앱과 CLI 테스트가 길드장의 데이터를 건드리지 않게 나누는 것
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appDataRoot } from '@hq/core';

describe('appDataRoot', () => {
  it('HQ_HOME이 있으면 그 경로를 쓴다', () => {
    expect(appDataRoot({ HQ_HOME: 'C:\\tmp\\hq-test' })).toBe(path.resolve('C:\\tmp\\hq-test'));
  });
});
