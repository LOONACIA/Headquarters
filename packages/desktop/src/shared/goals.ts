// 새 의뢰 창의 글을 의뢰 여러 건으로 나눈다: "---"만 있는 줄이 경계다.
// 같은 거래처의 의뢰는 위에서부터 차례로, 앞 의뢰가 끝난 뒤에 시작한다 (진행기 P23).

/** 한 번에 붙일 수 있는 의뢰 수 */
export const MAX_GOALS = 20;

const SEPARATOR = /^[ \t]*-{3,}[ \t]*$/;

export function splitGoals(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    const g = cur.join('\n').trim();
    if (g) out.push(g);
    cur = [];
  };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (SEPARATOR.test(line)) flush();
    else cur.push(line);
  }
  flush();
  return out;
}

/** 목록에 보여 줄 첫 줄 (마크다운 제목 기호는 뺀다) */
export function goalHeadline(goal: string, max = 60): string {
  const first = (goal.trim().split('\n')[0] ?? '').replace(/^#+\s*/, '').trim();
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}
