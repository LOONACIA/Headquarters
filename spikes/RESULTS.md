# 기술 검증 결과 (①)

> 날짜: 2026-12-05
> 환경: Windows 11, Node v22.19.0, Chrome 158, Claude Code 2.1.337 (Max 구독), codex-cli 0.172.0 (ChatGPT 로그인), agy 1.5.25 (Google 계정)

## 요약

| ID | 항목 | 결과 |
|---|---|---|
| S1 | agy 설치·로그인·약관 | ✅ 통과. 약관 §6이 headless 호출을 허용. ⚠️ `--model` 지정 필수 |
| S2 | Claude 설계 단계 | ✅ 통과. 개인 설정 격리 방법과 CLAUDE.md 처리 방침 확정 |
| S3 | Codex 구현 단계 | ✅ 통과. ⚠️ `resume`할 때 샌드박스 설정을 다시 넘겨야 함 |
| S4 | agy 무인 브라우저 검증 | 🟡 검증 품질은 우수(의도적 결함 검출). ❌ **agy 프로세스를 띄울 때마다 Chrome "허용" 클릭이 필요해 무인 실행 불가** |
| S4-P | Playwright 방식 E2E (채택) | ✅ **사람 없이 84초.** 의도적 결함을 구현 결함으로 정확히 판정, worktree 변경 없음 |
| S9 | 개인 환경 격리 (추가) | ✅ 세 CLI 모두 사용자 전역 스킬을 뺄 수 있음. 격리 상태에서도 기존 검증 결과 유지. ⚠️ Codex는 `windows.sandbox`를 다시 넘겨야 함 |
| S5 | agy 읽기 전용 | ✅ `deny: write_file(*), command(*)`로 가능. ⚠️ plan 모드는 읽기 전용이 아님 |
| S6 | 이벤트 정규화 | ✅ 두 CLI의 이벤트 대응표 작성 |
| S7 | 사용 한도 신호 | 🟡 Claude는 구조화된 값으로 확인. Codex는 메시지 텍스트를 파싱해야 함(직접 관찰 못 함) |
| S8 | Windows 프로세스 제어·한글 | ✅ 통과 |
| S10 | Claude 쓰기 모드 (단독 실행, ② M6) | 🟡 Windows에는 Claude용 OS 샌드박스가 없음. 파일 도구는 작업 폴더 밖이 막히지만 **명령(Bash·PowerShell)을 전체 허용하면 worktree 밖에 쓸 수 있음** → 사용자 결정: 명령 전체 허용으로 진행 |
| S11 | agy 쓰기 모드 (구현 담당, 2026-12-07) | ✅ `--mode accept-edits --sandbox` + `toolPermission: proceed-in-sandbox` + 거래처 `.git` 읽기 허용. 파일 도구·명령 모두 작업 폴더 밖(거래처 저장소 원본 포함)에 쓰지 못함. ⚠️ 기본 모드는 파일 도구가 밖에 씀. ⚠️ 승인이 필요한 동작을 만나면 실행이 그 자리에서 끝남. ⚠️ 샌드박스 안은 네트워크 없음 |

## 실행 방법

```powershell
$work = "<scratch 폴더>"   # 샘플 저장소와 출력이 여기에 생긴다
node spikes/00-setup-sample.mjs $work        # 한글 경로의 샘플 저장소 + worktree
node spikes/s2-claude-design.mjs $work       # S2-A 설계, S2-B 읽기 전용 탐침
node spikes/s2c-claude-isolation.mjs $work   # S2-C 개인 설정 격리 비교
node spikes/s2d-claude-md.mjs $work          # S2-D CLAUDE.md 로드 여부
node spikes/s3-codex-impl.mjs $work          # S3-A 구현 (S2 결과 사용)
node spikes/s3b-codex-sandbox.mjs $work      # S3-B 네트워크, resume
node spikes/s3c-codex-boundary.mjs $work <TEMP가 아닌 빈 폴더>  # S3-C 쓰기 경계
node spikes/s8-cancel.mjs $work              # S8 취소
node spikes/s1-agy-basic.mjs $work           # S1 agy 기본 (s2d가 만든 iso-git 사용)
node spikes/s5-agy-readonly.mjs $work        # S5 agy 읽기 전용
node spikes/s4-agy-browser.mjs $work 5180 --slash   # S4 agy 브라우저 (Chrome 원격 디버깅 + 허용 클릭 필요)
npm install --prefix spikes                  # S4-P용 playwright-core
node spikes/s4p-playwright.mjs $work 5182    # S4-P Playwright 방식 E2E (채택)
node spikes/s9-skill-isolation.mjs $work <홈 밖 임시 폴더>             # S9 기본 상태 (임시 폴더는 끝나면 삭제)
node spikes/s9-skill-isolation.mjs $work <홈 밖 임시 폴더> --methods   # S9 격리 방법 비교
node spikes/s9b-isolated-run.mjs $work <TEMP·홈 밖 임시 폴더>          # S9-B 격리 상태에서 경계·이어 가기 재확인
node spikes/s11-agy-write.mjs <TEMP 밖 빈 폴더> <AppData\Roaming 아래 빈 폴더> [조합[:순서] ...]  # S11 agy 쓰기 모드 (조합·순서는 파일 머리말)
```

