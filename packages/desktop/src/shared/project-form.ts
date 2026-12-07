// 거래처 설정 칸의 도우미 (화면 번들이 쓴다, 순수 함수만): 개발 서버 주소 맞추기, 검사 이름 짓기, 검사 줄 읽기.

/** 개발 서버 명령에서 포트를 찾는다: --port 5199, -p 5199, PORT=5199, -l 5199, 끝의 숫자 인자(node serve.mjs 5199) */
export function portOfCommand(command: string): number | null {
  const m = /(?:--port[=\s]+|(?:^|\s)-p\s+|\bPORT=|(?:^|\s)(?:-l|--listen)\s+)(\d{2,5})\b/.exec(command) ?? /\s(\d{2,5})\s*$/.exec(command);
  const port = m ? Number(m[1]) : NaN;
  return port >= 1 && port <= 65535 ? port : null;
}

/** 포트로 만든 개발 서버 주소 */
export const devUrlFor = (port: number): string => `http://localhost:${port}/`;

const NAME_RE = /^[A-Za-z0-9_-]+$/;

/** 검사 명령에서 이름을 짓는다 (이름 칸을 비웠을 때). taken에 있는 이름은 피한다 */
export function checkNameFor(command: string, taken: ReadonlySet<string> = new Set()): string {
  const c = command.trim();
  let m: RegExpExecArray | null;
  let base = 'check';
  if (/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b/.test(c)) base = 'test';
  else if ((m = /^(?:npm|pnpm|bun)\s+run\s+(\S+)/.exec(c) ?? /^yarn\s+(?:run\s+)?(\S+)/.exec(c))) base = m[1] as string;
  else if (/\btsc\b/.test(c)) base = 'typecheck';
  else if (/\b(?:pytest|unittest)\b/.test(c)) base = 'test';
  else if (/\beslint\b|\bruff\b|\bclippy\b/.test(c)) base = 'lint';
  else if ((m = /^(?:dotnet|cargo|go|gradle|gradlew|mvn|make)\s+(\w+)/.exec(c))) base = m[1] as string;
  base = base.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'check';
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}

export interface CheckRow {
  name: string;
  command: string;
}

/** 검사 줄들 → 설정. 둘 다 빈 줄은 건너뛰고, 이름을 비우면 명령에서 짓는다. 틀리면 이유를 던진다 */
export function readCheckRows(rows: readonly CheckRow[]): CheckRow[] {
  const filled = rows.map((r) => ({ name: r.name.trim(), command: r.command.trim() })).filter((r) => r.name || r.command);
  const taken = new Set<string>();
  for (const r of filled) {
    if (!r.command) throw new Error(`검사 ${r.name}: 실행할 명령을 적으세요`);
    if (!r.name) continue;
    if (!NAME_RE.test(r.name)) throw new Error(`검사 이름은 영문, 숫자, -, _만 씁니다: ${r.name}`);
    if (taken.has(r.name)) throw new Error(`검사 이름이 겹칩니다: ${r.name}`);
    taken.add(r.name);
  }
  return filled.map((r) => {
    if (r.name) return r;
    const name = checkNameFor(r.command, taken);
    taken.add(name);
    return { name, command: r.command };
  });
}
