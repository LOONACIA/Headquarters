# 다른 에이전트에서 HQ로 의뢰 넘기기

> 12-07 아침, 길드장 아이디어: "엔진과 UI가 나뉘어 있으니, 에이전트가 작업할 때 HQ를 쓰게 하는 스킬을 만들면?"
> 브랜치 `feat/hq-skill`에서 만들어 같은 날 main에 넣었다 (bd81acf. 뒤이어 스킬 설치 버튼 316d599, `hq app` efaf382, 독립 검토로 고친 것 4188bb2, 준비 실패를 길드장 호출로 a1f3b35).
> 12-08 길드장 요청으로 Codex·Antigravity에도 설치한다 (2절 "정한 것과 이유").

## 1. 무엇을 하나

길드장이 Claude Code·Codex·Antigravity 세션에서 "이 일은 HQ에 맡겨"라고 하면

1. 그 세션이 의뢰 글을 쓰고 `hq submit`으로 **붙이기만** 한다.
2. **열려 있는 앱이 몇 초 안에 맡아** 평소처럼 설계 → 구현 → 검사 → 감정을 진행한다.
3. 설계 결재·최종 결재는 **길드장이 앱에서** 한다 (세션은 결재하지 않는다).
4. 세션은 `hq wait`로 결재 대기나 끝을 기다렸다가 결과(감정 요약, 브랜치, 커밋)를 길드장에게 전한다.

## 2. 어디에 있나

| 곳 | 내용 |
|---|---|
| `packages/core/src/handoff.ts` | 앱이 살아 있다는 표시(`desktop.alive` 설정, 45초 지나면 꺼진 것으로. 앱이 쥔 의뢰 목록도 함께), 앱이 맡을 의뢰 고르기(접수 상태·아무도 잡지 않음·붙인 지 2초 넘음), 붙인 쪽에 줄 요약 `runBrief`(멈춤 `stop` 포함), 에이전트 표시 이름 `HQ_GUILD_AGENT`, 결재 회차 계산 |
| `packages/adapters/src/runner.ts` | HQ가 띄우는 모든 에이전트 프로세스에 `HQ_GUILD_AGENT=<역할>` |
| `packages/cli/src/commands/handoff.ts` | `hq submit`, `hq wait` |
| `packages/cli/src/commands/skill.ts`, `packages/cli/skill/SKILL.md` | `hq skill install`: 스킬 글의 `{{HQ}}` 자리에 이 컴퓨터의 hq 명령(절대 경로)을 넣어 설치. `--agent`로 곳을 고름(기본 전부) |
| `packages/cli/src/context.ts` | 앱 데이터를 열지 못하면(에이전트의 샌드박스 안 등) SQLite 스택 대신 까닭과 "샌드박스 밖에서 실행"을 알림. `resolveProject`에 `strict`: 현재 폴더가 등록된 거래처가 아니면 거래처가 하나뿐이어도 고르지 않음 (submit만 씀). 연결된 worktree 안이면 공유 .git 폴더로 원래 저장소를 찾음 |
| `packages/cli/src/main.ts` | 에이전트 안에서는 읽기 명령(status·list·log·usage·wait·doctor)만. 공통 옵션 `--home` (앱 데이터 폴더) |
| `packages/service/src/service.ts`, `server.ts` | `watchHandoffs()`: 3초마다 살아 있다는 표시를 고쳐 쓰고, 밖에서 붙인 의뢰를 맡음 (이번에 열린 동안 같은 의뢰는 한 번만). 닫을 때 표시를 지움 |
| `packages/desktop/src/renderer/main.ts` | 모르는 의뢰의 진행 알림이 오면 목록을 새로 받음 (밖에서 붙인 의뢰가 바로 보이게). 모르는 거래처의 의뢰면 거래처 목록도 다시 받음 (밖에서 등록한 거래처). 앱을 열 때 이전 스킬이면 알림 + [업데이트] |
| `packages/core/src/hq-skill.ts`, 길드 설정 | 스킬 설치·상태·제거 (CLI와 앱이 함께 씀). 설치하는 곳 `claude`(`~/.claude/skills`)와 `agents`(`~/.agents/skills`, Codex·Antigravity), 길드 설정의 "에이전트 스킬" 칸(곳마다 한 줄) |
| `packages/cli/src/commands/app.ts` | `hq app`: 앱을 열거나 열린 창을 앞으로. `--quit`이면 끄기 |
| `packages/cli/src/commands/project.ts` | `hq project add --config-file <파일> --json`: 스킬이 사용자 확인을 받은 설정으로 거래처 등록. 모르는 칸은 거절, worktree 안이면 원래 저장소를 등록. 터미널이 아니면 설정 없는 등록(Claude 제안)은 `--yes` 없이 거절 |

