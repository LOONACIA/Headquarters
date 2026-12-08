// 변경 탭의 diff: 기준 커밋과 마지막 앱 커밋 사이. 화면이 파일별로 나누므로 모양을 고정해서 뽑는다.
import { gitRaw } from '@hq/core';
import { parseListing, type ListedFile } from './protocol/diff.js';

/** diff 미리보기 최대 크기 */
export const DIFF_MAX_BYTES = 400_000;

export interface DiffArtifact {
  name: string;
  text: string;
  /** 앞부분만 실음 */
  truncated?: boolean;
  /** 잘렸을 때 전체 파일 목록과 줄 수 */
  listing?: ListedFile[];
}

export function diffArtifact(repo: string, base: string, head: string, maxBytes = DIFF_MAX_BYTES): DiffArtifact {
  // 길드장의 git 설정(접두사 없음, 색, 외부 diff 도구, 빈 문맥 줄 생략, 복사 찾기)과 상관없이 같은 모양으로.
  // 2026-12-08 전 의뢰는 앱이 의뢰서·감정 보고서를 .headquarters에 커밋했다. 그 의뢰를 다시 볼 때 코드 변경만 보이게 뺀다
  const diff = (...args: string[]) =>
    gitRaw(repo, ['-c', 'diff.suppressBlankEmpty=false', '-c', 'diff.renames=true', 'diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', ...args, base, head, '--', '.', ':(exclude).headquarters']);
  const listing = (): ListedFile[] | undefined => {
    const ns = diff('--name-status', '-z');
    const nm = diff('--numstat', '-z');
    return ns.code === 0 && nm.code === 0 ? parseListing(ns.stdout, nm.stdout) : undefined;
  };
  const name = `${base.slice(0, 7)}..${head.slice(0, 7)}.diff`;
  const r = diff('--stat', '--patch');
  if (r.code !== 0) {
    // 출력이 git 읽기 한도(64MB)를 넘음 (빌드 결과물을 커밋한 경우 등): 내용 없이 파일 목록만
    const all = /ENOBUFS/.test(r.stderr) ? listing() : undefined;
    return all ? { name, text: '', truncated: true, listing: all } : { name: 'diff', text: r.stderr };
  }
  if (r.stdout.length <= maxBytes) return { name, text: r.stdout };
  // 너무 크면 앞부분만 싣고(줄 경계에서), 빠진 파일도 목록에 남도록 전체 파일 목록과 줄 수를 함께 준다
  const cut = r.stdout.lastIndexOf('\n', maxBytes);
  const text = r.stdout.slice(0, cut > 0 ? cut + 1 : maxBytes);
  const all = listing();
  return { name, text, truncated: true, ...(all ? { listing: all } : {}) };
}
