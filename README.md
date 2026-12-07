# Headquarters

여러 AI 코딩 에이전트에게 일을 나눠 맡기는 개인용 Windows 데스크톱 앱입니다.

- Claude Code가 설계합니다 (읽기 전용).
- Codex가 별도 worktree에서 구현합니다.
- Antigravity가 검증합니다 (읽기 전용, E2E는 진짜 Chrome).
- 사람은 결재만 합니다: 설계 승인, 최종 머지 또는 PR.

거래처(대상 저장소)를 등록할 때 폴더를 고르면, 저장소 파일(package.json, 잠금 파일, .sln, Cargo.toml 등)만 보고 설치 명령·검사·웹 개발 서버를 바로 채웁니다. 등록 창에는 근거와 함께 요약으로 보이고, "직접 고치기"를 펼쳐 고칩니다. 더 정확히 하려면 "엘린에게 설정 제안 받기"를 누릅니다(1~3분, 저장소를 읽음). 데스크톱 앱 실행 명령은 앱이 데이터를 어디에 쓰는지 확인해야 해서 이 제안으로만 받습니다.

역할은 거래처 설정의 접힌 "고급" 칸에서 거래처마다 바꿀 수 있습니다(모델·시간 제한도). 셋 다 구현을 맡을 수 있습니다. Antigravity가 구현하면 파일은 작업 사본 안에만 쓰고 명령은 샌드박스 안에서만 돌아 인터넷을 쓰지 못합니다(새 패키지 설치 불가, 설치 명령은 앱이 미리 돌림). 작업 사본 밖을 건드리려 하면 그 자리에서 멈춰 단계 오류가 됩니다.

길드원이 사용 한도에 걸리면 한도가 풀리기를 기다리지 않고 다른 길드원이 같은 일을 이어받습니다(길드 설정에서 끌 수 있음). 구현한 길드원은 그 코드를 감정하지 않습니다. 길드장이 직접 쓰는 길드원(기본 Claude Code)은 사용률이 80% 아래일 때만 이어받습니다. 이어받을 길드원이 없으면 여관에서 쉬었다가 한도가 풀리면 스스로 이어 갑니다.

화면은 "모험가 길드 본부"입니다. 의뢰를 게시판에 붙이면 길드원 셋이 3D 도트 길드 홀을 오가며 일하고, 길드장(사용자)은 집무실에서 결재합니다.

의뢰를 고르면 가운데 아래 탭에서 기록, 의뢰서, 감정서, 변경, 단계를 봅니다. 변경 탭은 파일 목록과 파일마다 접는 칸으로 나뉘고(잠금 파일·지운 파일·아주 긴 변경은 접어 둠), 너무 큰 변경은 앞부분만 싣되 파일 목록과 줄 수는 전체를 보여 줍니다. 장부에는 의뢰마다 결과·회차·결재 수·시간·비용이 있고 CSV로 저장할 수 있습니다.

최종 결재 전에 결과를 직접 써 볼 수 있습니다. 결재 패널의 "직접 써 보기"를 누르면 그 의뢰의 작업 폴더에서 거래처의 개발 서버를 띄워 브라우저로 엽니다(데스크톱 앱 거래처는 앱을 띄웁니다). 결재·철회하거나 30분이 지나면 저절로 끕니다. 앱의 `APPDATA`·`LOCALAPPDATA` 환경 변수는 감정의 앱 창 찍기처럼 그 의뢰 전용 폴더를 가리킵니다(이 환경 변수를 직접 읽는 앱만 따르고, .NET·Electron 앱은 실제 폴더를 씁니다).

### 단축키

| 키 | 하는 일 |
|---|---|
| Ctrl+N | 새 의뢰 창 |
| Ctrl+Enter | 새 의뢰 창에서 게시판에 붙이기 |
| Ctrl+F | 게시판에서 의뢰 찾기 (낱말로: 의뢰 내용, id, 브랜치, 거래처, 상태. Esc로 지움) |
| Q / E | 본부 화면을 90도씩 돌리기 |
| Tab, ↑ / ↓, Enter | 게시판 카드로 옮겨 가 고르기 |

결재(승인)에는 단축키가 없습니다. 잘못 눌러 승인되지 않게 일부러 뺐습니다.

## 준비물

- Windows, Node.js 22.12 이상, git
- 로그인해 둔 에이전트 CLI: `claude`, `codex`, `agy` (구독 로그인. API 키는 자식 프로세스에서 지웁니다)
- E2E 검증을 쓰려면 Chrome

## 실행

```powershell
npm install
npm run desktop        # 데스크톱 앱 (진짜 길드원)
npm run desktop:fake   # 가짜 길드원으로 화면만 둘러보기 (에이전트를 부르지 않음)
npm run hq -- --help   # 개발용 CLI
```

앱 데이터는 `%APPDATA%\Headquarters`에 있습니다. `HQ_HOME` 환경 변수로 바꿀 수 있습니다.

`--` 뒤에 인자를 받는 npm 스크립트는 빌드를 `pre<이름>`(예: `prehq`)으로 떼고, 본 스크립트는 `node`로 시작합니다. Windows의 npm은 스크립트의 첫 명령이 `.cmd`(`tsc`, `npm`)이면 `--` 뒤 인자를 두 번 이스케이프합니다. 그래서 `tsc -b && node ...`처럼 합쳐 두면 `--goal "로그인 잠금"` 같은 공백 있는 인자가 `^로그인^ 잠금^`으로 깨집니다.

## 다른 에이전트에서 의뢰 넘기기 (Claude Code 스킬)

Claude Code 세션에서 "이 일은 HQ에 맡겨"라고 하면 그 세션이 의뢰를 붙이고 결과를 기다리게 할 수 있습니다.
진행은 열려 있는 앱이 맡고, **결재는 언제나 길드장이 앱에서** 합니다.