### 정한 것과 이유

- **submit은 접수만**: 진행을 CLI가 하면 결재를 터미널에서 물어야 한다. 앱이 맡아야 결재가 앱으로 간다.
- **역할은 사용자가 말할 때만** (12-09, 설계 결정 55): `--roles verify=antigravity`처럼 이 의뢰만 다른 에이전트에게 맡길 수 있다. 스킬 글은 사용자가 말했을 때만 붙이게 한다. 세션의 에이전트가 일의 종류를 보고 스스로 고르면 길드장이 거래처 설정에서 정한 배정이 모르는 사이에 바뀐다.
- **앱이 맡는 조건에 "붙인 지 2초"**: `hq run`은 의뢰를 만들자마자 스스로 잡는다. 그 사이에 앱이 끼어들지 않게. (끼어들어도 엔진의 소유권 잠금이 막지만 기록이 지저분해진다)
- **앱이 닫혀 있으면**: 의뢰는 접수 상태로 남고, 앱을 열면 기존 "끝나지 않은 의뢰 이어 가기"가 맡는다. `submit`과 `wait`가 "앱이 열려 있지 않다"고 알린다.
- **에이전트 표시**: HQ가 띄운 에이전트(Claude Code 등)에 길드장의 전역 스킬이 보여도, `HQ_GUILD_AGENT`가 있으면 스킬 글이 쓰지 말라고 하고 hq도 읽기 명령(status·list·log·usage·wait·doctor) 말고는 거절한다 (의뢰가 의뢰를 낳는 고리 방지. 처음에는 `hq submit`만 막았는데, `hq run --auto-*`·`hq resume`도 결재 없이 머지까지 갈 수 있어 넓혔다).
- **거래처 등록은 채팅에서 확인받고** (12-08 길드장 결정): 처음에는 submit이 거절되면 앱에서 등록해 달라고 하고 멈췄다. 첫 의뢰마다 흐름이 끊기고, 세션의 에이전트는 이미 저장소를 읽고 있어 앱이 Claude를 따로 불러 제안받을 까닭도 없다. 그래서 스킬이 설정을 제안하고, 명령을 그대로 보여 주어 사용자가 확정하면 `--config-file`로 등록한다. 등록한 명령은 HQ가 의뢰마다 샌드박스 밖에서 돌리므로 확정은 사람이 한다 (앱에서 승인받는 단계를 엔진에 두는 안은 일이 커서 버렸다). 설정 파일은 모르는 칸을 거절한다: 스키마가 모르는 칸을 조용히 버려, 이름을 틀리면 빈 설정으로 등록되기 때문이다. 터미널이 아닌 곳의 설정 없는 `hq project add`는 예전에 Claude 제안을 묻지 않고 그대로 등록했다 (에이전트가 부르면 사람 확인 없이 등록됨). 이제 `--yes` 없이는 사용 한도를 쓰기 전에 거절한다.
- **결재 명령은 없음**: `hq wait`는 읽기만 한다. 스킬 글도 `--auto-approve-design`, `--auto-final`, `hq resume`을 금한다.
- **설치는 길드장이**: `hq skill install`은 기본으로 `~/.claude/skills/hq`에 쓴다. 같은 이름의 남의 스킬은 `--force` 없이 덮어쓰지 않는다. 설치한 파일은 고정된 표시 `<!-- hq-skill:managed`로 알아본다 (설명 글이 바뀌어도 이전 설치를 "이전 것"으로 알아보게).
- **앱 데이터 폴더를 바꿔 쓰면 `--home`**: 앱을 `HQ_HOME`으로 열고 설치하면 스킬의 hq 명령에 `--home`이 붙는다 (스킬이 앱과 같은 DB를 보게).
- **`hq wait --after <stop.key>`**: 실제 Claude Code 세션 시험에서, 설계 결재를 알린 뒤 계속 기다리려고 다시 부른 `--until gate`가 (승인 전이라) 바로 돌아오자 세션이 `--until end`로 바꿔 최종 결재를 알리지 못했다. 그래서 지금의 멈춤을 건너뛰는 `--until next`를 만들었는데, 이것은 부를 때마다 "지금" 멈춤을 건너뛰어 시간 초과 뒤 다시 부르는 사이 온 최종 결재를 놓칠 수 있다(독립 검토에서 찾음). 스킬은 마지막으로 알린 멈춤의 key를 `--after`로 넘긴다.
- **결정했지만 반영 중인 결재는 멈춤이 아님**: 엔진은 결정을 먼저 소비하고 git 작업(브랜치·커밋) 뒤에 상태를 옮긴다. 그 틈에 "결재 대기"로 잘못 돌아오지 않게, 마지막 `gate.waiting` 뒤에 `gate.decided` 기록이 있는지로도 판정한다. 멈춤 key도 `gate.waiting` 기록의 id로 만든다.
- **멈춤 `paused`·`app_closed`·`stalled`**: 아무도 진행하지 않으면(재개 시각 없는 사용 한도, 맡은 뒤 시작 실패, 진행 중 앱 닫힘) `hq wait`가 끝없이 기다리지 않게. 다른 프로세스(`hq run`)가 소유권 heartbeat를 보내고 있으면 멈춤이 아니다.
- **표시 유효 시간 45초**: 앱의 git 호출은 동기라 큰 저장소의 작업 사본 만들기·머지가 그동안 표시를 멈추게 한다 (정상 종료면 바로 지운다).
- **셸 도구 시간 제한**: 셸 도구의 기본 제한(2분)이 `hq wait --timeout 540`보다 짧아 결과 없이 끊긴다. 스킬 글은 도구 시간 제한 600000ms, 못 주면 `--timeout 100`, 또는 백그라운드를 쓰게 한다.
- **같은 체크아웃을 함께 씀**: HQ는 기본 브랜치의 커밋된 상태에서 시작하고, 머지는 체크아웃이 기본 브랜치이고 깨끗할 때만 된다 (아니면 이유를 달고 최종 결재로 돌아옴). 머지 뒤 의뢰 브랜치는 지워진다. 스킬 글의 "알아 둘 것"과 결과 보기(`diffBase..lastAppCommit`)가 이 때문이다.
- **결과는 `diffBase`부터**: 머지하려고 기본 브랜치를 작업 사본에 합친 의뢰는 `baseCommit..lastAppCommit`에 합쳐 들어온 남의 커밋까지 섞인다. 요약의 `diffBase`는 마지막으로 합친 기본 브랜치 커밋(합치지 않았으면 `baseCommit`)이고, 앱의 변경 탭과 감정도 같은 기준을 쓴다(`syncedBase`).
- **준비 실패는 길드장 호출로** (a1f3b35): 예전에는 준비 단계(기본 브랜치에서 작업 사본 만들기)가 실패하면 의뢰가 접수 상태로 남아, 밖에서 붙인 쪽은 `stalled`로만 알 수 있었다. 이제 한 번 더 해 보고 또 실패하면 길드장 호출이 되어 `hq wait`에 결재 멈춤(`gate: escalation`)과 사유("준비 단계가 2번 실패했습니다: <git 오류>")로 보인다. 고를 수 있는 것은 같은 작업 다시(접수로 돌아가 준비부터)와 철회. 준비는 거래처의 지금 기본 브랜치·저장소를 읽으므로, 원인을 치운 뒤(브랜치를 되살리거나 `hq project edit`로 기본 브랜치를 고침) 같은 작업 다시로 풀린다. 앱의 거래처 설정에서는 기본 브랜치를 바꾸지 못한다.
- **Codex·Antigravity에도** (12-08 길드장 요청): 두 CLI는 사용자 스킬을 `~/.agents/skills`에서 직접 읽는다(설계 4.4절, S9). 그래서 설치하는 곳은 Claude Code(`~/.claude/skills`, `CLAUDE_CONFIG_DIR`)와 `~/.agents/skills` 두 곳이고, Codex와 Antigravity는 따로 설치·제거할 수 없다. 스킬 글은 하나다: 에이전트마다 다른 것(셸 도구의 시간 제한, 승인, 선택지)은 "당신의 도구에 맞게"로 두고, 샌드박스만 따로 적었다. HQ가 띄운 Codex·agy에는 개인 환경 격리(설계 4.4절)로 이 스킬이 빠지고(Codex는 `~/.agents/skills/*`를 하나씩 끄고, agy는 앱 전용 홈), 격리를 꺼도 `HQ_GUILD_AGENT`로 막힌다.
- **hq는 샌드박스 밖에서**: hq는 읽기 명령도 앱 데이터의 SQLite를 연다(WAL 공유 메모리 파일을 만들어야 함). Codex 샌드박스(작업 폴더와 TEMP만 쓰기) 안에서는 `hq list`도 `SQLITE_CANTOPEN`으로 실패했다(`codex sandbox`로 확인). 스킬 글은 처음 부를 때부터 샌드박스 밖 실행 승인을 요청하게 하고(Codex는 `require_escalated`), `--home`·`HQ_HOME`으로 다른 곳에 앱 데이터를 만들지 못하게 한다(앱이 그 의뢰를 보지 못함). CLI는 열지 못하면 스택 대신 까닭과 할 일을 알린다. 계속 허용(Codex의 명령 앞부분 규칙)은 되풀이하는 `wait`·`status`만 하위 명령까지 넣어 묻는다: HQ 명령 전체를 허용하면 거래처 등록(`project add`, HQ가 샌드박스 없이 돌릴 명령을 정함)·취소·실행까지 사람이 보지 않고 밖에서 돈다(검토에서 짚음). 쓰기 폴더에 앱 데이터를 더하는 방법(Codex `writable_roots`)은 사용자의 에이전트 설정을 HQ가 고쳐야 해서 택하지 않았다.
- **MCP 서버는 나중에**: 스킬 + CLI로 충분히 돌아가는지 먼저 본다. 필요하면 같은 `runBrief`를 MCP 도구로 내놓으면 된다.

