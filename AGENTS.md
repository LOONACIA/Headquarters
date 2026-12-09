## 앱 실행과 화면 확인

- 사용자 화면에 창을 띄우지 않는다. 포커스를 가져가거나 창을 활성화하지도 않는다. 창을 띄우는 `npm run desktop`, `npm run desktop:fake`, `hq app`은 사용자가 요청할 때만 쓴다.
- 화면은 숨긴 앱으로 본다(`npm run look`). 직접 띄울 때는 `scripts/lib/hidden-app.mjs`의 `appEnv()`로 환경 변수를 만든다(`HQ_HIDDEN=1`, `HQ_HOME=<임시 폴더>`, `HQ_FAKE_AGENTS=1`, gh·git·Claude 설정도 임시로). 쓰는 법은 [hidden-app 스킬](.agents/skills/hidden-app/SKILL.md)에 있다.
- `hq` CLI는 따로 주지 않으면 사용자의 앱 데이터(`%APPDATA%\Headquarters`)를 쓰고, 가짜 에이전트가 없다. 읽기만 하는 명령(`status`, `list`, `log`, `usage`, `doctor` 등) 말고는 `HQ_HOME=<임시 폴더>`와 `HQ_HIDDEN=1`을 준다. `run`, `resume`, `agent-run`과 설정 없는 `project add`는 진짜 에이전트를 불러 사용 한도를 쓰므로 사용자가 허락했을 때만 쓴다([real-trial 스킬](.agents/skills/real-trial/SKILL.md)). npm 스크립트 `smoke`, `check:cancel`, `check:desktop-live`(`--fake` 없이)도 진짜 에이전트를 부른다.
- 창 틀과 창 단추(최소화·최대화·닫기)는 `npm run look -- --window`로 본다. 숨은 데스크톱에 보이는 창으로 띄운다.
- 트레이·Windows 알림·작업 표시줄은 숨긴 앱으로 못 본다. 봐야 하면 창을 띄워도 되는지 먼저 묻는다.
- 화면 확인에 computer-use(사용자 화면을 찍고 마우스·키보드를 움직이는 도구)를 쓰지 않는다.

## 테스트

- 변경은 직접 돌려서 증명한다. 숨긴 앱의 CDP 스크린샷, `hq` CLI, 스크립트를 쓴다. 테스트를 커밋하는 것은 증명이 아니다.
- 테스트는 조용히 망가지면 비싼 논리에만 커밋한다.
  - 파서: 에이전트 CLI 출력(JSONL), 구조화 출력, 코드 페이지(UTF-8·CP949), diff
  - 보안 경계: HQ가 띄운 에이전트의 권한(`HQ_GUILD_AGENT`), 샌드박스, 경로 탈출, 비밀 가리기(`redact`)
  - 저장: SQLite 저장소(`store`), 정리(`prune`), 데이터를 잃는 경우
  - 상태 기계: 엔진 단계 전이, 게이트, lease와 재개
  - Windows·한글 경로
- 테스트를 쓸 때의 규칙
  - 진짜 코드를 부르고 가짜는 최소로 쓴다. 가짜 CLI(`packages/adapters/test/fake-cli.mjs`)와 녹화 fixture(`packages/adapters/test/fixtures/`)는 써도 된다.
  - 기대값은 코드에 직접 적는다.
  - 고친 것을 되돌리면 실패해야 한다.
  - 예시 여러 개보다 불변식 하나가 낫다.
- 테스트하지 않는 것: 화면 동작("단추를 누르면 X"), 배선과 IPC, 가짜 호출 확인, 문구, 상수, 시간.
- 타입 검사는 `npm run typecheck`로, 테스트를 고쳤으면 `npm run typecheck:test`로 한다. `tsc -b`는 화면 코드(`packages/desktop/src/renderer`)와 테스트 파일을 빼고, vitest는 타입을 보지 않는다.
- 무엇을 바꾸면 어느 점검을 돌리는지는 [cross-layer 스킬](.agents/skills/cross-layer/SKILL.md) 4절에 있다. 빌드부터 하는 점검(`npm run look`, `npm run check:desktop`)과 `npm test`는 몇 분 걸리므로 도구 시간 제한을 넉넉히 주거나 배경에서 돌린다.

## 문서

- 문서는 목적마다 따로 있다. 한 문서에 다른 목적의 글을 섞지 않는다.

  | 문서 | 쓰는 것 | 언제 고치나 |
  |---|---|---|
  | `docs/design.md`, `ui-concept.md`, `engine-detach.md`, `hq-skill.md` | 지금 동작 | 동작을 바꿀 때 그 절을 고친다. 지난 동작, 진행 순서, 실물 시험 기록은 쓰지 않는다 |
  | `docs/decisions.md` | 왜 그렇게 정했나, 버린 안 | 새 결정은 끝에 다음 번호로 |
  | `docs/open.md` | 할 일, 확인하지 못한 것, 리스크 | 하면 지운다 |
  | `docs/validation.md` | 기술·가설 검증, 진짜 에이전트나 실제 거래처로 처음 지나간 길 | 처음 지나가면 4절에 한 줄 |
  | `docs/development.md` | 스크립트, 환경 변수, 데이터 폴더 | npm 스크립트나 `HQ_*` 변수를 더하거나 바꿀 때 |
  | `README.md` | 사용자가 보는 동작과 실행 | 사용자가 보는 동작이 바뀔 때 |

- 코드 주석은 "설계 N절", "engine-detach.md N절", "결정 N"으로 문서를 가리킨다. 절과 결정의 번호는 바꾸지 않는다. 새 절은 끝이나 관련 절 아래에 더한다.
- 검토 기록(지적·재현·고친 것)은 문서에 쓰지 않는다([second-eye 스킬](.agents/skills/second-eye/SKILL.md) 6절).

## 작업 사본

- git worktree에서는 먼저 `npm ci`와 `npm run build`를 한다. Electron 실행 파일이 없다고 하면 `node node_modules/electron/install.js`로 푼다. 작업 사본이 이 저장소 안(`.claude/worktrees/`)에 있으면 `npm ci`를 빠뜨려도 바깥 `node_modules`가 잡혀, 원래 작업 사본의 패키지(`@hq/*`)로 돈다.
