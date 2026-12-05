# hq experiment report --markdown

## 목표
`hq experiment report`에 `--markdown <파일>` 옵션을 추가한다. 터미널에 출력하는 비교 표와 같은 내용을 마크다운 파일로 저장한다. 실험(단독 실행) 하나에 표 하나를 만들고, 결과가 2건 이상이면 파일 맨 위에 합계 표를 둔다. `--csv`와 함께 쓰면 두 파일을 모두 만든다.

## 배경
- 이 기능에 관련된 코드는 모두 `packages/cli/src/commands/experiment.ts`에 있다.
  - `reportCommand(argv)`: `parseArgs`로 `project`, `limit`, `csv`, `json`, `help`를 읽는다. `collect()`로 `ExperimentResult[]`를 모은다. `--csv`가 있으면 `writeFileSync(values.csv, BOM + toCsv(results))`로 저장하고, `--json`이 아닐 때만 `CSV 저장: <파일> (<N>건)`과 빈 줄을 출력한다. 그다음 `--json`이면 JSON을 출력하고, 아니면 `printComparison`을 실험마다 부른 뒤 2건 이상일 때 `printTotals`를 부른다.
  - `printComparison(x)`: `console.log`로 바로 출력한다. 출력 순서는 머리줄(`━━ 비교: 파이프라인 … ↔ 단독 … (agent)`), `의뢰:` 줄, `채점:` 줄, 행 9개짜리 비교 표(상태, 기준 통과, fail · blocked, 정해진 검사, 구현 회차, 설계 복귀, 검증 회차, 사람 결정, 실행 시간, 비용), 에이전트별 상세, `※` 메모다.
  - `printTotals(results)`: 평균 기준 통과율과 "모든 기준 통과" 건수를 파이프라인과 단독으로 나눠 출력한다.
  - `toCsv(results)`: 순수 함수이고 export되어 있다. 테스트(`packages/cli/test/experiment.test.ts`)가 이 함수를 직접 부른다.
- 지표 타입(`ExperimentResult`, `RunMetrics`)은 `packages/core/src/experiment.ts`에 있다. 이 작업에서는 core를 바꾸지 않는다.

## 설계

### 1. 표 내용을 순수 함수로 분리 (리팩터링)
터미널 출력과 마크다운의 내용이 서로 달라지지 않도록, 지금 `printComparison`과 `printTotals` 안에서 계산하는 문자열을 순수 함수로 뺀다. 둘 다 `experiment.ts` 안에 두고, 테스트에서 쓸 수 있으면 export한다.
- `comparisonSummary(x: ExperimentResult)` → `{ title: string; goal: string; grading: string; rows: [label: string, pipeline: string, solo: string][]; notes: string[] }`
  - `title`: 지금의 `비교: 파이프라인 <id|(없음)> ↔ 단독 <id> (<agent>)`. `━━ ` 접두어는 빼고, 터미널 출력에서만 붙인다.
  - `goal`: `x.goal.split('\n')[0]`
  - `grading`: 지금의 `채점: ` 뒤에 오는 문자열 전체(승인된 완료 기준 r…, 검증 …, 격리 …)
  - `rows`: 지금 `row(...)`로 출력하는 10행. 머리 행(`''`, `파이프라인`, `단독 (agent)`)은 넣지 않는다. 라벨과 값 문자열은 지금과 **글자 하나까지 같아야** 한다(기존 테스트 정규식 `기준 통과\s+2\/2 \(100%\)\s+1\/2 \(50%\)` 등이 그대로 통과해야 함).
- `totalsSummary(results)` → `{ count: number; rows: [label, pipeline, solo][] }`. 행은 두 개다.
  - `['평균 기준 통과율', avg(pipeline), avg(solo)]`. avg 형식은 지금과 같은 `NN% (k건)` 또는 `-`다.
  - `['모든 기준 통과', 'N건', 'N건']`
