// PR 완료 (설계 9절): 브랜치를 push한 뒤 gh로 PR을 만든다.
// 만든 PR의 상태(열림·머지·닫힘)도 gh로 읽는다 (PR 따라가기, pr-follow.ts).
// gh 호출은 PrDriver로 바꿔 끼울 수 있다 (테스트는 가짜 드라이버나 가짜 gh 스크립트).
import { cleanEnv, spawnLines, type Launch } from '../proc.js';
import type { VerifyResult } from '../schemas.js';
import type { PrState } from '../store.js';

export interface PrCallOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface PrCreateRequest {
  /** gh를 실행할 폴더 (사용자 저장소) */
  repo: string;
  base: string;
  head: string;
  title: string;
  bodyFile: string;
  /** GitHub 저장소 (owner/name). 원격이 여럿일 때 gh가 묻지 않게 넘긴다 */
  githubRepo?: string;
}

/** 만든 PR의 지금 상태 (PR 따라가기) */
export interface PrView {
  state: PrState;
  /** 머지되거나 닫힌 시각. 열려 있으면 null */
  at: string | null;
}

export interface PrDriver {
  /** 이 브랜치로 이미 열린 PR 주소. 없으면 null */
  find(repo: string, head: string, githubRepo: string | undefined, o: PrCallOptions): Promise<string | null>;
  /** PR을 만들고 주소를 돌려준다 */
  create(req: PrCreateRequest, o: PrCallOptions): Promise<string>;
  /** 만든 PR의 상태 (repo: gh를 실행할 폴더) */
  view(repo: string, url: string, o: PrCallOptions): Promise<PrView>;
}

/** `gh pr view --json state,mergedAt,closedAt` 출력. 머지된 PR은 closedAt도 있으므로 머지가 먼저다 */
export function parsePrView(text: string): PrView {
  let v: unknown;
  try {
    v = JSON.parse(text.trim());
  } catch {
    throw new PrError(`gh pr view 출력을 읽지 못했습니다: ${text.slice(0, 200)}`);
  }
  const o = (v && typeof v === 'object' ? v : {}) as { state?: unknown; mergedAt?: unknown; closedAt?: unknown };
  const time = (x: unknown) => (typeof x === 'string' && x && !x.startsWith('0001-') ? x : null);
  const state = typeof o.state === 'string' ? o.state.toUpperCase() : '';
  if (state === 'MERGED') return { state: 'merged', at: time(o.mergedAt) ?? time(o.closedAt) };
  if (state === 'CLOSED') return { state: 'closed', at: time(o.closedAt) };
  if (state === 'OPEN') return { state: 'open', at: null };
  throw new PrError(`gh pr view가 모르는 상태를 돌려주었습니다: ${String(o.state)}`);
}

export class PrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrError';
  }
}

/** 설치된 GitHub CLI. launch를 바꾸면 다른 실행 파일(테스트용 가짜 gh)을 쓴다 */
export class GhCli implements PrDriver {
  constructor(private readonly launch: Launch = { command: 'gh', args: [] }) {}

  async #gh(cwd: string, args: string[], o: PrCallOptions): Promise<string> {
    const lines: string[] = [];
    const p = spawnLines({
      command: this.launch.command,
      args: [...this.launch.args, ...args],
      cwd,
      env: cleanEnv(process.env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }),
      timeoutMs: o.timeoutMs,
      ...(o.signal ? { signal: o.signal } : {}),
      onLine: (l) => lines.push(l),
    });
    const r = await p.exit;
    const what = `gh ${args.slice(0, 2).join(' ')}`;
    if (r.spawnError) throw new PrError(`gh를 실행할 수 없습니다 (GitHub CLI 설치와 PATH 확인): ${r.spawnError}`);
    if (r.cancelled) throw Object.assign(new Error('취소됨'), { name: 'AbortError' });
    if (r.timedOut) throw new PrError(`${what} 시간 초과 (${Math.round(o.timeoutMs / 1000)}초)`);
    if (r.code !== 0) throw new PrError(`${what} 실패 (종료 코드 ${r.code}): ${(r.stderrTail.trim() || lines.join(' ')).slice(-500)}`);
    return lines.join('\n');
  }

  async find(repo: string, head: string, githubRepo: string | undefined, o: PrCallOptions): Promise<string | null> {
    const out = await this.#gh(repo, ['pr', 'list', '--head', head, '--state', 'open', '--json', 'url', '--limit', '1', ...(githubRepo ? ['--repo', githubRepo] : [])], o);
    let list: unknown;
    try {
      list = JSON.parse(out.trim() || '[]');
    } catch {
      throw new PrError(`gh pr list 출력을 읽지 못했습니다: ${out.slice(0, 200)}`);
    }
    const first = Array.isArray(list) ? (list[0] as { url?: unknown } | undefined) : undefined;
    return typeof first?.url === 'string' ? first.url : null;
  }

  async create(req: PrCreateRequest, o: PrCallOptions): Promise<string> {
    const out = await this.#gh(
      req.repo,
      ['pr', 'create', '--base', req.base, '--head', req.head, '--title', req.title, '--body-file', req.bodyFile, ...(req.githubRepo ? ['--repo', req.githubRepo] : [])],
      o,
    );
    // 성공하면 마지막 줄이 PR 주소
    const url = out
      .split('\n')
      .reverse()
      .find((l) => /^https?:\/\/\S+$/.test(l.trim()));
    if (!url) throw new PrError(`gh pr create가 PR 주소를 돌려주지 않았습니다: ${out.slice(0, 300)}`);
    return url.trim();
  }

  async view(repo: string, url: string, o: PrCallOptions): Promise<PrView> {
    return parsePrView(await this.#gh(repo, ['pr', 'view', url, '--json', 'state,mergedAt,closedAt'], o));
  }
}

