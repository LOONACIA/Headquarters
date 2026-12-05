// 프로젝트 ID: 저장소 폴더 이름에서 만든 영어 소문자 kebab-case (CLI와 데스크톱 앱 공용).
import path from 'node:path';

export const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function projectIdFrom(repo: string, taken: (id: string) => boolean): string {
  const base =
    path
      .basename(repo)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'project';
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}-${n}`;
  return id;
}
