# 개발 안내

Headquarters를 고치는 사람과 에이전트가 쓰는 스크립트, 테스트, 환경 변수, 데이터 폴더. 지켜야 할 규칙(창을 띄우지 않기, 진짜 에이전트는 허락받고, 무엇을 테스트로 남기나)은 [AGENTS.md](../AGENTS.md), 일의 절차는 `.agents/skills/`의 스킬에 있다. 사용자가 앱을 쓰는 법은 [README.md](../README.md), 코드의 구조는 [design.md](design.md) 12절이다.

## 1. 준비와 빌드

- Windows, Node.js 22.12 이상, git. 에이전트 CLI와 Chrome·`gh`는 README "준비물".
- `npm ci` 뒤 `npm run build`(`tsc -b`와 화면 번들 vite 빌드). git worktree에서는 먼저 이 둘을 한다(AGENTS.md "작업 사본").
- 빌드 결과는 패키지마다 `dist/`다. 앱(`npm run desktop`)과 `hq` CLI는 그 작업 사본의 `dist`를 쓰고, 설치한 hq 스킬은 설치한 작업 사본의 `packages/cli/dist/main.js`를 부른다. 그래서 그 작업 사본에서 다시 빌드하면 다음에 여는 화면과 다음 `hq` 명령부터 새 코드가 돈다. 떼어 돈 엔진은 화면이 붙을 때 빌드 지문을 견줘 쉬는 틈에 새 빌드로 바뀐다([engine-detach.md](engine-detach.md) 3.7절).
- 타입 검사: `npm run typecheck`(빌드와 화면 코드), 테스트를 고쳤으면 `npm run typecheck:test`. `tsc -b`는 화면 코드(`packages/desktop/src/renderer`)와 테스트를 빼고, vitest는 타입을 보지 않는다.

## 2. 스크립트

루트 `package.json`의 스크립트. 빌드가 먼저 필요한 것은 `pre<이름>`이 한다(`hq`·`smoke`·`check:cancel`은 `tsc -b`만, 나머지는 `npm run build`). 점검의 임시 폴더는 모두 `%TEMP%` 아래다.

| 스크립트 | 하는 일 | 진짜 에이전트 | 창 | 시간 | 앱 데이터 |
|---|---|---|---|---|---|
| `test` | vitest (`test:watch`도) | 아니오 (가짜 CLI, 녹화 fixture) | 없음 | 몇 분 | 테스트마다 임시 폴더 |
| `hq -- <명령>` | 개발용 CLI. `--home <폴더>`로 앱 데이터를 바꿈 | `run`·`resume`·`agent-run`·설정 없는 `project add`는 예 | `hq app`만 앱 창을 띄움 | | 주지 않으면 사용자 `%APPDATA%\Headquarters` |
| `look` | 숨긴 앱을 가짜 에이전트로 띄워 스크린샷과 화면 오류를 남김([hidden-app 스킬](../.agents/skills/hidden-app/SKILL.md)). 소스가 빌드보다 새로우면 멈춤 | 아니오 (`--real`이어도 가짜) | 숨김. `--window`면 숨은 데스크톱의 보이는 창 | 빌드 포함 몇 분 | `hq-look-*`. `--real`이면 사용자 앱 데이터의 사본(원본은 읽기만) |
| `check:desktop` | 등록 → 의뢰 → 설계 결재 → 머지, 사용 한도 휴식, 길드장 호출, 다시 열어 복원까지 화면에서 | 아니오 | 숨김 (`--show`면 보임) | 약 3분 | `hq-desktop-*` |
| `check:handoff` | 실제 엔진 프로세스와 실제 `hq` CLI로 넘기기·결재 위임·전부 맡김([hq-skill.md](hq-skill.md) 4절) | 아니오 | 없음 (Electron 없음) | 약 50초 | `hq-넘기기-*`, 늘 지움 |
| `check:engine-detach` | 엔진 떼기 11단계(engine-detach.md 4절) | 아니오 | 숨김 | 약 2분 30초 | `hq-detach-*`, 통과하면 지움 |
| `check:desktop-live` | 진짜 에이전트로 앱 화면에서 의뢰 하나를 머지까지([real-trial 스킬](../.agents/skills/real-trial/SKILL.md)). `--fake`면 가짜 | **예** (사용 한도, 허락받고) | 숨김 (`--show`면 보임) | 보통 3~5분, `--timeout-min` 기본 45 | `hq-live-*`. 사용자의 Claude·gh·git 설정을 그대로 씀 |
| `smoke` | 진짜 세 CLI로 한글 경로 샘플 저장소를 `hq run`부터 머지까지 | **예** | 없음 (CLI) | | `hq-smoke-*`, 통과하면 지움 |
| `check:cancel` | 다른 프로세스의 `hq cancel`이 프로세스 트리를 정리하는지(Windows) | **예** | 없음 (CLI) | | `hq-cancel-*`, 통과하면 지움 |
| `desktop` | 앱을 개발 모드로 엶 | **예** | **보임** (사용자가 요청할 때만) | | 사용자 `%APPDATA%\Headquarters` |
| `desktop:fake` | 위와 같되 가짜 에이전트 | 아니오 | **보임** (사용자가 요청할 때만) | | `%TEMP%\hq-desktop-fake` (지우지 않고 이어 씀) |