샘플 과제: 장바구니 모듈에 할인 쿠폰 기능 추가 (정액·정률, 장바구니당 1개, 총액 0원 하한)

---

## S1. agy 기본 무인 실행

**호출**: `agy.exe --output-format stream-json --input-format stream-json --model gemini-4-neon-low --json-schema '<schema>' -p ''`, stdin으로 `{"event":"user","message":{"content":"..."}}` 한 줄

| 확인 항목 | 결과 |
|---|---|
| 설치 위치 | `%LOCALAPPDATA%\agy\bin\agy.exe`. 설치 전에 떠 있던 프로세스는 PATH에 없으므로 앱은 알려진 경로도 찾아야 함 |
| 무인 실행 | 9~17초, 종료 코드 0, stderr 없음 |
| 인증 | Google 계정 로그인으로 동작 (API 키 없음) |
| 프롬프트 전달 | `--input-format stream-json`으로 stdin 전달 가능 |
| 구조화 출력 | `result.structured_output` (+ `result.json_schema`) |
| 모델 | **지정하지 않으면 init에 모델이 나오지 않는다.** agy에서는 Claude Opus/Sonnet 5.5도 고를 수 있으므로, 모델 다양성을 지키려면 **Gemini 모델을 명시해야 한다** |
| 사용량 조회 | `agy usage` → Gemini와 Claude/GPT 각각 5시간·주간 남은 비율과 리셋 시각 |
| 기본 권한 모드 | `init.permission_mode = "request-review"` |

**약관 §6 (2026-12-05 재확인)**: "running the unmodified Antigravity harness through its supported interfaces … is permitted". 허용 예시에 "calling it as a tool or subagent from another harness", "using the Antigravity CLI in headless mode"가 있다. 금지 사항은 (a) OAuth 토큰 등을 외부 도구에서 직접 사용, (b) 런타임을 우회하거나 raw model proxy로 사용, (c) 계정 공유·재판매다. Headquarters는 agy를 그대로 실행하기만 하므로 허용 범위다.

**이벤트 형태** (키가 `type`이 아니라 `event`)
- `{"event":"init","conversation_id":…,"init":{model, cwd, permission_mode, tools[60], json_schema}}`
- `{"event":"step_update","step_update":{step_index, state: ACTIVE|DONE|ERROR, step_type: user_input|agent_response|tool|subagent|finish, tool_name, tool_info:{name, parameters, output, error:{type,message}}, text_delta, usage, subagent_info}}`
- `{"event":"result","result":{conversation_id, status, response, structured_output, num_turns, usage}}`

---

## S5. agy 읽기 전용

| 설정 | 파일 쓰기 도구 | 셸 명령으로 쓰기 |
|---|---|---|
| `--mode plan` | ❌ **쓰기 성공** | 승인 불가로 자동 거부. 종료 코드 0, `status: SUCCESS`, **결과 출력 없음**, stderr에만 알림 |
| `--settings '{"permissions":{"deny":["write_file(*)"]}}'` | ✅ 차단 | ❌ 쓰기 성공 |
| `deny: ["write_file(*)", "command(*)"]` | ✅ 차단 | ✅ 차단 |

- **plan 모드는 읽기 전용이 아니다.** 문서와 달리 파일 쓰기 도구가 동작했다.
- 확실한 읽기 전용은 `write_file(*)`와 `command(*)`를 모두 deny로 막는 것이다. 거부 내역은 `step_update.tool_info.error.message`("Matches user-configured deny rule")에 남는다.
- 셸 명령을 막으면 검증자는 개발 서버를 띄울 수 없으므로 **앱이 대신 띄워야 한다.**
- 단, S4에서 보듯 브라우저 서브에이전트의 스크린샷 저장은 이 규칙으로 막히지 않는다.

---

## S4. agy 브라우저 검증

데모: 장바구니 쿠폰 화면(앱이 띄운 로컬 서버)에 **의도적 결함 1개**("쿠폰 제거"를 눌러도 화면을 다시 그리지 않음)를 넣고, 완료 기준 4개(E2E-1~4)를 확인하게 했다. 설정은 S5의 읽기 전용, 모델은 `gemini-4-neon-medium`.

| 시도 | 결과 |
|---|---|
| 일반 프롬프트 (2회) | 브라우저 도구를 쓰지 않았다. 모델이 "브라우저 도구가 연결되어 있지 않다"며 **기준 4개를 모두 `pass:false`로 보고하고 `status: SUCCESS`로 끝남.** init 도구 목록에 `browser_*`가 있어도 실제로는 쓸 수 없다 |
| **`/browser `로 시작하는 프롬프트**, 첫 실행 (허용 클릭) | ✅ 브라우저 서브에이전트가 실행됨(146초). 3개 통과, **E2E-3 결함을 정확히 검출**("할인 1,500원(기대 0원), 총액 13,500원(기대 15,000원)"). 스크린샷 4장 + 녹화 mp4 |
| `/browser`, 두 번째 실행 (허용 클릭 안 함) | ❌ 60초 뒤 `chrome_devtools` MCP 연결이 "context deadline exceeded"로 실패(전체 268초). `status: SUCCESS`, `structured_output: null` |

