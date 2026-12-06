import { TextDecoder } from 'node:util';
import { describe, expect, it } from 'vitest';
import { decodeOutput, LineDecoder } from '@hq/core';

// "합계가 틀림"을 CP949로 적은 바이트 (Python이 한국어 Windows에서 파이프로 내보내는 형태)
const CP949 = Buffer.from([0xc7, 0xd5, 0xb0, 0xe8, 0xb0, 0xa1, 0x20, 0xc6, 0xb2, 0xb8, 0xb2]);
const euckr = new TextDecoder('euc-kr');

describe('명령 출력 글자로 바꾸기', () => {
  it('UTF-8은 그대로, 아니면 시스템 코드 페이지로 읽는다', () => {
    expect(decodeOutput(Buffer.from('합계가 틀림', 'utf8'), euckr)).toBe('합계가 틀림');
    expect(decodeOutput(CP949, euckr)).toBe('합계가 틀림');
  });

  it('줄마다 따로 읽는다: UTF-8 줄과 CP949 줄이 섞여도, 덩어리가 글자 중간에서 잘려도', () => {
    const d = new LineDecoder(euckr);
    const utf8Line = Buffer.from('실패 Fails_on_purpose [2 ms]\r\n', 'utf8');
    const cpLine = Buffer.concat([Buffer.from('AssertionError: 2 != 3 : '), CP949, Buffer.from('\r\n')]);
    const all = Buffer.concat([utf8Line, cpLine, Buffer.from('끝', 'utf8')]);
    let text = '';
    // 1바이트씩 넣어 모든 경계에서 잘리게 한다
    for (const b of all) text += d.push(Buffer.from([b]));
    expect(text).toBe('실패 Fails_on_purpose [2 ms]\r\nAssertionError: 2 != 3 : 합계가 틀림\r\n');
    expect(d.end()).toBe('끝');
    expect(d.end()).toBe('');
  });
});
