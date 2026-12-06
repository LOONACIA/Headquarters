// 게시판 찾기: 낱말을 모두 담은 의뢰만 (의뢰 내용, id, 브랜치, 거래처 이름, 상태 글씨에서). 대소문자는 가리지 않는다.

export function searchWords(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function runMatches(words: readonly string[], fields: readonly (string | null | undefined)[]): boolean {
  if (!words.length) return true;
  const hay = fields.filter(Boolean).join('\n').toLowerCase();
  return words.every((w) => hay.includes(w));
}
