// 테스트용 임시 저장소. 한글 경로에 진짜 git 저장소를 만든다.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { removeTree } from '../attachments.js';
import os from 'node:os';
import path from 'node:path';
import { git } from '../git.js';

export interface TempRepo {
  /** 임시 루트 (저장소와 앱 데이터가 모두 이 아래) */
  root: string;
  repo: string;
  hqHome: string;
  cleanup(): void;
}

/** files: 저장소 기준 경로 → 내용. 첫 커밋을 main 브랜치에 만든다 */
export function makeTempRepo(files: Record<string, string>, options: { prefix?: string } = {}): TempRepo {
  const root = mkdtempSync(path.join(os.tmpdir(), options.prefix ?? 'hq-테스트-'));
  const repo = path.join(root, '샘플 저장소');
  const hqHome = path.join(root, 'hq-home');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'HQ Test');
  git(repo, 'config', 'user.email', 'hq-test@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(repo, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  return {
    root,
    repo,
    hqHome,
    // 앱 데이터에 읽기 전용 첨부 사본이 있을 수 있다 (Node 24의 rmSync는 지우지 못함)
    cleanup: () => removeTree(root),
  };
}