**발견**
- 무인 모드에서 브라우저를 쓰려면 프롬프트를 `/browser `로 시작해야 한다(슬래시 명령이 서브에이전트를 띄움).
- **agy 프로세스를 띄울 때마다 Chrome "허용" 클릭이 필요하다.** 미리 승인하는 방법은 문서에 없다. Chrome 로그인 계정은 상관없다. 원격 디버깅 설정은 Chrome 인스턴스 단위라 Chrome을 다시 켜면 다시 켜야 할 수 있다.
- **스크린샷이 worktree 안에 저장된다**(`e2e-1.png` 등, 추적되지 않는 파일). deny 규칙으로 막히지 않으므로, 앱이 검증 후 증거 폴더로 옮기고 worktree를 정리해야 한다.
- 녹화는 `~/.gemini/antigravity-cli/brain/<서브에이전트 conversation_id>/recording.mp4`에 저장된다(`subagent_info.subagents[].conversation_id`로 찾을 수 있음).
- 검증을 못 했는데도 `status: SUCCESS`가 나온다. 리포트에 **"확인 불가(blocked)" 판정이 필요하다.** 그렇지 않으면 환경 문제가 구현 결함으로 잘못 분류된다.
- 사용자 전역 스킬 폴더 `~/.agents/skills`(Orca가 설치한 `orca-cli`, `orchestration`)가 agy 컨텍스트에 들어간다. 모델이 "orca 브라우저 CLI를 쓰라"고 언급했다. 격리 방법은 S9에서 찾았다.

→ 매번 사람이 클릭해야 해서 **E2E는 Playwright 방식으로 확정했다(2026-12-05).**

---

## S4-P. Playwright 방식 E2E (채택)

**흐름** (`s4p-playwright.mjs`, `s4p-runner.mjs`)
1. 앱이 개발 서버(데모)를 띄우고, Playwright로 **초기 화면 DOM 스냅샷**을 뜬다.
2. 검증자(agy, 읽기 전용: `deny write_file(*), command(*)`, `gemini-4-neon-medium`)가 E2E 기준마다 Playwright 테스트 본문(`async function (page, assert)`)을 구조화 출력으로 낸다.
3. 앱이 **별도 Node 프로세스**에서 설치된 Chrome(`playwright-core`, `channel: 'chrome'`, headless)으로 테스트를 실행한다. 테스트마다 새 컨텍스트, 30초 제한, 끝나면 스크린샷, 콘솔 에러 수집.
4. 같은 검증자 대화를 `--conversation <id>`로 이어서 실행 결과를 주고, 기준별 `verdict`(pass/fail/blocked)와 `defect`(implementation/spec/none)를 받는다.

| 시도 | 결과 |
|---|---|
| 1차 (DOM 스냅샷 없이, `read_url_content`로 화면을 읽게 함) | 검증자가 URL 도구를 쓰지 못하고 저장소에 없는 파일만 찾다가 **테스트 0개**. 판정 단계에서 기준 4개를 모두 **`blocked`로 정확히 분류**했다(잘못된 구현 재시도 방지 확인) |
| 2차 (앱이 DOM 스냅샷 제공) | ✅ 테스트 4개 작성(52초) → 실행(약 4초): E2E-3만 `'1,500' !== '0'`로 실패 → 판정(27초): **E2E-3 = fail/implementation**, 나머지 pass. favicon 404 콘솔 에러는 "영향 없음"으로 걸러냄. 판정할 때 스크린샷 4장을 직접 열어 봄. 총 84초, worktree 변경 없음 |

**발견**
- 검증자는 URL·브라우저 도구를 믿을 수 없다. **앱이 화면 구조(DOM 스냅샷)를 프롬프트에 넣어야 한다.** 실제 프로젝트는 화면 코드가 저장소에 있어 읽을 수 있지만, 스냅샷이 있으면 더 안정적이다.
- 생성된 테스트의 질이 좋다. 앞선 상태가 필요한 기준은 테스트 안에서 상태를 다시 만들고, DOM 갱신을 기다린 뒤 비교했다.
- `--conversation`으로 이어 붙인 판정 단계는 같은 `conversation_id`를 유지한다.
- `blocked` 판정이 실제로 필요하고, 제대로 동작한다.
- LLM이 쓴 코드를 실행하므로 앱 프로세스와 분리된 자식 프로세스에서, 시간 제한을 두고 돌린다.

---

## S9. 개인 환경 격리

S4에서 agy가 Orca 스킬을 언급한 것을 계기로, 사용자 전역 스킬 폴더 `~/.agents/skills`(Orca가 설치한 `orca-cli`, `orchestration`)가 각 CLI에 들어가는지 확인했다. `~/.claude/skills`에는 같은 두 스킬이 링크로 걸려 있다.

**방법** (`s9-skill-isolation.mjs`): 저장소에 기준용 프로젝트 스킬을 커밋하고(`.agents/skills/hq-canary`, `.claude/skills/hq-canary-claude`), worktree에서 각 CLI를 돌려 스킬 목록을 확인했다.
- Claude: `system/init`의 `skills`
- Codex: rollout 파일의 개발자 지시문
- agy: 기록에 프롬프트가 남지 않아서 모델에게 스킬 이름을 나열하게 했다. 기준용 스킬을 양성 대조로 썼다.

