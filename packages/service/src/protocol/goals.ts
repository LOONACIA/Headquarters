// 새 의뢰 창의 글을 의뢰 여러 건으로 나눈다: "---"만 있는 줄이 경계다.
// 나눈 의뢰는 한꺼번에 진행기에 들어가고, 같은 거래처라도 서로 기다리지 않는다 (차례로 잇기를 고르면 앞 의뢰가 머지된 뒤에 다음이 시작, 설계 결정 62).
// 동시 진행 제한이 있으면 위에서부터 차례로 자리를 얻는다.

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

/**
 * 목록에 보여 줄 첫 줄. 마크다운 제목 기호("# ")는 뺀다 (뒤에 빈칸이 있을 때만: "#123 버그"의 이슈 번호는 남김).
 * 기호만 있는 줄은 건너뛴다: 게시판 카드 제목이 비지 않게
 */
export function goalHeadline(goal: string, max = 60): string {
  const first = goal.split('\n').map((l) => l.trim().replace(/^#+(?:\s+|$)/, '').trim()).find((l) => l !== '') ?? '';
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}