- 자주 쓰는 옵션: `look`의 `--out <폴더>`, `--steps <모듈.mjs>`(화면 조작), `--real [--source <폴더>]`, `--size 1100x700`(기본 1480x920), `--delay <ms>`, `--window`, `--keep`. 점검들의 `--out`, `--keep`. `check:desktop-live`의 `--goal`, `--roles design=codex,…`.
- `look`, `check:desktop`, `check:desktop-live`는 시작할 때 강제로 끝난 지난 점검의 숨긴 앱을 끄고, 표시 파일이 있는 임시 폴더만 치운다(`scripts/lib/hidden-app.mjs`의 `sweepLeftovers`).
- npm 스크립트가 아닌 것: `scripts/make-sample-repo.mjs <폴더> [--known-failure] [--web]`(샘플 저장소, `smoke`·`check:desktop-live`가 씀), `scripts/split-module.mjs <spec.json>`(큰 TS 파일을 줄 범위로 나눔, 파일을 고침), `scripts/check-ctrl-c.ps1`(`hq agent-run`에 진짜 Ctrl+C, 진짜 에이전트를 부름).
- `@hq/desktop` 패키지(`npm run <이름> -w @hq/desktop`): `preview:voxel`(3D 도트 시제품), `preview:hq`(본부 화면에 예시 장면)는 vite 개발 서버를 열고 **기본 브라우저 창을 사용자 화면에 띄운다**. `icon`은 `assets/icon.png`를 코드로 다시 그린다(파일을 고침).

무엇을 고치면 어느 점검을 돌리는지는 [cross-layer 스킬](../.agents/skills/cross-layer/SKILL.md) 4절에 있다.

## 3. 테스트

- `packages/*/test/**/*.test.ts`를 vitest로 돌린다. 별칭이 `dist`가 아니라 `src`를 불러 빌드 없이 돈다. 파일 하나만: `npx vitest run <파일>`.
- 시간 제한은 vitest 기본(5초)이고, 오래 걸리는 테스트는 직접 늘린다. 다른 세션이나 숨긴 앱이 함께 돌면 시간 초과가 날 수 있으니, 고친 것과 무관한 파일이면 따로 다시 돌려 본다.
- 느린 테스트(진짜 Chrome, 진짜 창 찍기)는 `HQ_SLOW`가 있을 때만 돈다: `core/test/e2e.test.ts`, `engine-e2e-chrome.test.ts`, `app-window.test.ts`(Windows만). bash는 `HQ_SLOW=1 npx vitest run <파일>`, PowerShell은 `$env:HQ_SLOW = '1'; npx vitest run <파일>`. `app-window.test.ts`의 한 테스트는 `HQ_SLOW_VISIBLE`도 있어야 돌고 **창을 띄운다**.
- 가짜 에이전트: 엔진 테스트는 `packages/core/src/testing/fake-adapter.ts`, 어댑터 파서는 가짜 CLI(`packages/adapters/test/fake-cli.mjs`)와 녹화 fixture(`packages/adapters/test/fixtures/`), 앱과 점검은 `packages/service/src/fake-agents.ts`(`HQ_FAKE_AGENTS=1`).

