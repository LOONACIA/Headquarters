# hq project list --json

## 목표
`hq project list`에 `--json` 옵션을 추가한다. 등록된 프로젝트를 JSON 배열로 출력하며, 각 항목에는 id, name, repoPath, defaultBranch와 설정 요약(검사 이름 목록, 개발 서버 유무, 완료 방식)을 넣는다. 프로젝트가 없으면 빈 배열 `[]`을 출력한다.

## 배경
- `hq project` 하위 명령은 `packages/cli/src/commands/project.ts`에 있다. `projectCommand(argv)`가 `openContext()`로 Store를 연 뒤 `switch (sub)`로 나누고, `case 'list'`는 지금 `list(ctx.store)`를 호출하며 뒤의 인자(`rest`)는 무시한다.
- `list(store)` (project.ts:232 근처)는 `store.listProjects()`(id 오름차순 정렬, `packages/core/src/store.ts:467`)로 사람이 읽는 줄을 찍는다. 프로젝트가 없으면 안내 문구를 찍는다.
- `Project` 타입(`packages/core/src/store.ts:138`): `id, name, repoPath, defaultBranch, config: ProjectConfig, createdAt, updatedAt`.
- `ProjectConfig`(`packages/core/src/schemas.ts:102`): `checks: {name, command}[]`, `devServer: {command,url} | null`, `completion: 'merge' | 'pr'` 등.
- 다른 명령의 `--json` 관례: `hq list --json`(`packages/cli/src/commands/status.ts:135`)은 `console.log(JSON.stringify(runs, null, 2))` 한 번으로 출력하고, 옵션은 `node:util`의 `parseArgs`로 읽는다.
- CLI 테스트 관례: `packages/cli/test/log.test.ts`처럼 `makeTempRepo`(`@hq/core/testing`)로 임시 `hqHome`을 만들고 `vi.stubEnv('HQ_HOME', t.hqHome)`, `Store.open(appPaths(t.hqHome).db)`로 데이터를 넣은 뒤 `vi.spyOn(console, 'log')`로 출력을 잡는다.

## 설계

### 1. 인자 처리
- `projectCommand`의 `case 'list'`가 `rest`를 넘기도록 바꾼다: `return list(ctx.store, rest);`
- `list(store, argv)`에서 `parseArgs({ args: argv, options: { json: { type: 'boolean' } } })`로 `--json`을 읽는다. 위치 인자는 허용하지 않는다(기본값 `allowPositionals: false`, 다른 명령과 같다). 알 수 없는 옵션은 parseArgs의 기본 동작(예외)에 맡긴다.

### 2. 요약 함수 (export, 순수 함수)
`project.ts`에 아래 타입과 함수를 export해 테스트에서 바로 부를 수 있게 한다.

```ts
export interface ProjectListItem {
  id: string;
  name: string;
  repoPath: string;
  defaultBranch: string;
  config: {
    checks: string[];          // p.config.checks의 name을 저장된 순서대로
    hasDevServer: boolean;     // p.config.devServer !== null
    completion: 'merge' | 'pr';// p.config.completion
  };
}
export function projectListItem(p: Project): ProjectListItem
```
- 키 순서는 위와 같게 만든다(JSON 출력 순서가 고정되도록 객체 리터럴을 이 순서로 작성).
- 검사 명령(command), 설치 명령, roles, models, timeouts, createdAt/updatedAt 등은 넣지 않는다.
- `completion` 타입은 가능하면 `ProjectConfig['completion']`을 쓴다.

### 3. 출력
- `--json`일 때: `console.log(JSON.stringify(store.listProjects().map(projectListItem), null, 2))`를 **한 번만** 호출하고 0을 돌려준다. 안내 문구 등 다른 출력은 섞지 않는다.
  - 프로젝트가 없으면 `JSON.stringify([], null, 2)`는 `[]`이므로 정확히 `[]`이 출력된다.
  - 순서는 `listProjects()`의 순서(id 오름차순)를 그대로 쓴다.
- `--json`이 없으면 기존 출력과 완전히 같다(변경 없음).

### 4. 도움말
`PROJECT_HELP`의 list 줄을 `hq project list [--json]                등록된 프로젝트 (--json: JSON 배열)` 정도로 고친다(정렬은 주변 줄에 맞춤). `main.ts`의 요약 문구는 바꾸지 않아도 된다.

### 5. 테스트
새 파일 `packages/cli/test/project-list.test.ts` (vitest):
- `projectListItem` 단위 테스트: 검사 2개(`build`, `test`), devServer 있음, completion `pr`인 Project를 주면 `{ id, name, repoPath, defaultBranch, config: { checks: ['build','test'], hasDevServer: true, completion: 'pr' } }`와 `toEqual`, 그리고 `Object.keys` 순서가 `['id','name','repoPath','defaultBranch','config']`인지 확인. devServer 없음/검사 없음/기본 completion(`merge`)인 경우도 확인. 설정은 `parseProjectConfig({...})`로 만든다.
- 명령 테스트: `makeTempRepo` + `vi.stubEnv('HQ_HOME', ...)` 후
  - 프로젝트 없이 `projectCommand(['list', '--json'])` → 반환 0, `console.log` 호출 1번, 인자가 정확히 `'[]'`.
  - Store에 프로젝트 2개(id `b`, `a` 순으로 삽입, 하나는 검사·개발 서버 있음)를 넣고 실행 → 출력 1줄을 `JSON.parse`한 값이 id 순(`a`, `b`)의 기대 배열과 같음.
  - `--json` 없이 실행하면 기존 텍스트 형식(JSON이 아님)이 나온다(예: 빈 상태에서 '등록된 프로젝트가 없습니다'로 시작).
- 테스트에서 연 Store는 `close()`하고, `afterEach`에서 `vi.restoreAllMocks()`, `vi.unstubAllEnvs()`, 임시 폴더 정리를 한다(log.test.ts 패턴). `projectCommand`는 자체적으로 store를 닫는다.

## 변경 범위
- `packages/cli/src/commands/project.ts`: `list` 시그니처·`--json` 처리, `ProjectListItem`/`projectListItem` export, `PROJECT_HELP` 수정.
- `packages/cli/test/project-list.test.ts`: 새 테스트.
- 그 밖의 파일(core, store, 스키마)은 바꾸지 않는다.

## 완료 기준 요약
- AC-1: `--json` 출력 형식(필드와 요약 내용)
- AC-2: 프로젝트가 없으면 정확히 `[]`
- AC-3: 순서와 단일 출력
- AC-4: `--json` 없을 때 기존 출력 유지
- AC-5: 도움말 반영
- AC-6: build/test 통과

## 범위 밖
- `hq project show`의 `--json`, 다른 명령의 출력 변경.
- 검사 명령 본문, 설치 명령, roles/models 등 전체 설정 출력.
- 필터 옵션(`--id` 등) 추가.
- parseArgs 오류 메시지를 CliError로 감싸는 등 오류 처리 개선.

## 열린 질문
- Q1: 설정 요약의 키 이름과 구조 — 제안: `config: { checks: string[], hasDevServer: boolean, completion }`로 중첩.