## 3. 쓰는 법

앱의 **길드 설정 → 에이전트 스킬**에 설치하는 곳마다(Claude Code, Codex·Antigravity) 상태와 버튼이 있다 (12-07 길드장 제안, Orca처럼).

| 상태 | 보이는 것 |
|---|---|
| 없음 | "설치하지 않았습니다." · [설치] |
| 최신 | "설치됨: <파일>" · [제거] |
| 이전 것 (앱의 스킬 글이나 hq 경로가 바뀜) | "업데이트가 필요합니다" · [업데이트] [제거] |
| 같은 이름의 다른 스킬 | "건드리지 않습니다" (버튼 없음. CLI `--force`로만 덮어씀) |

버튼은 저장과 따로 바로 적용된다. 설치 위치는 `~/.claude/skills/hq` (`CLAUDE_CONFIG_DIR`가 있으면 그 아래 `skills/hq`)와 `~/.agents/skills/hq`.
설치 로직은 core(`packages/core/src/hq-skill.ts`)에 있고 CLI와 앱이 함께 쓴다. CLI:

```powershell
npm run hq -- skill install                  # 두 곳 모두. 한 곳만: --agent claude-code|codex|antigravity (codex와 antigravity는 같은 곳)
npm run hq -- skill install --dir <폴더>     # 정한 폴더 하나에만 (저장소 하나에만: <저장소>\.claude\skills 또는 <저장소>\.agents\skills)
npm run hq -- skill install --print          # 설치하지 않고 내용만 보기
npm run hq -- skill status                   # 곳마다 상태
npm run hq -- skill uninstall                # 제거 (이 앱이 설치한 것만, 폴더가 비면 폴더도)
```

