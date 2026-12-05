# hq list --status 필터

## 목표

`hq list`에 `--status <상태[,상태...]>` 옵션을 추가한다.

- 쉼표로 여러 상태를 받는다. 예: `hq list --status done,cancelled`
- 지정한 상태 중 하나에 해당하는 실행만 보여 준다.
- 상태 이름이 틀리면 가능한 이름 목록을 알려 주고 종료 코드 2로 끝난다.
- `--json`과 함께 쓰면 JSON에도 걸러진 실행만 들어간다.
- `--project`, `--limit`과 함께 쓸 수 있다.

## 배경

- CLI 진입점: `packages/cli/src/main.ts`. `list` 명령은 `packages/cli/src/commands/status.ts`의 `listCommand`(97행 근처)로 연결된다.
- `listCommand`는 `node:util`의 `parseArgs`로 `--project`, `--limit`, `--json`, `--help`를 읽고 `store.listRuns({ projectId?, limit })`를 부른다. 도움말 문자열은 같은 파일의 `LIST_HELP`이다.
- 상태 목록의 기준은 `packages/core/src/events.ts`의 `RUN_STATUSES`(`as const` 배열)와 `RunStatus` 타입이다. `@hq/core`의 index에서 `export * from './events.js'`로 내보내므로 CLI에서 `import { RUN_STATUSES, type RunStatus } from '@hq/core'`로 쓸 수 있다.
  - 값: `queued, designing, awaiting_design_approval, implementing, checking, verifying, awaiting_final_approval, completing, done, paused_usage_limit, escalated, failed, cancelled`
- `Store.listRuns`는 `packages/core/src/store.ts` 501행 근처에 있다. SQL에서 `ORDER BY created_at DESC LIMIT ?`로 자른다. `runs.status` 컬럼에 영어 상태 ID가 저장된다.
- 사용자 오류는 `packages/cli/src/context.ts`의 `CliError(message, exitCode = 2)`를 던지는 방식이다. `main.ts`가 이를 잡아 stderr에 메시지를 출력하고 `process.exitCode`에 넣는다.

## 설계

### 1. core: `Store.listRuns`에 상태 필터 추가

`listRuns(options: { projectId?: string; statuses?: readonly RunStatus[]; limit?: number } = {})`

- 걸러 내기는 **SQL에서 LIMIT 전에** 한다. 그래야 `--limit 5 --status done`이 "최근 실행 5개 중 done"이 아니라 "done인 실행 최근 5개"가 된다.
- 구현: WHERE 절 조각과 바인딩 값을 배열로 모은다. `projectId`가 있으면 `project_id = ?`를 넣는다. `statuses`가 있고 비어 있지 않으면 `status IN (?, ?, ...)`를 넣고 개수만큼 placeholder를 만든다. 그 뒤 `ORDER BY created_at DESC LIMIT ?`를 붙인다. 지금 쓰는 두 갈래 prepare문은 이 방식 하나로 합쳐도 된다.
- `statuses`가 `undefined`이거나 빈 배열이면 필터를 걸지 않는다. 기존 호출부(`context.ts`의 `resolveRun`, 그 밖에 `listRuns`를 부르는 곳)의 동작은 바뀌지 않는다.
- `RunStatus` 타입은 store.ts가 이미 import하고 있는지 확인하고, 없으면 `./events.js`에서 type import한다.

### 2. cli: 상태 인자 파서 (순수 함수, 내보냄)

`packages/cli/src/commands/status.ts`에 다음 함수를 추가하고 export한다.

`export function parseStatusFilter(raw: string): RunStatus[]`

- `raw`를 `,`로 나눈 뒤 각 항목을 `trim()`하고 빈 문자열은 버린다.
- 중복은 한 번만 남기고, 처음 나온 순서를 지킨다.
- 대소문자를 구분해 `RUN_STATUSES`와 정확히 일치해야 한다.
- 맞지 않는 항목이 하나라도 있으면 `CliError`를 던진다(exitCode 기본값 2). 메시지 형식:
  ```
  알 수 없는 상태: foo, bar
  가능한 상태: queued, designing, ..., cancelled
  ```
  첫 줄에는 틀린 항목을 모두 쉼표로 이어 적는다. 둘째 줄에는 `RUN_STATUSES`의 모든 값을 정의 순서대로 `, `로 이어 적는다.
- 남은 항목이 하나도 없으면(`--status ""`, `--status ,` 등) 역시 `CliError`(2)를 던진다. 메시지: `--status에 상태를 하나 이상 적으세요\n가능한 상태: ...`

### 3. cli: `listCommand` 변경

