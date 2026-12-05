# ② 엔진 + 개발용 CLI 구현 계획

> 승인: 2026-12-05. 설계는 [design.md](design.md), UI 콘셉트는 [ui-concept.md](ui-concept.md).
>
> **진행 상황**
>
> | 마일스톤 | 상태 |
> |---|---|
> | M0 뼈대 | 완료 (2026-12-05) |
> | M1 어댑터 3종 | 완료 (2026-12-05) |
> | M2 워킹 스켈레톤 | 완료 (2026-12-05) |
> | M3 라우팅과 재시도 | 완료 (2026-12-05) |
> | M4 E2E | 완료 (2026-12-06) |
> | M5 운영 | 완료 (2026-12-06) |
> | M6 비교 실험 | 완료 (2026-12-06) |
> | M7 실제 태스크 | 완료 (2026-12-06, 사용자 부재 중) |
>
> **M1에서 알게 된 것** (실제 `hq agent-run` 실행, 녹화는 `packages/adapters/test/fixtures/*/m1-*`)
> - 세 에이전트 모두 샘플 worktree에서 구조화 출력 성공. Claude 기본 모델은 `claude-opus-5-5`, Codex는 `gpt-6.2-sol`(rollout으로 확인), Codex resume도 `workspace-write` 유지.
> - 시간 제한과 Ctrl+C 모두 샌드박스 안의 셸까지 남지 않음. Ctrl+C는 `scripts/check-ctrl-c.ps1`로 확인한다. 숨긴 콘솔에서 `hq agent-run`을 띄우고, 명령이 시작되면 `AttachConsole` + `GenerateConsoleCtrlEvent`로 진짜 CTRL_C_EVENT를 보낸 뒤, 프로세스 트리와 새로 생긴 프로세스가 남는지 비교한다. Codex 트리는 node(codex.js) → codex.exe → codex-command-runner → powershell.exe로, 샌드박스 명령도 트리 안에 있어 `taskkill /T`가 닿는다. M5 `hq cancel` 검증에도 같은 방식을 쓴다.
> - **M2 구현 프롬프트에 반영**: Codex 샌드박스의 PowerShell은 실행 정책 때문에 `npm test`(npm.ps1)가 실패하고 Codex가 `npm.cmd test`로 다시 시도함 → "Windows에서는 `npm.cmd`, `npx.cmd`를 쓴다"를 넣는다. 앱이 직접 돌리는 정해진 검사도 PowerShell을 거치지 않게 `cmd.exe /d /s /c`로 실행한다.
> - **M2 구현 프롬프트 또는 환경에 반영**: 샌드박스 사용자와 worktree 소유자가 달라 git이 "dubious ownership"을 냄(Codex가 `-c safe.directory`로 스스로 우회). 프롬프트에 알려 주거나 `GIT_CONFIG_PARAMETERS`로 넘기는 방법을 M2에서 확인한다(`*KEY*` 이름의 환경 변수는 Codex가 걸러 낼 수 있음).
>
> **M2에서 알게 된 것** (샘플 저장소 실제 실행, run `20261205-e363`: removeItem 추가)
> - 설계(Claude 26초) → 자동 승인 → 구현(Codex) → 검사(`npm test`) → 검증(agy 37초, 기준 8개 모두 pass) → `--no-ff` 머지까지 사람 입력 없이 끝남. 앱 커밋은 `hq: spec approved`, `hq: implement attempt 1`, `hq: verify round 1`, `hq: merge …` 순서.
> - **중단과 재개**: 구현 중(Codex가 명령을 실행하던 때) `hq run` 프로세스 트리를 강제 종료 → 남은 codex.exe 없음 → `hq resume`이 남은 단계를 `interrupted`로 바꾸고 같은 Codex 세션을 이어 가 49초 만에 끝냄. 세션 ID를 `started` 이벤트에서 바로 저장한 덕분.
> - 다른 프로세스의 `hq log --follow`가 이벤트를 실시간으로 받고, 실행이 끝나면 스스로 종료함 (SQLite WAL에서 읽기와 쓰기 동시 진행).
> - Codex는 프롬프트대로 `npm.cmd test`와 `git -c safe.directory=*`를 썼다. 샌드박스 사용자가 `~/.config/git/ignore`를 읽지 못한다는 git 경고가 나오지만 무해하다.
> - 점검은 스크립트로 자동화했다(`scripts/make-sample-repo.mjs`로 샘플 생성, 실행·강제 종료·재개·로그 확인은 scratchpad 스크립트). 터미널 게이트는 입력·출력 스트림을 바꿔 끼워 테스트한다(`packages/cli/test/gates.test.ts`). 이 테스트에서 입력이 닫히면 질문이 끝나지 않던 버그를 찾아 고쳤다.
> - M2 범위에서는 검사 실패, 검증 fail·blocked를 모두 사람에게 넘긴다. 사람에게 넘긴 실행에서는 취소만 고를 수 있다(M3에서 재시도·재검증·재설계 추가).
>
> **M3에서 정한 것과 알게 된 것**
> - 사람에게 넘긴 실행에서는 **재설계에만 메모를 붙인다**(결정 38). 구현 재시도는 실패한 검사 출력과 fail 항목만 넘긴다.
> - 다음 단계에 넘길 입력(구현 재시도의 실패 항목, 재설계의 스펙 결함과 메모, 재검증의 blocked 이유)은 `runs.stage_input_json`에 두고, 그 단계가 성공하면 지운다. 중단 뒤 재개해도 같은 입력으로 다시 시작한다.
> - 사람에게 넘긴 이유(`runs.escalation_json`: 직전 상태와 종류)로 고를 수 있는 행동을 정한다. 사람이 다시 시킨 단계는 `stage_floor` 이후의 오류만 세어 자동 재시도 1회가 다시 생긴다.
> - 기준선은 첫 구현 직전, 설치 뒤에 `baseline` 단계로 돌리고 `check_baselines` 테이블에 캐시한다. 실패 항목은 로그 파일 끝 2MB에서 찾는다(출력 끝 8KB만으로는 앞쪽 실패를 놓침).
> - `check.result` 이벤트에 `baseline`, `newFailures`(개수), `baselineFailed`를 더했다. 화면은 기준선 검사를 시험장의 "사전 점검"으로 보여 줄 수 있다.
> - **실제 실행** (`npm run smoke -- --known-failure`, run `20261205-0145`): 처음부터 실패하는 쿠폰 테스트가 있는 샘플에서 기준선이 그 1개 항목을 잡고, 구현 뒤 검사는 종료 코드 1이지만 "기준선의 실패뿐"으로 통과 처리, 검증 7/7 pass, 구현 재시도 0으로 머지까지 119초. Codex는 프롬프트의 기준선 안내를 보고 "쿠폰 기준선 외에 새 실패가 있는지 확인하겠다"고 했고 쿠폰 기능은 건드리지 않았다. 검증자 프롬프트에도 "작업 전부터 실패하던 항목만 실패함"이 들어갔다.
> - 가짜 에이전트 시나리오(`packages/core/test/engine-routing.test.ts`): 검사 실패 → 같은 세션 재시도, 기준선 실패 무시와 캐시, 구현 결함 소진 → 최종 결재로, 스펙 결함 → 재설계(새 스레드), blocked 재검증, blocked+fail → 재시도(blocked는 안 넘김), blocked만 남음 → 사람, 설계 복귀 소진 → 사람, 재설계 메모, 사람이 시킨 구현 재시도, 단계 오류 뒤 같은 단계 다시.
>
> **M4에서 정한 것과 알게 된 것**
> - 재시도 경로 확인 방법(사용자 결정): 실제 세 에이전트로 자연스럽게 돌리고, "1회차 실패 → 재시도 → 2회차 통과"는 진짜 Chrome·진짜 개발 서버 + 가짜 에이전트의 느린 테스트로 결정적으로 확인한다. 엔진에 개발용 우회 경로는 넣지 않는다.
> - **실제 실행** (`npm run smoke -- --web`, run `20261206-16bd`, 173초): 화면과 개발 서버가 있는 샘플에 "쿠폰 제거 버튼" 목표. Claude가 e2e 기준 2개(AC-5, AC-6)를 만들고, agy가 Playwright 테스트 2개를 작성(필요한 상태를 테스트 안에서 다시 만들고 `waitForFunction`으로 기다림), 앱 러너가 진짜 Chrome으로 0.6초·1.0초에 통과, 판정은 같은 대화(`--conversation`)에서 스크린샷 2장을 `read_file`로 열어 본 뒤 7개 기준 모두 pass → 머지. 개발 서버는 끝난 뒤 포트까지 비었다. **앱 데이터에 있는 스크린샷을 앱 전용 홈의 agy가 읽을 수 있음**을 확인했다(아래 "남은 위험"의 해당 항목 해소).
> - 실제 실행에서는 재시도가 일어나지 않았다. 샘플에 "상품 목록이 같으면 다시 그리지 않는다(`render(force)`)"는 함정을 심었는데, **Claude 설계가 이 함정을 찾아 spec에 "쿠폰 변경 뒤에는 반드시 `render(true)`"라고 적었고** Codex가 그대로 구현했다. 설계 단계가 구현 결함을 미리 막은 사례로 가설 검증(M6)에서 참고한다.
> - 재시도 경로는 `packages/core/test/engine-e2e-chrome.test.ts`(HQ_SLOW=1)로 확인: 1회차 E2E `AssertionError: '13,500' !== '15,000'` → fail/implementation → Codex 재시도 프롬프트에 그 이유 → 개발 서버 다시 띄움 → 2회차 pass → 머지. 회차별 스크린샷은 진짜 PNG.
> - 러너는 테스트(소스 실행)에서 `runner.ts`를 Node 타입 제거로 그대로 띄운다. 그래서 러너는 다른 모듈에서 타입만 가져온다.
> - 테스트 코드는 `vm` 컨텍스트에서 실행해 `process`, `require`, `import()`를 막았다(느린 테스트로 확인). 보안 경계가 아니라 실수 방지다.
> - 개발 서버가 다른 프로그램과 포트가 겹치면 인프라 오류로 처리하고, 사람이 비운 뒤 "같은 단계 다시"로 이어 갈 수 있다(가짜 에이전트 테스트로 확인).
>
> **M5에서 정한 것과 알게 된 것**
> - PR 완료 확인 범위(사용자 결정): 로컬 bare 저장소를 origin으로 쓰고 gh는 가짜(드라이버, 가짜 gh 스크립트)로 바꿔 확인한다. 실제 GitHub PR은 M7에서 처음 만든다.
> - **취소** (`scripts/check-cancel.mjs`, 실제 세 에이전트): Codex 구현이 시작되고 15초·45초 뒤 다른 프로세스에서 `hq cancel` → 1.2초 만에 취소, 그 순간 `hq run` 아래에 있던 프로세스 6개(node, codex.exe, codex-code-mode-host 등)가 하나도 남지 않음, 단계 interrupted, 에이전트 실행 cancelled, worktree 정리, 브랜치는 남음, lease 풀림. 두 번 모두 Codex가 샌드박스 명령을 실행하던 순간은 아니었다(샌드박스 셸까지 트리 안에 있는 것은 M1에서 확인).
> - 취소 요청은 실행에 `cancel_requested_at`으로 남기고, 진행 중인 프로세스가 1초마다 확인한다(heartbeat는 5초마다 그대로). 진행 중인 프로세스가 없으면 그 자리에서 취소한다. 게이트에서 답을 기다리던 `hq run`도 상태가 바뀐 것을 보고 묻기를 그만둔다.
> - **사용 한도**: `hq run`/`hq resume`이 재개 시각 + 5초까지 기다렸다가 이어 간다(`engine.waitForResume`). 재개 시각이 이미 지났으면 모르는 것으로 보고 사람이 재개한다(곧바로 다시 막히는 되풀이 방지). 가짜 한도(1초 뒤)로 CLI 진행 루프까지 확인했다(`packages/cli/test/drive.test.ts`). 실제 한도 신호는 여전히 관찰하지 못했다.
> - **시간 제한**: 가짜 어댑터도 시간 제한을 지키게 해서 "구현 시간 초과 → 같은 세션으로 1회 재시도 → 또 초과 → 사람에게"를 테스트로 확인했다.
> - **PR 완료**: 최종 결재에서 머지와 PR 중 고른다(프로젝트 설정은 기본값). 원격이 없거나 작업을 시작한 커밋이 `origin/<기본 브랜치>`에 없으면 최종 결재에 머문다. 이미 열린 PR은 다시 쓴다. fetch·push·gh 실패는 1회 자동 재시도 뒤 사람에게(같은 단계 다시, 최종 결재로 돌아가 머지, 취소). 원격 git은 비동기로 실행해 heartbeat를 막지 않는다.
> - **project add 제안** (실제 Claude, 웹 샘플): 9초, 약 $0.09. 파일 4개를 읽고 설치 명령 없음, 검사 `npm test`, 개발 서버 `node serve.mjs 5199` + `http://127.0.0.1:5199/`를 제안했다. serve.mjs가 127.0.0.1에서만 듣는 것을 보고 localhost 대신 127.0.0.1을 골랐다는 메모를 남겼다. 제안은 등록 전에 보여 주고 이대로·편집기로 고치기·빈 설정·취소 중에서 고른다.
> - 개발 서버 주소가 `localhost:5199`처럼 스킴 없이 와도 zod `url()`이 통과시키는 것을 발견해 http(s)만 받게 고쳤다.
>
> **M6에서 정한 것과 알게 된 것** (사용자 부재 중 자율 결정은 [review-decisions.md](review-decisions.md) D1~D9)
> - **S10** ([spikes/RESULTS.md](../spikes/RESULTS.md#s10-claude-쓰기-모드--m6-2026-12-06)): Windows의 Claude Code에는 OS 샌드박스가 없다. 파일 도구는 작업 폴더 밖이 막히지만, 명령을 전체 허용하면 명령으로 밖에 쓸 수 있다. 사용자 결정: 단독 실행 기본은 Claude Code, 명령 전체 허용(결정 41).
> - 단독 실행은 같은 엔진에서 `kind = 'solo'`로 돈다: `queued → implementing → checking → verifying → done`. 파이프라인 실행의 base와 설정을 쓰고, 승인된 기준은 채점용으로만 가져온다(`design` 단계 r0에 `imported`로 기록). 재시도 없음, 검사가 실패해도 채점, blocked만 1회 재검증. 브랜치 `hq/<날짜>-<slug>-solo`는 남기고 머지하지 않는다.
> - `hq experiment "<목표>"`(파이프라인 → 단독), `hq experiment --from <실행>`, `hq experiment report [ID…] [--csv 파일]`. 점검 스크립트는 `npm run experiment:sample -- --web`.
> - **실제 비교 1건** (웹 샘플 "쿠폰 제거 버튼", 396초): 파이프라인 7/7 통과(재시도 0, 2분 40초), 단독(Claude) 5/7(fail 1, blocked 1, 3분 54초). 양쪽 검증 에이전트·모델(gemini-4-neon-medium)·격리 설정이 같음을 기록에서 확인했다. 단독 실행도 다시 그리지 않는 함정(`render(true)`)은 피했다(E2E 3개 통과).
> - **채점의 치우침**: 단독 실행이 놓친 두 기준은 모두 목표에 없고 설계에서 정한 세부였다. 하나는 반환값 규칙("같은 cart 객체를 반환", 단독은 boolean 반환)이고, 다른 하나는 특정 테스트(쿠폰 제거 뒤 다시 적용하는 테스트)다. 승인된 기준으로 채점하면 단독 실행은 "목표 달성"과 별개로 설계 세부에서 불리하다. M7에서 비교를 더 할 때는 기준을 "목표에서 바로 나오는 것"과 "설계에서 정한 세부"로 나눠 보는 방법을 검토한다(review-decisions D9).
>
> **M7에서 정한 것과 알게 된 것** (사용자 부재 중. 대상과 방법은 [review-decisions.md](review-decisions.md) D10~D11)
> - **대상**: Headquarters 저장소의 로컬 복제본(원격 제거), 별도 앱 데이터 폴더, 작업 중인 코드와 분리한 hq 스냅샷. 태스크 5건은 모두 hq CLI의 실제 개선이다.
> - **결과**: 5건 모두 사람 입력 없이(`--auto-approve-design --auto-final merge`) 머지까지 갔다. 모두 구현 1회, 재시도 0, 설계 복귀 0, 검증 1회차에 전부 pass였다.
>
>   | # | 목표 | 기준 | 설계 · 구현 · 검증 | 변경 |
>   |---|---|---|---|---|
>   | T1 | `hq list --status` | 9/9 | 1분 21초 · 3분 18초 · 42초 | 파일 4개 +131 |
>   | T2 | `hq prune` | 11/11 | 2분 36초 · 7분 44초 · 1분 15초 | 파일 7개 +435 |
>   | T3 | `experiment report --markdown` (비교 실험) | 8/8 | 1분 10초 · 3분 21초 · 44초 | 파일 3개 +158 |
>   | T4 | `hq log --tail` | 7/7 | 1분 37초 · 3분 24초 · 51초 | 파일 2개 +145 |
>   | T5 | `hq project list --json` | 6/6 | 53초 · 2분 21초 · 30초 | 파일 2개 +126 |
>
> - **비교 실험 1건 (T3)**: 파이프라인 8/8(5분 48초, Claude $0.36) vs 단독 Claude 6/8(4분 31초, $0.66). 단독이 놓친 두 기준은 이번에도 설계에서 정한 세부였다. 하나는 마크다운 제목·표 머리의 정확한 형식이고, 다른 하나는 `hq --help` 요약 줄 갱신이다(D9의 치우침이 다시 보임).
> - **찾아서 고친 문제 1: worktree 정리가 바깥 파일을 지움** (05d4f74, 결정 43). 정션(`node_modules` 연결)이 있는 worktree를 `git worktree remove --force`로 지우면 Windows의 git이 정션을 따라가 원본 node_modules까지 지웠다. hq 스냅샷의 zod와 better-sqlite3가 사라져서 알게 됐다. 이제 Node `rmSync`(링크만 지움) 뒤 `worktree prune`을 쓴다. `git clean`도 같은 문제가 있어 `.headquarters/` 정리는 `git ls-files --others`로 고른 항목만 지운다.
> - **찾아서 고친 문제 2: 남은 하위 프로세스가 worktree를 붙잡음** (6f1f840, ac2a371, 결정 44)
>   - 증상: Codex가 끝난 뒤에도 Codex의 명령 실행기(`codex-command-runner`)와 그 아래 테스트 서버가 남았다. 이들이 worktree를 현재 폴더로 붙잡아 머지 뒤 worktree 삭제가 EBUSY로 실패했고, 실행이 "완료 처리 중"에 멈췄다(T2, T3).
>   - 수정: 에이전트와 검사 명령마다 자손 프로세스를 3초 간격으로 기록하고, 끝난 뒤 남은 것을 종료한다. worktree 정리가 실패하면 경고만 남기고 실행은 끝낸다.
>   - 실제 확인: T4에서 11개, T5에서 17개를 정리했고 두 실행 모두 worktree를 정상적으로 지웠다.
>   - 남은 한계: 1.5초 만에 끝나는 중간 프로세스(`cmd.exe`) 아래의 테스트 서버 2개는 아직 놓친다. 이 프로젝트의 테스트가 Codex 샌드박스 안에서 개발 서버를 끄지 못해 생긴 것이고, worktree는 붙잡지 않는다. 완전히 막으려면 Windows Job Object가 필요한데, Codex 샌드박스와 부딪칠 수 있어 미뤘다.
> - **에이전트가 쓴 코드의 위험 1건**: T2가 만든 `hq prune`은 `git worktree remove --force`를 쓴다. 위 문제 1을 고치기 전 코드에서 시작했기 때문이고, 검증도 이를 잡지 못했다(기준에 없었음). 결과 브랜치를 가져올 때 `removeWorktree`(core)로 바꿔야 한다.
> - **결과물**: 5건의 머지를 이 저장소의 `m7-results` 브랜치로 가져왔다(머지하지 않음, main과 충돌 없음). 가져갈지는 사용자가 정한다(D11).
> - 실제 GitHub PR(결정 39)은 만들지 않았다. 사용자가 실제로 쓸 저장소를 고른 뒤에 만든다.

## Context
기술 검증(①)이 끝났습니다. 세 CLI의 무인 실행, 구조화 출력, 권한, 개인 환경 격리, Playwright 방식 E2E를 `spikes/`에서 확인했고, 결과는 `docs/design.md`(4.2~4.4절, 7.2절)와 `spikes/RESULTS.md`에 반영했습니다.

②에서는 다음 파이프라인을 **엔진(core)과 개발용 CLI(`hq`)**로 실제 저장소에서 끝까지 돌립니다.
- 설계(Claude) → 설계 게이트 → 구현(Codex) → 정해진 검사 → 검증(agy) → 최종 게이트 → 머지

그다음 `hq experiment`로 단독 실행과 비교해 가설을 확인합니다. 엔진은 Electron에 의존하지 않게 만들어서 ③ 데스크톱 앱이 그대로 재사용합니다.

## 이번에 정한 것 (2026-12-05)
| 항목 | 결정 |
|---|---|
| 게이트 처리 | 터미널에서 바로 묻는다. 긴 답변은 편집기로 받는다. 중단되면 `hq resume <run>`으로 이어 간다. |
| 첫 대상 | 장바구니 샘플로 끝까지 돌린 뒤, 실제 저장소 3~5건 (저장소는 M7에서 정함) |
| 모델 | Claude와 Codex는 CLI 기본 모델을 쓰고 실제 모델을 기록한다. 프로젝트 설정에서 원할 때만 지정한다. agy는 Gemini로 고정한다. |
| 재검증 뒤 blocked와 fail이 섞여 있을 때 | 구현을 재시도한다. blocked 항목은 다음 검증 회차에서 다시 판정한다. 재시도를 다 쓰면 사람에게 넘긴다. |
| 설계 복귀 뒤 재시도 횟수 | 새 스펙부터 다시 센다. 설계 복귀가 최대 1회라서 구현은 최대 8번이다. |
| 앱 커밋 작성자 | 사용자 git 설정을 그대로 쓴다. 메시지는 `hq: <단계> (run <id>)` 형식이다. |
| UI 세계관 | **모험가 길드 본부.** 사용자는 길드장이다. 목표는 의뢰, spec은 의뢰서, 완료 기준은 의뢰 목표, 게이트는 길드장 결재, 머지는 보상 수령에 해당한다. |
| 그림 | 2D SD(2등신) 일러스트를 AI로 생성한다. 스킨을 교체할 수 있는 구조로 만든다. |
| UI 일정 | 화면은 ③에서 만든다. ②에서는 콘셉트 문서를 쓰고, 화면이 쓸 이벤트를 엔진에 미리 설계한다. |

**권장 기본값으로 정해 설계 문서에 반영할 것 (M0에서 문서 갱신)**
- 설계 단계는 detached worktree에서 돌린다. 설계 출력에 `slug`(ASCII)를 받고, 브랜치 `hq/<날짜>-<slug>`와 run 폴더는 승인할 때 만든다. 한글 목표로는 slug를 만들기 어렵기 때문이며, 사람이 게이트에서 slug를 고칠 수 있다.
- `openQuestions`는 `{id, question, proposal}` 형식으로 바꾼다. 승인하면 제안안을 채택한 것으로 본다. 답변이나 수정 요청이 하나라도 있으면 다시 설계한다(설계 문서 3절 흐름과 같음).
- 프로젝트 설정에 `setupCommand`(예: `npm ci`)를 추가한다. worktree에는 의존성이 없기 때문이다.
- 카운터는 `impl_retries`(재시도 수)와 `impl_attempt`(실행 번호)로 나눈다. `report-N`의 N은 검증 회차이고, blocked 재검증을 하면 N이 하나 늘어난다.
- spec 결함만 남았는데 설계 복귀를 이미 다 썼으면 바로 사람에게 넘긴다. 구현 재시도로는 고칠 수 없기 때문이다.
- 설계 복귀 뒤 구현은 Codex 새 스레드로 시작하고, 코드는 worktree에 그대로 둔다.
- 중단, 사용 한도, 인프라 오류는 재시도 횟수를 차감하지 않는다. 인프라 오류는 1회 자동 재시도하고, 다시 실패하면 사람에게 넘긴다.
- 보호 파일 확인은 해시 대신 "마지막 앱 커밋 대비 `git status`/`git diff -- .headquarters/`"로 한다. 변경과 삭제를 잡고, 에이전트가 커밋해서 HEAD가 움직였으면 soft reset한다.
- 어댑터 인터페이스: `run()`은 `{events, result, cancel, pid}` 핸들을 돌려준다. 이어 가기는 `req.resumeSessionId` 필드로 통일한다. 단독 실행의 role 이름은 `'solo'`로 한다.

## 구조
npm workspaces, TypeScript(strict, ESM, NodeNext), `tsc -b`, vitest, tsx. 의존성은 최소로 둔다: core는 `better-sqlite3`, `zod`(→ JSON Schema), `playwright-core`, cli는 `node:util parseArgs`와 `node:readline/promises`만 쓴다. 의존 방향은 `cli → adapters → core`이고, 어댑터 인터페이스와 자식 프로세스 도구는 core에 둔다.

| 패키지 / 모듈 | 책임 | 옮겨 올 spike 코드 |
|---|---|---|
| `core/proc` | 자식 프로세스 실행(stdin 프롬프트, JSONL 줄 분리, 원본 로그 저장, 시간 제한, AbortSignal), `killTree`, `cleanEnv`(API 키와 `ORCA_*` 제거) | `spikes/lib.mjs` `startAgent`, `killTree`, `cleanEnv` |
| `core/agent/types.ts` | `AgentAdapter`, `AgentRunRequest`, `AgentEvent`, `AgentRunResult{ok, sessionId, structured, usage, denials, limit, error, meta{model, sandbox}}` | 설계 4.1 |
| `core/git` | 모든 호출에 `-c core.longpaths=true -c core.quotepath=false`. worktree 생성과 정리, 멱등 커밋, `merge --no-ff`, `gh pr create` | `lib.mjs` `git`, `00-setup-sample.mjs` |
| `core/store` | SQLite(WAL, `user_version` 마이그레이션), 저장소 계층 | – |
| `core/engine` | `machine.ts`(**순수** `transition`), `route.ts`(**순수** 3.2 라우팅), `engine.ts`(`createRun`, `advance`, `submitDecision`, `cancel`, `recover`), `lease.ts`(owner_pid와 heartbeat) | 설계 3절 |
| `core/stages` | prepare, design, designGate, implement, checks(+기준선), verify, finalGate, complete, solo 러너. 모두 **멱등** | s2, s3, s4p 흐름 |
| `core/e2e` | 개발 서버 수명 관리, DOM 스냅샷, **별도 Node 프로세스** 테스트 러너 | `s4p-playwright.mjs`, `s4p-runner.mjs`, `demo-server.mjs` |
| `core/integrity` | 보호 파일 복구, 에이전트 커밋 감지, 검증자 사후 확인(추적 파일 되돌리기, untracked 파일을 증거 폴더로) | 설계 7.2, 8 |
| `core/prompts`, `core/schemas` | 단계별 프롬프트(순수 함수, 사본 저장)와 zod 스키마 → JSON Schema(Codex strict 규칙 검사) | s2, s3, s4p 프롬프트와 스키마 |
| `core/testing` | `FakeAdapter`(역할별 응답 큐), `FakeE2E`, 임시 저장소 도우미 | – |
| `adapters/claude` | 4.2 명령(`--setting-sources`, `--tools`는 맨 끝), 정규화, `rate_limit_event`, `permission_denials` | `s2-claude-design.mjs` |
| `adapters/codex` | 새 세션과 resume 인자(resume에도 `sandbox_mode`, network, `windows.sandbox`를 **항상**), 격리 인자(`--ignore-user-config`, plugins와 apps 끄기, 사용자 스킬 `skills.config`), rollout `turn_context`로 모델과 샌드박스 확인(다르면 실패) | `s3*`, `s9b-isolated-run.mjs` |
| `adapters/agy` | 4.2 명령(`--model` 없으면 예외), deny 설정, 앱 전용 홈 환경 변수, `--conversation` | `s4p`, `s9b` |
| `adapters/limits.ts`, `ready.ts` | 한도 신호 파서(Claude, Codex 텍스트, agy), 버전과 격리 점검 | RESULTS S7, S9 |
| `cli` | `doctor`, `project add` (Claude 제안 → 사람 확정), `project show/edit`, `run`, `resume`, `status`, `list`, `log`, `cancel`, `experiment`, `experiment report`, `agent-run`(디버그용) | – |

**엔진 동작**
- `advance(runId)`는 게이트, 일시정지, 종료 상태에 닿을 때까지 러너를 실행하고 반환한다. stage 종료 기록과 상태 전이는 한 트랜잭션으로 쓴다.
- 게이트 결정은 `decisions` 테이블에 저장되는 입력값이다. CLI는 게이트에서 터미널로 묻고 `submitDecision()` 다음에 `advance()`를 부른다. ③ 데스크톱 앱도 같은 경로를 탄다.
- `recover()`는 죽은 프로세스가 남긴 `running` stage를 `interrupted`로 표시하고, 현재 상태의 러너를 다시 실행한다.
- 세션 ID는 `started` 이벤트를 받는 즉시 저장한다. 그래서 Codex가 중간에 끊겨도 resume으로 이어 갈 수 있다.
- 사용 한도: 실행 중인 `hq run`/`hq resume` 프로세스가 리셋 시각까지 기다렸다가 자동으로 재개한다. 프로세스를 닫았다면 나중에 `hq resume`으로 이어 간다.

**SQLite 테이블**
- `projects`(`config_json`: setupCommand, checks, devServer, roles, models, 재시도 한도, 완료 방식, 시간 제한, 격리 토글)
- `goals`, `runs`(상태, 카운터, `impl_session_id`, base와 last_app_commit, `isolation_json`, `agents_json`, lease)
- `stages`, `attempts`(에이전트 프로세스 1회 단위: 로그·프롬프트 경로, 모델, 샌드박스, 토큰, 비용, 시간)
- `events`(정규화 이벤트만), `decisions`(게이트 입력 = 사람 개입 횟수)
- `check_runs`(기준선 캐시 키는 project + base_commit + config_hash), `reports`, `integrity_events`, `metrics`, `experiments`

**앱 데이터 폴더** (`%APPDATA%\Headquarters\`, 테스트에서는 `HQ_HOME`으로 바꿈)
- `hq.db`
- `agent-home\agy\`
- `baselines\`
- `worktrees\<projectKey>\<짧은 runId>\` (루트는 설정으로 바꿀 수 있음)
- `runs\<runId>\{prompts, agents(jsonl/stderr/schema/last), gate, checks, e2e\round-R, evidence\round-R}`

## 길드 본부 UI 대비 (②에서 할 것)
③의 화면이 엔진을 다시 고치지 않고 붙을 수 있게, 두 가지를 ②에서 미리 해 둡니다.

**1. 콘셉트 문서 `docs/ui-concept.md`** (M0에서 초안 작성)
- **대응표**

  | 파이프라인 | 길드 본부 |
  |---|---|
  | 프로젝트 | 길드가 맡은 영지 또는 거래처 |
  | 목표 | 의뢰 |
  | 대기열 | 의뢰 게시판 |
  | spec과 기준 | 의뢰서와 목표 항목 |
  | 설계 게이트 | 길드장 결재 |
  | 정해진 검사 | 시험장 |
  | 검증 | 감정소 |
  | report | 감정서 |
  | 머지 | 보상 수령과 장부 기록 |
  | 사람에게 넘김 | 길드장 호출 |
  | 사용 한도 | 길드원이 여관에서 휴식 (리셋 시각 표시) |
  | 취소 | 의뢰 철회 |

- **캐릭터는 에이전트 단위로 정합니다.** Claude, Codex, Antigravity가 각각 한 명입니다. 역할(전략가, 대장장이, 감정사)은 맡은 직무라서 일하는 방과 소품으로 표현합니다. 프로젝트 설정에서 역할 배정을 바꿔도 이야기가 깨지지 않습니다.
- **방 구성**: 접수대(의뢰 게시판), 전략실(설계), 공방(구현), 시험장(검사), 감정소(검증), 길드장 집무실(게이트), 보물고(완료)
- **상태별 표현**: 대기, 생각 중, 읽는 중, 작업 중, 명령 실행, 시험, 말풍선, 성공, 실패, 휴식, 호출을 표정·동작·소품으로 나타냅니다.
- **산출물 전달**: 캐릭터가 의뢰서, 완성품, 감정서를 들고 방 사이를 옮겨 다닙니다.
- **길드장 상호작용**: 의뢰 등록, 결재(열린 질문에 답하기, 승인, 수정 요청), 최종 결재(머지 또는 PR), 호출 응답. 에이전트에게 직접 지시하는 기능은 두지 않습니다. "산출물만 전달한다"는 원칙 때문입니다.
- **그림 제작 방식**: SD 스타일 시트(공통 프롬프트, 팔레트, 비율), 캐릭터마다 상태별 시트, 배경과 소품. 생성 도구는 ③에서 정합니다(후보: Codex `imagegen`, Gemini). 생성한 그림의 출처와 프롬프트를 기록하고, 기존 게임이나 작품의 캐릭터·그림은 흉내 내지 않습니다.

**2. 엔진의 화면용 이벤트 `core/events.ts`** (M1~M2에서 구현)
- 엔진이 실시간으로 발행하고 `events` 테이블에 저장합니다.
  - `run.status`
  - `stage.started` / `stage.ended` {stage, role, agent, round}
  - `agent.activity` {agent, activity: thinking / reading / editing / running / testing / browsing / reporting / idle, detail}
  - `agent.message` {요약 약 200자} → 말풍선
  - `artifact.handoff` {from, to, artifact: spec / build / check_result / e2e_tests / report}
  - `gate.waiting` / `gate.decided`
  - `check.result`, `verify.result` {pass / fail / blocked 개수}
  - `limit.paused` / `limit.resumed` {agent, resetAt}
  - `integrity.violation`
- **활동 분류는 어댑터의 정규화 단계에서 합니다.**
  - Claude: Read, Grep, Glob → reading. StructuredOutput → reporting.
  - Codex: `command_execution` → running (테스트 명령이면 testing). `file_change` → editing. reasoning → thinking.
  - agy: `read_file` → reading.
- 같은 에이전트의 activity 이벤트는 초당 1회 정도로 묶어서 DB가 부풀지 않게 합니다.
- ②에서는 `hq log --follow`가 이 이벤트를 출력합니다. 이 출력이 이벤트 설계를 확인하는 수단이 됩니다.

## 단계별 프롬프트 (설계 6절 원칙)
- **공통**: 대상 저장소의 CLAUDE.md와 AGENTS.md를 `git show <base>:<file>`로 읽어 맨 앞에 넣는다. worktree의 현재 파일을 읽으면 Codex가 바꾼 내용이 들어갈 수 있기 때문이다. 파일마다 약 20KB로 자른다. 프롬프트는 한국어로 쓰고, 사본을 저장한다.
- **설계**(Claude, 새 세션)
  - 입력: 목표, 지침, 검사 명령, 개발 서버 정보. 수정 회차에는 직전 spec, 답변, 수정 요청. 설계 복귀 때는 spec 결함 항목.
  - 출력: `{slug, specMarkdown, criteria[{id, desc, verify}], openQuestions[{id, question, proposal}]}`. e2e 기준은 개발 서버가 설정된 프로젝트에서만 쓸 수 있고, AC ID는 회차가 바뀌어도 유지한다.
- **구현**(Codex)
  - 입력: 규칙(`.headquarters/` 수정 금지, 커밋 금지, test 기준마다 테스트 작성, 끝내기 전에 검사 실행), spec과 기준 본문, 검사 명령
  - 재시도는 resume으로 하고, 실패한 검사 출력이나 fail/implementation 항목만 넘긴다. blocked 항목과 report 전체는 넘기지 않는다.
  - 출력(strict): `{summary, filesChanged, testsAdded, commandsRun, criteria[{id, status, note}], concerns}`
- **검증**(agy, 매 회차 새 대화)
  - ① 테스트 작성. 입력: spec, 기준, `git diff base..HEAD`(`.headquarters/`와 lockfile 제외, 약 120KB 제한), 검사 결과, DOM 스냅샷. 출력: `{tests[{id, code}], review[{id, observation}], notes}`
  - ② 판정(`--conversation`). 입력: 러너 결과(스크린샷 경로, 에러, 콘솔). 출력: `{results[{id, verdict, defect, reason, evidence}], notes}`
  - e2e 기준이 없으면 대화를 이어 가지 않고 한 번 호출로 판정한다.
  - 앱의 정규화: 빠진 ID는 blocked로, fail이 아닌 항목의 defect는 none으로, fail인데 defect가 none이면 implementation으로 본다.
- **단독 실행**(실험): 원래 목표, 지침, 공통 규칙, 검사 명령. spec과 기준은 주지 않는다.
- **프로젝트 등록 제안**(Claude, 읽기 전용): `{setupCommand, checks[], devServer|null, notes}`

## 마일스톤 (가장 먼저 한 건을 끝까지 실행한다)
| # | 산출물 | 검증 |
|---|---|---|
| **M0** 뼈대 | workspaces, tsconfig, vitest, 패키지 3개, `hq --help`. **scratchpad에만 있는 spike JSONL과 Codex rollout(필요한 줄만)을 `packages/adapters/test/fixtures/`로 복사.** 위 기본값과 결정을 설계 문서에 반영(결정 30번 이후, 상단 "다음 단계" 갱신). `docs/ui-concept.md` 초안 작성 | `npm i && npm run build && npm test` 통과, `npm run hq -- --help` |
| **M1** 어댑터 3종 | proc 모듈, 세 어댑터, 정규화(화면용 활동 분류 포함), `hq doctor`(버전, longpaths, Chrome, gh), `hq agent-run` | 픽스처 테스트 통과. 녹화를 다시 내보내는 가짜 CLI로 한글 청크 경계, 시간 제한, 취소 확인. 샘플 worktree에서 `hq agent-run`을 세 에이전트로 실행해 structured 결과와 rollout `workspace-write`를 확인. Ctrl+C 뒤 `tasklist`에 남은 프로세스 없음 |
| **M2** 워킹 스켈레톤 | Store, Engine(정상 경로만, 나머지는 사람에게 넘김), 화면용 이벤트 발행, prepare+setup, 설계, 터미널 설계 게이트, 구현(새 세션), 검사(종료 코드만), 검증(e2e 없이 1회), 최종 게이트, 로컬 머지, `status`/`log --follow`, lease | 가짜 에이전트로 정상 경로 테스트(이벤트 순서도 검사). **실제 실행**: 샘플 저장소에서 `hq run`부터 머지까지 끝내고 `git log --graph` 확인. 다른 터미널에서 `hq log --follow`로 활동과 산출물 전달 이벤트가 흐르는지 확인. 구현 중에 CLI를 죽인 뒤 `hq resume`으로 완료 |
| **M3** 라우팅과 재시도 | `route` 전체(이번 결정 포함), Codex resume 재시도, 기준선과 캐시와 새 실패 비교, 보호 파일·에이전트 커밋 처리, 검증자 사후 확인, blocked 재검증, 설계 복귀, 사람에게 넘긴 run에서 고를 행동(재시도, 재검증, 재설계, 최종으로, 취소) | 가짜 에이전트 시나리오 전체(아래 테스트 참고). 실제 실행: 기준선에서 이미 실패하는 테스트가 있는 샘플에서 그 실패를 결함으로 보지 않음 |
| **M4** E2E | 개발 서버(회차마다 띄우고 끔, 포트 확인, 준비 실패는 인프라 오류로 처리), DOM 스냅샷, 러너 자식 프로세스, agy 2단계 호출, 증거 저장 | 느린 테스트(진짜 Chrome). 실제 실행: "쿠폰 제거 후 다시 그리지 않음" 결함 목표에서 1회차 fail/implementation → 재시도 → 2회차 pass. 스크린샷이 `runs/<id>/e2e/`에 저장됨 |
| **M5** 운영 | 사용 한도 대기와 자동 재개, 단계별 시간 제한, 인프라 재시도, 다른 터미널에서 `hq cancel`, PR 완료, `project add`의 Claude 제안 | 가짜 한도(`resetAt = 지금 + 5초`)로 일시정지 후 자동 재개. 다른 터미널에서 취소하면 프로세스 트리가 정리됨 |
| **M6** 비교 실험 | **먼저 S10 spike**: Windows에서 Claude 쓰기 모드로 단독 실행할 때의 권한 조합과 worktree 밖 쓰기 위험 확인(안전하지 않으면 단독 실행 기본을 Codex로 바꿀지 다시 묻기). 이어서 `hq experiment`(설계 승인 뒤 같은 base에서 단독 실행, 같은 검사와 검증으로 채점), `experiment report`(표와 CSV, 비용은 에이전트별로 따로, 시간은 대기를 뺀 실행 시간) | 샘플 저장소로 비교 표 1건. 두 쪽의 격리 설정과 검증 모델이 같은지 기록에서 확인 |
| **M7** 실제 태스크 | 실제 저장소 3~5건 실행. 프롬프트, 시간 제한, 진단 출력 조정 | MVP 성공 기준: 사람 개입을 최소로 하고 끝까지 통과 |

## 테스트 전략
1. **단위 테스트**
   - `transition`과 `route`의 모든 경우를 표로 검사한다(카운터 경계, blocked와 fail이 섞인 경우 포함).
   - 인자 빌더는 argv를 정확히 비교한다: `--tools`가 맨 끝, resume에 `-c` 세 개, `windows.sandbox`가 항상 있음, agy에 `--model`이 없으면 예외, 격리 토글별 인자.
   - 한도 파서, 실패 서명 정규화, 프롬프트 스냅샷(한글), Codex strict 스키마 규칙.
2. **어댑터 픽스처 테스트**: 녹화한 JSONL을 넣어 정규화 결과를 확인한다.
   - agy `structured_output: null`인데 `SUCCESS` → 실패로 판정
   - agy deny → permission_denied
   - rollout `read-only` → 샌드박스 불일치
   - 합성 한도 이벤트
3. **가짜 에이전트 엔드투엔드 테스트**: 한글 경로 임시 저장소에서 진짜 git과 `node --test`를 쓴다. 시나리오:
   - 정상 경로
   - 검사 실패 1회 후 통과
   - 구현 결함으로 재시도 소진 → 사람에게 넘김
   - spec 결함 → 재설계·재승인 → 통과
   - blocked → 재검증 → 통과
   - blocked와 fail이 섞임 → 구현 재시도
   - Codex가 spec을 수정 → 복구하고 기록
   - Codex가 커밋 → soft reset
   - 사용 한도 → 재개
   - 중간에 중단 → 새 Engine 인스턴스에서 `recover`로 완료
4. **느린 테스트**(`HQ_SLOW=1`): 진짜 Chrome 러너, 긴 경로 worktree.
5. **실제 스모크 실행**(`npm run smoke`, 약 5~10분): `scripts/make-sample-repo.mjs`로 한글 경로 샘플을 만들고, `hq run --auto-approve-design --auto-final=merge`(개발용 플래그)로 돌린다. 확인할 것: 상태 done, `--no-ff` 머지, `hq:` 커밋, report, worktree 정리, 남은 프로세스 없음.

## 남은 위험과 메모
- **better-sqlite3 ABI**: Node와 Electron이 서로 다르다. ③에서 `@electron/rebuild`가 필요하고, DB 접근은 `store/` 안에만 둔다. e2e 러너는 Electron에서 `ELECTRON_RUN_AS_NODE=1`이나 시스템 node로 띄운다.
- **로컬 머지 대상은 사용자의 실제 체크아웃이다.** 기본 브랜치이면서 깨끗할 때만 머지하고, 아니면 최종 게이트에 머문다. 충돌이 나면 `merge --abort` 후 사람에게 넘긴다. 최종 게이트에서 diff stat을 보여 주고, `.env*`나 빌드 결과물 같은 위험 패턴이 있으면 경고한다.
- **로그인 확인**: `doctor`는 버전만 확인하고, `--live`를 주면 실제로 1회 호출한다. 실행 중 인증 오류는 사람에게 넘긴다.
- **사용 한도 신호**: Claude의 거부 상태값, Codex 메시지, agy 신호를 아직 직접 관찰하지 못했다. 분류할 수 없는 오류는 사람에게 넘기고 원본을 보존한다.
- **기준선 비교**: 기준선이 통과면 종료 코드만 본다. 기준선이 실패면 정규화한 실패 줄의 차집합을 구하고, 파싱을 못 하면 경고만 한다.
- ~~**판정 단계의 스크린샷 읽기**: 스크린샷이 worktree 밖에 있다. 앱 전용 홈 환경에서 읽을 수 있는지 M4에서 확인한다(s4p에서는 됐음).~~ M4 실제 실행에서 확인함.
- **개발 서버가 만드는 파일**: 개발 서버나 검사가 worktree에 gitignore되지 않은 파일을 만들면 다음 구현 커밋에 섞일 수 있다(설치가 만든 경로만 제외 중). 실제 저장소(M7)에서 보이면 처리한다.

## 검증 (전체)
- 각 마일스톤 끝에서 `npm run build && npm test`를 실행하고, 표의 검증 항목을 수행한다.
- M2부터는 `npm run smoke`로 실제 세 CLI를 써서 샘플 저장소를 끝까지 돌린다.
- M4 이후에는 결함을 넣은 목표로 재시도 경로를 실제로 확인한다.
- M7에서 실제 저장소 3~5건이 MVP 기준을 만족하는지 확인한다.
- 마일스톤마다 커밋한다(사용자 요청이 있을 때 푸시).
