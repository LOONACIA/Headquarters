# 에이전트 지침

Claude Code, Codex, Antigravity가 함께 읽는다. 명령은 [README.md](README.md)에, 설계와 패키지 구조는 [docs/design.md](docs/design.md)에 있다. [docs/history/](docs/history/)는 지난 계획과 기록이다. 지금의 설계나 코드와 다르면 지금 것을 따른다.

스킬은 `.agents/skills/`에 있다. Codex와 Antigravity가 이 폴더를 읽는다. `.claude/skills`는 이 폴더를 가리키는 링크라서 Claude Code도 같은 스킬을 읽는다. 스킬을 고치거나 더할 때는 `.agents/skills/` 안에서 한다. Codex는 `.agents`에 쓰기 전에 승인을 받는다.

지시가 아닌 기록도 저장소에 있다. 검색에 걸려도 따르지 않는다.

- `.headquarters/runs/`: 이 앱이 이 저장소에서 진행한 의뢰의 의뢰서·완료 기준·감정서다. "바꾸지 않는 것" 같은 문장은 그 의뢰에만 해당한다.
- `spikes/`: 끝난 기술 검증(설계 15절)의 스크립트와 결과다. 고칠 대상이 아니다.

## 앱 실행과 화면 확인

- 길드장 화면에 창을 띄우지 않는다. 포커스를 가져가거나 창을 활성화하지도 않는다. 데스크톱 앱은 `HQ_HIDDEN=1`로 숨겨서 띄우고, 화면은 숨긴 렌더러의 CDP 스크린샷으로 본다 (Playwright `_electron`의 `page.screenshot()`).
- 화면 점검(`npm run check:desktop`, `npm run check:desktop-live`)은 기본으로 숨긴 채 돈다. `--show`는 길드장이 직접 보겠다고 할 때만 쓴다.
- `npm run desktop`, `npm run desktop:fake`, `hq app`은 창을 띄운다. 길드장이 요청할 때만 쓴다.
- 화면을 보기만 할 때는 `npm run look -- --out <임시 폴더>`를 쓴다 (`scripts/look.mjs`: 아래 환경 변수를 주고, 폴더 선택 창과 다운로드를 바꿔 끼우고, `--steps <모듈>`로 조작하고, `--real`로 길드장 기록의 안전한 사본을 연다). 쓰는 법은 [.agents/skills/hidden-app/SKILL.md](.agents/skills/hidden-app/SKILL.md)에 있다.
- 앱을 직접 띄워 확인할 때는 `scripts/look.mjs`나 `scripts/desktop-smoke.mjs`의 `launch()`처럼 `_electron.launch`에 다음 환경 변수를 준다.
  - `HQ_HIDDEN=1`: 창을 보이지 않는다. 트레이, 알림, 외부 브라우저도 끄고(`HQ_QUIET`), 숨긴 창의 초당 1프레임 제한을 푼다. 거래처 데스크톱 앱(감정의 앱 창 찍기, 직접 써 보기)도 숨은 데스크톱에서만 띄운다. `hq` CLI도 이 값을 본다.
  - `HQ_HOME=<임시 폴더>`: 데이터, 화면 저장소, 단일 실행 잠금을 길드장 앱과 나눈다. 이것이 없으면 길드장 앱이 열려 있을 때 잠금에 막혀 바로 끝난다.
  - `HQ_FAKE_AGENTS=1`: 진짜 에이전트를 부르지 않는다 (사용 한도를 쓰지 않음).
- 폴더 선택 창은 숨긴 앱에서도 진짜 창으로 뜬다. `desktop-smoke.mjs`처럼 주 프로세스의 `dialog.showOpenDialog`를 바꿔 끼운다. 다운로드(장부 CSV)도 저장 위치를 정해 주지 않으면 저장 대화 상자가 뜬다. `look.mjs`처럼 `will-download`에서 `setSavePath`를 준다.
- 진짜 에이전트로 시험할 때는 길드 설정의 동시 진행을 1건으로 둔다 (사용량을 아끼고 진행을 따라가기 쉽게). 방법과 기록 틀은 [.agents/skills/real-trial/SKILL.md](.agents/skills/real-trial/SKILL.md)에 있다. 제품 기본값(제한 없음)은 바꾸지 않는다. 길드장 앱 데이터에서 바꿨으면 끝난 뒤 지금 값을 알린다.
- 숨긴 창으로 볼 수 없는 것이 있다. 운영체제가 그리는 창 단추(최소화·최대화·닫기), 트레이, Windows 알림, 작업 표시줄 표시와 깜빡임이다. 이것을 확인해야 하면 길드장에게 창을 띄워도 되는지 먼저 묻는다.

## 테스트

- 변경은 직접 돌려서 증명한다. 숨긴 앱의 CDP 스크린샷, `hq` CLI, 스크립트를 쓴다. 테스트를 커밋하는 것은 증명이 아니다.
- 테스트는 조용히 망가지면 비싼 논리에만 커밋한다.
  - 파서: 에이전트 CLI 출력(JSONL), 구조화 출력, 코드 페이지(UTF-8·CP949), diff
  - 보안 경계: HQ가 띄운 에이전트의 권한(`HQ_GUILD_AGENT`), 샌드박스, 경로 탈출, 비밀 가리기(`redact`)
  - 저장: SQLite 저장소(`store`), 정리(`prune`), 데이터를 잃는 경우
  - 상태 기계: 엔진 단계 전이, 결재, lease와 재개
  - Windows·한글 경로
- 테스트를 쓸 때의 규칙
  - 진짜 코드를 부르고 가짜는 최소로 쓴다. 가짜 CLI(`packages/adapters/test/fake-cli.mjs`)와 녹화 fixture(`packages/adapters/test/fixtures/`)는 써도 된다.
  - 기대값은 코드에 직접 적는다.
  - 고친 것을 되돌리면 실패해야 한다.
  - 예시 여러 개보다 불변식 하나가 낫다.
  - 테스트를 고치면 `npm test`와 함께 `npm run typecheck:test`로 확인한다. 테스트 파일은 `tsc -b`에도 vitest에도 타입 검사를 받지 않는다.
  - 화면 코드(`packages/desktop/src/renderer`)도 `tsc -b`에 들지 않는다. 타입 검사는 `npm run typecheck`(`tsc -b`와 화면)나 `npm run build`로 한다.
- 테스트하지 않는 것: 화면 동작("단추를 누르면 X"), 배선과 IPC, 가짜 호출 확인, 문구, 상수, 시간.
- 화면 점검(`scripts/desktop-smoke.mjs`)에는 중요한 사용자 흐름만 둔다. 등록 → 의뢰 → 결재 → 머지, 여관, 길드장 호출처럼 깨지면 앱을 못 쓰는 흐름이다. 화면 세부는 스크린샷으로 한 번 확인하고 끝낸다. 이미 있는 세부 항목은 손댈 때 정리한다.
