# hq prune: 끝난 실행의 worktree 정리

## 목표

`hq prune` 명령을 추가한다.

- 끝난 실행(`done`, `cancelled`, `failed`) 가운데 worktree 폴더가 디스크에 아직 남아 있는 것을 찾는다.
- 기본 동작은 **미리 보기**다. 무엇을 지울지 출력만 하고 아무것도 바꾸지 않는다.
- `--yes`(`-y`)를 주면 찾은 worktree를 실제로 git worktree에서 제거한다.
- 진행 중인 실행(끝나지 않은 상태)의 worktree는 어떤 경우에도 건드리지 않는다.
- 브랜치와 DB 기록, 앱 데이터의 run 폴더는 그대로 둔다.

## 배경

- CLI 진입점은 `packages/cli/src/main.ts`이다. `COMMANDS` 배열에 `{ name, summary, run }`을 넣으면 명령이 등록된다. 각 명령은 `packages/cli/src/commands/*.ts`에 있고, `(argv: string[]) => Promise<number>`(종료 코드)를 돌려준다. 옵션은 `node:util`의 `parseArgs`로 읽는다. 패턴은 `cancel.ts`와 `status.ts`의 `listCommand`를 참고한다.
- 사용자 오류는 `packages/cli/src/context.ts`의 `CliError(message, exitCode = 2)`를 던진다. `main.ts`가 이를 잡아 stderr에 출력한다. DB는 `openContext()`로 열고(`{ store, paths }`), `finally`에서 `store.close()`를 부른다. `paths.worktrees`는 앱이 관리하는 worktree 루트이고 기본값은 `<HQ_HOME>/worktrees`이다. 실행별 경로는 `paths.worktree(projectId, runId)`이다(`packages/core/src/paths.ts`).
- 끝난 상태는 `packages/core/src/events.ts`의 `TERMINAL_STATUSES = ['done','failed','cancelled']`이고, 판정 함수는 `isTerminal`(`engine/machine.ts`)이다. 끝난 상태에서는 다른 상태로 옮겨 갈 수 없다(`canTransition`이 false). 그래서 한 번 끝난 실행은 다시 진행 중이 되지 않는다.
- `runs.worktree_path`(`Run.worktreePath`)에는 worktree 경로가 남는다. 엔진은 완료·취소 때 `removeWorktree`(`packages/core/src/git.ts` 108행)를 부르지만 **`worktreePath`를 null로 바꾸지는 않는다**. 따라서 끝난 실행은 대부분 `worktreePath`가 채워져 있다. 그래서 "폴더가 실제로 있는지"(`existsSync`)로 정리 대상을 가려야 한다.
- 기존 `removeWorktree(repo, wt)`는 `git worktree remove --force`가 실패하면 `git worktree prune`만 하고 결과를 알려 주지 않는다. Windows에서 파일이 잠겨 있으면 폴더가 일부 남고 git 등록만 풀린 상태가 될 수 있다. 이번에 정리하려는 잔여물은 주로 이런 경우에 생긴다.
- git 호출은 `gitRaw(cwd, args)`(결과 코드·stdout·stderr를 돌려줌)와 `git(cwd, ...args)`(실패하면 throw)를 쓴다. 긴 경로와 한글 경로 설정은 이 함수들이 자동으로 넣는다.
- 테스트용 임시 git 저장소는 `@hq/core/testing`의 `makeTempRepo(files)`로 만든다. 한글 경로이고 `{ root, repo, hqHome, cleanup }`을 돌려준다. worktree는 `addWorktreeDetached(repo, wt, commit)`과 `headCommit(repo)`로 만들 수 있다(`@hq/core`). DB는 `Store.open(path)` 또는 `Store.open(':memory:')`로 연다. foreign key가 켜져 있으므로 `insertProject`를 먼저 해야 한다. 설정값은 `parseProjectConfig({})`로 만든다(`packages/cli/test/experiment.test.ts` 참고).

## 설계

### 1. core: Store 조회 메서드

