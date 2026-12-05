# 기술 검증 결과 (①)

> 날짜: 2026-12-05
> 환경: Windows 11, Node v22.19.0, Claude Code 2.1.337 (Max 구독), codex-cli 0.172.0 (ChatGPT 로그인)
> agy(Antigravity CLI)는 아직 설치하지 않아서 S1, S4, S5는 보류

## 요약

| ID | 항목 | 결과 |
|---|---|---|
| S1 | agy 설치·로그인·약관 | ⏸ 보류 (사용자 설치 필요) |
| S2 | Claude 설계 단계 | ✅ 통과. 개인 설정 격리 방법과 CLAUDE.md 처리 방침 확정 |
| S3 | Codex 구현 단계 | ✅ 통과. ⚠️ `resume`할 때 샌드박스 설정을 다시 넘겨야 함 |
| S4 | agy 무인 브라우저 검증 | ⏸ 보류 |
| S5 | agy 읽기 전용 | ⏸ 보류 |
| S6 | 이벤트 정규화 | ✅ 두 CLI의 이벤트 대응표 작성 |
| S7 | 사용 한도 신호 | 🟡 Claude는 구조화된 값으로 확인. Codex는 메시지 텍스트를 파싱해야 함(직접 관찰 못 함) |
| S8 | Windows 프로세스 제어·한글 | ✅ 통과 |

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
```

샘플 과제: 장바구니 모듈에 할인 쿠폰 기능 추가 (정액·정률, 장바구니당 1개, 총액 0원 하한)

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
- `workspace-write`는 worktree 밖 쓰기를 막는다. 다만 **`%TEMP%` 쓰기는 Codex 설계상 허용된다**(빌드 도구용). 설계 결정 21번("worktree 안에서만")과 다르므로 결정이 필요하다.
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

## 설계에 반영할 것

1. Claude 호출에 `--setting-sources project,local`을 추가한다(개인 hook과 플러그인 격리).
2. 대상 저장소의 CLAUDE.md와 AGENTS.md는 앱이 읽어서 프롬프트에 넣는다.
3. 프롬프트는 항상 stdin으로 넘긴다. 가변 인자 옵션은 인자 맨 끝에 둔다.
4. Codex는 `node codex.js`로 실행한다. `resume`할 때는 `-c`로 샌드박스와 네트워크 설정을 다시 넘긴다.
5. Codex의 `%TEMP%` 쓰기는 **허용한다** (2026-12-05 결정. 빌드 도구에 필요).
6. Claude의 사용 한도는 `rate_limit_event`로 감지한다. **한도에 실제로 걸렸을 때만 멈춘다** (2026-12-05 결정. 사용률 기준 선제 정지는 하지 않음).
7. 성공 판정: Claude는 `result.subtype`과 `is_error`, Codex는 `turn.completed` 여부와 `-o` 파일의 스키마 검증으로 한다.

## 남은 일

- S1, S4, S5: agy 설치 후 진행
- Codex 사용 한도 메시지는 실제로 걸렸을 때 원본을 수집해 확인
- (선택) Claude가 파일을 읽을 때 CLAUDE.md를 뒤늦게 첨부하는지 확인. 앱이 직접 넣기로 했으므로 급하지 않음
