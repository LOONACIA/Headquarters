# hq log --tail <N>

## 목표
`hq log`에 `--tail <N>` 옵션을 추가한다.
- 실행 하나의 이벤트 가운데 **마지막 N개만** 출력한다.
- `--follow`와 함께 쓰면 마지막 N개를 출력한 뒤, 지금처럼 새 이벤트를 계속 따라간다.
- `--json`과 함께 쓰면 마지막 N개를 JSON 줄로 출력한다.
- N이 양의 정수가 아니면 오류 메시지를 stderr에 출력하고 **종료 코드 2**로 끝낸다.

## 배경
- `hq log` 구현: `packages/cli/src/commands/status.ts`의 `logCommand`(160행 근처), 도움말 문자열 `LOG_HELP`(154행).
  - `parseArgs`(node:util)로 `follow`(-f), `json`, `help`를 파싱한다.
  - `openContext()`로 Store를 열고 `resolveRun(store, positionals[0])`로 실행을 고른다.
  - 텍스트 모드에서는 먼저 머리줄 `실행 <id> · <goal>`과 빈 줄을 출력한다.
  - `after` 변수(마지막으로 출력한 이벤트 id)를 기준으로 `flush()`가 `store.eventsAfter(run.id, after, 500)`를 반복 호출해 이벤트를 출력한다. JSON 모드는 `JSON.stringify({ id, ts, ...event })`, 텍스트 모드는 `formatStored(e)`를 쓴다.
  - `--follow`이면 400ms마다 `flush()`하고, 실행이 끝나면(`isTerminal`) 마지막으로 한 번 더 flush한 뒤 종료한다.
- 이벤트 테이블: `events(id INTEGER 자동 증가, 모든 실행이 함께 씀, run_id, ts, type, data_json)`. `Store.eventsAfter`는 `packages/core/src/store.ts:678`에 있다. `status.ts`는 이미 `store.db.prepare(...)`로 SQL을 직접 실행하고 있다(77행).
- 오류 처리: `packages/cli/src/context.ts`의 `CliError(message, exitCode = 2)`를 throw하면 `main.ts`가 메시지를 stderr에 쓰고 해당 종료 코드로 끝낸다. 비슷한 입력 검증 예로 `parseStatusFilter`(status.ts 102행)가 있고, `packages/cli/test/list.test.ts`가 이를 테스트한다.
- `parseArgs`(strict)는 문자열 옵션에 값이 없거나(`--tail`만 있음) 값이 `-`로 시작하면(`--tail -1`) `ERR_PARSE_ARGS_*` 코드의 TypeError를 던진다. 지금은 이런 오류가 `main.ts`에서 종료 코드 1이 된다.
- `describeEvent`는 모든 이벤트 종류에 문자열을 돌려주므로, 이벤트 1개가 출력 1줄이다. 그래도 `formatStored`가 `undefined`를 돌려주면 출력하지 않는 기존 동작은 그대로 둔다.

## 설계

### 1. N 검증: `parseTail(raw: string): number` (status.ts에서 export)
- `raw`가 `/^\d+$/`에 맞고, `Number(raw)`가 `Number.isSafeInteger`이고 1 이상이면 그 수를 돌려준다(`"05"`는 5로 받는다).
- 그 밖의 값(`""`, `"0"`, `"-1"`, `"+3"`, `"1.5"`, `"1e3"`, `"abc"`, `" 3"`, 안전한 정수 범위를 넘는 값)은 `throw new CliError(\`--tail에는 양의 정수를 적으세요 (받은 값: ${raw})\`)`로 처리한다(종료 코드 2, 기본값).
- 메시지 상수는 테스트에서 비교하기 쉽게 만든다. 예: `export const tailError = (raw: string) => ...`. 정확한 문구는 위 문구를 쓴다.

### 2. 옵션 파싱 (logCommand)
- `parseArgs`의 options에 `tail: { type: 'string' }`을 추가한다. 짧은 옵션은 만들지 않는다.
- `parseArgs` 호출을 try/catch로 감싼다. 잡은 오류에 `code`가 `ERR_PARSE_ARGS_`로 시작하고 메시지에 `'--tail`이 들어 있으면(값이 없거나 `-`로 시작하는 경우) `CliError`로 바꿔 throw한다. 메시지는 `--tail에는 양의 정수를 적으세요` 계열을 쓰고, 받은 값이 없으면 `(값이 없습니다)` 같은 꼬리를 붙인다. 이 경우도 종료 코드는 2다. 그 밖의 파싱 오류는 지금처럼 다시 throw한다(동작 변경 없음).
- `values.help` 처리 뒤, **`openContext()`보다 먼저** `const tail = values.tail === undefined ? undefined : parseTail(values.tail);`로 검증한다. 그래서 N이 잘못되면 DB를 열거나 실행을 찾지 않고 바로 오류로 끝난다.

### 3. 시작 위치 계산
- `tail`이 있으면 처음 `flush()` 전에 `after`를 정한다.
  ```sql
  SELECT id FROM events WHERE run_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?   -- OFFSET = tail - 1
  ```
  - 행이 있으면 `after = row.id - 1`로 둔다. `eventsAfter`는 `id > after` 조건에 `run_id`로도 거르므로, 다른 실행의 이벤트와 id가 섞여 있어도 이 행부터 N개가 정확히 나온다.
  - 행이 없으면(이벤트가 N개 이하) `after = 0`으로 두고 전부 출력한다.