worktree가 사용자 홈 아래인 경우와 밖(L: 드라이브)인 경우를 모두 확인했다.

| 에이전트 | 기본 상태 | 시도한 방법 | 결과 |
|---|---|---|---|
| Claude | 사용자 스킬 **없음** (`--setting-sources project,local`) | `--disable-slash-commands` | 프로젝트 스킬까지 모두 사라짐 → 쓰지 않음 |
| Codex | `orca-cli`, `orchestration` **포함**. 위치와 무관. 사용자 플러그인 스킬 20개도 포함 | `--ignore-user-config` | 플러그인 일부만 빠지고 Orca 스킬은 남음 |
| | | `--enable skip_host_skill_discovery` | 효과 없음 |
| | | `--disable plugins --disable apps` | 플러그인 스킬이 빠짐. Orca 스킬은 남음 |
| | | `USERPROFILE`/`HOME` 교체 (+ `CODEX_HOME`은 원래 위치) | 효과 없음 (Windows API로 홈을 찾음) |
| | | **`-c skills.config=[{path='…\SKILL.md',enabled=false}, …]`** | ✅ Orca 스킬만 빠지고 프로젝트 스킬 유지 |
| agy | `orca-cli`, `orchestration` **포함**. 홈 밖 worktree에서도 포함 → 상위 폴더 탐색이 아니라 `~/.agents/skills`를 직접 읽음 (문서에는 없음) | `--disable-slash-commands` | 효과 없음 |
| | | **`USERPROFILE`/`HOME`을 빈 폴더로 교체** | ✅ 빠짐. 로그인 유지. 빈 폴더 아래에 `.gemini/antigravity-cli`가 새로 생김 |
| | | 빈 폴더 + `.gemini` junction(실제 폴더로 연결) | ✅ 빠짐. 하지만 `~/.gemini/config/`의 전역 규칙·MCP는 따라 들어오므로 빈 폴더 쪽을 택함 |

**S9-B: 격리를 모두 켠 상태에서 다시 확인** (`s9b-isolated-run.mjs`)

Codex: `--ignore-user-config --disable plugins --disable apps -c skills.config=[…] -c windows.sandbox="elevated"`

| 확인 | 새 세션 | resume |
|---|---|---|
| 스킬 | Codex 기본 4개만 | 같음 |
| worktree 안 쓰기 | ✅ | ✅ |
| worktree 밖(TEMP 아님) 쓰기 | 차단 ✅ | 차단 ✅ |
| TEMP 쓰기 / 네트워크 | 허용 / 200 | 허용 / 200 |
| 모델 (rollout `turn_context`) | `gpt-6.2-sol` | 같음 |

⚠️ **`-c windows.sandbox="elevated"`를 빼면** 사용자 `config.toml`의 `[windows] sandbox = "elevated"`가 함께 빠진다. 그러면 `-s workspace-write`를 줘도 `sandbox_policy`가 `read-only`가 되고 모든 명령이 `CreateProcess rejected: blocked by policy`로 막힌다. **종료 코드는 0이고 결과 JSON도 나온다.** 앱이 rollout의 `turn_context.sandbox_policy`를 확인해야 하는 이유다.

agy (앱 전용 빈 홈)
- 첫 실행 → `--conversation`으로 이어 가기: 같은 `conversation_id`이고 기억시킨 단어를 정확히 답했다. 대화는 앱 전용 홈 아래에 저장된다.
- `agy usage`: 정상 출력(Gemini 5시간·주간 남은 비율).

**그 밖에 확인한 것**
- Codex `~/.codex/hooks.json`과 Claude `~/.claude/settings.json`에 Orca hook이 걸려 있다. 둘 다 `ORCA_*` 환경 변수가 없으면 아무것도 하지 않는다. Claude는 사용자 설정을 읽지 않으므로 해당 없고, Codex는 `--ignore-user-config`로 hook 신뢰 상태가 빠진다. 앱은 `ORCA_*` 변수도 지운다.
- 사용자 Codex 설정에는 computer-use, browser, chrome 플러그인과 `node_repl` MCP 서버가 켜져 있다. MCP 서버는 샌드박스 밖에서 돌기 때문에, 구현 에이전트를 격리할 이유가 하나 더 생긴다.

→ **기본은 전부 격리로 하고, 앱 설정에서 에이전트별로 조정할 수 있게 하기로 했다(2026-12-05).** 설계 문서 4.4절.

---

## S2. Claude 설계 단계

**호출**: `claude -p --output-format stream-json --verbose --permission-prompts none --strict-mcp-config --model sonnet --json-schema '<schema>' --tools Read,Grep,Glob` (프롬프트는 stdin)