`packages/core/src/store.ts`의 `Store`에 다음 메서드를 추가한다.

`listRunsWithWorktree(options: { projectId?: string } = {}): Run[]`

- `SELECT * FROM runs WHERE worktree_path IS NOT NULL [AND project_id = ?] ORDER BY created_at` 결과를 `toRun`으로 바꾼다. **LIMIT은 두지 않는다.** `listRuns`의 기본 limit 50 때문에 오래된 실행이 빠지면 안 된다.
- 끝난 실행과 진행 중인 실행을 **모두** 돌려준다. 진행 중인 실행의 경로는 보호 목록을 만드는 데 쓴다.
- 스키마는 바꾸지 않는다(마이그레이션 없음).

### 2. core: 새 파일 `packages/core/src/prune.ts`

`packages/core/src/index.ts`에서 내보낸다. 예: `export { planPrune, removeRunWorktree, type PrunePlan, type PruneTarget, type PruneSkip, type PruneRemoval } from './prune.js';`

#### 2.1 경로 비교 도우미 (내부 함수)

- `samePath(a, b)`: 두 경로를 `path.resolve`한다. 끝의 구분자는 없앤다. win32에서는 소문자로 바꾼 뒤 비교한다.
- `isInside(root, p)`: `rel = path.relative(path.resolve(root), path.resolve(p))`가 빈 문자열이 아니고, `..`로 시작하지 않고, 절대 경로도 아니면 true이다. win32에서는 대소문자를 무시하도록 양쪽을 소문자로 바꿔 계산한다.

#### 2.2 `planPrune` (순수 함수, 파일 시스템과 git을 직접 만지지 않음)

```ts
export interface PruneTarget { run: Run; repoPath: string; worktreePath: string }
export interface PruneSkip { run: Run; worktreePath: string; reason: string }
export interface PrunePlan { targets: PruneTarget[]; skipped: PruneSkip[] }

export function planPrune(
  runs: readonly Run[],
  deps: {
    projects: (id: string) => { repoPath: string } | undefined;
    exists: (p: string) => boolean;
    isAlive: (pid: number) => boolean;
    now: number;
    leaseStaleMs: number;
  },
): PrunePlan
```

처리 순서:

1. `protectedPaths` = `runs` 가운데 `!isTerminal(status)`인 실행의 `worktreePath` 목록. 이 실행들은 결과에 전혀 나오지 않는다(대상에도, 건너뜀에도 넣지 않음).
2. 끝난 실행(`isTerminal(status)`이고 `worktreePath`가 있음)마다 아래를 순서대로 확인한다.
   - `exists(worktreePath)`가 false: 이미 정리된 것이다. 아무 목록에도 넣지 않는다.
   - `protectedPaths` 중 하나와 `samePath`: skip. reason은 `진행 중인 실행 <id>가 같은 경로를 씁니다`.
   - 프로젝트가 없음(`projects(run.projectId)`가 undefined): skip. reason은 `프로젝트 <id>를 찾을 수 없습니다`.
   - `samePath(worktreePath, repoPath)`이거나 `isInside(worktreePath, repoPath)`(저장소 본체이거나 저장소를 품은 상위 폴더): skip. reason은 `저장소 본체 경로라 건드리지 않습니다`.
   - `run.ownerPid`가 있고, `isAlive(ownerPid)`이고, `heartbeatAt`이 있으며 `now - heartbeatAt < leaseStaleMs`: skip. reason은 `프로세스 pid <n>가 아직 정리 중입니다`. 실행을 끝낸 프로세스가 막 worktree를 지우고 있는 경합을 피하려는 조건이다.
   - 위에 해당하지 않으면 `targets`에 넣는다.
3. 같은 경로가 끝난 실행 여러 개에 중복으로 나오면 처음 하나만 대상에 넣는다(`samePath`로 비교). 실제로는 생기지 않지만 같은 폴더를 두 번 지우지 않게 하는 방어다.
4. `targets`의 순서는 입력 순서(오래된 것부터)를 따른다.