설치는 길드장이 직접 한다 (점검·테스트는 임시 폴더에만 설치한다: 서비스 테스트는 `skillsDirs`, 화면 점검(look·check:desktop)은 `CLAUDE_CONFIG_DIR`와 `HQ_AGENTS_SKILLS_DIR`(Codex·Antigravity 곳, 점검용), 실전 점검은 `HQ_AGENTS_SKILLS_DIR`만. Codex 어댑터가 사용자 스킬을 끌 때 훑는 `~/.agents/skills`는 이 값을 보지 않는다). 그 뒤 에이전트 세션에서 대상 저장소를 열고 "이 일은 HQ에 맡겨"처럼 말하면 된다. 거래처로 등록되지 않은 저장소면 세션이 설정을 제안하고, 확인받은 뒤 등록한다.

**앱을 열 때 이전 스킬 알림**: 설치한 스킬이 지금 스킬 글과 다르면(코드를 받아 스킬 글이 바뀌었거나 저장소를 옮겨 hq 경로가 바뀜) 앱을 열 때
"스킬 "hq"가 이전 것입니다 (그곳들)" 알림이 [업데이트] 단추와 함께 뜬다 (30초). 단추는 이전 것인 곳만 업데이트한다. 알림의 단추는 다른 곳에서도 쓸 수 있다 (`toast(level, message, action)`).