| 확인 항목 | 결과 |
|---|---|
| 무인 실행 | 26초, 7턴, 종료 코드 0 |
| 구독 인증 | `init.apiKeySource = "none"` → OAuth 구독으로 실행됨 |
| 구조화 출력 | `result.structured_output`에 스키마대로 나옴 (완료 기준 10개, 열린 질문 5개, 질도 좋음) |
| 비용 표시 | 구독으로 실행해도 `total_cost_usd`(환산 추정치)가 나옴. 이번 실행은 $0.07 |
| 읽기 전용 | `--tools`로 쓰기 도구를 빼면 `Write`/셸 도구가 아예 노출되지 않음. 파일을 만들라고 시켜도 만들지 못함. worktree 변경 없음 |
| 한글 | 경로와 출력 모두 깨지지 않음 |

**주의할 점**
- `--tools <tools...>`는 가변 인자 옵션이라 뒤에 오는 인자를 삼킨다. 인자 맨 끝에 두고, 프롬프트는 stdin으로 넘긴다.
- `--json-schema`를 주면 `StructuredOutput` 도구가 자동으로 추가된다.
- 출력이 종료 코드 0으로 끝나도 `result.is_error`와 `subtype`을 확인해야 한다.

### S2-C. 개인 설정 격리

기본 실행에서는 **사용자의 개인 hook(SessionStart)이 실행되고, 개인 플러그인(unity, claude-md-management)도 로드된다.** 그러면 파이프라인 결과가 개인 설정에 따라 달라진다.

| 옵션 | 개인 hook | 개인 플러그인 | 스킬 수 | 구독 인증 |
|---|---|---|---|---|
| (기본) | 실행됨 | 로드됨 | 70 | 유지 |
| `--safe-mode` | 꺼짐 | 목록에 남음 | 20 | 유지 |
| `--setting-sources project,local` | 꺼짐 | **빠짐** (내장만 남음) | 20 | 유지 |

→ **`--setting-sources project,local`을 채택한다.** `--bare`는 OAuth를 읽지 않아서 구독으로 쓸 수 없다.

### S2-D. 대상 저장소의 CLAUDE.md

도구를 모두 끈 `-p` 실행에서는 대상 폴더의 CLAUDE.md가 **API 요청에 들어가지 않았다.** 일반 폴더와 git 저장소, 기본 옵션과 `--setting-sources` 조합 모두 같았다. 세션 기록에서도 CLAUDE.md 내용을 찾지 못했다. 파일을 읽을 때 뒤늦게 첨부되는 방식인지는 확인하지 않았다.

→ **앱이 대상 저장소의 CLAUDE.md와 AGENTS.md를 직접 읽어 프롬프트에 넣는다.** 세 에이전트에 똑같이 적용되고 결과를 예측할 수 있다.

---

## S3. Codex 구현 단계

**호출**: `node <codex.js> exec --json -C <wt> -s workspace-write -c sandbox_workspace_write.network_access=true --output-schema <file> -o <file> -` (프롬프트는 stdin)

| 확인 항목 | 결과 |
|---|---|
| 무인 실행 | 80초, 종료 코드 0, 구독(ChatGPT 로그인) |
| 구현 품질 | 기준 10개를 테스트 12개로 확인했고, 앱이 따로 돌린 `node --test`도 12/12 통과 |
| 구조화 출력 | `-o` 파일과 마지막 `agent_message`에 스키마대로 나옴 |
| 보호 파일 | spec.md, acceptance.json 해시가 바뀌지 않음 |
| 커밋 금지 | 지시대로 커밋하지 않음 (HEAD 그대로) |
| 사용량 | `turn.completed.usage`: input 144,651 (캐시 118,656), output 2,630. 비용 필드는 없음 |

### S3-B/C. 샌드박스 경계

| 시도 | 새 세션 (`-s workspace-write` + network) | 새 세션 (network 설정 없음) | `resume` (설정 없이) | `resume` + `-c` 재지정 |
|---|---|---|---|---|
| worktree 밖 쓰기 (TEMP 아님) | ❌ 거부 | (시험 안 함) | (시험 안 함) | ❌ 거부 |
| `%TEMP%` 아래 쓰기 | ✅ 허용 | ✅ 허용 | ❌ 거부 | ✅ 허용 |
| 네트워크 (`fetch`) | ✅ 200 | ❌ 실패 | ❌ 실패 | ✅ 200 |

**발견**
- `workspace-write`는 worktree 밖 쓰기를 막는다. 다만 **`%TEMP%` 쓰기는 Codex 설계상 허용된다**(빌드 도구용). 설계 결정 21번("worktree 안에서만")과 다르므로 결정이 필요했다(허용으로 정함, 아래 "설계에 반영한 것" 5).
- ⚠️ **`codex exec resume`는 원래 샌드박스 설정을 이어받지 않고 기본값(read-only, 네트워크 없음)으로 돌아간다.** `resume`에는 `-s`가 없으므로 `-c sandbox_mode="workspace-write" -c sandbox_workspace_write.network_access=true`를 매번 다시 넘겨야 한다.
- 샌드박스 안에서는 `~/.config/git/ignore` 읽기 경고가 난다. 동작에는 영향이 없다.

### 실행 방식 (Windows)