#### 2.3 `removeRunWorktree` (git과 파일 시스템 사용)

```ts
export interface PruneRemoval { ok: boolean; method: 'git' | 'unregistered' | 'none'; error?: string }
export function removeRunWorktree(repoPath: string, worktreePath: string, managedRoot: string): PruneRemoval
```

1. `gitRaw(repoPath, ['worktree', 'remove', '--force', worktreePath])`을 부른다. 코드가 0이고 `!existsSync(worktreePath)`이면 `{ ok: true, method: 'git' }`.
2. 실패했거나 폴더가 남았으면 `git worktree list --porcelain`의 `worktree <path>` 줄을 읽는다. Windows에서는 슬래시 경로로 나오므로 `samePath`로 비교한다. 이 목록으로 해당 경로가 아직 git에 등록되어 있는지 확인한다.
   - **등록되어 있으면**(잠김, 권한 문제 등): 파일을 직접 지우지 않는다. `{ ok: false, method: 'none', error: <git stderr 한 줄 요약, 300자 이내> }`.
   - **등록되어 있지 않고** `isInside(managedRoot, worktreePath)`이면: 이전 정리가 반쯤 끝나 git 등록만 풀린 잔여 폴더다. `rmSync(worktreePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })`로 지운 뒤 `gitRaw(repoPath, ['worktree', 'prune'])`을 부른다. 폴더가 사라졌으면 `{ ok: true, method: 'unregistered' }`, 남았으면 `{ ok: false, method: 'none', error }`.
   - **등록되어 있지 않고 관리 루트 밖이면**: 지우지 않는다. `{ ok: false, method: 'none', error: 'git worktree에 등록되지 않았고 앱 worktree 폴더 밖이라 지우지 않습니다' }`.
3. 예외(저장소 폴더가 없어 git 실행 실패 등)는 잡아서 `ok: false`로 돌려준다. throw하지 않는다.
4. 기존 `removeWorktree`(git.ts)는 바꾸지 않는다. 엔진은 계속 그것을 쓴다.

### 3. cli: 새 파일 `packages/cli/src/commands/prune.ts`

`export const PRUNE_HELP`와 `export async function pruneCommand(argv: string[]): Promise<number>`를 만든다.

옵션(`parseArgs`, positional은 받지 않음): `--yes`/`-y`(boolean), `--project <ID>`(string), `--help`/`-h`.

도움말:

```
사용법: hq prune [--project <ID>] [--yes]

끝난 실행(완료, 취소, 실패) 가운데 worktree 폴더가 남아 있는 것을 git worktree에서 제거합니다.
기본은 지울 목록만 보여 줍니다. 진행 중인 실행의 worktree는 건드리지 않습니다. 브랜치는 남깁니다.

옵션:
  -y, --yes        실제로 제거합니다
  --project <ID>   이 프로젝트의 실행만
```

흐름:

1. `--help`이면 도움말을 출력하고 0을 돌려준다.
2. `const { store, paths } = openContext()`. `--project`가 있는데 `store.getProject(id)`가 없으면 `CliError('프로젝트가 없습니다: <id> (hq project list)')`를 던진다.
3. `runs = store.listRunsWithWorktree({ projectId? })`.
4. `plan = planPrune(runs, { projects: (id) => store.getProject(id), exists: existsSync, isAlive: <process.kill(pid,0) 방식, EPERM이면 살아 있음>, now: Date.now(), leaseStaleMs: LEASE_STALE_MS })`. `LEASE_STALE_MS`는 `@hq/core`에서 이미 내보낸다. isAlive는 cli 파일 안의 작은 함수로 둔다(엔진의 `defaultIsAlive`와 같은 방식).
5. 출력. 줄 형식은 `status.ts`의 `padDisplay`와 `STATUS_LABEL`을 쓴다.
   - 대상이 없으면 `정리할 worktree가 없습니다.`를 출력한다. 건너뜀이 있으면 그 목록도 출력한다. 반환값은 0.
   - 대상 목록: `정리할 worktree N개:` 다음에 각 줄 `  <runId>  <프로젝트ID>  <STATUS_LABEL>  <worktreePath>`.
   - 건너뜀 목록(있을 때만): `건너뜀 M개:` 다음에 각 줄 `  <runId>  <worktreePath> — <reason>`.
   - `--yes`가 없으면 마지막에 `실제로 지우려면: hq prune --yes`(`--project`를 줬으면 그것도 붙임)를 출력하고 0을 돌려준다. **git 호출이나 파일 삭제는 하지 않는다.**