- `printComparison`은 `comparisonSummary`를 써서 지금과 같은 출력을 낸다. 에이전트별 상세 블록은 지금처럼 `printComparison` 안에 그대로 둔다. `printTotals`도 `totalsSummary`를 써서 지금과 같은 두 줄(`평균 기준 통과율: 파이프라인 … · 단독 …`, `모든 기준 통과: 파이프라인 N건 · 단독 N건`)을 출력한다. **터미널 출력은 바뀌면 안 된다.**

### 2. `export function toMarkdown(results: ExperimentResult[]): string`
결정적인 순수 함수로 만든다(현재 시각 등을 넣지 않는다). 줄바꿈은 `\n`이고, 파일은 줄바꿈 하나로 끝난다. 구조는 다음과 같다.

```
# 비교 실험 보고 (N건)

## 합계 N건                          ← results.length > 1 일 때만

| 지표 | 파이프라인 | 단독 |
| --- | --- | --- |
| 평균 기준 통과율 | 100% (2건) | 50% (2건) |
| 모든 기준 통과 | 2건 | 0건 |

## 비교: 파이프라인 <id> ↔ 단독 <id> (<agent>)   ← 실험마다 반복

- 의뢰: <goal 첫 줄>
- 채점: <grading>

| 항목 | 파이프라인 | 단독 (<agent>) |
| --- | --- | --- |
| 상태 | … | … |
… (rows 10행)

> ※ <note>                          ← notes마다 한 줄. 없으면 생략
```
- 섹션 사이에는 빈 줄을 하나 둔다.
- 라벨 앞의 공백(`  fail · blocked`)은 마크다운 표에서 사라지므로 `trim()`한다.
- 셀과 문장을 이스케이프한다. 함수 하나(예: `mdCell(s)`)로 처리하고 표 셀, 제목, 의뢰, 채점, 메모 모두에 적용한다.
  - `\`를 `\\`로, `|`를 `\|`로 바꾼다.
  - `\r?\n`은 공백 하나로 바꾼다(목표는 이미 첫 줄만 쓰지만 메모 등에 대비).
- 에이전트별 상세(호출, 시간, 비용, 토큰)는 마크다운에 넣지 않는다. 실험마다 표는 하나이고, 상세는 CSV에 있다.
- `results`가 비어 있으면 `# 비교 실험 보고 (0건)`, 빈 줄, `단독 실행이 없습니다.`를 쓴다.

### 3. `reportCommand` 변경
- `parseArgs` options에 `markdown: { type: 'string' }`을 추가한다.
- CSV를 저장하는 블록 바로 뒤에 다음을 추가한다.
  ```
  if (values.markdown) {
    writeFileSync(values.markdown, toMarkdown(results));   // UTF-8, BOM 없음
    if (!values.json) console.log(`마크다운 저장: ${values.markdown} (${results.length}건)\n`);
  }
  ```
  CSV 저장은 지금 그대로 둔다(BOM 포함). 두 옵션은 서로 독립이라 하나만 줘도, 둘 다 줘도 된다. 같은 경로를 주는 경우는 막지 않는다(나중에 쓴 마크다운이 남는다).
- 파일을 쓰다 실패하면 지금 CSV처럼 예외를 그대로 올린다.
- 결과가 0건이어도 파일은 쓴다(CSV와 같은 동작).

### 4. 도움말과 문서
- `EXPERIMENT_HELP`의 report 옵션에서 `--csv` 줄 아래에 다음 줄을 추가한다. 열은 기존 줄에 맞춘다.
  `  --markdown <파일> 마크다운으로도 저장 (실험마다 표 하나, 여러 건이면 맨 위에 합계)`
- 사용법 줄(`hq experiment report [단독 실행 ID...]`)은 그대로 둔다.
- `packages/cli/src/main.ts:36`의 summary `(report로 결과 표와 CSV)`를 `(report로 결과 표, CSV, 마크다운)`으로 바꾼다.