/** 원격 주소에서 GitHub 저장소(owner/name). GitHub가 아니면 undefined */
export function githubRepoOf(remoteUrl: string): string | undefined {
  const m = /github\.com[:/]([^/\s:]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** PR 제목: spec의 첫 제목, 없으면 목표의 첫 줄 */
export function prTitle(specMarkdown: string | null, goal: string): string {
  const heading = specMarkdown?.split('\n').find((l) => /^#\s+\S/.test(l));
  const raw = (heading ? heading.replace(/^#\s+/, '') : (goal.split('\n').find((l) => l.trim()) ?? 'Headquarters 변경')).trim();
  return raw.length > 72 ? `${raw.slice(0, 71)}…` : raw;
}

export interface PrBodyInput {
  goal: string;
  runId: string;
  /** 승인한 의뢰서 (저장소에 커밋하지 않으므로 본문에 접어 넣는다) */
  specMarkdown: string;
  criteria: { id: string; desc: string }[];
  results: VerifyResult[];
  verifyRound: number;
  implRetries: number;
  /** knownFailure: 작업 전부터 실패하던 검사 (새 실패가 없어 통과로 봄) */
  checks: { name: string; passed: boolean; knownFailure?: boolean }[];
}

const MARK: Record<VerifyResult['verdict'], string> = { pass: '✓ pass', fail: '✗ fail', blocked: '? blocked' };

const cell = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ');

/** 본문에 넣는 의뢰서 길이. GitHub PR 본문은 65,536자까지라 나머지 칸이 들어갈 자리를 남긴다 */
const SPEC_MAX = 40_000;

/** PR 본문. 목표, 판정, 승인한 의뢰서(접어 둠)를 담고, 판단은 사람이 PR에서 한다 */
export function prBody(i: PrBodyInput): string {
  const verdict = new Map(i.results.map((r) => [r.id, r]));
  const rows = i.criteria.map((c) => `| ${c.id} | ${verdict.get(c.id) ? MARK[verdict.get(c.id)!.verdict] : '-'} | ${cell(c.desc)} |`);
  const lines = [
    '## 목표',
    '',
    i.goal.trim(),
    '',
    // 검증 횟수는 의뢰 전체로 이어 센 값 (나눈 의뢰는 단계를 합함). 처음 검증에 합격했으면 적지 않는다
    `## 완료 기준${i.verifyRound > 1 ? ` (검증 모두 ${i.verifyRound}번)` : ''}`,
    '',
    '| ID | 판정 | 기준 |',
    '|---|---|---|',
    ...rows,
    '',
  ];
  if (i.checks.length) lines.push(`검사: ${i.checks.map((c) => `${c.name} ${c.passed ? (c.knownFailure ? '✓ (작업 전부터 실패, 새 실패 없음)' : '✓') : '✗'}`).join(', ')}`, '');
  const spec = i.specMarkdown.trim();
  lines.push(
    '## 의뢰서',
    '',
    '<details>',
    '<summary>설계 담당이 쓰고 결재에서 승인한 의뢰서</summary>',
    '',
    spec.length > SPEC_MAX ? `${spec.slice(0, SPEC_MAX)}\n\n…(길어서 잘림)` : spec,
    '',
    '</details>',
    '',
    `구현 재시도 ${i.implRetries}번. Headquarters 실행 \`${i.runId}\`에서 만든 PR입니다. 감정 보고서는 앱의 의뢰 기록에 있습니다.`,
  );
  return `${lines.join('\n')}\n`;
}
