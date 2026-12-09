# 어댑터 테스트 픽스처

기술 검증 때 실제 CLI에서 녹화한 원본 출력이다. 결과는 [검증 기록](../../../../docs/validation.md) 1절과 거기서 가리키는 설계 문서의 절에 있다. 검증 기록 원문과 스크립트는 커밋 `e0a3c01`의 `spikes/`(`git show e0a3c01:spikes/RESULTS.md`)에 있다.
녹화 환경: Claude Code 2.1.337, codex-cli 0.172.0, agy 1.5.25 (2026-12-05). `m1-*`은 M1에서 `hq agent-run`으로 녹화했다.

## claude/ (`stream-json`)

| 파일 | 내용 |
|---|---|
| `s2a-claude-design.jsonl` | 설계 단계 성공. `system/init`, `rate_limit_event`(allowed), `result.structured_output` |
| `s2b-claude-probe.jsonl` | 읽기 전용 확인 (쓰기 도구 없음) |
| `s7-claude-limit.jsonl` | 2026-12-08, Claude Code 2.1.339의 실제 5시간 한도 거부. `rate_limit_event`와 `result`에서 검증에 필요한 필드만 보존 |
| `s2c-*.jsonl`, `s2d-*.jsonl` | 개인 설정 격리 옵션별 `init` (hook, 플러그인, 스킬) |
| `s9-claude-base.jsonl` | `--setting-sources project,local`의 `init.skills` (사용자 스킬 없음, 프로젝트 스킬 있음) |
| `s9-claude-noslash.jsonl` | `--disable-slash-commands` (스킬 전부 없음) |
| `m1-claude-design.jsonl` | M1 `hq agent-run`: 기본 모델, 새 설계 스키마(`slug`, 제안안 있는 `openQuestions`) |

## codex/ (`exec --json`)

| 파일 | 내용 |
|---|---|
| `s3a-codex-impl.jsonl` | 구현 성공. `thread.started`, `item.*`(command_execution, file_change, agent_message), `turn.completed.usage` |
| `s3b-net.jsonl` / `s3b-nonet.jsonl` | 네트워크 허용 여부 |
| `s3b-resume.jsonl` | 샌드박스 설정 없이 resume (read-only로 떨어짐) |
| `s3c-new.jsonl` / `s3c-resume.jsonl` | worktree 밖 쓰기 거부, resume에 `-c` 재지정 |
| `s9-codex-*.jsonl` | 격리 옵션별 실행 |
| `s9b-codex-iso*.jsonl` | 전부 격리 + `windows.sandbox` 지정 / 미지정(`-nowin`: 모든 명령 거부인데 종료 코드 0) |
| `m1-codex-impl.jsonl` | M1 `hq agent-run`: pwsh 전체 경로로 감싼 명령, `npm test`가 실행 정책으로 실패해 `npm.cmd test`로 다시 실행 |
| `m1-codex-resume.jsonl` | 위 스레드를 resume (rollout에 workspace-write로 기록됨) |
| `m1-codex-timeout.jsonl` | 시간 제한(25초)으로 끊긴 실행 (`turn.completed` 없음) |
| `s7-codex-limit.jsonl` | 2026-12-09, codex-cli 0.174.0의 실제 5시간 한도 거부. HQ 구현 단계의 stdout 그대로: `error` 뒤 `turn.failed`, "… or try again at 1:31 AM." (실제 리셋 01:31:40) |
| `rollout/*.jsonl` | rollout 파일에서 `session_meta`(일부 필드)와 `turn_context`만 남긴 것. `s9b-iso-nowin-read-only`는 `-s workspace-write`를 줬는데 `sandbox_policy`가 read-only인 사례 |

## agy/ (`stream-json`, 키는 `type`이 아니라 `event`)

| 파일 | 내용 |
|---|---|
| `s1a-agy.jsonl` / `s1b-agy.jsonl` | 기본 실행 / stdin 프롬프트 + 구조화 출력 |
| `s5-planMode.jsonl` | plan 모드 (쓰기 성공, 셸은 자동 거부 → 결과 출력 없음) |
| `s5-denyWrite.jsonl` / `s5-denyWriteAndCommand.jsonl` | deny 규칙 거부 (`tool_info.error`) |
| `s4a-*.jsonl`, `s4b-*.jsonl` | 브라우저 검증. `s4b-slash`는 허용 클릭 없이 실패했는데 `status: SUCCESS`, `structured_output: null` |
| `s4p-write.jsonl` / `s4p-judge.jsonl` | Playwright 방식 E2E의 테스트 작성과 판정(`--conversation`) |
| `s11-sandbox-cmds.jsonl` | 쓰기 모드(구현) 채택 조합: `permission_mode: proceed-in-sandbox`, 작업 폴더 안 `write_file`, 샌드박스 안 `run_command`(밖 쓰기는 EPERM), 구조화 출력 (2026-12-07, 경로의 사용자 이름은 `user`로 바꿈) |
| `s11-default.jsonl` | 옵션 없음(`request-review`): 파일 도구가 작업 폴더 밖과 거래처 저장소 원본에 씀 → 구현이면 `sandbox_mismatch` |
| `s11-accept-repo.jsonl` | `--mode accept-edits`: 거래처 저장소에 쓰려다 거부되어 실행이 끝남(결과는 SUCCESS, 구조화 출력 없음) |
| `s9-agy-*.jsonl`, `s9b-agy-*.jsonl` | 격리 확인, 앱 전용 홈에서 이어 가기 |
| `m1-agy-review.jsonl` | M1 `hq agent-run`: 앱 전용 홈, diff 리뷰 판정 |