6. `--yes`이면 대상마다 순서대로 다음을 한다.
   - 제거 직전에 `store.getRun(id)`로 다시 읽어 `isTerminal`을 확인한다. 끝난 상태가 아니면 건너뛴다. 방어용이다.
   - `removeRunWorktree(target.repoPath, target.worktreePath, paths.worktrees)`를 부른다.
   - 성공하면 `제거함: <runId>  <path>`를 출력하고, 실패하면 `실패: <runId>  <path> — <error>`를 출력한다.
   - 마지막 요약은 `<k>개 제거, <f>개 실패. 브랜치는 남겨 두었습니다.`이다.
   - 반환값은 실패가 하나라도 있으면 1, 아니면 0이다.
7. DB는 갱신하지 않는다. `worktreePath`를 그대로 두고 이벤트도 남기지 않는다.

### 4. main.ts 등록

`COMMANDS`의 `cancel` 다음에 `{ name: 'prune', summary: '끝난 실행에 남은 worktree를 정리한다 (기본은 미리 보기, --yes로 제거)', run: pruneCommand }`를 추가한다.

### 5. 테스트

**core: `packages/core/test/prune.test.ts` (새 파일)**

- `planPrune` 단위 테스트. `Store.open(':memory:')`, `insertProject`, `insertRun`, `updateRun(id, { status, worktreePath, ownerPid, heartbeatAt })`로 Run을 만들고 `listRunsWithWorktree()`로 읽는다. `exists`, `isAlive`는 가짜 함수를 주입한다.
  - `done`, `cancelled`, `failed`이고 폴더가 있으면 대상이 된다.
  - 끝나지 않은 상태(`implementing`, `awaiting_final_approval`, `escalated`, `paused_usage_limit` 등)는 폴더가 있어도 대상에도 건너뜀에도 나오지 않는다.
  - 폴더가 없는 끝난 실행은 어디에도 나오지 않는다.
  - 끝난 실행의 경로가 진행 중인 실행의 경로와 같으면(대소문자나 구분자만 다른 경우 포함, win32 기준) 건너뜀에 나온다.
  - 저장소 본체 경로와 같으면 건너뜀에 나온다.
  - `ownerPid`가 살아 있고 heartbeat가 최근이면 건너뛰고, heartbeat가 오래됐으면 대상이 된다.
  - `listRunsWithWorktree`가 실행 60개 이상도 모두 돌려준다(limit 없음). `projectId`로 걸러진다.
- `removeRunWorktree` 통합 테스트(`makeTempRepo`, 실제 git). timeout은 30초 정도로 둔다.
  - `hqHome/worktrees/p/<id>`에 `addWorktreeDetached`로 만든 worktree를 제거하면 `ok: true, method: 'git'`이다. 폴더가 없어지고 `git worktree list --porcelain`에도 없다.
  - 관리 루트 안에 있지만 git에 등록되지 않은 폴더(그냥 `mkdirSync`하고 파일 하나)는 `ok: true, method: 'unregistered'`로 지워진다.
  - 관리 루트 밖의 등록되지 않은 폴더는 `ok: false`이고 폴더가 남는다.

**cli: `packages/cli/test/prune.test.ts` (새 파일)**