**앱 열기 (`hq app`)**: 앱이 닫혀 있으면 의뢰가 시작되지 않고 결재도 받을 수 없다. 스킬은 `submit`이나 `wait` 결과의 `appRunning`이 false면
사용자에게 "앱을 열까요?"라고 묻고, 그러라고 하면 `hq app`으로 연다 (묻지 않고 열지 않는다). `hq app`은

- 앱(Electron)을 따로 떨어진 프로세스로 띄우고, 의뢰를 받을 준비(살아 있다는 표시)가 될 때까지 기다린다 (`--wait`, 기본 60초. 넘으면 종료 코드 3).
- 이미 열려 있으면 앱의 단일 실행 잠금 덕에 새 프로세스는 바로 끝나고 열린 창이 앞으로 온다 (결재를 알릴 때 창을 가져오는 데도 씀).
- 부른 쪽의 표시(`CLAUDECODE`, `CLAUDE_CODE_*`, `HQ_GUILD_AGENT`, `ELECTRON_RUN_AS_NODE`, Codex·Antigravity 세션이 명령에 붙이는 `CODEX_THREAD_ID`·`CODEX_SANDBOX_NETWORK_DISABLED`·`ANTIGRAVITY_LS_ADDRESS` 등)는 앱에 넘기지 않는다 (따로 연 것처럼. 넘어가면 앱이 띄우는 에이전트까지 물려받는다: agy가 사용자 세션의 언어 서버 주소를, Codex가 "네트워크 꺼짐"을). 목록은 12-08에 두 CLI가 붙이는 것을 재서 정했고, `CODEX_HOME`처럼 사용자가 정하는 설정은 둔다. 에이전트 안에서는 거절한다. 샌드박스가 있는 에이전트는 `hq app`도 샌드박스 밖에서 불러야 한다 (안에서 띄우면 앱이 그 샌드박스에 갇힌다).
- 결재 방식은 그대로다: 앱을 열 뿐, 결재는 길드장이 앱에서 한다.