- 이 SQL은 `logCommand` 안에서 `store.db.prepare`로 실행하거나, 작은 내부 헬퍼(예: `tailStartAfter(store, runId, n)`)로 분리한다. `@hq/core`의 Store는 바꾸지 않는다. Store에 메서드를 추가해도 되지만 필수는 아니다.
- 그 뒤의 `flush()`와 `--follow` 루프는 바꾸지 않는다. 따라서
  - `--tail N`이면 마지막 N개를 출력하고 종료 코드 0으로 끝난다.
  - `--tail N --follow`이면 마지막 N개를 출력한 뒤 기존 follow 루프로 새 이벤트를 계속 출력한다.
  - `--json`은 기존 JSON 줄 형식(`{ id, ts, ...event }`) 그대로다. 텍스트 모드의 머리줄도 그대로 출력하며 N에 세지 않는다.
- 이벤트가 0개면 텍스트 모드는 머리줄만, JSON 모드는 아무것도 출력하지 않는다(기존 동작과 같음).

### 4. 도움말과 요약
- `LOG_HELP` 사용법 줄을 `사용법: hq log [실행 ID] [--tail N] [--follow] [--json]`으로 바꾸고, 옵션 설명을 추가한다. 예: `  --tail N       마지막 N개 이벤트만 출력 (--follow와 함께 쓰면 그 뒤로 계속 출력)`
- `main.ts`의 `log` 명령 summary는 그대로 두거나 `(--tail N, --follow로 실시간)`처럼 바꿔도 된다(선택).

### 5. 테스트: 새 파일 `packages/cli/test/log.test.ts`
- `parseTail` 단위 테스트: 유효값(`'1'`, `'3'`, `'05'`)과 무효값 목록. 무효값은 `CliError`, `exitCode: 2`, 정해진 메시지를 확인한다(`list.test.ts`의 `expect.objectContaining` 패턴 참고).
- `logCommand` 통합 테스트: `prune.test.ts`의 fixture 패턴을 따른다. `makeTempRepo`(`@hq/core/testing`)를 쓰고, `vi.stubEnv('HQ_HOME', t.hqHome)`, `Store.open(appPaths(t.hqHome).db)`, `insertProject`/`insertRun`/`updateRun`, `vi.spyOn(console, 'log')`, `afterEach`에서 정리한다.
  - 이벤트는 `store.insertEvent(runId, { type: 'log', level: 'info', message: 'e1' })`처럼 넣는다. 다른 실행의 이벤트를 중간에 섞어 넣어 id가 띄엄띄엄인 상황도 만든다.
  - 실행 상태는 `done`처럼 끝난 상태로 둔다(follow 루프가 한 번 폴링한 뒤 끝나도록).
  - 검증할 경우:
    - (a) `['<id>', '--tail', '2']`이면 마지막 2개만 순서대로 출력하고 0을 돌려준다.
    - (b) N이 이벤트 수보다 크면 전부 출력한다.
    - (c) `--json`과 함께 쓰면 줄 수가 N이고, 각 줄의 JSON `id`가 마지막 N개 이벤트의 id와 같다.
    - (d) `--tail 2 --follow`이면 처음에 마지막 2개를 출력한다. 진행 중 상태로 시작해 `logCommand` promise를 띄운 뒤 새 이벤트를 넣고 상태를 `done`으로 바꾸면, 새 이벤트까지 출력하고 0으로 끝난다. 실제 타이머 400ms 폴링이므로 테스트 timeout을 넉넉히 둔다(예: 10초).
    - (e) `['--tail', '0']`, `['--tail=-1']`, `['--tail', 'abc']`, `['--tail']`, `['--tail', '-1']`은 모두 `CliError`(exitCode 2)로 reject된다. HQ_HOME에 DB가 없어도 같은 오류가 나야 한다(검증이 DB보다 먼저).

## 변경 범위
- `packages/cli/src/commands/status.ts`: `parseTail` 추가와 export, `logCommand` 옵션·검증·시작 위치 계산, `LOG_HELP` 수정
- `packages/cli/test/log.test.ts`: 새 파일
- (선택) `packages/cli/src/main.ts`: `log` summary 문구
- 문서(`docs/`)는 바꾸지 않아도 된다.

## 완료 기준 요약
- AC-1: `--tail N`은 마지막 N개만 시간순으로 출력
- AC-2: N이 이벤트 수 이상이면 전부 출력, 다른 실행의 이벤트는 섞이지 않음
- AC-3: `--json`과 함께 쓸 때 형식 유지, N줄
- AC-4: `--follow`와 함께 쓸 때 마지막 N개 뒤에 새 이벤트를 이어서 출력
- AC-5: 잘못된 N은 종료 코드 2와 오류 메시지(값 누락이나 `-`로 시작하는 값 포함), DB 접근 전에 검증
- AC-6: 도움말 갱신, `--tail` 없을 때 기존 동작 유지
- AC-7: build와 test 통과

## 범위 밖
- `hq log` 외 명령(`list --limit` 등)의 검증 방식 변경
- `--tail`에 짧은 옵션(`-n`) 추가
- `--tail` 외 파싱 오류의 종료 코드 변경
- `@hq/core` Store API 변경(필수 아님)
- 출력 형식(`formatStored`, JSON 줄) 변경

## 열린 질문
- Q1: `--tail` 값이 없거나(`hq log --tail`) `-`로 시작하는 경우(`--tail -1`)에도 종료 코드 2로 처리할지. 제안: 처리한다(설계 2절처럼 `--tail` 관련 parseArgs 오류만 CliError로 바꾼다).
- Q2: `05`처럼 앞에 0이 붙은 값을 받을지. 제안: 받는다(5로 해석).