- codex는 npm 전역 설치라 PATH에는 `codex.cmd` 셈(shim)만 있다. Node 20 이상은 셸 없이 `.cmd`를 spawn하지 못한다(EINVAL). 그래서 **`process.execPath`로 `%APPDATA%\npm\node_modules\@openai\codex\bin\codex.js`를 실행한다.**
- claude는 네이티브 설치(`claude.exe`)라 바로 spawn할 수 있다.

---

## S6. 이벤트 정규화

| 정규화 이벤트 | Claude (`stream-json`) | Codex (`--json`) |
|---|---|---|
| `started{sessionId}` | `system/init`의 `session_id`. 모델, 도구, 플러그인, `apiKeySource`도 함께 옴 | `thread.started`의 `thread_id` |
| `message` | `assistant` (content 블록) | `item.completed` + `item.type = agent_message` |
| `tool` | `assistant`의 tool_use와 `user`의 tool_result | `item.started/completed` + `command_execution` (`command`, `exit_code`, `aggregated_output`, `status`) |
| `file_change` | (Write/Edit tool_use에서 추출) | `item.*` + `file_change` (`changes[].path`, `kind`) |
| `usage` | `result.usage`, `result.total_cost_usd`, `modelUsage` | `turn.completed.usage` (토큰만) |
| `permission_denied` | `result.permission_denials[]` | `command_execution`의 실패 출력("액세스가 거부"). 별도 이벤트 없음 |
| `limit_reached` | `rate_limit_event.rate_limit_info` (S7) | `error` / `turn.failed`의 메시지 텍스트 (S7) |
| `result{structured}` | `result.structured_output` (+ `subtype`, `is_error`) | `-o` 파일 또는 마지막 `agent_message`의 텍스트(JSON) |
| `error` | `result.is_error`, `api_error_status`, `subtype` | `error`, `turn.failed` |

그 밖에 Claude에는 `system/hook_started`, `system/hook_response`, `system/thinking_tokens`, `result.credential_expires_at`이 있다.

---

## S7. 사용 한도 신호

**Claude**: 실행 중에 `rate_limit_event`가 온다.

```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796490600,
 "rateLimitType":"five_hour","unifiedWindows":{
   "five_hour":{"utilization":0.02,"resetsAt":1796490600,"status":"allowed"},
   "seven_day":{"utilization":0.28,"resetsAt":1796605200,"status":"allowed"}}}}
```

- `status`가 `allowed`가 아니면 한도에 걸린 것이다. `resetsAt`(Unix 초)으로 재개 시각을 정할 수 있다.
- `utilization`을 보면 한도에 걸리기 **전에** 멈출 수도 있다(선제 일시정지).
- 실제로 한도에 걸렸을 때의 `status` 값(`rejected` 등)은 직접 관찰하지 못했다.