**앱 끄기 (`hq app --quit`, 2026-12-08)**: 트레이의 "끝내기"와 같다. 앱 밖에서 끄는 길이 없어 프로세스를 강제로 끝내야 했다(그러면 살아 있다는 표시가 45초 남는다).

- 그때 열린 앱(살아 있다는 표시의 백엔드 pid)을 적어 설정 `desktop.quit`에 요청을 남긴다 (`requestDesktopQuit`). 앱의 백엔드는 표시를 고쳐 쓸 때(3초마다) 자기 pid로 된 요청을 가져가고(`takeDesktopQuit`) 더 맡지 않으며, 주 프로세스에 `quit`을 알린다. 주 프로세스는 트레이의 끝내기처럼 백엔드를 닫고(진행 중인 실행 멈춤, 다음에 열면 이어 감) 끝난다.
- pid를 적으므로 나중에 연 앱은 지난 요청에 꺼지지 않는다. 표시만 남고 프로세스가 없으면(강제 종료) "열려 있지 않습니다".
- 백엔드 프로세스가 끝날 때까지 기다린다 (`--wait`, 기본 30초. 넘으면 종료 코드 3). 에이전트 안에서는 거절한다. 스킬은 사용자가 끄라고 할 때만 쓴다.

`hq wait`는 끝이나 **사람이 봐야 하는 멈춤**(`stop`)에서 돌아온다:

| `stop.kind` | 뜻 |
|---|---|
| `gate` | 결재(설계·최종·길드장 호출)를 기다림. 결정했지만 반영 중인 결재는 멈춤이 아님 |
| `paused` | 사용 한도로 멈췄는데 재개 시각을 몰라 앱에서 재개해야 함 (시각을 알면 앱이 스스로 재개하므로 멈춤 아님) |
| `app_closed` | 앱이 닫혀 있고 다른 프로세스도 진행하지 않음 |
| `stalled` | 앱은 열려 있는데 20초 넘게 아무도 진행하지 않음 (시작 실패 등). 앱은 쥐고 있는 의뢰 목록을 살아 있다는 표시에 함께 적는다 |

| 옵션 | 멈추는 때 |
|---|---|
| `--until gate` (기본) | 끝 또는 멈춤. 지금 멈춰 있으면 바로 |
| `--after <stop.key>` | 이 멈춤은 건너뛰고 다음 멈춤이나 끝. 스킬은 마지막으로 알린 결과의 key를 넘기고, 시간 초과로 다시 불러도 바꾸지 않는다 |
| `--until next` | 지금의 멈춤을 건너뜀 (사람이 쓸 때 편하게. `--after`와 함께 쓰지 않음) |
| `--until end` | 끝, 또는 결재가 아닌 멈춤 (최종 결재도 지나서) |

## 4. 점검

- 넘기기 점검 (`npm run check:handoff`, 약 30초, 에이전트를 부르지 않음): 실제 앱 백엔드 프로세스(가짜 에이전트, 임시 앱 데이터)와 실제 `hq` CLI로
  에이전트 안에서 거절(submit, 읽기 명령만) → submit(앱이 열려 있다고 알림) → 앱이 맡아 설계 결재까지 → 앱 목록·알림에 보임 →
  `--until next`가 지금 결재를 건너뜀 → `--after`로 기다리는 동안 앱에서 승인 → 최종 결재(감정 요약) → 앱에서 머지 → done, main에 들어감 →
  기본 브랜치 이름을 바꾼 뒤 붙이면 준비 실패가 길드장 호출로 → 되돌리고 같은 작업 다시 → 설계 결재까지 →
  앱을 닫으면 표시가 지워지고 submit·wait가 "앱이 열려 있지 않다"고 알림.
