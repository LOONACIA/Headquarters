// 검사 산출물 (설계 7.3절): 앱이 정해진 검사를 돌릴 때 빈 폴더를 환경 변수로 주고,
// 검사(테스트)가 거기 남긴 그림을 감정 담당과 길드장에게 보인다. CLI처럼 화면이 없는 거래처에서
// 렌더 결과를 숫자 대신 그림으로 확인하려는 것이다 (2026-12-07, Rust 메시 CLI 시험에서 감정이 그림을 보지 못함).
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** 정해진 검사에만 주는 환경 변수. 구현 담당의 샌드박스와 기준선 검사에는 없다 */
export const ARTIFACTS_ENV = 'HQ_ARTIFACTS_DIR';
/** 감정에 넘기는 그림 수 상한 */
export const MAX_ARTIFACT_IMAGES = 24;
/** 그림 하나의 크기 상한 (넘으면 빼고 이름만 알린다) */
export const MAX_ARTIFACT_IMAGE_BYTES = 8 * 1024 * 1024;
/** 그림이 아닌 파일은 이름만 이만큼 알린다 (감정이 필요하면 직접 읽는다) */
const MAX_OTHER_FILES = 20;
/** 결재 화면이 여는 형식과 맞춘다 (service의 runs.screenshot) */
const IMAGE = /\.(png|jpe?g)$/i;

export interface ArtifactFile {
  /** 절대 경로 */
  file: string;
  /** 산출물 폴더 기준 경로 (/로 구분) */
  name: string;
  bytes: number;
}

export interface CollectedArtifacts {
  dir: string;
  images: ArtifactFile[];
  /** 상한을 넘어 뺀 그림 수 */
  moreImages: number;
  /** 너무 커서 뺀 그림 */
  tooLarge: ArtifactFile[];
  others: ArtifactFile[];
  moreOthers: number;
}

/** 산출물 폴더를 훑는다. 폴더가 없거나 비었으면 null. 순서는 경로 이름순 (같은 산출물이면 같은 프롬프트) */
export function collectArtifacts(dir: string): CollectedArtifacts | null {
  const files: ArtifactFile[] = [];
  const walk = (d: string) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      // 연결(심볼릭 링크·정션)은 따라가지 않는다: 검사가 폴더 밖을 가리키게 만들 수 있다
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) files.push({ file: full, name: path.relative(dir, full).replaceAll('\\', '/'), bytes: statSync(full).size });
    }
  };
  walk(dir);
  if (!files.length) return null;
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const images = files.filter((f) => IMAGE.test(f.name));
  const fits = images.filter((f) => f.bytes <= MAX_ARTIFACT_IMAGE_BYTES);
  const others = files.filter((f) => !IMAGE.test(f.name));
  return {
    dir,
    images: fits.slice(0, MAX_ARTIFACT_IMAGES),
    moreImages: Math.max(0, fits.length - MAX_ARTIFACT_IMAGES),
    tooLarge: images.filter((f) => f.bytes > MAX_ARTIFACT_IMAGE_BYTES),
    others: others.slice(0, MAX_OTHER_FILES),
    moreOthers: Math.max(0, others.length - MAX_OTHER_FILES),
  };
}