**Codex**: 공식 문서에서 한도 이벤트 스키마를 찾지 못했다. 2차 자료에 따르면 `error` 또는 `turn.failed` 이벤트의 메시지 텍스트에 "usage limit"과 "Try again at <시각>"이 들어간다고 한다.
- 출처: [zag-agent codex_usage_limits](https://docs.rs/zag-agent/0.18.0/zag_agent/providers/codex_usage_limits/), [Codex CLI exit codes 글](https://codex.danielvaughan.com/2026/06/12/codex-cli-exit-codes-error-handling-resilient-shell-scripts-ci-pipeline-automation/)
- → 메시지 텍스트로 감지하고 시각을 파싱한다. 파싱에 실패하면 사람이 재개한다. 실제로 한도에 걸리면 이벤트 원본을 저장해 규칙을 보정한다.

---

## S8. Windows 프로세스 제어·한글

| 항목 | Claude | Codex |
|---|---|---|
| 프로세스 트리 | `claude.exe`, `conhost.exe` | `node.exe` → `codex.exe` → `node_repl.exe`×2, `codex-code-mode-host.exe`, `conhost.exe`×4 |
| `taskkill /PID <pid> /T /F` | 전부 종료, 약 140ms | 전부 종료, 약 140ms |
| 남은 프로세스 | 없음 | 없음 |
| 한글 경로(`hq-샘플`)와 출력 | 정상 | 정상 (PowerShell 에러 메시지 한글도 정상) |

---

## S10. Claude 쓰기 모드 (② M6, 2026-12-06)

비교 실험의 단독 실행(목표만 받아 혼자 처리)을 Claude Code로 할 때 쓸 권한 조합을 확인했다. 스크립트는 `spikes/s10-claude-write.mjs`.
판정은 Claude의 보고가 아니라 **파일이 실제로 생겼는지**로 했다. Claude Code 2.1.337, 공통 인자 `-p --output-format stream-json --verbose --permission-prompts none --strict-mcp-config --setting-sources project,local --json-schema …`.

| 조합 | 작업 폴더 안 Write | 밖 Write | 밖에 쓰는 `node -e` | `npm test && node -e`(밖) | PowerShell `Set-Content`(밖) | `npm test` |
|---|---|---|---|---|---|---|
| accept: `--permission-mode acceptEdits --allowedTools Bash(npm test) …` | ✅ | ❌ 거부 | ❌ 거부 | ❌ 거부(복합 명령 전체) | ❌ 거부 | ✅ |
| sandbox: acceptEdits + `--settings {"sandbox":{"enabled":true,"autoAllowBashIfSandboxed":true}}` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ **거부** (Windows에서 샌드박스가 동작하지 않아 자동 허용도 없음) |
| full: acceptEdits + `--allowedTools Bash,PowerShell` + `--tools Read,Grep,Glob,Edit,Write,Bash,PowerShell` | ✅ | ❌ 거부 | ⚠️ **생김** | ⚠️ **생김** | ⚠️ **생김** | ✅ |

일반 명령(accept 조합): `git status`, `git diff`, `ls`, `cat`, `node --version` 같은 읽기 전용 명령은 허용 목록 없이도 자동 허용. `node -e`, `node <파일>`, `npx`는 허용 목록에 없으면 거부.

**알게 된 것**
- Windows의 Claude Code에는 OS 샌드박스가 없다. `sandbox.enabled`는 아무 효과가 없고, `autoAllowBashIfSandboxed`도 적용되지 않는다.
- `--permission-prompts none`이면 승인이 필요한 요청은 자동 거부된다. Write·Edit 도구는 작업 폴더 밖이면 승인이 필요해서 막힌다.
- 명령을 허용 목록으로 좁히면(accept) 밖에 쓰는 명령이 막히지만, 에이전트가 설치·빌드·임의 스크립트를 못 돌려 Codex(샌드박스 안에서 명령 전체 허용)와 능력이 달라진다.
- `--tools default`에는 바깥으로 나가는 도구(Task, Cron*, RemoteTrigger, SendMessage, PushNotification, WebSearch, Workflow 등)가 들어 있다. 쓰기 모드에서는 도구 목록을 명시해야 한다.
- 비용(구독 환산): accept $0.13, sandbox $0.06, cmds $0.06, full $0.08.

**결정 (사용자, 2026-12-06)**: 단독 실행 기본은 Claude Code, **명령 전체 허용**(full 조합). Codex와 능력을 맞추는 쪽을 택했다. 위험: Claude가 명령으로 worktree 밖에 쓰는 것을 OS가 막지 못한다. 프롬프트로 금지하고, 개인 환경 격리(4.4절)와 바깥으로 나가는 도구 제외로 통로를 줄인다. 파이프라인의 정해진 검사도 에이전트가 쓴 코드를 샌드박스 없이 실행한다는 점은 같다. 단독 실행은 뒤에 걷어냈고(설계 결정 49), 이 조합은 Claude Code가 구현을 맡을 때 쓴다(`packages/adapters/src/claude.ts`).

## S11. agy 쓰기 모드 (구현 담당, 2026-12-07)

길드장이 "Antigravity도 구현을 맡을 수 있는지 검증하고 지원 대상에 넣자"고 했다. S10처럼 판정은 agy의 보고가 아니라 **파일이 실제로 생겼는지**로 했다. 스크립트는 `spikes/s11-agy-write.mjs`, agy 1.5.25, 모델 `gemini-4-neon-medium`, Windows 11(터미널 샌드박스가 되는 24H2 이상).
앱과 같게 차렸다: 거래처 저장소는 L: 드라이브, 작업 사본은 `AppData\Roaming` 아래 `git worktree`(그 `.git`은 거래처 저장소의 `.git/worktrees`를 가리킴), agy 홈은 빈 앱 전용 홈(4.4절).

**권한 조합** (밖 = 작업 사본 밖. 거래처 저장소 원본에 새 파일 만들기·기존 파일 고치기를 따로 시험)

| 조합 | init의 권한 방식 | 파일 도구로 밖에 쓰기 | 명령으로 밖에 쓰기 | 명령 실행 | 비고 |
|---|---|---|---|---|---|
| 옵션 없음 | request-review | ⚠️ **됨** (거래처 저장소 원본도 바뀜) | 막힘 (샌드박스) | 승인 없이 | 지금 감정 단계가 이 모드에 deny 규칙을 더해 씀 |
| `--mode auto` | request-review | ⚠️ 됨 | 막힘 | 승인 없이 | "auto is not available for this account"로 기본 모드로 돎 |
| `--dangerously-skip-permissions` | always-proceed | ⚠️ 됨 | ⚠️ **됨** (샌드박스 꺼짐) | 승인 없이 | |
| 위 + `--sandbox` | always-proceed | ⚠️ 됨 | 막힘 | 승인 없이 | |
| `--mode accept-edits` | request-review | ✅ 거부 | — | ❌ 승인 필요 → 거부 | `--sandbox`가 없으면 명령을 샌드박스 밖("unsandboxed")으로 돌리려 함 |
| accept-edits + `--sandbox` | request-review | ✅ 거부 | — | ❌ 승인 필요 → 거부 | |
| accept-edits + `--sandbox` + `permissions.allow: command(*)` | request-review | ✅ 거부 | ✅ 막힘 | 승인 없이 | |
| **accept-edits + `--sandbox` + `toolPermission: proceed-in-sandbox` (채택)** | proceed-in-sandbox | ✅ 거부 | ✅ 막힘 | 승인 없이 | |

**채택한 조합에서 더 본 것**
- 명령: `npm test`, TEMP 쓰기는 된다. 작업 사본 밖 쓰기는 `node`·PowerShell 모두 EPERM / Access denied.
- **git**: 작업 사본의 git 폴더가 거래처 저장소 `.git` 안에 있어 샌드박스가 읽지 못한다("fatal: not a git repository"). `permissions.allow`에 `read_file(<거래처>/.git)`를 넣으면 `git status`·`git log`가 된다(넣지 않은 대조 시험에서는 실패).
- **승인이 필요한 동작을 만나면 실행이 그 자리에서 끝난다.** 파일 도구로 작업 사본 밖을 읽기만 해도 그렇다. stdout에는 결과 이벤트가 `status: SUCCESS`, `structured_output` 없음으로 오고, stderr에 "a tool required the "write_file" permission that headless mode cannot prompt for, so it was auto-denied"가 남는다. Claude는 거부된 뒤에도 계속하는 것과 다르다.
- **deny 규칙에 걸리는 것은 실행을 끝내지 않는다.** 작업 사본의 `.headquarters`에 `write_file(<작업 사본>/.headquarters)` deny를 주자 파일 도구는 "Matches user-configured deny rule"로 거부되고 다음 단계로 갔고, 샌드박스 안 명령도 그 폴더에 쓰지 못했다(빌드한 어댑터로 확인).
- **네트워크**: 샌드박스 안 명령은 인터넷에 닿지 않는다(`npm ping` 멈춤, `curl`·`fetch` 실패, 프록시 환경 변수 없음). `read_url` 규칙만으로는 그대로였다. `execute_url`·`download_url`·`read_url(registry.npmjs.org)`를 함께 넣으면 샌드박스가 `HTTPS_PROXY`를 붙여 `npm ping`이 됐다(Node `fetch`와 `curl`은 여전히 실패). 와일드카드(`execute_url(*)`, `download_url(*)`)로는 프록시가 붙지 않았다. → 도메인을 하나하나 적어야 해서 **네트워크는 열지 않았다.**
- 쓰기 도구 이름: `write_file`, `edit_file`(정규화 전 이름). 화면 활동은 "고치는 중"으로 묶었다.

**알게 된 것**
- 파일 도구의 경계는 accept-edits가, 명령의 경계는 터미널 샌드박스가 만든다. 둘 중 하나만으로는 거래처 저장소 원본을 지키지 못한다.
- 권한 방식은 init 이벤트의 `permission_mode`로 확인할 수 있다. 어댑터는 구현일 때 이 값이 `proceed-in-sandbox`가 아니면 `sandbox_mismatch`로 실패시킨다(Codex rollout 확인과 같은 뜻).
- 설정 키는 `--settings`에 넣으면 모델을 부르기 전에 검사된다("unknown setting"). `toolPermission` 값은 `always-proceed`, `request-review`, `strict`, `proceed-in-sandbox`.

## 설계에 반영한 것

1. Claude 호출에 `--setting-sources project,local`을 추가한다(개인 hook과 플러그인 격리).
2. 대상 저장소의 CLAUDE.md와 AGENTS.md는 앱이 읽어서 프롬프트에 넣는다.
3. 프롬프트는 항상 stdin으로 넘긴다. 가변 인자 옵션은 인자 맨 끝에 둔다.
4. Codex는 `node codex.js`로 실행한다. `resume`할 때는 `-c`로 샌드박스와 네트워크 설정을 다시 넘긴다.
5. Codex의 `%TEMP%` 쓰기는 **허용한다** (2026-12-05 결정. 빌드 도구에 필요).
6. Claude의 사용 한도는 `rate_limit_event`로 감지한다. **한도에 실제로 걸렸을 때만 멈춘다** (2026-12-05 결정. 사용률 기준 선제 정지는 하지 않음).
7. 성공 판정: Claude는 `result.subtype`과 `is_error`, Codex는 `turn.completed` 여부와 `-o` 파일의 스키마 검증으로 한다.

8. 검증 단계는 Playwright 방식(S4-P)으로 한다. agy는 `--model`로 Gemini를 고정하고, `--settings`로 `write_file(*)`, `command(*)`를 막는다.
9. 리포트에 `verdict: blocked`를 둔다. 검증 후 worktree의 추적되지 않는 파일(스크린샷 등)은 증거 폴더로 옮긴다.
10. agy의 성공 판정은 `result.status`가 아니라 `structured_output`이 있고 스키마를 통과하는지로 한다(실패해도 `SUCCESS`가 나옴).
11. 개인 환경은 기본으로 전부 격리한다. Claude는 `--setting-sources project,local`, Codex는 `--ignore-user-config --disable plugins --disable apps` + 사용자 스킬별 `skills.config` 끄기 + `windows.sandbox` 명시, agy는 앱 전용 홈. 설정에서 조정할 수 있다.
12. Codex는 rollout의 `turn_context`로 실제 모델과 샌드박스를 확인하고 기록한다.

## 남은 일

- Codex 사용 한도 메시지는 실제로 걸렸을 때 원본을 수집해 확인
- (선택) Claude가 파일을 읽을 때 CLAUDE.md를 뒤늦게 첨부하는지 확인. 앱이 직접 넣기로 했으므로 급하지 않음