## 4. 환경 변수

### 4.1 사람이 주는 것

| 이름 | 뜻 | 기본 |
|---|---|---|
| `HQ_HOME` | 앱 데이터 폴더. `hq --home <폴더>`도 이것을 정한다. 주면 Electron 데이터는 `<HQ_HOME>\electron`, 알림 주소·시작 메뉴는 등록하지 않고, `HQ_ENGINE_DETACHED`가 없으면 엔진을 떼지 않는다 | `%APPDATA%\Headquarters` |
| `HQ_HIDDEN` | `1`이면 창을 한 번도 보이지 않는다. `HQ_QUIET`도 켠 것으로 보고, 엔진을 떼지 않고, 직접 써 보기·앱 창 찍기는 숨은 데스크톱에서만 한다 | 없음 |
| `HQ_QUIET` | `1`이면 트레이, Windows 알림, 외부 브라우저를 쓰지 않는다. 엔진을 떼지 않는다 | 없음 |
| `HQ_FAKE_AGENTS` | `1`이면 진짜 에이전트 대신 가짜 에이전트. 화면에 "가짜 에이전트 모드"가 보인다 | 없음 |
| `HQ_FAKE_DELAY_MS` | 가짜 에이전트가 한 번 답하는 데 거는 밀리초 | 1500 |
| `HQ_ENGINE_DETACHED` | `0` 늘 자식 엔진, `1` 숨김 실행만 빼고 뗌, `force` 숨김 실행도 뗌 ([engine-detach.md](engine-detach.md) 6절) | 길드장 앱만 뗌 |
| `HQ_ENGINE_IDLE_MS` | 트레이가 없는 떼어 돈 엔진이 할 일도 화면도 없을 때 스스로 끝나기까지 밀리초 | 300000 (5분) |
| `HQ_AGENTS_SKILLS_DIR` | Codex·Antigravity 스킬을 설치하는 곳(점검용). Codex 어댑터가 사용자 스킬을 끌 때 훑는 곳은 이 값을 보지 않는다 | `~/.agents/skills` |
| `HQ_SLOW`, `HQ_SLOW_VISIBLE` | 느린 테스트 켜기(3절). 비어 있지만 않으면 `0`이어도 켜진다 | 없음 |
| `HQ_CHROME_PATH` | E2E 러너와 `hq doctor`가 쓸 Chrome 실행 파일 | 설치된 Chrome |
| `HQ_NODE` | 엔진을 띄울 Node 실행 파일 | PATH의 `node` |
| `HQ_DEBUG` | 값이 있으면 엔진의 표준 오류 줄을 앱 주 프로세스 콘솔에 `[backend] …`로 찍는다 | 없음 |

### 4.2 HQ가 자식 프로세스에 넘기는 것

직접 줄 일은 없다. 코드를 읽을 때 뜻을 찾는 표다.