- `makeTempRepo`로 저장소를 만들고 `vi.stubEnv('HQ_HOME', t.hqHome)`로 앱 데이터를 그쪽에 둔다. `openContext`가 `appPaths()`에서 `HQ_HOME`을 읽기 때문이다. `Store.open(path.join(t.hqHome,'hq.db'))`로 프로젝트와 실행을 넣는다.
  - 실행 A(`cancelled`)와 B(`implementing`)를 만들고 각각 `appPaths(t.hqHome).worktree('p', id)`에 실제 worktree를 만든다.
  - `pruneCommand([])`: 반환값 0. 출력(`console.log` spy)에 A의 경로가 있고 B는 없다. 두 폴더가 모두 남아 있다.
  - `pruneCommand(['--yes'])`: 반환값 0. A 폴더는 없어지고 B 폴더와 B의 git worktree 등록은 남는다.
  - 다시 `pruneCommand([])`를 부르면 `정리할 worktree가 없습니다.`가 나온다.
  - `pruneCommand(['--project','nope'])`는 `CliError`(exitCode 2)를 던진다.
  - 테스트 뒤에는 `vi.unstubAllEnvs()`를 부르고 store를 닫은 뒤 `cleanup()`한다.

## 변경 범위

- `packages/core/src/store.ts`: `listRunsWithWorktree` 추가
- `packages/core/src/prune.ts`: 새 파일(`planPrune`, `removeRunWorktree`, 경로 도우미)
- `packages/core/src/index.ts`: export 추가
- `packages/cli/src/commands/prune.ts`: 새 파일
- `packages/cli/src/main.ts`: 명령 등록
- 테스트: `packages/core/test/prune.test.ts`, `packages/cli/test/prune.test.ts`(새 파일)
- 바꾸지 않는 것: DB 스키마, 엔진(`engine.ts`), `git.ts`의 `removeWorktree`, 다른 명령

## 완료 기준 요약

- AC-1: 끝난 실행 중 폴더가 남은 것만 대상이 된다
- AC-2: 진행 중인 실행의 worktree는 대상과 건너뜀 어디에도 나오지 않고 제거되지 않는다
- AC-3: 진행 중인 실행과 경로가 겹치는 경우, 저장소 본체 경로, 살아 있는 소유 프로세스는 건너뛴다
- AC-4: 기본 실행은 미리 보기이고 아무것도 바꾸지 않는다
- AC-5: `--yes`이면 git worktree에서 제거하고 결과를 출력한다
- AC-6: git 등록이 풀린 잔여 폴더는 관리 루트 안에서만 지운다
- AC-7: 종료 코드(실패 있으면 1, 잘못된 프로젝트는 2)
- AC-8: 오래된 실행도 빠지지 않는다(limit 없음), `--project` 필터
- AC-9: 명령 등록과 도움말
- AC-10: 브랜치와 DB는 바꾸지 않는다
- AC-11: build와 test 통과

## 범위 밖

- 실행의 브랜치 삭제, 앱 데이터 `runs/<id>` 폴더(로그·프롬프트) 삭제
- DB의 `worktree_path`를 null로 바꾸는 것, 실행 기록 삭제
- HQ DB에 없는 worktree(사용자가 직접 만든 worktree 등) 정리
- `--json` 출력, 대화형 확인 프롬프트
- 엔진이 완료·취소 때 worktree를 정리하는 방식의 변경

## 열린 질문

- Q1: git 등록이 풀렸는데 폴더만 남은 잔여물을 파일 시스템에서 직접 지울지. 제안: 앱 관리 루트(`paths.worktrees`) 안에 있을 때만 `rmSync`로 지운다. 밖에 있으면 실패로 보고한다.
- Q2: 제거한 뒤 DB의 `worktree_path`를 비울지. 제안: 비우지 않는다. 기록으로 남기고, 다음 실행부터는 폴더가 있는지로 판단한다.
- Q3: 끝난 실행인데 소유 프로세스가 살아 있고 heartbeat가 최근인 경우. 제안: 그 프로세스가 정리하는 중으로 보고 건너뛴다.
