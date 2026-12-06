// 외부 명령 출력을 글자로 바꾼다.
// Python, Java, cmd 내장 명령, MSVC는 파이프로 내보낼 때 시스템 코드 페이지(한국어 Windows는 CP949)를 쓴다.
// 줄마다 UTF-8로 읽어 보고, UTF-8이 아니면 시스템 코드 페이지로 읽는다 (한 출력에 둘이 섞일 수 있다).
import { spawnSync } from 'node:child_process';
import { TextDecoder } from 'node:util';

/** Windows ANSI 코드 페이지 → WHATWG 인코딩 이름 (euc-kr은 CP949 전체를 읽는다) */
const CODE_PAGES: Record<number, string> = {
  874: 'windows-874',
  932: 'shift_jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
};

let systemDecoder: TextDecoder | null | undefined;

/** 시스템 코드 페이지 디코더. Windows가 아니거나 UTF-8(65001)이면 null */
export function legacyDecoder(): TextDecoder | null {
  if (systemDecoder !== undefined) return systemDecoder;
  systemDecoder = null;
  if (process.platform !== 'win32') return systemDecoder;
  const r = spawnSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { encoding: 'utf8', windowsHide: true });
  const label = CODE_PAGES[Number(/ACP\s+REG_SZ\s+(\d+)/.exec(r.stdout ?? '')?.[1])];
  if (label) {
    try {
      systemDecoder = new TextDecoder(label);
    } catch {
      systemDecoder = null;
    }
  }
  return systemDecoder;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** UTF-8로 읽히면 그대로, 아니면 fallback(기본: 시스템 코드 페이지)으로 읽는다 */
export function decodeOutput(bytes: Uint8Array, fallback: TextDecoder | null = legacyDecoder()): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return fallback ? fallback.decode(bytes) : Buffer.from(bytes).toString('utf8');
  }
}

/** 출력 스트림을 줄 단위로 글자로 바꾼다. 줄 중간에서 잘린 덩어리는 다음 덩어리와 합친다 */
export class LineDecoder {
  #pending: Buffer = Buffer.alloc(0);
  readonly #fallback: TextDecoder | null;

  constructor(fallback: TextDecoder | null = legacyDecoder()) {
    this.#fallback = fallback;
  }

  /** 끝난 줄들만 글자로 돌려준다 */
  push(chunk: Buffer): string {
    const buf = this.#pending.length ? Buffer.concat([this.#pending, chunk]) : chunk;
    const last = buf.lastIndexOf(0x0a);
    if (last < 0) {
      this.#pending = buf;
      return '';
    }
    this.#pending = Buffer.from(buf.subarray(last + 1));
    return this.#decodeLines(buf.subarray(0, last + 1));
  }

  /** 남은 덩어리 (마지막 줄에 줄바꿈이 없을 때) */
  end(): string {
    const rest = this.#pending;
    this.#pending = Buffer.alloc(0);
    return rest.length ? this.#decodeLines(rest) : '';
  }

  #decodeLines(buf: Buffer): string {
    let out = '';
    let start = 0;
    while (start < buf.length) {
      const nl = buf.indexOf(0x0a, start);
      const end = nl < 0 ? buf.length : nl + 1;
      out += decodeOutput(buf.subarray(start, end), this.#fallback);
      start = end;
    }
    return out;
  }
}