| 이름 | 누가 누구에게 | 뜻 |
|---|---|---|
| `HQ_GUILD_AGENT` | 어댑터 → HQ가 띄운 에이전트 | 역할(`design`·`implement`·`verify`). 있으면 `hq`는 읽기 명령만 받고 hq 스킬은 쓰지 말라고 한다(의뢰가 의뢰를 낳는 고리 막기) |
| `HQ_ARTIFACTS_DIR` | 엔진 → 정해진 검사 | 검사가 그림 같은 산출물을 남길 빈 폴더(설계 7.3절). HQ 코드는 읽지 않고 거래처의 테스트가 읽는다 |
| `HQ_ENGINE_LISTEN` | 앱·엔진 → 떼어 띄우는 엔진 | `1`이면 stdio 대신 named pipe로 듣는다. 엔진은 시작할 때 이것과 `HQ_ENGINE_DETACHED`를 지운다 |
| `HQ_ENGINE_AFTER`, `HQ_ENGINE_NOTICES`, `HQ_ENGINE_TRAY` | 끝나는 엔진 → 다음 엔진 | 앞 엔진의 pid(끝난 뒤 듣기), 화면이 맡긴 알림 틀, 트레이 도우미 정보 ([engine-detach.md](engine-detach.md) 3.8절) |
| `HQ_TRAY_PIPE`, `_TOKEN`, `_APP`, `_VERSION`, `_ENGINE_PID`, `_DATA` | 엔진 → 트레이 도우미 | 붙을 파이프, 인사 토큰, 열 앱 폴더, 판, 엔진 pid, 도우미의 Electron 데이터 폴더 |
| `HQ_APP_VERSION`, `HQ_APP_VERSION_FILE` | 앱 → 엔진 | 앱 판과 그 판을 읽을 파일(다음 엔진이 디스크의 판을 읽게) |
| `HQ_JOB_NAME`, `_COMMAND`, `_DESKTOP`, `_DESKTOP_ONLY` | 엔진·`look --window` → 작업 개체 도우미 | 작업 개체 이름, 띄울 명령, 숨은 데스크톱 이름, 숨은 데스크톱을 못 만들면 실패할지(설계 11절 앱 띄우기) |

- 거래처 앱을 띄울 때는 `HQ_HOME` 말고 `HQ_*`를 모두 지우고 `HQ_HOME`만 실행 전용 폴더로 준다(`core/src/proc.ts`). `hq app`은 에이전트 세션의 표시(`CLAUDECODE`, `HQ_GUILD_AGENT` 등)를 앱에 넘기지 않는다([hq-skill.md](hq-skill.md) 3절).
- `HQ_SKILL_MARK`, `HQ_SKILL_MANAGED`, `HQ_SKILL_TARGETS`, `HQ_SKILL_READERS`, `HQ_SANDBOX_OK`, `HQ_DECOY_VISIBLE`, `HQ_RESULT`, `HQ_HEIGHT_KEY`는 환경 변수가 아니라 코드 안의 상수·표시 글이다.

### 4.3 숨긴 앱의 환경

점검과 `look`은 `scripts/lib/hidden-app.mjs`의 `appEnv()`로 환경을 만든다. 직접 띄울 때도 이것을 쓴다.

- 늘: `HQ_HOME=<임시 폴더>`, `HQ_QUIET=1`, `HQ_AGENTS_SKILLS_DIR=<임시>\agents-skills`. 물려받은 `ELECTRON_RUN_AS_NODE`·`HQ_FAKE_*`는 지운다.
- 기본: `HQ_HIDDEN=1`, `HQ_FAKE_AGENTS=1`.
- 가짜 에이전트일 때(로그인을 쓰지 않을 때): `GH_CONFIG_DIR`, `GIT_CONFIG_GLOBAL`, `CLAUDE_CONFIG_DIR`도 임시 폴더로.
- 물려받은 `HQ_ENGINE_DETACHED`·`HQ_ENGINE_LISTEN`·`HQ_GUILD_AGENT`는 지우지 않는다.

## 5. 데이터와 기록이 남는 곳

- 앱 데이터 폴더의 구성(`hq.db`, `runs/`, `worktrees/`, `agent-home/`)은 [design.md](design.md) 5.2절.
- 엔진: `engine.json`(떼어 돈 엔진의 pid·파이프·토큰·판), `logs/engine.log`(엔진 출력, 화면이 없을 때 띄우지 않은 알림), `logs/tray.log`(트레이 도우미).
- 점검과 테스트의 임시 폴더는 `%TEMP%` 아래 `hq-look-*`, `hq-desktop-*`, `hq-live-*`, `hq-detach-*`, `hq-넘기기-*`, `hq-smoke-*`, `hq-cancel-*`, `hq-desktop-fake`다.

## 6. 문서

어느 문서에 무엇을 쓰는지는 AGENTS.md "문서"에 있다. 문서 목록은 [design.md](design.md) 머리에 있다.