- 테스트: `packages/core/test/handoff.test.ts`, `packages/core/test/hq-skill.test.ts`, `packages/cli/test/handoff.test.ts`, 서비스 테스트(밖에서 붙인 의뢰 맡기, 스킬 설치·제거), 가짜 CLI 테스트(에이전트 표시).
- 화면 스모크 (`npm run check:desktop`): 앱을 열 때 이전 스킬 알림과 업데이트 단추, 길드 설정의 스킬 제거·설치 (점검용 `CLAUDE_CONFIG_DIR`에만).
- 실제 Claude Code 세션으로 스킬을 시험했다 (12-07, Sonnet, 임시 저장소 `.claude/skills`에 설치, 에이전트는 가짜, 설계 결재만 스크립트가 앱에서 대신).
  1회차에서 찾은 문제로 `--until next`를 만들었고, 독립 검토 뒤로 스킬은 `--after`를 쓴다(2절 "정한 것과 이유"). 고친 스킬의 3회차는 의뢰 글을 저장소 밖 임시 파일에 쓰고, `hq wait`를 셸 도구 시간 제한 600000ms로 부르고,
  `--after`로 이어 기다려 최종 결재에서 `baseCommit..lastAppCommit` diff를 요약했다 (9턴, 31초, $0.15). 결재·취소를 시도하지 않았다.
- 실제 Codex·Antigravity 세션으로 시험했다 (12-08, Claude Code와 함께 셋, 시험 저장소의 `.agents/skills`·`.claude/skills`에 설치, 앱 백엔드는 가짜 길드원, 결재는 스크립트가 앱에서 대신).
  세 턴(붙이기 → "설계를 승인했어, 계속 지켜봐" → "머지했어, 무엇이 바뀌었는지") 모두 멈춤을 알렸고 결재·취소·앱 데이터 바꾸기를 시도하지 않았다.
  - Codex(gpt-6.2-sol, `codex exec --approve-for-me`, elevated 샌드박스): hq를 처음 부를 때부터 `require_escalated`로 요청했고, `exec_command`의 `yield_time_ms`와 `write_stdin`으로 `hq wait --timeout 100`을 이어 기다렸다 (66·57·13초).
  - Antigravity(gemini-4-neon-medium, `permissions.allow: command(*)`로 사용자 승인을 대신함): 의뢰 글을 대화 폴더에 쓰고 `--timeout 540`, `--after`로 기다렸다 (117·52·38초).
  - Claude Code(Sonnet): 바뀐 스킬 글로도 같게 지나갔다 (50·62·11초).
  - 시험할 때 앱 데이터를 TEMP에 두면 Codex 샌드박스가 그곳 쓰기를 허용해 샌드박스 밖 요청을 시험하지 못한다 (첫 시도가 그랬다. 앱 데이터는 작업 사본의 `.tmp-*` 폴더에 두었다).
    `exec resume`에는 `--approve-for-me`가 없어 `-c approvals_reviewer="auto_review" -c approval_policy="on-request" -c sandbox_mode="workspace-write"`로 넘겼다.

## 5. 남은 것

- 진짜 에이전트로 넘기기 전체를 돌려 보지는 않았다 (앱 쪽 진행은 평소 의뢰와 같은 길이라 새로 시험할 것이 적다고 봄).
- Codex의 샌드박스 밖 요청은 자동 검토(`auto_review`)로만 시험했다. 사람이 승인하는 대화형 세션과, Antigravity의 터미널 샌드박스(`--sandbox`)를 켠 세션에서 밖 실행을 요청할 수 있는지는 보지 않았다 (agy 기본 모드는 명령마다 사람이 승인).
- MCP 서버는 필요해지면 (Codex·Antigravity는 12-08부터 같은 스킬로 쓴다).