설치는 앱의 **길드 설정 → Claude Code 스킬**에서 버튼으로 합니다 (설치·업데이트·제거). CLI로도 됩니다.

```powershell
npm run hq -- skill install          # ~/.claude/skills/hq 에 설치 (저장소 하나에만: --dir <저장소>\.claude\skills)
npm run hq -- skill status           # 설치 상태 (없음, 최신, 이전 것, 같은 이름의 다른 스킬)
npm run hq -- skill uninstall        # 제거 (이 앱이 설치한 것만)
```

스킬이 쓰는 명령입니다. 직접 써도 됩니다.

- `hq submit [--goal-file <파일>] [--json] "<의뢰>"`: 현재 폴더의 저장소(등록된 거래처)에 의뢰를 붙이기만 합니다. 앱이 몇 초 안에 맡습니다 (닫혀 있으면 열 때).
- `hq wait [ID] [--after <멈춤 표시>] [--until gate|next|end] [--timeout <초>] [--json]`: 끝나거나 사람이 봐야 하는 멈춤(결재 대기, 재개가 필요한 휴식, 앱 닫힘, 아무도 진행하지 않음)이 올 때까지 기다렸다가 요약을 출력합니다. `--after`는 이미 알린 멈춤을 건너뜁니다. 시간을 넘기면 종료 코드 3.
- `hq app`: 앱을 엽니다 (이미 열려 있으면 창을 앞으로). 앱이 닫혀 있으면 스킬이 사용자에게 열지 묻고 이 명령으로 엽니다.

HQ가 띄운 길드원에게는 `HQ_GUILD_AGENT` 환경 변수가 붙고, 그 안에서는 hq가 읽기 명령(status, list, log, usage, wait, doctor)만 받습니다 (길드원이 의뢰를 또 붙이거나 결재 없이 진행하지 않게).
자세한 내용: [docs/hq-skill.md](docs/hq-skill.md)

## 점검

| 명령 | 내용 |
|---|---|
| `npm test` | 단위·통합 테스트. 느린 테스트(진짜 Chrome, 화면에 뜨는 진짜 창)를 넣으려면 `HQ_SLOW=1` |
| `npm run typecheck:test` | 테스트 파일의 타입 검사. 테스트는 `tsc -b`에 들어가지 않고 vitest도 타입을 보지 않아서, 가짜 값이 바뀐 타입을 따라가지 못해도 그냥 통과한다 |
| `npm run check:desktop` | 화면 자동 점검: 가짜 길드원으로 등록부터 머지, 사용 한도(여관), 길드장 호출, 앱 재시작까지 (약 3분). 창은 숨긴 채로 돈다. `-- --out <폴더>`로 스크린샷, `-- --show`로 창을 띄워 보기 |
| `npm run check:desktop-live` | 진짜 길드원으로 웹 샘플 의뢰 하나를 화면에서 끝까지 진행 (보통 3분 안팎, 길면 30분, 사용 한도를 씀). 창은 숨긴 채로 돈다. `-- --goal "<의뢰>"`, `-- --roles design=codex,implement=claude-code`(고급 칸에서 역할을 바꿔 시험), `-- --fake`(가짜 길드원으로 흐름만), `-- --show`(창을 띄워 보기) |
| `npm run check:handoff` | 밖에서 의뢰 넘기기 점검: 실제 앱 백엔드(가짜 길드원)와 `hq submit`/`hq wait`로 앱이 맡기부터 결재·머지까지 (빌드 포함 약 30초) |
| `npm run look` | 숨긴 앱을 가짜 길드원으로 띄워 스크린샷과 화면 오류 남기기 (몇 초). `-- --out <폴더>`, `-- --steps <모듈>`(화면 조작), `-- --real`(길드장 기록 사본: 저장소는 원본을 빌려 쓰는 복제라 원본에 닿지 않음), `-- --size 1100x700`. 에이전트용 쓰는 법: [.agents/skills/hidden-app/SKILL.md](.agents/skills/hidden-app/SKILL.md) |
| `npm run smoke -- --web` | CLI로 웹 샘플 의뢰 하나를 끝까지 진행 (진짜 에이전트) |

## 문서

지금 상태:

- [docs/design.md](docs/design.md): 전체 설계, 패키지 구조(12절), 결정 기록(17절), 열린 일(18절)
- [docs/ui-concept.md](docs/ui-concept.md): 길드 본부 콘셉트
- [docs/hq-skill.md](docs/hq-skill.md): 다른 에이전트에서 HQ로 의뢰 넘기기 (hq submit/wait, Claude Code 스킬)

지난 기록 ([docs/history/](docs/history/)). 그때의 계획과 판단이라 지금과 다를 수 있습니다:

- [phase2-plan.md](docs/history/phase2-plan.md): 엔진과 CLI (M0~M7), 실제 실행에서 알게 된 것
- [phase3-plan.md](docs/history/phase3-plan.md): 데스크톱 앱 (U0~U4)
- [review-decisions.md](docs/history/review-decisions.md): 사용자 부재 중에 내린 결정과 그 뒤 함께 정한 것
- [trial-saas.md](docs/history/trial-saas.md): SaaS 시험 운전 (스튜디오 슬롯)
- [trial-large.md](docs/history/trial-large.md): 큰 의뢰 시험 (단계로 나누기 전후 비교)
- [autonomy-notes.md](docs/history/autonomy-notes.md): 무인 진행 기록 (사용자가 자리를 비운 동안 어떻게 판단했는지)
- [overnight-2026-12-07.md](docs/history/overnight-2026-12-07.md): 넷째 밤 기록 (2026-12-06 밤 ~ 12-07 오전)