### 5. 테스트 (`packages/cli/test/experiment.test.ts`)
기존 `experiment()` 헬퍼를 다시 쓴다.
- 단위 테스트: `toMarkdown([x])`
  - `# 비교 실험 보고 (1건)`이 있다.
  - `## 합계`가 없다.
  - `| 기준 통과 | 2/2 (100%) | 1/2 (50%) |` 줄이 있다.
  - 머리 행 `| 항목 | 파이프라인 | 단독 (claude-code) |`와 구분 행이 있다.
- 단위 테스트: `toMarkdown([x, x])`
  - `## 합계 2건`이 첫 번째 `## 비교:`보다 앞에 있다.
  - `## 비교:`가 2번 나온다.
  - `| 평균 기준 통과율 | 100% (2건) | 50% (2건) |`가 있다.
- 단위 테스트: 이스케이프. `{ ...x, goal: 'a | b\nc', notes: ['x|y'] }`로 만들면 `- 의뢰: a \| b`와 `> ※ x\|y`가 나온다.
- 명령 테스트: `vi.stubEnv('HQ_HOME', t.hqHome)`(prune.test.ts와 같은 방식)를 쓴다. 헬퍼가 `t`를 돌려주도록 고치거나 `hqHome`을 반환값에 넣는다. 그다음 `experimentCommand(['report', soloId, '--csv', <tmp>/r.csv, '--markdown', <tmp>/r.md])`가 0을 반환하고, 두 파일이 모두 생기며, md는 `toMarkdown`의 결과와 같고 BOM으로 시작하지 않는지 확인한다. `appPaths(t.hqHome).db`가 헬퍼에서 여는 `hq.db` 경로와 같은지 먼저 확인하고, 다르면 헬퍼가 `appPaths(t.hqHome).db`를 쓰게 맞춘다. console.log는 spy로 막는다.
- 기존 테스트(`printComparison` 출력, CSV)는 고치지 않고 통과해야 한다.

## 변경 범위
- `packages/cli/src/commands/experiment.ts`: 리팩터링(`comparisonSummary`, `totalsSummary`), `toMarkdown` 추가, `--markdown` 옵션, 도움말
- `packages/cli/src/main.ts`: experiment summary 문구
- `packages/cli/test/experiment.test.ts`: 테스트 추가(헬퍼 반환값 확장 가능)
- 선택: `docs/phase2-plan.md:63`의 `[--csv 파일]`을 `[--csv 파일] [--markdown 파일]`로 바꾼다.
- core 패키지는 바꾸지 않는다.

## 완료 기준 요약
- AC-1: `--markdown` 옵션으로 파일 저장, 저장 메시지
- AC-2: 실험마다 제목, 의뢰, 채점, 비교 표 하나, 메모
- AC-3: 2건 이상일 때만 맨 위에 합계 표
- AC-4: `--csv`와 함께 쓰면 두 파일 모두 생성, CSV 형식은 그대로
- AC-5: 셀 이스케이프(`|`, 줄바꿈)
- AC-6: 터미널 출력과 기존 테스트가 바뀌지 않음, 표 내용은 공통 함수에서 나옴
- AC-7: 도움말과 summary 갱신
- AC-8: `npm run build`, `npm test` 통과

## 범위 밖
- 마크다운에 에이전트별 상세 표를 넣는 것
- 터미널 출력 형식 변경
- `--markdown -`(stdout으로 출력)
- 보고서에 생성 시각이나 프로젝트 메타데이터를 넣는 것
- core의 지표 계산 변경

## 열린 질문
- Q1: 에이전트별 상세(호출, 시간, 비용, 토큰)도 마크다운에 넣을지 → 제안: 넣지 않는다("실험마다 표 하나"). 상세는 CSV로 본다.
- Q2: 결과가 0건일 때 파일을 쓸지 → 제안: CSV와 똑같이 쓰고, 내용은 "단독 실행이 없습니다."로 한다.