- `parseArgs` options에 `status: { type: 'string' }`를 추가한다.
- `values.status !== undefined`이면 **`openContext()`를 부르기 전에** `parseStatusFilter(values.status)`를 부른다. 상태가 틀리면 DB를 열지 않고 끝난다. 오류 처리는 `main.ts`의 기존 `CliError` 처리에 맡긴다. 그러면 stderr로 출력되고 종료 코드는 2가 된다.
- `store.listRuns({ ...(projectId), ...(statuses ? { statuses } : {}), limit })`로 넘긴다.
- `--json`: 걸러진 `runs` 배열을 그대로 `JSON.stringify(runs, null, 2)`로 출력한다. 결과가 없으면 `[]`를 출력한다(지금 동작과 같다).
- 텍스트 출력: 각 줄의 형식은 그대로 둔다. 결과가 없을 때 필터를 썼다면 `조건에 맞는 실행이 없습니다.`를, 쓰지 않았다면 지금처럼 `실행이 없습니다.`를 출력한다. 종료 코드는 0이다.
- `LIST_HELP` 갱신:
  ```
  사용법: hq list [--project <ID>] [--status <상태[,상태...]>] [--limit N] [--json]

    --status   이 상태의 실행만 보여 줍니다. 쉼표로 여러 개 (예: done,cancelled)
               가능한 상태: <RUN_STATUSES를 ', '로 이음>
  ```
  가능한 상태 목록은 하드코딩하지 말고 `RUN_STATUSES.join(', ')`로 만든다.

### 4. 테스트

- **cli** (`packages/cli/test/cli.test.ts`에 describe 추가, 또는 새 파일 `packages/cli/test/list.test.ts`):
  - `parseStatusFilter('done,cancelled')` → `['done','cancelled']`
  - `parseStatusFilter(' done , ,done ')` → `['done']` (공백 제거, 빈 항목 무시, 중복 제거)
  - `parseStatusFilter('done,nope')`는 `CliError`를 던지고, `exitCode === 2`이며, 메시지에 `nope`과 모든 `RUN_STATUSES` 값이 들어 있다.
  - `parseStatusFilter('')`와 `parseStatusFilter(',')`는 `exitCode` 2인 `CliError`를 던진다.
  - `parseStatusFilter('Done')`은 오류를 던진다(대소문자 구분).
- **core** (새 파일 `packages/core/test/store-list.test.ts`):
  - `Store.open(':memory:')`로 연다. foreign_keys가 켜져 있으므로 `insertProject`로 프로젝트를 먼저 넣는다. config는 `parseProjectConfig({ checks: [] })` 또는 harness.ts 119행처럼 만든다. `parseProjectConfig`의 export 위치는 harness.ts의 import를 참고한다.
  - 실행 몇 개를 `insertRun`으로 넣고 `updateRun(id, { status })`로 상태를 바꾼다(전이 검사를 거치지 않는 저수준 갱신). `created_at`이 같은 밀리초에 겹쳐 순서가 흔들릴 수 있으므로 순서를 검증할 때는 `store.db.prepare('UPDATE runs SET created_at = ? WHERE id = ?')`로 시각을 직접 정한다.
  - 검증할 내용:
    - `statuses: ['done','cancelled']`이면 그 두 상태만 나온다.
    - `statuses`를 생략하거나 `[]`를 주면 전부 나온다.
    - `projectId`와 함께 쓰면 두 조건이 모두 적용된다.
    - `limit`은 걸러 낸 뒤에 적용된다. 예: 최신 실행 3개는 queued이고 오래된 done이 2개일 때 `{statuses:['done'], limit:2}`는 done 2개를 돌려준다.

## 변경 범위

- `packages/core/src/store.ts`: `listRuns` 시그니처와 SQL
- `packages/cli/src/commands/status.ts`: `parseStatusFilter` 추가, `listCommand`의 옵션·출력, `LIST_HELP`
- 테스트: `packages/cli/test/`(파서), `packages/core/test/store-list.test.ts`(새 파일)
- 바꾸지 않는 것: `main.ts`, `context.ts`, 다른 명령, DB 스키마(마이그레이션 없음)

## 완료 기준 요약

- AC-1: 쉼표로 나눈 여러 상태 파싱(공백, 빈 항목, 중복 처리)
- AC-2: 잘못된 이름이면 가능한 상태를 알려 주는 CliError, 종료 코드 2
- AC-3: 빈 값이면 CliError, 종료 코드 2
- AC-4: Store.listRuns 상태 필터와 project 결합
- AC-5: limit은 걸러 낸 뒤에 적용
- AC-6: 필터가 없을 때 기존 동작 유지
- AC-7: listCommand 연결(--json에도 걸러진 결과만, 검증은 DB를 열기 전)
- AC-8: 도움말 갱신
- AC-9: build와 test 통과

## 범위 밖

- 한국어 상태 라벨(`STATUS_LABEL`의 값)을 `--status` 값으로 받는 것
- 대소문자를 무시하는 매칭, 상태 묶음 별칭(예: `active`, `terminal`)
- 부정 필터(`--status !done`), `--status`를 여러 번 반복하는 형식
- `hq status`, `hq log` 같은 다른 명령의 변경
- 텍스트 출력 줄 형식의 변경

## 열린 질문

- Q1: `--status` 값에 한국어 라벨도 받을지. 제안: 영어 상태 ID만 받는다.
- Q2: 대소문자 구분 여부. 제안: 구분한다(정확히 일치).
- Q3: 필터 결과가 비었을 때 텍스트 메시지와 종료 코드. 제안: `조건에 맞는 실행이 없습니다.`를 출력하고 종료 코드 0.
