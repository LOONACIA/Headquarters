// 다른 프로그램이 써 준 글 파일(결정·의뢰·설정 파일) 읽기: UTF-8만 받고, 아니면 한글이 깨진 채 들어가지 않게 거절한다.
// PowerShell 5.1의 Set-Content 기본은 CP949, Out-File과 >는 UTF-16LE(BOM 있음)이다.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { CliError, readTextFile } from '../src/context.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const file = (bytes: Buffer) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hq-text-'));
  dirs.push(dir);
  const f = path.join(dir, '결정.json');
  writeFileSync(f, bytes);
  return f;
};

it('UTF-8(BOM 있음·없음)은 글 그대로, CP949·UTF-16은 거절', () => {
  const text = '{"note":"한글"}';
  expect(readTextFile(file(Buffer.from(text, 'utf8')), '결정 파일')).toBe(text);
  expect(readTextFile(file(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])), '결정 파일')).toBe(text);
  // CP949로 쓴 '한글'은 C7 D1 B1 DB
  const cp949 = Buffer.concat([Buffer.from('{"note":"', 'ascii'), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), Buffer.from('"}', 'ascii')]);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  for (const bytes of [cp949, utf16]) {
    expect(() => readTextFile(file(bytes), '결정 파일')).toThrow(CliError);
    expect(() => readTextFile(file(bytes), '결정 파일')).toThrow(/결정 파일이 UTF-8이 아닙니다/);
  }
});
