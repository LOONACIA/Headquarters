import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectArtifacts } from '../src/engine/artifacts.js';

describe('검사 산출물 모으기', () => {
  it('산출물 폴더 안의 파일만 모은다: 폴더 밖을 가리키는 연결(정션)은 따라가지 않는다', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hq-산출물-'));
    const outside = path.join(root, '밖');
    const dir = path.join(root, '산출물');
    mkdirSync(outside);
    mkdirSync(path.join(dir, '뷰'), { recursive: true });
    writeFileSync(path.join(outside, 'secret.png'), 'x');
    writeFileSync(path.join(dir, '뷰', 'cube.png'), 'png');
    symlinkSync(outside, path.join(dir, 'link'), 'junction');

    const a = collectArtifacts(dir);
    expect(a?.images.map((f) => f.name)).toEqual(['뷰/cube.png']);
    expect(a?.others).toEqual([]);
  });
});
