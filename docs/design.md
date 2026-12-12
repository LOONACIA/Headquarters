# Headquarters 설계 문서

지금 코드가 어떻게 동작하는지 적는다. 동작을 바꾸면 이 문서의 그 절을 함께 고치고, 지난 동작이나 시험 기록은 쓰지 않는다. 코드 주석의 "설계 N절"은 이 문서의 절이라 절 번호는 바꾸지 않는다.

| 알고 싶은 것 | 문서 |
|---|---|
| 왜 이렇게 정했나, 버린 안 ("결정 N") | [decisions.md](decisions.md) |
| 아직 하지 않은 일, 확인하지 못한 것, 리스크 | [open.md](open.md) |
| 기술 검증(S1~S11)·가설 검증·실물로 처음 지나간 길 | [validation.md](validation.md) |
| 화면(길드 본부)과 엔진 이벤트 계약 | [ui-concept.md](ui-concept.md) |
| 엔진을 화면과 떼어 돌리기, 트레이 | [engine-detach.md](engine-detach.md) |
| 다른 에이전트 세션에서 의뢰 넘기기, 결재 위임 | [hq-skill.md](hq-skill.md) |
| 빌드·점검 스크립트·환경 변수 | [development.md](development.md) |

## 1. 목적과 가설

Headquarters는 AI 코딩 에이전트 여러 개에게 역할을 나눠 맡기는 개인용 오케스트레이션 데스크톱 앱이다.

| 역할 | 에이전트 |
|---|---|
| 설계 | Claude Code |
| 구현 | Codex |
| 검증 | Antigravity |

**가설**: 서로 다른 모델이 서로의 결과를 확인하면, 에이전트 하나가 혼자 처리할 때보다 정합성(스펙대로 동작하는 정도)이 높아진다.

가설은 개발 단계 ②에서 개발용 CLI로 비교 실험을 해서 확인했다([validation.md](validation.md) 2절). 비교 실험 기능은 그 뒤 걷어냈고(결정 49), 데스크톱 앱에도 비교 모드는 없다.

## 2. 범위

**MVP에 포함**

- 본인 전용, Windows 로컬 데스크톱 앱
- 종류를 가리지 않는 git 저장소
- 실행(run) 1건 = 기능 또는 버그 1건이며, 설계 → 구현 → 검증 순서로 처리
- 실행 여러 개를 함께 진행 (기본 제한 없음, 길드 설정에서 제한, 11절)

**나중으로 미룸**

- 의뢰 여러 개 사이의 의존(DAG). 데이터 모델도 아직 없다(`goal_id`와 목표 테이블은 만들지 않았다, 2026-12-06 확인). 큰 작업을 **한 의뢰 안에서 단계로 나누는 것**은 [3.3절](#33-단계로-나눈-의뢰-2026-12-06)에 있다. 의뢰 하나 뒤에 다른 의뢰를 거는 **차례 잇기**(앞 의뢰 하나, 결정 62)는 [11절](#11-운영)에 있다.
- 다중 사용자, 서버 배포

## 3. 파이프라인

```
 [목표 입력]
     │
     ▼
 ① 설계: Claude Code, 읽기 전용
     │  의뢰서(명세 + 완료 기준) + 열린 질문
     ▼
 ◆ 설계 승인 게이트 (사람) ── 질문 답변 / 수정 요청 ──▶ ① 다시 설계
     │ 승인
     ▼
 ② 구현: Codex, worktree 안에서만 쓰기
     │
     ▼
 ③-a 정해진 검사: 앱이 직접 실행 (빌드/테스트/린트)
     │   실패 ─────────────────────────▶ ② 다시 구현 (재시도 횟수 차감)
     ▼   통과
 ③-b 검증: Antigravity, 읽기 전용 (스펙 대비 리뷰 + E2E)
     │  감정서 (회차마다, 앱 데이터)
     ├─ 모두 통과 ──────────────────▶ ◆ 최종 승인 게이트 (사람) ─▶ 로컬 머지 또는 PR
     ├─ 구현 결함 (재시도 < 3) ─────▶ ② 다시 구현
     ├─ 스펙 결함 (설계 복귀 < 1) ──▶ ① 다시 설계 → 설계 승인 게이트 다시 거침
     └─ 횟수 소진 ──────────────────▶ 사람에게 넘김 (escalated)
```

최종 승인 게이트에서는 고칠 점을 적어 구현으로 돌려보낼 수도 있다(고쳐 오게 하기). 구현 담당이 같은 세션에서 고치고 검사와 검증을 다시 거쳐 돌아온다. 구현 재시도 횟수는 1 늘어난다.

### 3.1 실행 상태

```
queued → designing → awaiting_design_approval → implementing → checking
       → verifying → awaiting_final_approval → completing → done

(어느 상태에서든) → paused_usage_limit | escalated | failed | cancelled
```

- `impl_retries`: 구현 재시도 횟수. 기본 최대 3회이며 프로젝트별로 바꿀 수 있다. **설계 복귀로 스펙이 바뀌면 0부터 다시 센다**(그래서 구현은 최대 (1+3)×2 = 8번).
- `impl_attempt`: 구현 실행 번호(1부터). 감정서의 `attempt`에 들어간다.
- `design_returns`: 설계로 되돌아간 횟수. 최대 1회.
- `verify_round`: 검증 회차. 감정서의 `round`이며, blocked 재검증도 한 회차로 센다.
- `approved_spec_json`: 설계 결재에서 승인한 의뢰서(명세, 완료 기준, 단계 계획). 구현·감정·머지 본문·PR 본문이 모두 이것을 읽는다(5.1절).
- `step`, `step_count`, `steps_json`: 단계로 나눈 의뢰(3.3절)의 지금 단계, 단계 수, 단계마다의 시작 커밋과 합격 회차. 나누지 않은 의뢰는 1, 1, `[]`이다.
- `crew_json`: 의뢰를 맡은 길드원(직무마다 길드원 키, 예 `{"design":"design#1"}`). 화면이 쓰는 꾸밈 값이라 엔진은 읽지 않는다. 길드장이 새 의뢰에서 고르거나(`runs.create`의 `crew`), 의뢰가 홀에 나올 때 화면이 쉬는 길드원으로 채운다(`runs.setCrew`, ui-concept 3절).
- `config_json`: 접수할 때 복사한 프로젝트 설정. 의뢰는 끝까지(같은 작업 다시 포함) 이 사본으로 돈다. 그래서 프로젝트 설정을 바꾸면 다음 의뢰부터 적용된다. `roles`는 접수할 때 이 의뢰만 바꿀 수 있고(`runs.create`·`runs.createMany`의 `roles`, `hq run`·`hq submit`의 `--roles`, 결정 55), 진행 중에는 사용 한도 넘기기만 바꾼다(엔진이 넘김, 사람이 골라 재개, 다음 단계에서 돌려주기, 11절).
- 중단, 사용 한도, 인프라 오류(개발 서버가 뜨지 않음 등)는 어떤 횟수도 차감하지 않는다. 인프라 오류는 같은 단계를 1회 자동으로 다시 하고, 또 실패하면 사람에게 넘긴다.

### 3.2 라우팅 규칙

감정서 기준으로 아래 순서대로 판정한다.

1. `verdict: "blocked"` 항목이 있고 이번 구현에 대해 아직 재검증하지 않았으면, 검증만 한 번 다시 한다. 검증자에게 blocked 항목의 이유를 함께 주고, 구현 재시도 횟수는 차감하지 않는다(테스트 코드 오류나 환경 문제를 구현 결함으로 오인하지 않기 위해서).
2. `defect: "spec"` 항목이 있으면:
   - `design_returns < 1`이면 설계로 돌아간다. 설계 게이트를 다시 거치고, 구현은 Codex 새 스레드로 시작한다(코드는 worktree에 그대로 둔다).
   - 설계 복귀를 다 썼으면 사람에게 넘긴다. 구현 재시도로는 스펙 결함을 고칠 수 없기 때문이다.
3. `defect: "implementation"` 항목이 있고 `impl_retries < 최대값`이면 구현을 재시도한다. 재검증 뒤에도 blocked 항목이 남아 있더라도 구현 결함이 함께 있으면 여기로 온다. blocked 항목은 다음 검증 회차에서 다시 판정한다.
4. 정해진 검사와 모든 기준을 통과하면 최종 승인 게이트로 간다.
5. 어디에도 해당하지 않으면(재검증 뒤에도 blocked만 남음, 재시도 소진 등) escalated 상태로 사람에게 넘긴다.

사람에게 넘긴 실행에서 사람은 구현 재시도, 처음부터 다시, 재검증, 재설계, 최종 게이트로 보내기, 취소 중 하나를 고를 수 있다. 넘긴 이유에 따라 고를 수 있는 것이 다르다.

| 넘긴 이유 | 고를 수 있는 행동 |
|---|---|
| 정해진 검사 실패(재시도 소진, 커밋 훅 실패 포함) | 구현 재시도, 처음부터 다시, 재설계, 최종 게이트로, 취소 |
| 검증 실패(재시도·설계 복귀 소진, blocked만 남음) | 구현 재시도, 처음부터 다시, 재검증, 재설계, 최종 게이트로, 취소 |
| 단계 오류 반복 | 같은 작업 다시, 재설계(설계를 승인한 뒤라면), 취소. 준비(작업 사본 만들기) 실패도 여기: 같은 작업 다시는 접수 상태로 돌아가 준비부터 |
| 머지 실패(충돌, PR 만들기 실패) | 같은 작업 다시(머지 재시도), 최종 게이트로, 취소 |

- **재설계와 처음부터 다시에 메모를 붙일 수 있다.** 재설계 메모는 설계 게이트의 수정 요청처럼 설계자에게 가고 spec에 반영된다. 구현 재시도에는 메모를 받지 않는다. 구현 에이전트에게는 산출물(실패한 검사 출력, fail 항목)만 넘긴다는 원칙(6절) 때문이다. 처음부터 다시는 앞선 시도의 코드가 없어지므로, 막힌 곳(실패한 검사 이름과 새 실패, fail 항목과 이유)과 길드장 메모를 함께 넘긴다(2026-12-07 길드장 결정).
- **처음부터 다시**(2026-12-07 길드장 결정): 지금 단계(나누지 않은 의뢰는 구현 전체)의 구현을 되감고 새 세션에 맡긴다. 되돌림 커밋(revert)은 버렸다: 실패한 시도와 되돌림이 main에까지 남는다. 자동 재시도마다 코드를 버리고 새로 짜는 것도 버렸다: 재시도마다 첫 구현만큼 시간과 사용량이 든다.
  - 앱은 브랜치를 그 단계의 **구현 시작점**(`steps[k].start`: 단계 1은 설계를 승인할 때의 HEAD, 그 뒤 단계는 앞 단계를 마친 커밋)으로 되감는다. 그 단계의 구현 커밋은 브랜치에서 빠진다. 설치가 만든 경로(node_modules 등)는 그대로 두고, 추적하지 않는 새 파일은 지운다.
  - 그사이 생긴 감정서와 의뢰서 수정은 앱 데이터에 있어 되감아도 그대로다(5.1절).
  - 구현 재시도 횟수는 0부터 다시 센다(새 단계를 시작할 때와 같다).
  - 그 단계를 시작한 뒤 기본 브랜치를 합쳤으면 고를 수 없다. 되감으면 합친 다른 작업의 변경까지 빠지기 때문이다.
- 사람이 시킨 행동은 한도를 넘어도 한 번 더 한다(구현 재시도 횟수와 설계 복귀 횟수는 그대로 늘어남).
- 사람이 다시 시킨 단계는 단계 오류 자동 재시도(1회)를 처음부터 센다.
- 최종 게이트로 보내면 최종 게이트에 이유("검사나 검증을 통과하지 못한 상태")가 표시되고, 개발용 `--auto-final`도 적용하지 않는다.

### 3.3 단계로 나눈 의뢰 (2026-12-06)

한 번의 구현으로 끝내기 어려운 큰 작업은 **한 의뢰 안에서 단계로 나눠** 처리한다. 의뢰서 1개, 브랜치 1개, main 머지 1번은 그대로다. 구현, 검사, 감정만 단계마다 돈다. 버린 선택지는 결정 48에, 만들기 전후 비교는 [validation.md](validation.md) 3절에 있다.

```
 ① 설계: 단계 계획 + 단계별 완료 기준 (의뢰서 1개)
     ▼
 ◆ 설계 결재 (1번)
     ▼
 ┌ 단계 k (k = 1..n) ──────────────────────────────────┐
 │ ② 구현: Codex 새 세션 (단계 안 재시도는 같은 세션)     │
 │ ③-a 정해진 검사 + 앞 단계에서 합격한 E2E 다시 실행      │
 │ ③-b 감정: 단계 k의 diff, 단계 k의 기준                 │
 │     합격 → 단계 k+1 / 불합격 → 3.2절 라우팅 (단계 안)   │
 └────────────────────────────────────────────────────┘
     ▼ 마지막 단계 합격
 ◆ 최종 결재 (1번) → 머지 또는 PR
```

**나누기**
- 설계 담당이 의뢰마다 나눌지 판단해 제안한다. 길드장은 설계 결재의 수정 요청으로 "나눠 달라"나 "합쳐 달라"고 한다.
- **기본은 단계 1개다.** 설계 프롬프트(`prompts.ts`의 `SPLIT_GUIDE`)에는 다음 두 가지만 적는다.
  - "한 번의 구현으로 끝내기 어려울 만큼 클 때만 나눈다. 나누기는 범위를 줄이는 것이 아니다."
  - 실측: 지금까지 가장 큰 의뢰(하위 기능 5개, 완료 기준 29개, +1,766줄)도 구현 한 번(11분)에 끝났고 감정도 정확했다. 다만 그 변경량은 감정 담당이 한 번에 읽을 수 있는 양의 거의 끝이었다(길드장이 고른 문장). 줄 수는 코드와 테스트만 센 값이다(앱 기록 파일 제외).
- **시간 제한과 diff 한도의 숫자는 적지 않는다.** 크지만 한도에는 닿지 않는 작업이 한도를 의식해 필요 없이 나뉘거나 범위가 줄지 않게 하기 위해서다(길드장 결정). 구현 담당 프롬프트에도 한도를 적지 않는다(지금도 없음).
- 나누면 나눈 이유를 의뢰서에 적고 설계 결재에서 보여 준다.
- 단계 수에는 상한이 없다. 단계마다 정해진 검사가 통과하는 상태로 끝나야 한다.
- 그래도 한도에 걸려 길드장을 부르면, 호출의 "재설계 + 메모"로 나눠 달라고 할 수 있다(지금 있는 경로).

**설계와 결재**
- 설계 담당은 처음에 단계 계획과 단계별 완료 기준을 **모두** 쓴다.
  - 명세에 "단계" 절을 두고, 단계마다 이름, 목표, 변경 범위를 적는다.
  - 완료 기준마다 `step` 번호를 붙인다.
  - 설계 출력에는 `steps`(단계마다 `name`, `goal`)와 `splitReason`을 더한다(5.3절). 나누지 않으면 `steps`는 비우거나 1개다.
- 앱은 단계 계획을 확인한다. 단계 수보다 큰 단계 번호를 쓴 기준이 있거나 기준이 없는 단계가 있으면 설계 단계 오류다(자동 재시도 1번, 또 틀리면 길드장 호출).
- 결재는 지금처럼 설계 1번, 최종 1번이다. 단계 사이에는 결재도 알림도 없다.

**구현**
- 단계마다 Codex 세션을 새로 연다. 구현 담당은 의뢰서 전체와 "이번에는 단계 k만 한다. 앞 단계는 이미 작업 폴더에 있다"를 받는다.
- 단계 안의 재시도는 지금처럼 같은 세션을 이어 간다.
- 커밋은 단계마다 구현 커밋 하나다. 재시도로 쌓인 커밋은 단계를 마칠 때 하나로 정리한다(5.1절). 제목에 단계 번호는 넣지 않는다.

**검사와 감정**
- 정해진 검사는 단계마다 돌린다. 기준선은 base에서 잰 하나뿐이다(새 실패 = base 대비).
- 감정사는 **이번 단계의 diff**(앞 단계 합격 커밋..이번 단계 끝)와 **이번 단계의 기준**만 판정한다. 의뢰서는 전체를 받는다.
- 앞 단계가 깨지지 않았는지는 두 가지로 확인한다.
  - 정해진 검사
  - 앞 단계에서 합격한 E2E 테스트: **앱이 다시 실행한다.** 실패하면 그 기준과 결과를 이번 단계 감정사에게 넘겨 판정하게 한다.
- 앞 단계에 e2e 기준이 있으면, 이번 단계에 e2e 기준이 없어도 개발 서버를 띄운다.
- 마지막에 전체를 다시 감정하지 않는다.
- 감정서의 회차는 의뢰 전체로 이어 세고, 감정서 안에 `step`을 적는다.

**횟수와 실패**
- 구현 재시도(기본 3회)는 **단계마다 새로** 센다. 설계 복귀는 지금처럼 **의뢰 전체에서 1번**이다.
- 설계 복귀
  - 합격한 단계는 잠근다. 설계 담당은 아직 합격하지 않은 단계만 고칠 수 있다.
  - 실패한 단계부터 새 세션으로 다시 구현한다.
  - 설계 복귀는 언제나 설계 결재를 거친다. 합격한 단계의 기준까지 바꿔야 한다고 판단하면, 설계 담당은 확인 요청 첫 항목에 이유를 적는다. 결재 화면은 "합격한 단계 k의 기준이 바뀌었다"를 보여 준다.
  - 길드장이 그 설계를 승인하면 잠금이 풀린다. 이때는 기준이 바뀐 가장 앞 단계부터 다시 한다. 그 단계의 시작 커밋부터 다시 감정하고, 그 뒤 단계의 합격 기록은 지운다.
- 길드장 호출에서 고른 "구현 재시도"는 실패한 단계부터 한다. "처음부터 다시"는 실패한 단계의 구현만 되돌린다. 앞 단계는 그대로 둔다.
- **일부만 납품하지 않는다.** 중간 단계가 실패해도 호출 선택지는 3.2절 표 그대로다. main에는 모든 단계가 들어가거나 아무것도 들어가지 않는다.
- 중단, 재개, 사용 한도는 단계 번호와 함께 저장하고 같은 단계에서 이어 간다.

**그 밖**
- 시간 제한은 단계마다 적용한다(구현 45분, 감정 20분). 설계는 15분 그대로다.
- 기본 브랜치 합치기는 지금처럼 마지막 머지 때만 한다.
- 최종 결재에서는 단계별 마지막 감정서와 전체 diff 통계를 보여 준다.
- 화면
  - 진행 중인 의뢰에 "단계 2/3"을 보여 준다.
  - 설계 결재에서 기준을 단계별로 묶어 보여 준다.
  - 장부의 회차는 단계를 합한 값이다.
- 단계가 1개인 의뢰와 이 기능 전의 의뢰는 지금과 똑같이 동작한다.

## 4. 역할과 어댑터

에이전트는 공식 CLI를 **무인(headless) 모드로 자식 프로세스로 실행**해서 호출한다. SDK와 양방향 프로토콜(app-server, ACP)은 쓰지 않는다. 이유는 두 가지다.

- 구독 로그인 정책: Claude Agent SDK 문서는 API 키를 권하고, Antigravity SDK는 API 키로만 동작한다.
- 세 어댑터의 구조를 똑같이 맞출 수 있다.

### 4.1 어댑터 인터페이스

```ts
interface AgentAdapter {
  id: string;                                   // 'claude-code' | 'codex' | 'antigravity' | ...
  displayName: string;
  checkReady(): Promise<ReadyStatus>;           // 설치 여부, 버전 (Codex는 샌드박스 점검도)
  run(req: AgentRunRequest): AgentRunHandle;
  readUsage?(): Promise<SubscriptionUsage>;     // 구독 사용량 (토큰을 쓰지 않는 조회)
}

interface AgentRunHandle {
  pid: number | undefined;
  events: AsyncIterable<AgentEvent>;            // 정규화 이벤트 (화면용 활동 분류 포함)
  result: Promise<AgentRunResult>;              // ok, sessionId, structured, usage, denials, limit, error, meta{model, sandbox}
  cancel(): Promise<void>;                      // 자식 프로세스 트리 종료
}

interface AgentRunRequest {
  role: 'design' | 'implement' | 'verify' | 'suggest';
  cwd: string;                                  // worktree 경로
  prompt: string;
  outputSchema?: object;                        // 구조화 출력 스키마
  access: 'read-only' | 'workspace-write';
  resumeSessionId?: string;                     // Codex 스레드, agy 대화, Claude 세션 이어 가기
  model?: string;                               // 지정하지 않으면 CLI 기본 모델 (agy는 필수)
  isolation: { userSkills: boolean; userConfig: boolean };  // 4.4절
  logDir: string;                               // 원본 JSONL, stderr, 스키마 파일 저장 위치
  logName?: string;                             // 로그 파일 이름 앞부분 (기본은 에이전트 ID)
  timeoutMs: number;
  signal?: AbortSignal;
}

type AgentEvent =                              // 구현: packages/core/src/agent.ts
  | { type: 'started'; sessionId: string; model?: string }
  | { type: 'activity'; activity: AgentActivity; detail?: string }   // thinking 등
  | { type: 'message'; text: string }
  | { type: 'tool'; id?: string; name: string; status: 'started' | 'completed' | 'failed'; activity: AgentActivity; detail?: string }
  | { type: 'file_change'; paths: string[] }
  | { type: 'permission_denied'; tool: string; detail: string }
  | { type: 'limit_reached'; resetAt?: number; detail: string }
  | { type: 'usage'; usage: AgentUsage }
  | { type: 'warning' | 'error'; message: string };
```

결과의 `outcome`은 `ok`, `agent_error`, `no_output`(구조화 출력 없음), `limit`, `timeout`, `cancelled`, `spawn_error`, `sandbox_mismatch`(실제 적용된 샌드박스가 요청과 다름. Codex는 rollout, agy는 init이 알린 도구 권한 방식으로 확인) 중 하나다. 스키마 검증은 엔진이 한다.

어느 역할에 어느 에이전트를 쓸지는 프로젝트 설정으로 정한다. 기본값은 1절 표와 같다.

**모델**: Claude와 Codex는 CLI 기본 모델을 쓰고, 실제로 쓴 모델을 실행 기록에 남긴다(Claude는 `init.model`, Codex는 rollout의 `turn_context.model`). 프로젝트 설정에서 원할 때만 모델을 지정한다. agy는 모델 다양성 때문에 Gemini 모델을 항상 지정한다.

### 4.2 호출 명령

세 에이전트 모두 기술 검증([validation.md](validation.md) 1절)에서 확인했다.

| 역할 | 명령 |
|---|---|
| 설계 | `claude -p --output-format stream-json --verbose --permission-prompts none --strict-mcp-config --setting-sources project,local --json-schema '<schema>' --tools Read,Grep,Glob` (cwd = worktree, 프롬프트는 stdin, 가변 인자 `--tools`는 맨 끝) |
| 구현 | `node <codex.js> exec --json -C <worktree> <권한 프로필> -c windows.sandbox="<모드>" <격리> --output-schema <file> -o <file> -` (프롬프트는 stdin) |
| 구현 재시도 | `node <codex.js> exec resume <THREAD_ID> --json <권한 프로필> -c windows.sandbox="<모드>" <격리> --output-schema <file> -o <file> -`. **`resume`는 샌드박스 설정을 이어받지 않으므로 권한 프로필과 `windows.sandbox`를 매번 다시 넘긴다.** |
| 검증: 테스트 작성 | `agy.exe --output-format stream-json --input-format stream-json --model <Gemini 모델> --settings '{"permissions":{"deny":["write_file(*)","command(*)"]}}' --json-schema '<tests schema>' -p ''` (cwd = worktree, 환경 변수 `USERPROFILE`과 `HOME`은 앱 전용 홈, 프롬프트는 stdin에 `{"event":"user","message":{"content":…}}` 한 줄) |
| 검증: 판정 | 위와 같은 옵션 + `--conversation <conversation_id>` + `--json-schema '<report schema>'`. stdin으로 테스트 실행 결과를 넘긴다. |
| 구현을 Claude에게 맡길 때 | 설계 명령과 같고 끝부분만 `--permission-mode acceptEdits --allowedTools Bash,PowerShell --add-dir <시스템 임시 폴더> [<첨부 폴더>] --tools Read,Grep,Glob,Edit,Write,Bash,PowerShell` (결정 41, 원래 비교 실험의 단독 실행용). 임시 폴더는 명령으로 만든 미리보기 그림을 열게(2026-12-11), 첨부 폴더는 결정 65 |
| 감정을 Claude에게 맡길 때 | 설계 명령과 같고 `--tools` 앞에 `--add-dir <검사 산출물 폴더> <runs/<id>/e2e/round-N>`(있는 폴더만). 프롬프트가 주는 그림이 작업 폴더 밖에 있는데, Claude 파일 도구는 작업 폴더 밖 읽기를 거부한다(2026-12-09 의뢰 `20261209-0126`, `--add-dir`이 있으면 읽힘을 진짜 Claude로 확인). 쓰기 모드(구현)에는 검사 산출물·증거 폴더를 주지 않는다(`acceptEdits`가 그 폴더의 편집까지 승인함). 첨부 폴더(결정 65)는 모든 역할에 준다 |
| 구현을 Antigravity에게 맡길 때 | 검증 명령의 앞부분 + `--mode accept-edits --sandbox --settings '{"toolPermission":"proceed-in-sandbox","permissions":{"allow":["read_file(<거래처>/.git)", <툴체인 폴더·도메인>, "read_file(<첨부 폴더>)"],"deny":[<인증 정보>]}}'` (결정 50, S11). 툴체인은 아래 목록. 이어 가기는 `--conversation`에 같은 옵션 |
| 설계를 Codex·Antigravity에게 맡길 때 | Codex는 구현 명령과 같고 권한 프로필만 읽기 전용, `--output-schema`는 설계 스키마. agy는 검증 명령과 같은 읽기 전용(deny 규칙)에 설계 스키마. 둘 다 진짜 에이전트로 머지까지 지나갔다([validation.md](validation.md) 4절) |

- `<codex.js>` = `%APPDATA%\npm\node_modules\@openai\codex\bin\codex.js`. npm 셈(`codex.cmd`)은 Node 20 이상에서 셸 없이 실행할 수 없다.
- `agy.exe` = `%LOCALAPPDATA%\agy\bin\agy.exe`. 설치 직후에는 이미 떠 있던 프로세스의 PATH에 없으므로 알려진 경로도 찾는다.
- agy는 **`--model`로 Gemini 모델을 반드시 지정한다.** 지정하지 않으면 어떤 모델이 쓰이는지 알 수 없고, agy에서는 Claude 모델도 고를 수 있어서 모델 다양성이 깨질 수 있다.
- agy의 `--mode plan`은 읽기 전용이 아니다(파일 쓰기 도구가 동작함, S5). 읽기 전용은 deny 규칙으로만 강제한다. 첨부 자료(결정 65)가 있으면 읽기 전용 설정에도 `"allow":["read_file(<첨부 폴더>)"]`를 더한다. 2026-12-12 진짜 agy(1.5.29)로 보니 읽기 전용 agy의 `read_file`은 규칙이 없어도 작업 폴더 밖 파일을 읽었다(열지 않은 대조 파일도 읽힘). 규칙은 받아들여지고 해가 없어, agy가 기본으로 막게 바뀌는 경우를 대비해 둔다. 거꾸로, 읽기 전용 agy는 deny 규칙에 없는 바깥 파일을 무엇이든 읽을 수 있다.
- agy에게 구현을 맡기면(결정 50, S11) 파일 도구는 `accept-edits`라 작업 폴더 안 편집만 자동 승인되고, 명령은 터미널 샌드박스 안에서만 돈다(작업 폴더와 TEMP에만 쓰고 **네트워크는 아래에서 연 도메인만**). 작업 폴더 밖을 읽거나 쓰려 하면 headless라 승인이 거부되고 **실행이 그 자리에서 끝난다**(구조화 출력 없음 → 단계 오류). 거래처 저장소의 `.git`은 작업 사본의 git 명령이 쓰도록 읽기만 연다. 어댑터는 init의 `permission_mode`가 `proceed-in-sandbox`가 아니면 `sandbox_mismatch`로 처리한다. 옵션 없이 띄우면(`request-review`) 파일 도구가 작업 폴더 밖과 거래처 저장소 원본까지 고쳤다. 버린 조합은 결정 50에 있다.
- agy 터미널 샌드박스는 사용자 프로필(`~/.rustup` 등)과 `C:\ProgramData` 읽기도 막고, 네트워크는 `read_url(<도메인>)`으로 연 도메인만 샌드박스의 프록시로 보낸다. 폴더는 `read_file`·`write_file` 권한 규칙이 샌드박스 규칙으로도 쓰인다(설정 키로는 열 수 없다. `allowUnrestrictedNetwork`는 모르는 설정이라며 시작하지 않는다). 그래서 구현 때 있는 툴체인만 연다(`agySandboxGrants`, 2026-12-11 agy 1.5.29 실측):
  - Rust: `RUSTUP_HOME`·`CARGO_HOME`을 실제 위치로 고정해 넘기고(격리로 홈을 바꾸면 rustup이 앱 전용 홈에 `.rustup`을 만들려다 막혀 cargo가 돌지 않았다, 의뢰 `20261211-a058`) 두 폴더 읽기를 연다. 새 크레이트는 `CARGO_HOME`의 `registry`·`git` 쓰기와 crates.io 도메인으로 받는다. `credentials`·`credentials.toml`은 막는다. cargo는 프록시 인증서를 모르는데 agy는 인증서 경로를 `SSL_CERT_FILE` 등에만 주고 경로가 실행마다 달라, 프롬프트 앞에 "받는 cargo 명령 앞에 `$env:CARGO_HTTP_CAINFO=$env:SSL_CERT_FILE;`" 안내를 붙이고 `CARGO_HTTP_CHECK_REVOKE=false`를 넘긴다.
  - Visual Studio 찾기: `C:\ProgramData\Microsoft\VisualStudio` 읽기를 연다. 막히면 rustc(그리고 cc·node-gyp)가 설치 정보를 읽지 못해 "linker `link.exe` not found"로 끝난다.
  - 다른 툴체인(Go의 `~/go`, .NET의 `~/.dotnet`·`~/.nuget`, Gradle 등)은 아직 열지 않았다. 홈을 바꾸는 격리와 프로필 읽기 막기에 함께 걸린다.
  - deny 규칙에 걸린 도구는 거부만 되고 실행은 이어진다. 실행을 끝내는 것은 승인이 필요한 동작뿐이다.
  - 네트워크를 열지 않은 이유: `read_url` 규칙만으로는 닿지 않는다. `execute_url`·`download_url`·`read_url(registry.npmjs.org)`를 함께 넣으면 샌드박스가 `HTTPS_PROXY`를 붙여 npm은 되지만 Node `fetch`와 `curl`은 여전히 실패한다. 와일드카드로는 프록시가 붙지 않아 도메인을 하나씩 적어야 한다.
  - `--settings`의 키는 모델을 부르기 전에 검사된다("unknown setting"). `toolPermission` 값은 `always-proceed`, `request-review`, `strict`, `proceed-in-sandbox`다. 터미널 샌드박스는 Windows 11 24H2 이상에서만 시험했다.
- Claude에게 구현을 맡길 때 명령을 전체 허용하는 이유 (S10, Claude Code 2.1.337): Windows에는 Claude용 OS 샌드박스가 없어 `sandbox.enabled`와 `autoAllowBashIfSandboxed`가 아무 효과가 없다(`npm test`까지 거부됨). 허용 목록으로 좁히면 밖에 쓰는 명령은 막히지만, 복합 명령(`npm test && …`)이 통째로 거부되고 `node -e`·`node <파일>`·`npx`도 목록에 없으면 거부되어 설치·빌드를 못 한다. 그러면 Codex와 능력이 달라진다. 읽기 명령(`git status`, `ls`, `node --version` 등)은 목록 없이도 허용된다. 파일 도구는 작업 폴더 밖이 승인 대상이라 `--permission-prompts none`에서 거부된다.
  - PowerShell도 허용하는 것은 Windows의 Claude가 PowerShell 도구를 먼저 쓰기 때문이다. Bash만 허용하면 거부된 뒤 Bash로 다시 하느라 시간만 는다. 위험은 Bash와 같다.
  - `--tools default`에는 바깥으로 나가는 도구(Task, Cron*, SendMessage, WebSearch, Workflow 등)가 들어 있어 쓰기 모드에서는 도구 목록을 적는다.
- `--setting-sources project,local`은 사용자 개인 hook과 플러그인을 빼면서 구독 인증은 유지한다. `--bare`는 OAuth를 읽지 않아서 쓸 수 없다.
- Codex `<격리>`와 agy 앱 전용 홈은 4.4절을 따른다.
- Codex `<권한 프로필>`은 `-c default_permissions="headquarters"`와 그 프로필 정의(`permissions.headquarters.*`)다. 구현은 작업 폴더와 임시 폴더에 쓰고 네트워크를 켜며, 작업 폴더의 `.git`·`.agents`·`.codex`는 읽기만 한다. 새 패키지를 받을 수 있게 설치되어 있는 패키지 캐시에도 쓴다. cargo는 `CARGO_HOME`(기본 `~/.cargo`)의 `registry`·`git`만 열고(bin·설정·인증은 열지 않음), NuGet은 `NUGET_PACKAGES`(기본 `~/.nuget/packages`)다. 열지 않으면 샌드박스 안에서 새 크레이트·패키지를 받지 못해 빌드가 실패했다(2026-12-07). 사용자의 캐시를 함께 쓰며, 정해진 검사가 이미 에이전트의 코드를 샌드박스 밖에서 실행하므로 새로운 종류의 위험은 아니다. elevated·unelevated는 그 폴더 권한에 샌드박스 계정을 더해 둔다. 비밀 경로(`~/.codex/auth.json`, `~/.ssh`, `~/.aws`, `.npmrc` 등)는 읽지 못하게 막는다(unelevated에서는 막지 못함).
- **Codex에 `-c windows.sandbox="<모드>"`를 반드시 넘긴다.** 이 값은 원래 사용자 `config.toml`에 있어서, `--ignore-user-config`로 빼면 read-only로 떨어지고 모든 명령이 "blocked by policy"로 막힌다. 그런데도 종료 코드는 0이다(S9-B).
  - 모드는 앱이 고른다. 길드 설정의 Codex 샌드박스가 자동(기본)이면 점검 명령을 돌려 `mxc`(Windows 11 24H2 이상, 관리자 승인 없음) → `elevated`(관리자 승인으로 설치한 별도 계정, 설치했을 때만 점검) 순서로 되는 것을 쓴다. `unelevated`(같은 사용자 권한, 격리가 약함)는 직접 고를 때만 쓴다.
  - 쓸 수 있는 모드가 없으면 Codex 에이전트 점검이 실패하고 할 일을 알려 준다. `mxc`에서는 그 샌드박스의 제약(dotnet 빌드에 `-m:1`, Store판 Python 안 됨 등)을 `developer_instructions`로 함께 알린다.
- Codex는 실제로 적용된 모델과 샌드박스를 이벤트로 알려 주지 않는다. 앱은 rollout 파일(`$CODEX_HOME/sessions/**/rollout-*-<thread_id>.jsonl`)의 `turn_context`에서 `model`, `sandbox_policy.type`, 권한 프로필 이름, 막힌 경로를 읽어 기록하고, 샌드박스·프로필·비밀 경로 막기가 기대와 다르면 실패(`sandbox_mismatch`)로 처리한다.

### 4.3 세 어댑터 공통 규칙

- 자식 프로세스 환경에서 `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `GEMINI_API_KEY`를 지운다. 그래야 항상 구독으로 실행된다. Claude는 `init.apiKeySource = "none"`으로 이를 확인할 수 있다.
- `ORCA_*` 환경 변수도 지운다. 앱을 Orca 터미널에서 띄우면 이 값이 이어져서, 사용자 설정에 남은 Orca hook이 Headquarters의 실행을 Orca로 보고하게 된다.
- 프롬프트는 항상 stdin으로 넘긴다. Windows 명령줄의 따옴표 문제와 가변 인자 옵션 문제를 피하기 위해서다.
- 대상 저장소의 `CLAUDE.md`와 `AGENTS.md`는 앱이 읽어서 프롬프트에 넣는다. `claude -p`는 이 파일을 자동으로 붙이지 않았다(S2-D).
- 성공 여부는 **종료 코드가 아니라** 결과 이벤트와 스키마 검증 통과로 판정한다. agy는 권한이 거부돼도 종료 코드 0으로 끝날 수 있다.
  - Claude: `result.subtype`과 `is_error`
  - Codex: `turn.completed`가 왔는지, `-o` 파일이 스키마를 통과하는지
  - agy: `result.structured_output`이 있고 스키마를 통과하는지. 아무것도 못 해도 `status: SUCCESS`가 나온다(S4, S5).
- 취소는 `taskkill /PID <pid> /T /F`로 트리 전체를 종료한다. Codex는 손자 프로세스(`node_repl.exe` 등)까지 띄우지만 모두 정리된다(S8).
- 권한 거부를 감지하면 기록한다. 감지 대상은 Claude의 `result.permission_denials`, agy의 `result.denied_actions`·권한 오류가 난 도구·stderr 알림이다. Codex에는 거부 이벤트가 없어 명령 출력의 `blocked by policy`·`CreateProcess rejected`만 센다(작업 폴더 밖 쓰기의 "액세스가 거부"는 세지 않는다).
- 원본 이벤트 스트림(JSONL)은 앱 데이터 폴더에 그대로 저장한다.

### 4.4 개인 환경 격리

에이전트는 사용자 개인 환경(전역 스킬, 플러그인, MCP 서버, hook, 개인 설정)을 기본으로 쓰지 않는다. 실행 결과를 재현하기 쉽고, 의뢰끼리 비교할 때 조건이 같아지며, 구현 에이전트가 샌드박스 밖에서 도는 MCP나 computer-use로 worktree 밖을 건드리는 통로도 막기 때문이다. **대상 저장소에 들어 있는 프로젝트 스킬과 설정은 유지한다.**

기술 검증(S9)에서 사용자 전역 스킬 폴더 `~/.agents/skills`(Orca가 설치한 `orca-cli`, `orchestration`)가 Codex와 agy에 그대로 들어가는 것을 확인했다.

| 에이전트 | 누수 경로 | 격리 방법 (기본) |
|---|---|---|
| Claude | `~/.claude/` 사용자 설정·스킬·플러그인·hook | `--setting-sources project,local`로 이미 빠진다. 사용자 스킬이 `init.skills`에 없음을 확인했다. |
| Codex | `~/.agents/skills`, 사용자 `config.toml`의 플러그인 11개(computer-use, browser, chrome 등)·MCP 서버·`notify`·hook 신뢰, 앱 연결 | `--ignore-user-config --disable plugins --disable apps`, 사용자 스킬마다 `-c skills.config=[{path='<…\SKILL.md>',enabled=false}, …]`. 사용자 스킬 목록은 앱이 실행 때마다 `~/.agents/skills/*`와 `$CODEX_HOME/skills/*`(`.system` 제외)를 훑어서 만든다. Codex 기본 스킬 4개(imagegen, openai-docs, skill-creator, skill-installer)는 남는다. |
| agy | `~/.agents/skills`를 직접 읽음, `~/.gemini/config/`의 전역 규칙·스킬·MCP | 자식 프로세스의 `USERPROFILE`과 `HOME`을 **앱 전용 홈**(`%APPDATA%\Headquarters\agent-home\agy\`)으로 바꾼다. 로그인은 그대로 유지되고, 대화 기록과 녹화는 앱 전용 홈 아래에 쌓인다. `--disable-slash-commands`로는 막히지 않는다. |

**확인한 것 (S9-B)**: 격리를 모두 켠 상태에서도 Codex의 worktree 쓰기, worktree 밖 쓰기 차단, TEMP 쓰기, 네트워크, resume이 S3와 같게 동작했다. agy의 `--conversation` 이어 가기와 `agy usage`도 그대로 동작했다. 시도했지만 안 된 방법은 결정 29에 있다.

**설정에서 조정**: 프로젝트 설정의 `isolation`에서 에이전트마다 아래 두 가지를 켤 수 있다(`hq project edit`로 고친다. 데스크톱 앱 화면에는 이 칸이 없다). 기본값은 둘 다 꺼짐(전부 격리)이다.
- 사용자 스킬 사용 (`userSkills`)
- 사용자 설정·플러그인·MCP 사용 (`userConfig`)

에이전트에 따라 두 항목을 따로 나눌 수 없는 경우가 있다.
- Claude: 둘 중 하나라도 켜면 `--setting-sources user,project,local`. `userConfig`를 켜면 `--strict-mcp-config`도 뺀다
- Codex: 두 항목을 따로 적용할 수 있다. 사용자 설정을 켜도 `windows.sandbox`와 샌드박스 옵션은 앱이 계속 넘긴다.
- agy: 둘 중 하나라도 켜면 실제 사용자 홈을 쓴다.

실행 기록에는 그 실행에 적용된 격리 설정을 함께 남긴다. 의뢰끼리 비교할 때는 같은 설정이어야 한다.

## 5. 산출물

### 5.1 대상 저장소에 남기는 것 (코드 커밋만)

앱은 대상 저장소에 **코드 커밋만** 남긴다. 승인한 의뢰서(명세, 완료 기준, 단계 계획)와 감정서는 앱 데이터에 둔다(5.2절, 2026-12-08 길드장 결정, 결정 25). 저장소를 보는 사람에게는 머지 커밋 본문(목표, 바뀐 것, 완료 기준)과 PR 본문(판정 표, 접어 넣은 의뢰서)으로 알린다.

- 예전에는 `.headquarters/runs/<YYYYMMDD>-<slug>/`에 `spec.md`, `acceptance.json`, `report-<N>.json`을 커밋했다. 버린 이유는 결정 52에 있다.
- 예전 의뢰(2026-12-08 전에 승인해 `runs.run_dir`가 있음)는 의뢰서를 처음 읽을 때 기록 폴더 커밋(`last_app_commit`)에서 읽어 `approved_spec_json`으로 옮긴다. 그 뒤로는 작업 사본의 기록 파일이 바뀌어도 영향이 없다. 이미 커밋한 기록 폴더는 그 브랜치에 남는다. 앱의 diff 보기는 예전 의뢰의 `.headquarters`를 뺀다.

커밋은 에이전트가 아니라 **앱이** 한다. 구현 담당이 커밋하려면 Codex 샌드박스에 대상 저장소 `.git` 쓰기를 열어야 한다(작업 사본의 git 폴더는 대상 저장소 `.git/worktrees` 안이고, 권한 프로필은 `.git`을 읽기만 연다. 시험에서 `.git/index.lock` Permission denied로 막혔다). 작성자는 사용자의 git 설정을 그대로 쓴다. 커밋 메시지는 대상 저장소의 관례를 따른다(결정 47, 2026-12-06).

- **형식 정하기**: 의뢰마다 설계 담당에게 기본 브랜치에서 사람이 남긴 최근 커밋 제목 20개를 보여 준다(머지 커밋과 앱 커밋은 뺀다). 설계 담당은 설계 출력의 `commit`에 머지 제목(`title`), 기본 브랜치 합치기 커밋의 앞머리(`recordPrefix`, 이름은 예전 기록 커밋에서 옴), 언어(`language`), 구현 담당에게 줄 형식 안내(`guide`)를 적는다. 관례가 없으면 `type(scope): 한국어 메시지`다. 형식이 없는 설계(이 기능 전의 의뢰, 규칙에 맞지 않는 답)는 기본 형식과 spec 첫 제목을 쓴다.
- **커밋별 메시지**

  | 커밋 | 제목 | 본문 | 끝 표기 |
  |---|---|---|---|
  | 구현 | 구현 담당이 쓴 `commitTitle` (비면 머지 제목) | 구현 담당이 쓴 `commitBody` | 의뢰 번호, 구현 담당 |
  | 기본 브랜치 합치기 | 앞머리 + "main 합치기" (충돌을 구현 담당이 풀면 구현 커밋과 같음) | 없음 | 의뢰 번호 |
  | 머지 | 설계 담당이 쓴 `title` | 목표의 첫 줄, 이 의뢰의 구현 커밋 제목 목록, 승인한 완료 기준(20개까지, 기준마다 한 줄) | 의뢰 번호, 설계·구현 담당 |

  예: `chore(hq): main 합치기`. 머지 본문에는 승인·판정 같은 앱의 진행 단계와 감정 결과를 적지 않는다(2026-12-06 길드장 결정). 판정은 앱 기록(감정서)과 PR 본문의 판정 표에 있다. 영어 관례면 `merge main`, `Goal:`, `Acceptance criteria:`다.

- **회차**는 제목·본문·끝 표기 어디에도 넣지 않는다. 회차는 앱 기록(감정서)에 남는다.
- **끝 표기**: 의뢰 번호 `Headquarters-Run: <run-id>`(`git log --grep`으로 한 의뢰의 커밋을 모은다)와 공동 작성자. 공동 작성자는 그 커밋의 일을 한 에이전트만 각 회사의 공식 표기로 붙인다: Claude `Co-Authored-By: Claude <noreply@anthropic.com>`, Codex `Co-authored-by: Codex <noreply@openai.com>`(Codex 실행 파일에 든 표기). Antigravity는 공식 표기가 없어 붙이지 않는다. 그 역할로 이 의뢰에서 실제로 일한 에이전트를 붙이므로 역할 배정을 바꾸면 따라 바뀌고, 사용 한도로 넘겼으면 둘 다 붙는다(11절). 늘 붙이고 끄는 설정은 없다(2026-12-07 길드장 결정으로 `commitCoAuthors`를 뺌). 에이전트 설정에 맡기지 않는 것은 Codex의 공동 작성자 줄이 로컬 설정이 아니라 OpenAI 계정 설정(`commit_attribution_enabled`)을 따르고, 이 계정에서는 켤 곳이 없어서다(2026-12-07 확인, 옛 로컬 설정은 2026-05에 CLI에서 지워짐).
- **에이전트가 쓴 글**: 제목은 한 줄(100자)로 줄이고, 본문에 넣은 끝 표기 줄(`Co-authored-by` 등)은 지운다. 대상 저장소와 PR로 나가는 글(커밋 메시지, 머지 본문, PR 제목과 본문)에서는 이 컴퓨터의 경로를 가린다(`core/src/redact.ts`). 앱 안(DB, 화면)에는 실제 경로를 그대로 둔다(감정서의 그림을 열어야 한다).
- **단계 정리**(2026-12-07 길드장 결정): 단계를 마칠 때(감정 합격, 길드장이 최종 결재로 보냄) 앱이 그 단계의 커밋을 **구현 커밋 하나**로 정리한다. 재시도마다 쌓인 구현 커밋은 브랜치에 남지 않는다.
  - 구현 커밋은 구현 시작점 위에 지금 코드를 담고, 메시지는 마지막 구현이 쓴 제목과 본문이다. 그래서 구현 프롬프트는 "고쳐 오라고 다시 맡겨져도 이 단계에서 바꾼 것 전체를 나타내게 쓰라"고 알린다.
  - 트리는 그대로라 작업 폴더는 건드리지 않는다(`commit-tree`와 `reset --soft`). 이미 그 모양이면(한 번에 합격) 커밋을 다시 만들지 않는다. 최종 결재에서 고쳐 오게 하면 다음 합격 때 다시 하나로 묶는다.
  - 그 단계에서 기본 브랜치를 합쳤으면(머지 직전에만 생김) 정리하지 않고 커밋을 그대로 둔다. 정리하다 실패해도 경고만 남기고 의뢰는 계속한다.
  - 정리한 구현 커밋은 `steps[k].commit`에 적고, 머지 본문의 "바뀐 것"은 브랜치에 남은 구현 커밋만 적는다.
  - 실패한 시도의 코드는 브랜치에 남지 않는다. 앱 기록(에이전트 로그, 감정서)으로 보고, 의뢰가 진행 중이면 작업 사본의 `git reflog`로도 찾을 수 있다.
- **커밋 훅**(2026-12-07 길드장 결정으로 바꿈, 이전에는 모두 `--no-verify`): 코드가 담긴 **구현 커밋은 저장소의 커밋 훅(pre-commit, prepare-commit-msg, commit-msg)을 거친다.** `core.hooksPath`(husky 등)를 따른다.
  - 훅이 막으면 앱은 커밋하지 않는다. 변경은 작업 폴더에 그대로 두고, 검사 단계가 `커밋 훅`이라는 이름의 검사 실패로 다룬다. 정해진 검사도 함께 돌려 한 번에 돌려준다. 구현 담당은 같은 세션에서 훅 출력을 받아 고치고, 다음 커밋에서 훅을 다시 거친다. 재시도 횟수와 길드장 호출은 검사 실패와 같다. 훅 출력 전문은 검사 로그(`a<N>-commit-hook.log`)에 남는다.
  - 훅은 비동기로 돌리고, 시간 제한은 정해진 검사와 같다(`checkSec`). 시간 초과도 훅 실패로 본다. 훅이 없는데 커밋이 실패하면(서명 실패 등) 단계 오류다.
  - 구현 프롬프트에 훅이 있다는 것을 알린다("저장소의 포맷·린트·커밋 메시지 규칙을 지키고, 훅 파일과 설정은 바꾸지 마라").
  - 훅이 막은 채 재시도를 다 써서 길드장이 **최종 결재로** 보내면, 마지막 구현을 훅 없이 커밋한다(그대로 두면 머지·PR에서 빠진다).
  - 단계를 정리하며 다시 만드는 커밋은 훅을 거치지 않는다. 담는 코드는 이미 구현 커밋에서 훅을 거쳤고, 막혀도 고칠 담당이 없기 때문이다.
  - 충돌을 푼 합치기 커밋은 `commit-tree`로 만들어 훅을 거치지 않는다. `git merge`로 만드는 합치기와 머지 커밋은 git 동작대로 pre-merge-commit과 commit-msg 훅을 거친다(막히면 머지 실패로 길드장 호출).

`<slug>`는 설계 출력의 `slug`(ASCII kebab-case)이고 브랜치 이름에 쓴다. 설계 단계는 브랜치 없이(detached) worktree에서 돌리고, 설계 게이트에서 승인할 때 브랜치를 만든다. 브랜치 이름은 규칙(아래)으로 만들고, 사람은 게이트에서 전체 이름을 고칠 수 있다(고친 이름의 마지막 부분이 slug가 된다).

### 5.2 앱 데이터 폴더 (`%APPDATA%\Headquarters\`)

- `hq.db` (SQLite): projects, runs, stages, attempts, events, decisions, check_baselines, settings
  - 승인한 의뢰서는 `runs.approved_spec_json`(설계 결재에서 승인할 때, 다시 설계해 승인하면 바뀜), 감정서는 verify 단계의 `stages.output_json`(회차마다)이다.
- `runs/<run-id>/`: 에이전트 원본 로그, 정해진 검사 출력, 스크린샷과 녹화, 보낸 프롬프트 사본
  - `gate/`: 설계 회차마다 결재에 올린 명세(`spec-r<N>.md`)와 설계 출력(`design-r<N>.json`). PR 본문 사본(`pr-body.md`)은 run 폴더 바로 아래
  - `attachments/`: 의뢰에 붙인 참고 자료의 복사본 (결정 65). 붙일 때 복사하고 파일은 읽기 전용으로 둔다(이미 있는 자료를 편집 도구가 고치지 못하게. 폴더에 새 파일을 만드는 것은 막지 못한다: Windows는 폴더의 읽기 전용 속성을 보지 않는다). 읽기 전용 파일은 Node 24의 `rmSync`가 지우지 못해, 실행 폴더는 `removeTree`로 지운다. 링크(심볼릭 링크·정션)는 따라가지 않는다. 한 의뢰에 500MB·5000개까지 (`ATTACHMENT_LIMITS`). 복사는 접수(`createRun`) 안에서 동기로 하므로, 큰 자료는 복사하는 몇 초 동안 엔진이 다른 호출에 답하지 않는다(화면은 단추에 "복사하는 중"을 보이고, 그동안 초안을 남기지 않아 창을 다시 열어 같은 의뢰를 또 붙이지 않는다)
- `worktrees/<project>/<run-id>/`: 실행별 worktree
- `agent-home/agy/`: agy 전용 홈 폴더 (4.4절). agy 대화 기록과 녹화가 여기 쌓인다.

### 5.3 설계 단계 출력 (Claude `--json-schema`)

```json
{
  "slug": "login-lockout",
  "specMarkdown": "# 목표\n...",
  "criteria": [
    { "id": "AC-1", "desc": "로그인 실패 시 에러 메시지 표시", "verify": "e2e" },
    { "id": "AC-2", "desc": "비밀번호 5회 오류 시 잠금", "verify": "test", "step": 1 }
  ],
  "steps": [],
  "splitReason": "",
  "openQuestions": [
    { "id": "Q-1", "question": "잠금 해제는 시간 경과로 하나요, 관리자가 하나요?", "proposal": "30분 경과 후 자동 해제" }
  ],
  "commit": {
    "title": "feat(auth): 로그인 실패 잠금",
    "recordPrefix": "chore(hq):",
    "language": "ko",
    "guide": "`type(scope): 메시지` 형식, 메시지는 한국어. 예: `feat(auth): 5회 실패 시 잠금`"
  }
}
```

설계 결재에서 승인하면 앱은 `specMarkdown`, `criteria`, `steps`, `splitReason`과 설계 회차를 승인한 의뢰서로 DB에 둔다(5.2절). `verify` 값은 `test`, `e2e`, `review` 중 하나이고, `e2e`는 개발 서버가 설정된 프로젝트에서만 쓴다. AC ID는 설계 회차가 바뀌어도 유지한다. `commit`은 이 의뢰의 커밋 형식이다(5.1절). `branchPrefix`(브랜치 접두사, 9절)도 함께 낸다. `steps`, `splitReason`, 기준의 `step`은 단계로 나눈 의뢰(3.3절)에서만 뜻이 있다. 나누지 않은 의뢰의 승인본은 `steps`와 `splitReason`을 비우고 기준에 `step`을 적지 않는다.

**게이트의 뜻**: 승인하면 열린 질문은 모두 `proposal`대로 정한 것으로 본다. 답변이나 수정 요청이 하나라도 있으면 그것을 넣어 다시 설계한다.

명세(`specMarkdown`)는 다음 구성을 따른다.
- 목표
- 배경
- 설계
- 변경 범위
- 완료 기준 요약 (AC ID로 참조)
- 범위 밖
- 열린 질문
- 단계 (단계로 나눈 의뢰만: 단계마다 이름, 목표, 변경 범위, 그리고 나눈 이유)

### 5.4 검증 결과 (감정서)

감정서는 verify 단계의 출력으로 DB에 회차마다 남는다(5.2절). 대상 저장소에는 커밋하지 않는다.

```json
{
  "round": 2,
  "attempt": 2,
  "verdict": "fail",
  "checks": [
    { "name": "test", "command": "npm test", "exitCode": 0, "newFailures": [] }
  ],
  "results": [
    { "id": "AC-1", "verdict": "pass", "defect": "none", "evidence": ["e2e/round-2/AC-1.png"], "reason": "…" },
    { "id": "AC-2", "verdict": "fail", "defect": "implementation", "evidence": ["e2e/round-2/AC-2.png"], "reason": "카운트 초기화 누락" },
    { "id": "AC-3", "verdict": "blocked", "defect": "none", "evidence": [], "reason": "테스트 셀렉터 오류" }
  ],
  "e2e": {
    "url": "http://localhost:5199/",
    "devServerReadyMs": 820,
    "tests": [{ "id": "AC-2", "pass": false, "error": "AssertionError: …", "durationMs": 1400, "screenshot": "e2e/round-2/AC-2.png", "consoleErrors": 0 }],
    "missing": [],
    "ignored": [],
    "notes": ""
  },
  "integrity": { "verifierModifiedFiles": false },
  "verifier": { "agent": "antigravity", "model": "gemini-4-neon-medium" },
  "next": "retry_implement"
}
```

- `verdict`는 `pass`, `fail`, `blocked`(테스트 코드 오류나 환경 문제로 판단 불가) 중 하나다.
- `defect`는 `fail`일 때 `implementation` 또는 `spec`이고, 그 외에는 `none`이다. 검증 에이전트가 판정한다.
- `evidence`와 `e2e.tests[].screenshot` 경로는 앱 데이터의 run 폴더(`runs/<run-id>/`) 기준이다. 스크린샷, 생성된 테스트 코드, DOM 스냅샷, 개발 서버 로그도 앱 데이터에만 있다.
- `e2e`는 e2e 기준이 있고 개발 서버가 설정된 프로젝트에서만 있다. `missing`은 테스트가 오지 않은 e2e 기준, `ignored`는 기준 ID가 아니어서 실행하지 않은 테스트다.
- `artifacts`는 정해진 검사가 산출물 폴더에 남긴 파일이 있을 때만 있다(7.3절, `{ dir, images: [{ file, name, bytes }], moreImages?, tooLarge?, others? }`, 경로는 run 폴더 기준).
- `next`는 이 보고서로 정한 다음 단계(3.2절 라우팅 결과)다.
- 단계로 나눈 의뢰(3.3절)의 보고서에는 `step`(판정한 단계)이 있고, `results`는 그 단계의 기준(과 다시 실행해서 실패한 앞 단계 e2e 기준)만 담는다. `e2e.prior`는 앞 단계에서 합격한 E2E를 앱이 다시 돌린 결과다(`{ id, pass, error, screenshot }`).

## 6. 정보 전달 원칙

단계 사이에는 **산출물만** 넘긴다. 이전 에이전트의 대화와 추론은 넘기지 않는다.

| 받는 쪽 | 받는 것 | 받지 않는 것 |
|---|---|---|
| 설계 (Claude) | 목표, 저장소(읽기), 게이트에서 받은 답변과 수정 요청. 다시 설계할 때는 직전 spec과 기준, 감정서의 스펙 결함 항목(기준 ID와 이유), 사람에게 넘긴 실행에서 고른 재설계의 메모도 받음. | 구현·검증 에이전트의 대화 |
| 구현 (Codex) | 승인한 명세와 완료 기준(프롬프트에 그대로), 기준선에서 이미 실패하던 항목. 재시도할 때는 실패한 검사의 새 실패 항목과 출력 끝부분, 또는 감정서의 fail/implementation 항목(이유와 근거)만 받음. 그 밖에는 최종 게이트에서 사람이 적은 고칠 점, "처음부터 다시"의 막힌 곳과 메모(3.2절), 머지 전에 기본 브랜치를 합치다 충돌한 파일(9절)을 받음. | Claude의 설계 대화, 감정서 전체, blocked 항목 |
| 검증 (Antigravity) | 승인한 명세와 완료 기준, base..HEAD diff와 같은 범위의 커밋 메시지, 정해진 검사 결과(기준선 실패만 남은 검사는 그렇게 표시). blocked 재검증 때는 직전 회차의 blocked 기준과 이유. 커밋 메시지는 2026-12-09에 넣었다: 읽기 전용 감정 담당은 git 명령을 못 쓰거나(Claude·agy) 작업 사본의 git 폴더(거래처 `.git/worktrees/…`)를 읽지 못해, 커밋 본문을 보는 기준을 판단하지 못했다(의뢰 `20261209-0126`). | Codex의 대화와 추론, 이전 회차의 감정서 전체 |

- 목표 글은 설계만 받는다. 그래서 설계 프롬프트는 목표 글에만 있는 자료(코드, 원본 파일 내용, 기준값, 경로)를 "목표의 ○○"라고 가리키지 말고 의뢰서에 옮기라고 한다(2026-12-11. 의뢰 `20261208-04ed`의 의뢰서가 원본을 가리키기만 해 구현 담당이 찾지 못하고 감정이 막혔다). 구현·감정에 목표 글을 함께 주지는 않는다(승인본이 기준이고, 의뢰서가 목표 글을 바로잡기도 한다).
- 첨부 자료(결정 65)는 세 담당 모두 받는다: 엔진이 새 대화의 프롬프트 끝에 "첨부 자료" 절(첨부 폴더의 절대 경로와 파일 목록, 60줄까지)을 붙이고, 첨부 폴더를 작업 폴더 밖 읽기(`readDirs`)로 연다. Claude는 `--add-dir`, agy는 `read_file(<폴더>)` 허용 규칙(읽기 전용 담당도), Codex는 샌드박스가 원래 읽는다. 구현 담당에게 여는 바깥 폴더는 첨부뿐이다: 쓰기 모드의 Claude는 연 폴더의 편집을 자동 승인하는데, 첨부 파일은 읽기 전용이라 편집 도구가 고치지 못한다. 이어 가는 대화(재시도·이어 가기)는 처음에 받았으므로 다시 붙이지 않는다.
- 에이전트마다 다른 실행 환경 안내는 프롬프트가 아니라 어댑터가 붙인다: Codex는 MXC 샌드박스 안내(`developer_instructions`), agy는 프롬프트 앞에 읽기 전용이면 "명령이 모두 거부된다", 구현이면 툴체인 안내(4.2절).
- 구현을 재시도할 때 Codex는 **자기** 이전 세션을 이어서(resume) 진행한다. 설계 복귀 뒤에는 새 스레드로 시작하고, 이전 구현은 worktree에 남아 있다고 알려 준다.
- 검증 에이전트는 매 회차 새 세션으로 시작한다.

## 7. 검증

### 7.1 정해진 검사 (앱이 직접 실행)

- 프로젝트를 등록할 때 **설치 명령(`setupCommand`, 예: `npm ci`)**과 검사 명령(build, test, lint, typecheck 등)을 정한다. 사람이 고쳐서 확정하면 프로젝트 설정에 저장한다.
  - 데스크톱 앱은 폴더를 고르면 저장소 파일(package.json, 잠금 파일, .sln, Cargo.toml 등)만 보고 바로 채운다(에이전트를 부르지 않음). 더 정확히 하려면 Claude에게 제안을 받는다(저장소를 읽기만 함). 데스크톱 앱 실행 명령은 Claude 제안으로만 채운다.
  - 개발용 CLI `hq project add`는 설정 옵션을 주지 않으면 Claude 제안을 받는다. 터미널이 아니면 제안을 확인받을 수 없어 `--yes` 없이는 거절한다.
  - 다른 에이전트의 세션(hq 스킬)은 저장소를 직접 읽고 설정을 제안해, 사용자가 채팅에서 명령을 보고 확정하면 `hq project add --config-file`로 등록한다. 확정은 사람이 하고 자리만 채팅이다.
- worktree에는 의존성이 없으므로 앱이 첫 구현 직전에 설치 명령을 먼저 실행한다(설계는 읽기만 하므로 의존성이 필요 없다). 설치가 만든 추적되지 않는 경로(예: `node_modules/`)는 앱 커밋에서 뺀다.
- 첫 구현 직전에 base 커밋에서 검사를 한 번 돌려 **기준선**을 남긴다. 같은 base 커밋과 같은 검사 설정이면 결과를 재사용한다. 기준선에 없던 새 실패만 결함으로 본다.
  - 기준선이 통과면 종료 코드만 본다.
  - 기준선이 실패면 실패 줄을 정규화(줄·열 번호 제거)해서 새로 생긴 것만 결함으로 본다. 출력을 해석하지 못하면 경고만 한다.
  - 실패 줄로 알아보는 형식은 `core/src/checks.ts`에 있다: node --test, jest·vitest, pytest·unittest, go, cargo·rustc, tsc, eslint, Gradle, Maven, CTest, Pester, dotnet test(VSTest), MSBuild, gcc·clang·javac·mypy. 정규화는 ANSI 색, 경로 구분자, 작업 폴더 접두어, 걸린 시간, 줄·열 번호를 지운다.
  - 기준선 캐시 키는 프로젝트 + base 커밋 + 설치·검사 명령 해시다. 같은 base에서 실행을 다시 만들면 기준선을 다시 돌리지 않는다.
  - 기준선에서 이미 실패하던 항목은 구현 프롬프트에 "명세에 없으면 고치지 않아도 됨"으로 알려 준다.
- 검사가 실패하면 검증 에이전트를 부르지 않고 바로 구현 재시도로 넘긴다. 이때도 재시도 횟수를 차감한다.

### 7.2 검증 에이전트 (Playwright 방식)

agy 브라우저 서브에이전트는 검증 품질이 좋았지만, agy 프로세스를 띄울 때마다 Chrome "허용" 클릭이 필요해 사람 없이 돌릴 수 없었다(S4). 그래서 E2E는 **검증자가 테스트를 쓰고 앱이 실행하는 방식**으로 한다(S4-P). agy 브라우저를 다시 볼 때 알 것은 [validation.md](validation.md) 1절 S4에 있다.

1. **개발 서버**: `verify: "e2e"` 기준이 있으면 앱이 worktree에서 개발 서버를 띄우고, 준비 확인 URL이 응답할 때까지 기다린다. 명령과 URL은 프로젝트 등록 때 정한다(7.1과 같은 방식).
2. **DOM 스냅샷**: 앱이 Playwright로 첫 화면을 열어 DOM을 뜬다. 검증자는 URL·브라우저 도구를 믿을 수 없기 때문이다.
3. **테스트 작성**: 검증자가 spec, 기준, diff, 정해진 검사 결과, DOM 스냅샷을 받는다. 모든 기준을 리뷰하고, e2e 기준마다 Playwright 테스트 본문(`async function (page, assert)`)을 구조화 출력으로 낸다.
4. **테스트 실행**: 앱이 **별도 Node 프로세스**에서 `playwright-core`와 설치된 Chrome(headless)으로 실행한다. 테스트마다 새 컨텍스트, 시간 제한, 실행 후 스크린샷, 콘솔 에러를 수집한다. 스크린샷과 테스트 코드는 앱 데이터 폴더(`runs/<run-id>/e2e/`)에 저장한다.
5. **판정**: 같은 검증자 대화를 `--conversation`으로 이어서 실행 결과를 주면, 검증자가 기준별 `verdict`와 `defect`를 정해 그 회차의 감정서가 된다.

세부:
- **개발 서버**: 프로젝트 설정 `devServer {command, url}`. 띄우기 전에 그 포트에 누가 이미 듣고 있으면 띄우지 않고 인프라 오류로 처리한다(사용자가 원래 체크아웃에서 띄운 서버를 검증하는 사고를 막음). `url`이 HTTP로 응답하면 준비된 것으로 보고(`timeouts.devServerSec`, 기본 120초), 테스트 실행이 끝나면 판정 전에 프로세스 트리째 끄고 포트가 닫힐 때까지 기다린다. 다음 검증 회차에는 새로 띄운다. 환경 변수 `BROWSER=none`.
- **인프라 오류**: 개발 서버가 뜨지 않음, 포트 사용 중, DOM 스냅샷·러너 실패는 같은 검증 회차를 1회 자동으로 다시 하고, 또 실패하면 사람에게 넘긴다(재시도 횟수 차감 없음). 사람은 원인을 치운 뒤 "같은 작업 다시"를 고른다.
- **DOM 스냅샷**: 스크립트·스타일 본문과 SVG 내용을 비운 DOM, 최대 30,000자. `load` 뒤 네트워크가 잠잠해질 때까지 최대 3초 기다린다(SPA 대비).
- **러너**: 엔진 프로세스 밖의 Node 자식 프로세스. 테스트 코드는 `vm` 컨텍스트에서 `page`, `assert`, 타이머, `URL`·`URLSearchParams`, `console`만 보이게 실행한다(`process`, `require`, `import()` 없음). 보안 경계는 아니고 실수를 막는 장치다. 테스트 하나의 시간 제한은 `timeouts.e2eTestSec`(기본 30초), 테스트마다 새 브라우저 컨텍스트(ko-KR, 1280×800)와 전체 화면 스크린샷.
- **테스트 고르기**: e2e 기준 ID로 온 테스트만, 기준마다 첫 테스트만 실행한다. 테스트가 없는 e2e 기준은 판정 단계에 알려 주고 blocked가 되게 한다.
- **판정 대화**: 작성 단계에서 대화 ID를 받지 못했으면 판정은 맥락(명세, diff, 테스트 코드, 검토 메모)을 다시 넣어 새 대화로 묻는다.
- **리뷰 기준**: 작성 단계에서 e2e가 아닌 기준도 검토 메모(`review`)로 남기고, 판정 단계에서 모든 기준을 함께 판정한다.
- **파일 위치**: `runs/<run-id>/e2e/round-N/`에 `dom.html`, `tests.json`, `results.json`, `<기준 ID>.png`, 개발 서버 로그.

**데스크톱 앱** (결정 54): 개발 서버가 없고 `desktopApp`이 있는 거래처는 e2e 기준을 Windows UI Automation(UIA)으로 확인한다(Windows만). 첫 화면 → 테스트 작성 → 실행 → 같은 대화에서 판정, 테스트 고르기, 판정 대화, 인프라 오류, 앞 단계 E2E 다시 돌리기는 웹과 같다. 둘 다 있으면 개발 서버를 쓴다(`e2eTarget`).
- **띄우기**: 첫 화면과 테스트마다 앱을 새로 띄운다. 작업 개체 도우미(결정 44)로 숨은 데스크톱에서만 띄우고 보이는 화면으로 물러나지 않는다(조작이 창 메시지와 UIA 패턴이라 숨은 데스크톱에서도 된다). 앱 데이터 폴더 환경 변수는 띄울 때마다 새 빈 폴더다. 창을 기다리는 시간은 `timeouts.appWindowSec`, 테스트 하나는 `timeouts.e2eTestSec`.
- **UIA 도우미**: C# 도우미(`hq-uia`, `core/src/e2e/uia-helper.ts`)를 작업 개체 도우미처럼 `csc.exe`로 한 번 컴파일해 `%TEMP%\hq-uia`에 둔다. COM UIA3(`CUIAutomation8`)를 쓰고, COM 형식은 Windows의 `UIAutomationCore.dll` 형식 라이브러리에서 `TypeLibConverter`로 만들어 실행 파일에 넣는다(SDK·NuGet 없음). 관리형 `System.Windows.Automation`(UIA2)은 WinForms 컨트롤을 패턴 없는 Pane으로만 보여 쓰지 않는다. 도우미는 기본 데스크톱에서 돌며 창 핸들로 숨은 데스크톱의 앱을 잡는다(같은 숨은 데스크톱 안에서 돌면 조작마다 약 2초, 밖에서는 수십 ms). 작업 개체 도우미 프로세스가 끝나면 앱이 창 없이 끝난 것으로 바로 안다.
- **조작**: UIA 패턴(Invoke, Value, Toggle, SelectionItem, ExpandCollapse)과 창 메시지(`PostMessage`)만 쓴다. 실제 입력(`SendInput`)은 사람이 보는 화면으로 가므로 쓰지 않는다. Win32·WinForms 단추는 UIA Invoke가 모달 대화 상자가 닫힐 때까지 막혀, `BM_CLICK`을 다른 스레드에서 보내고 처리기가 끝나거나 모달 대화 상자가 열릴 때까지(최대 3초) 기다린다(보내고 바로 돌아오면 처리기가 일한 뒤 띄운 대화 상자보다 다음 조작이 먼저 들어가 그 안에서 처리됨). Win32 드롭다운은 고른 뒤 Enter로 닫아야 확정되고, 열린 채 두면 그 앱의 UIA 호출이 조작마다 약 1초 느려진다. 키는 `WM_KEYDOWN`·`WM_KEYUP` 하나씩이고 조합키는 안 된다(키보드 상태가 따라가지 않음). Chromium(Electron)은 첫 UIA 질의 뒤에 웹 내용의 트리를 만들어, 붙을 때 문서 요소가 생길 때까지 기다린다. 모달 대화 상자에 막힌 창(`IsWindowEnabled` 거짓)의 요소 조작과 그 창 닫기는 거절하고 대화 상자를 먼저 닫으라고 알린다(막힌 단추도 `BM_CLICK`은 아무 일 없이 받아 테스트가 통과해 버림). 대화 상자를 닫은 직후일 수 있어 1초 기다린 뒤 거절한다. 키는 앱 창(작업 개체의 프로세스)에만 보내고, 앱 창이 없으면 오류다(전경 창으로 가 길드장의 앱에 키가 가지 않게). 주 창은 조작마다 다시 고른다(시작 화면이 닫히고 주 창이 뜨는 앱). 다른 창에 딸린 창은 주 창에서 빼되, 주인이 보이지 않는 창(WinForms `ShowInTaskbar=false`의 숨은 주인)은 주 창으로 본다. 알림 상자(`#32770`)는 다른 창이 없을 때만 주 창이 되고, 주 창이어도 `dialog`가 찾는다.
- **첫 화면**: 검증자에게 DOM 대신 UIA 트리 글(창마다, 한 줄에 `종류 "이름" #AutomationId value="값" (상태)`, 이름 없는 틀은 줄 없이, 최대 30,000자)과 첫 창 그림을 준다. 창이 뜬 뒤 2초 기다려 주 창을 다시 고르고, 트리가 0.5초 사이에 바뀌지 않을 때까지(최대 5초) 기다려 뜬다(시작 화면이나 늦게 그리는 Electron의 "불러오는 중"을 뜨지 않게).
- **테스트**: 본문은 `async function (app, assert)`. `app`은 선택자(AutomationId 문자열이나 `{id, name, nameContains, type, window, index}`)로 `click`, `fill`, `select`, `check`, `press`, `text`, `find`, `waitFor`, `waitGone`, `exists`, `count`, `dialog`, `windows`, `close`, `screenshot`을 한다. 러너(`uia-runner.ts`)는 웹과 같이 엔진 밖 Node 자식 프로세스이고 `vm`에 `app`, `assert`, 타이머, `console`만 둔다. 앱 하나에 러너 하나. 테스트가 `await`하지 않은 호출이 실패하면 러너가 죽지 않고 그 테스트의 실패로 남긴다(웹 러너도 같음. 여러 테스트를 한 러너에서 돌리는 웹 러너는 테스트가 건 타이머를 테스트가 끝나면 지워 다음 테스트로 넘기지 않음).
- **결과**: 테스트가 끝난 직후의 주 창 그림. 하드웨어로 그리는 WPF는 숨은 데스크톱에서 그림이 비므로(트리와 조작은 됨) 테스트 뒤의 UIA 트리 글을 판정에 대신 준다. 앱이 창을 띄우지 못하거나 테스트 중에 끝나면 종료 코드와 앱 출력 끝부분을 오류에 붙인다. 감정 전 첫 화면 찍기에서 앱 창을 볼 수 없으면(창 없이 끝남, 창을 띄우고 찍기 전에 끝남, 시간 안에 안 뜸) e2e를 돌리지 않고 감정사가 그 오류로 판정한다. 앞 단계에서 합격한 e2e 기준도 다시 돌려 보지 못했으므로 이번 감정에 넣어 함께 판정한다. 창은 떴는데 그림만 못 찍었거나 이 컴퓨터의 문제면 e2e는 그대로 돌린다. 그 뒤 UIA 첫 화면을 뜨려고 다시 띄웠을 때 앱이 창 없이 끝나도(가끔 시작하다 끝나는 앱, 작업 개체 도우미가 끝난 것으로 앎) 테스트 없이 감정사가 판정하고, 감정서의 e2e 절에 그 오류를 남긴다. 까닭을 모르는 실패(UIA 도우미 고장, 시간 초과)는 앱 결함으로 넘기지 않고 인프라 오류로 다룬다.
- **앱이 쓴 파일**: 첫 화면 찍기와 앱을 띄울 때마다 끈 뒤(중단돼도), 앱이 작업 사본에 쓴 것(상대 경로로 저장하는 앱)을 치운다. 추적 파일은 되돌리고 새 파일은 증거 폴더의 `app-<label>/`로 옮긴다. 다음 테스트가 앞 테스트의 저장을 보지 않고, 다시 구현할 때 커밋에 들어가지 않게. 검증자의 위반이 아니므로 기록에 경고만 남긴다. e2e에서는 `.gitignore`에 걸린 새 파일도 옮긴다(앱 데이터 파일을 무시 목록에 두는 앱). 기준선은 첫 화면 찍기로 앱을 한 번 띄운 뒤에 떠, 그때 생긴 빌드 결과(`bin/`, `obj/`)는 테스트마다 옮기지 않는다. 치우지 못하는 것: 이미 있던 무시 파일의 수정, 이미 있던 추적 안 된 폴더 안의 새 파일(git이 폴더 한 줄로 접음), 감정 중에 Headquarters가 죽었다가 재개한 경우(재개하면 기준선을 새로 뜸).
- **설계·구현 안내**: 설계 담당에게는 UIA로 할 수 없는 것(직접 그린 화면의 내용, 색·위치·크기, 끌기, 조합키, 파일 대화 상자, 앱 밖)을 e2e로 쓰지 말고, e2e 기준의 컨트롤에 AutomationId를 붙이게 명세하라고 한다. 구현 담당에게는 그 컨트롤에 AutomationId를 붙이라고 한다(WinForms `Name`, WPF `x:Name`, HTML `id`).
- **실제 데이터**: 앱 데이터 폴더 환경 변수를 따르지 않고 Windows 폴더 API로 데이터 위치를 찾는 앱(.NET `GetFolderPath`, Electron `app.getPath`)은 테스트의 저장·삭제가 길드장의 실제 데이터를 바꾼다. 앱 밖에서 막을 방법이 없어 설계 담당과 감정사에게 그런 앱의 저장·삭제를 e2e로 쓰지 말라고 한다.
- **파일 위치**: `runs/<run-id>/e2e/round-N/`에 `ui-tree.txt`, `ui-s<단계 ID>.png`, `tests.json`, `results.json`, `<기준 ID>.png`, `app-s<단계 ID>/`(띄울 때마다 앱 출력 로그), `appdata-s<단계 ID>/`.

**읽기 전용**은 두 겹으로 강제한다.
- agy `--settings`의 deny 규칙: `write_file(*)`, `command(*)`
- 검증이 끝나면 앱이 `git status`로 확인한다. 추적 파일이 바뀌었으면 되돌리고 `verifierModifiedFiles`를 기록한다. 추적되지 않는 새 파일은 증거 폴더로 옮긴다.

### 7.3 검사 산출물

CLI처럼 화면이 없는 거래처는 결과가 그림(렌더, 차트, 이미지 처리)이어도 감정이 코드와 숫자만 보고 판정했다. 감정은 명령을 실행할 수 없어 그림을 직접 만들 수 없기 때문이다(2026-12-07, Rust 메시 CLI 시험). 그래서 정해진 검사가 그림을 남기고 감정이 그것을 연다.

- 앱이 구현 회차의 정해진 검사를 돌릴 때 환경 변수 `HQ_ARTIFACTS_DIR`로 빈 폴더(`runs/<run-id>/artifacts/checks-s<단계 ID>/`, 작업 사본 밖)를 준다. 기준선 검사와 구현 담당의 샌드박스에는 주지 않으므로 테스트는 변수가 있을 때만 파일을 남긴다.
- 설계 담당은 그림으로 확인할 결과면 테스트가 남길 파일 이름을 명세에 적고, 그 기준을 `review`로 쓴다(기준에 파일 이름과 볼 것). 검증 종류는 늘리지 않는다.
- 감정 프롬프트에는 그 폴더의 그림 경로(PNG·JPEG, 이름순 최대 24개, 하나에 8MB 이하)와 그 밖의 파일 이름을 넣는다. 감정은 그림 기준을 그림을 열어 판정하고, 기준이 말하는 그림이 없으면 `fail(implementation)`이다. 명세가 `HQ_ARTIFACTS_DIR`를 말하는데 폴더가 비었으면 그것도 알린다. Claude 감정에는 이 폴더와 그 회차의 `e2e/round-N`(앱 첫 화면 그림)을 `--add-dir`로 읽게 연다(4.2절 표). Codex 읽기 전용 샌드박스는 원래 작업 폴더 밖도 읽는다. agy 감정에는 같은 폴더를 `read_file(<폴더>)` 허용 규칙으로 준다(2026-12-11부터, 4.2절). 읽기 전용 agy는 규칙이 없어도 작업 폴더 밖을 읽는다(2026-12-12 확인, 4.2절).
- 폴더를 훑을 때 연결(심볼릭 링크·정션)은 따라가지 않는다.
- 감정서(`artifacts`)와 결재 화면에 같은 그림을 보인다.

## 8. 무결성 보호

- 승인한 의뢰서와 감정서는 앱 데이터에 있어 에이전트가 손댈 수 없다(5.1절). 구현·감정 에이전트는 프롬프트로 받은 승인본만 기준으로 삼는다. 그래서 작업 폴더 안에 따로 보호할 파일이 없다(2026-12-08 전에는 `.headquarters/`를 보호하고 바뀌면 되돌렸다).
- 에이전트가 커밋해서 HEAD가 움직였으면 마지막 앱 커밋으로 soft reset해서 변경 내용은 남기고 커밋만 되돌린 뒤 기록한다.
- 구현 단계가 끝나면 앱이 변경 사항을 커밋한다(제목과 본문은 구현 담당이 최종 응답에 적은 것, 5.1절). Codex에게는 커밋하지 말라고 지시한다.
- 최종 게이트에서는 diff 통계를 보여 주고, `.env*`나 빌드 결과물 같은 위험한 파일이 커밋됐으면 경고한다.

## 9. 작업 공간과 git

- 대상 폴더는 git 저장소여야 한다. 아니면 등록할 때 `git init`을 제안한다.
- 실행마다 worktree와 브랜치를 만든다. base는 실행 시작 시점의 기본 브랜치 HEAD다.
- 브랜치 이름은 `[접두사/][YYYYMMDD-]<slug>`. 접두사는 AI 추천(설계 담당이 feat·fix·docs… 가운데 고름, 저장소에서 쓰는 접두사가 있으면 그 관례), 사용자 이름(gh 로그인 또는 영어 git user.name), 직접 입력, 없음 가운데 하나이고 날짜는 따로 켠다. 기본은 AI 추천, 날짜 없음. 길드 설정이 기본이고 거래처마다 따로 정할 수 있다. 접수할 때 규칙을 의뢰에 적어 두므로 나중에 설정을 바꿔도 진행 중인 의뢰는 그대로다. 저장소에 같은 이름(로컬·원격, 대소문자 무시)이 있으면 끝에 `-2`…를 붙인다. 이 기능 전의 의뢰는 `hq/<YYYYMMDD>-<slug>`를 쓴다.
- 완료 처리는 프로젝트별 기본값을 따르고, 최종 게이트에서 바꿀 수 있다.
  - **로컬 머지**: 기본 브랜치에 `--no-ff`로 머지해서 spec과 report 커밋 이력을 남긴다. 푸시는 사람이 한다. 사용자의 실제 체크아웃이 기본 브랜치이고 깨끗할 때만 머지하고, 아니면 이유를 보여 주고 최종 게이트에 머문다. 충돌이 나면 `merge --abort` 후 사람에게 넘긴다.
    - 의뢰를 시작한 뒤 기본 브랜치가 앞으로 갔으면, 머지하기 전에 기본 브랜치를 작업 사본에 먼저 합친다. 충돌 없이 합쳐지면 검사만 다시 돌리고 통과하면 머지한다. 충돌하면 구현 담당이 같은 세션에서 풀고, 검사와 검증을 다시 거쳐 최종 게이트로 돌아온다. 기본 브랜치가 계속 앞으로 가서 3번 합쳐도 머지하지 못하면 사람에게 넘긴다. 버린 방법은 [decisions.md](decisions.md)의 "번호 없이 정한 기본값"에 있다.
    - 충돌 없이 합쳐지면 검증 없이 검사만 다시 돈다. 글자로는 충돌하지 않아도 뜻이 어긋날 수 있지만(한쪽이 바꾼 함수를 다른 쪽이 옛 뜻으로 부름) 대부분 검사가 잡는다. main이 움직일 때마다 검증 비용을 들이지 않으려고 알고 둔 틈이다.
  - **PR**: 브랜치를 푸시하고 `gh pr create`를 실행한다. 원격 저장소가 있는 프로젝트에서만 쓸 수 있다.
    - 원격은 `origin`이다. 원격이 없거나, 작업을 시작한 커밋(base)이 `origin/<기본 브랜치>`에 없으면(사용자가 아직 push하지 않은 커밋이 PR에 섞임) 이유를 보여 주고 최종 게이트에 머문다. 확인 전에 `git fetch`로 원격 기본 브랜치를 받는다.
    - 사용자의 체크아웃은 건드리지 않는다(브랜치 ref를 그대로 push). 원격이 GitHub이면 `gh`에 `--repo owner/name`을 넘겨 원격이 여럿이어도 묻지 않게 한다.
    - 같은 브랜치로 열린 PR이 이미 있으면(이전 시도에서 만들고 끊김) 그 PR을 쓴다.
    - PR 제목은 머지 제목(설계 담당이 저장소 관례대로 쓴 `commit.title`, 없으면 spec의 첫 제목), 본문은 목표, 기준별 판정 표, 검사 결과, spec·report 경로다. 본문 사본은 앱 데이터 `runs/<run-id>/pr-body.md`.
    - fetch·push·gh가 실패하면 단계 오류로 1회 자동 재시도하고, 또 실패하면 사람에게 넘긴다(`merge` 종류: 같은 작업 다시, 최종 결재로 돌아가 머지 고르기, 취소). 원격 git은 이벤트 루프를 막지 않게 비동기로 실행한다(heartbeat).
    - 완료하면 PR 주소를 실행에 기록하고(`pr_url`, 상태 `pr_state`는 열림), worktree를 정리한다. 브랜치는 PR이 머지될 때까지 남긴다.
    - **PR 따라가기** (2026-12-08, `engine/pr-follow.ts`): 앱이 열려 있는 동안 1분마다 확인할 때가 된 PR을 `gh pr view <주소> --json state,mergedAt,closedAt`으로 읽어 열림·머지됨·닫힘을 실행에 적는다(`pr_state`, 머지·닫은 시각 `pr_state_at`, 확인한 시각 `pr_checked_at`). 실행마다 간격은 끝난 지 하루 안이면 10분, 30일 안이면 2시간이고, 그 뒤로는 사람이 상세의 "다시 확인"을 누를 때만 본다. 머지됐거나 닫힌 PR은 더 보지 않는다(닫은 PR을 다시 여는 것은 따라가지 않음).
      - 상태가 바뀌면 `pr.state` 이벤트를 낸다(기록·`hq log`·화면이 다시 읽음). 처음 확인해서 열려 있는 것은 바뀐 것이 아니라 알리지 않는다. 끝난 실행의 상태와 `updated_at`은 바꾸지 않는다. 상태는 지금 값을 확인하고 바꾼다: 주기 확인과 "다시 확인"이 겹쳐 다른 쪽이 먼저 적었으면 그 값을 다시 읽어, 머지·닫힘이면 그대로 두고 열림이면 이쪽이 읽은 것으로 다시 해 본다. 그래서 이벤트는 한 번이고, 늦게 읽은 열림이 머지를 되돌리지 않는다.
      - gh를 부르지 못하면(설치·로그인·네트워크) 상태는 그대로 두고 확인한 시각과 까닭(`pr_check_error`)을 적어 다음 간격까지 다시 부르지 않는다. 주기 확인은 알림을 띄우지 않으므로 화면 상세와 `hq status`에 "상태를 읽지 못함"과 까닭을 보인다(오래된 상태를 방금 확인한 것으로 읽지 않게). 다음에 확인하면 지운다. 브랜치를 지우는 등 PR이 머지된 뒤의 정리는 하지 않는다.
      - **보이는 결과** (2026-12-08, `pr-outcome.ts`): 실행 상태 `done`은 길드가 할 일을 마쳤다는 뜻이고, PR로 납품한 의뢰가 실제로 반영됐는지는 PR이 머지됐는지로 안다. 그래서 상태 기계는 그대로 두고 보이는 결과만 PR 상태로 가른다(`prOutcome`): 머지됨은 의뢰 완료, 열림·모름은 납품·검수 중, 닫힘은 돌려보냄, 열림·모름인 채로 30일이 지나 저절로 보지 않는 것은 납품함(확인 안 함). 게시판 배지와 색, 상세, 본부 장면(축하는 머지된 뒤, 닫히면 돌려보냄. 끝난 의뢰는 1분 뒤 홀을 떠나므로, 그 뒤에 머지되면 장면과 길드원 카드에는 축하가 없고 게시판 배지만 바뀐다), 장부 합계(완료·돌려보냄·검수 중), `hq status`·`hq list`가 이 말을 쓴다. 게시판은 검수 중인 의뢰를 진행 중과 끝난 의뢰 사이 "의뢰인 검수 중" 묶음에 둔다.
      - 알림: PR로 납품하고 끝나면 "의뢰 완료" 대신 "납품함", 주기 확인에서 닫힘을 발견하면 "돌려보냄"(소리 있음, 창을 보고 있으면 앱 안 알림)을 띄운다.
- 머지한 뒤에는 worktree를 정리하고 머지된 브랜치를 지운다(`branch -d`, 이력은 머지 커밋에 남는다). 실패하거나 취소한 실행은 worktree만 정리하고 브랜치는 남긴다.

## 10. 권한과 인증

| 단계 | 권한 |
|---|---|
| 설계 | 읽기 전용 (읽기 도구만, 권한 요청은 자동 거부) |
| 구현 | worktree 안에서만 쓰기와 명령 실행, 네트워크 허용. `%TEMP%` 쓰기는 빌드 도구 때문에 허용(Codex 기본 동작). Claude·Antigravity에게 맡길 때는 4.2절 |
| 검증 | 읽기 전용 (+ 앱의 사후 확인) |

- 각 CLI에 이미 로그인된 구독을 그대로 쓴다. `hq doctor`와 앱의 에이전트 상태 창은 세 CLI의 설치와 버전(Codex는 샌드박스도)을 확인한다. 로그인 상태는 실행 전에 따로 확인하지 않는다.
- **정책 메모**
  - Claude: 본인 구독으로 공식 바이너리를 그대로 호출하는 것은 허용 범위다. Agent SDK는 API 키를 권하므로 쓰지 않는다.
  - Antigravity: 약관 §6이 다른 도구에서 headless로 호출하는 것을 허용한다(2026-12-01경 개정). OAuth 토큰을 직접 쓰는 것은 금지다. S1에서 다시 확인했다(2026-12-05).

## 11. 운영

- **대기열**: 동시 실행은 기본 제한 없음이고 앱의 길드 설정에서 1~10개로 제한할 수 있다(2026-12-06 사용자 결정, 처음에는 1개). 같은 거래처의 E2E 개발 서버는 주소가 같아서 차례로 쓴다.
  - 함께 돌려도 되는 근거: 기준선은 의뢰마다 자기 작업 사본에서 잰다. 로컬 머지(`completeMerge`)와 기본 브랜치 합치기(`syncDefault`)는 동기 git이라 한 앱 안에서 다른 의뢰가 끼어들지 않는다. 여기에 `await`을 넣으면 같은 거래처의 의뢰 둘이 사용자 체크아웃에 겹쳐 머지할 수 있다. 앱이 알 수 없는 위험은 검사 명령이 고정 포트나 같은 파일을 쓰는 경우다.
- **차례 잇기** (2026-12-09, 결정 62): 의뢰를 붙일 때 앞 의뢰 하나를 고르면, 앞 의뢰가 머지된 뒤에 그 위에서 시작한다. 큰 일을 의뢰 여러 건으로 나눠 미리 걸어 두려는 것이다. 함께 돌던 의뢰가 먼저 머지되면 뒤 의뢰가 최종 머지 때 기본 브랜치 충돌을 풀어야 하는 일(2026-12-09 `20261209-120e`)도 줄인다.
  - **고를 수 있는 앞 의뢰**: 같은 거래처의 의뢰 하나(`runs.after_run_id`). 끝나지 않은 의뢰, PR이 아직 머지되지 않은 완료 의뢰, 이미 머지로 끝난 의뢰(바로 시작)를 받는다. 취소·실패했거나 PR이 닫힌 의뢰는 붙일 때 거절한다. 앞 의뢰는 바꾸지 않는다(그래서 고리가 생기지 않음). 뒤 의뢰가 또 다른 의뢰의 앞 의뢰가 될 수 있고(사슬), 한 의뢰 뒤에 여러 의뢰를 걸 수도 있다(앞 의뢰가 끝나면 함께 시작).
  - **기다림**: 뒤 의뢰는 접수(`queued`) 상태로 기다린다. 새 상태를 두지 않는다. 엔진의 준비 단계가 앞 의뢰를 보고, 아직이면 아무것도 쓰지 않고 돌려준다(`AdvanceResult.after`). 기다리는 의뢰는 진행기의 자리(동시 진행 제한)를 차지하지 않는다. 앱은 앞 의뢰가 끝나거나 PR 상태가 바뀌면 그 뒤 의뢰를 바로 다시 보고, 다른 프로세스(`hq cancel` 등)가 바꾼 것은 밖의 의뢰 맡기(3초마다)가 함께 본다.
  - **시작**: 앞 의뢰가 완료(로컬 머지, 바뀐 것 없음)되면 그때의 기본 브랜치에서 준비·설계를 시작한다. 앞 의뢰가 PR로 끝났으면 PR 따라가기(9절)가 머지를 본 뒤에 시작하고, 원격(`origin`)의 기본 브랜치를 가져와 그 위에서 시작한다(사용자 체크아웃의 기본 브랜치에는 아직 PR이 없음). 뒤 의뢰가 기다리는 PR은 따라가는 기간(30일)이 지나도 10분마다 확인한다.
  - **앞 의뢰가 머지되지 않고 끝나면**(취소, 실패, PR 닫힘, 기록이 없어짐): 뒤 의뢰는 시작하지 않고 사람에게 넘긴다(호출 종류 `after`). 고를 것은 "앞 의뢰 없이 지금 시작"(`start_now`: 앞 의뢰를 떼고 지금의 기본 브랜치에서)과 취소다. 앞 의뢰 뒤의 준비(머지된 원격 기본 브랜치 가져오기 등)가 거듭 실패한 작업 오류 호출에도 같은 작업 다시와 함께 지금 시작을 둔다(원격을 고칠 수 없을 때 취소하고 다시 붙이지 않아도 되게). 결재를 위임받은 세션은 지금 시작을 고를 수 있고(다시 시키기와 같은 무게), 취소는 전부 맡겼을 때만 한다(결정 56·58).
  - **기다리지 않고 시작**: 기다리는 동안 사람은 앞 의뢰를 떼고 바로 시작하거나(`runs.startNow`) 취소할 수 있다. 앞 의뢰의 PR을 gh로 확인하지 못해 오래 기다릴 때도 이것으로 푼다. 앞 의뢰가 이미 머지되었으면(차례를 기다리는 중) 떼지 않는다: 떼면 PR로 머지된 변경 없이 사용자의 기본 브랜치에서 시작한다.
  - 기다리는 의뢰는 "할 일"(떼어 돈 엔진이 스스로 끝나지 않는 까닭, 결정 60)로 세지 않는다. 트레이가 붙은 엔진은 끄기까지 살고, 트레이 없는 엔진이 끝났으면 다음에 앱을 열 때 앞 의뢰의 상태를 보고 시작한다.
  - 개발용 CLI는 `hq submit --after <실행 ID>`로 건다. `hq status`·`hq wait`는 기다리는 앞 의뢰를 보이고, 앞 의뢰를 기다리는 동안은 "아무도 진행하지 않음"(stalled)으로 보지 않는다.
- **실행 소유권(lease)**: 실행 하나는 한 프로세스만 진행한다. 진행하는 프로세스가 `owner_pid`와 5초마다 heartbeat를 남기고, 다른 프로세스는 그 pid가 살아 있고 heartbeat가 30초 안이면 진행하지 않는다.
- **중단과 재개**: 프로세스가 죽으면 다음 `advance`가 `running`으로 남은 단계를 `interrupted`로 바꾸고, 남은 에이전트 프로세스(실행 파일 이름이 맞고, 시도를 기록한 뒤 5분 안에 시작한 것만. PID를 다시 받은 남의 프로세스를 끄지 않게)를 종료한 뒤 같은 회차를 다시 실행한다. 구현은 `started` 이벤트에서 저장한 세션 ID로 Codex 세션을 이어 가고, "이전 작업이 중단되었다"는 프롬프트로 남은 작업을 마무리시킨다.
- **단계 오류**: 에이전트 오류, 출력 없음, 스키마 불일치, 시간 초과, 설치 실패는 같은 단계를 1회 자동으로 다시 하고, 또 실패하면 사람에게 넘긴다. 재시도 횟수(`impl_retries`)는 차감하지 않는다.
- **타임아웃**: 단계마다 둔다. 프로젝트별로 설정한다(`timeouts`). 기본값은 설계 15분, 구현 45분, 검증 20분, 정해진 검사 15분, 설치 15분, 개발 서버 준비 120초, E2E 테스트 하나 30초, 데스크톱 앱 창 60초다.
- **취소**: 언제든 할 수 있다. 자식 프로세스 트리 전체를 종료한다.
  - 진행 중인 프로세스가 없으면(게이트, 일시정지, 중단) 그 자리에서 취소한다. 있으면 실행에 취소 요청(`cancel_requested_at`)을 남기고, 진행 중인 프로세스가 1초마다 확인해 에이전트·검사·개발 서버를 멈춘 뒤 취소한다. 요청을 처리하기 전에 그 프로세스가 죽으면 다음에 이어 갈 때 취소한다.
  - 취소하면 worktree를 정리하고 브랜치는 남긴다. 개발용 CLI는 `hq cancel [실행 ID]`이고, 게이트에서 답을 기다리던 `hq run`은 상태가 바뀐 것을 보고 묻기를 그만둔다.
- **남은 하위 프로세스** (결정 44): Codex의 명령 실행기와 그 아래 테스트 서버가 Codex가 끝난 뒤에도 남아 worktree를 붙잡는다. 에이전트·검사 명령마다 자손 프로세스를 기록해 두고 끝난 뒤 남은 것을 종료한다(Windows). worktree 정리 실패는 경고만 하고 실행을 멈추지 않는다.
  - 자손은 pid와 시작 시각으로 알아본다(Windows는 PID를 금방 다시 쓴다). 새 자손은 살아 있는 자손 아래에서 부모보다 늦게 시작한 것만 찾고, 끝난 자손 아래로는 찾지 않는다(그 PID를 받은 남의 프로세스의 자식과 가릴 수 없다). 띄운 명령 자신만은 끝난 뒤에도, 끝나기 전에 띄운 자식을 찾는다(`start ""`, 분리된 손자).
  - 자손 기록은 명령이 3초를 넘기면 시작해 3초마다 하므로, 기록과 기록 사이에 손자를 띄우고 끝나는 중간 프로세스(cmd.exe 등)의 손자는 놓칠 수 있다(M7에서 2개).
  - 끄기 직전에 그 pid의 시작 시각을 다시 보고, 부모부터 트리째(`taskkill /T`) 끈다. 로그에는 부모 pid와 시작 시각을 함께 남긴다. 명령이 끝난 뒤의 취소·시간 초과는 그 pid를 끄지 않는다(`killChildTree`).
  - 명령이 끝났는데 남은 프로세스가 출력 파이프를 물려받아 쥐고 있으면 5초 뒤 파이프를 끊고 정리한다(에이전트·검사 명령 모두). 명령이 끝난 뒤에는 시간 초과로 치지 않는다.
  - 직접 써 보기는 띄운 pid, 띄운 시각, 그 pid를 쥐고 있던 마지막 시각(5초마다, 끝나면 끝난 때)을 실행 폴더에 적는다(`pid.json`). 앱·엔진이 비정상으로 끝나면 띄운 것(cmd, 작업 개체 도우미)은 함께 끝나고 그 아래(개발 서버, 실행기가 띄운 앱)가 남는다. 다음에 켤 때 띄운 것이 살아 있으면 그 아래를, 끝났으면 그 pid를 부모로 두고 그 사이에 시작한 프로세스와 그 아래를 끈다. 프로세스 목록을 읽지 못하면 기록을 두고 다음에 다시 한다.
  - 개발 서버 명령이 서버를 떼어 띄우고 먼저 끝나면(`start /b` 등) 끌 때 같은 규칙(명령이 끝나기 전에 그 아래에서 시작한 것)으로 찾아 끈다(직접 써 보기, E2E 모두).
- **앱 띄우기** (직접 써 보기, 감정의 앱 창 찍기와 데스크톱 앱 e2e, 결정 44·54)
  - 앱 명령을 Windows 작업 개체 안에서 띄워, 실행기(`Update.exe --processStart`)가 앱을 띄우고 곧바로 끝나도 앱을 잡는다(`win-job.ts`. 작업 개체 도우미를 컴파일하지 못하면 자손 기록으로).
  - 감정의 앱 창 찍기는 도우미가 만든 숨은 데스크톱(`CreateDesktop`)에서 앱을 띄워 `PrintWindow`로 찍는다. 길드장 화면에 창이 뜨지 않고 포커스도 가져가지 않는다(WinForms·Electron 확인).
  - WPF 창(클래스 `HwndWrapper[`, 레이어 창 빼고)이면 그림과 상관없이 보이는 화면에서 다시 띄워 찍는다. 하드웨어로 그리는 WPF는 입력을 받는 데스크톱이 아니면 내용을 그리지 않는데, 유리 틀(`WindowChrome`)이면 DWM이 창 단추와 바탕(Mica, 어두운 모드)을 그려 화소로는 가릴 수 없다(검토에서 화소 판정이 변형마다 새로 빠짐). 소프트웨어 렌더링 WPF는 숨은 데스크톱에서도 그리지만 밖에서 구별할 수 없어 함께 다시 찍는다. WPF 앱은 두 번 띄우는 셈이라 두 번째는 새 앱 데이터 폴더로 띄운다(첫 실행이 작업 폴더에 남긴 파일은 그대로).
  - 다른 앱은 첫 화면이 정말 한 색일 수 있어(빈 폼, 로딩 화면) 다시 띄우지 않고 기록에 "내용 칸이 한 가지 색"을 남긴다. 기록의 찍기 줄에 찍은 곳(숨은 화면·보이는 화면)이 남고, 도우미가 숨은 데스크톱을 못 만들면 앱 출력에 한 줄 남긴다.
  - 숨긴 앱과 `hq` CLI(`HQ_HIDDEN=1`)에서는 직접 써 보기와 앱 창 찍기를 숨은 데스크톱에서만 한다. 보이는 화면에서 다시 띄우지 않고, 숨은 데스크톱에서 띄울 수 없으면(도우미가 없거나 데스크톱을 못 만듦) 띄우지 않고 실패한다. 숨은 데스크톱에서 찍은 WPF 창은 감정 프롬프트와 결재 화면에 알리고, 도우미·숨은 데스크톱 때문에 띄우지 못한 것은 앱 결함이 아니라고 알린다. (점검의 `--show`는 `HQ_QUIET`만 주므로 길드장이 보는 화면에서 띄운다.)
  - 앱에는 `HQ_*` 환경 변수를 넘기지 않고 `HQ_HOME`만 실행 전용 폴더로 준다(거래처가 Headquarters 자신이면 `HQ_HIDDEN`으로 창을 숨기거나, Electron이 `APPDATA`를 따르지 않아 길드장 앱의 데이터와 단일 실행 잠금을 씀).
  - 작업 개체를 빠져나간 앱(Store판 Python 등)도 숨은 데스크톱에 창이 있으면 끝날 때 끈다(보이지 않는 곳에 남지 않게).
- **사용 한도**: 이벤트나 에러로 감지하면 `paused_usage_limit` 상태로 바꾸고 진행한 단계를 보존한다. 리셋 시각을 알 수 있으면 그때 자동으로 재개하고, 모르면 사람이 재개한다. 이 규칙은 엔진의 `driveRun`에 있어 앱의 진행기와 개발용 CLI가 함께 쓴다. 개발용 CLI에서는 실행 중인 `hq run`/`hq resume` 프로세스가 리셋 시각까지 기다렸다가 이어 가고, 프로세스를 닫았으면 나중에 `hq resume`으로 이어 간다.
  - Claude: `rate_limit_event.rate_limit_info`에 `status`, `resetsAt`(Unix 초), 5시간·7일 창별 `utilization`이 온다. 2026-12-08 Claude Code 2.1.339의 실제 5시간 한도에서 최상위 `status: "rejected"`와 `rateLimitType: "five_hour"`를 확인했다(S7). 뒤따른 `result`는 `subtype: "success"`, `is_error: true`, `api_error_status: 429`였고, 같은 리셋 시각을 표시했다. 구조화 이벤트는 최상위 `status`가 `rejected`일 때 한도로 처리한다.
  - Codex: 한도 신호가 메시지 텍스트로만 온다. 2026-12-09 codex-cli 0.174.0의 실제 5시간 한도에서 `error` 다음 `turn.failed`가 같은 문구 "You’ve hit your usage limit. … or try again at 1:31 AM."로 왔다(S7, 작업 도중과 시작하자마자 둘 다). 시각은 리셋 날이 오늘이면 시:분만, 아니면 `Dec 15th, 2026 8:31 PM` 꼴이고 초를 버린다(실제 리셋 01:31:40). 그래서 초가 없는 시각은 그 분이 끝날 때를 재개 시각으로 잡는다. 분의 시작으로 잡으면 리셋 전에 재개해 다시 막히고, 그때 받은 같은 문구의 시각은 지난 것이라 다음 날로 읽혀 24시간을 쉰다. 두 의뢰 모두 구현을 Claude Code에 넘겼다.
  - 재개 시각이 이미 지났으면 모르는 것으로 본다(곧바로 다시 막히는 되풀이를 막음). 자동 재개는 재개 시각에서 5초 더 기다린 뒤 한다. 사용 한도는 단계 오류로 세지 않는다.
- **사용 한도 넘기기** (2026-12-07, 결정 51): 담당이 한도에 걸리면 쉬기 전에 다른 에이전트에게 넘긴다. 넘겨받은 에이전트가 같은 단계를 새 세션으로 이어 가고, 의뢰는 쉬지 않는다. 길드 설정에서 끌 수 있다(기본 켬, 설정 키 `limitHandover`).
  - **누가 받나**(`handoverCandidates`, `engine/limit-handover.ts`): 지금 담당과 이 의뢰에서 한도에 걸린 에이전트는 받지 않는다. 감정은 이 의뢰에서 구현한 에이전트와 지금 구현 담당이 받지 않고, 구현은 지금 감정 담당이 받지 않는다(자기 코드를 자기가 감정하지 않게, 1절 가설). 설계는 감정 담당을 뒤로 미룬다. 기본 배치에서는 구현이나 감정이 막히면 Claude만 받을 수 있고, 설계가 막히면 Codex가 먼저 받는다. 길드장이 처음부터 같은 에이전트에게 구현과 감정을 맡긴 배정은 그대로 두고, 넘길 때만 이 규칙을 지킨다.
  - **받기 전에 확인**: 준비 확인(`checkReady`)이 실패하면 건너뛴다. 길드장이 직접 쓰는 에이전트(길드 설정, 기본 Claude Code)는 구독 사용량의 가장 높은 창이 80% 아래일 때만 받는다(길드장 몫을 남김). 사용량을 읽지 못하면 받지 않는다. 사용률은 넘겨받을지 정할 때만 보고, 원래 담당을 미리 멈추는 데는 쓰지 않는다(결정 27 그대로).
  - **넘기면**: 의뢰의 역할 배정 사본(`runs.config_json`의 `roles`)을 바꾼다. 그 역할은 넘겨받은 에이전트가 계속 맡는다(돌아가면 세션이 또 끊김, 단계 경계는 아래). 새 의뢰는 거래처 설정대로 시작한다. 막힌 에이전트는 풀리는 시각·걸린 시각과 함께 `runs.limited_agents_json`에 남겨(`{ until, at }`, 넘길 곳이 없어 쉴 때도) 다시 받지 않게 한다. 시각을 모르는 것은 걸린 뒤 1시간(`UNKNOWN_LIMIT_MS`) 동안만 막힌 것으로 보고(결정 64), 쉬었다 재개하면 지운다. 걸린 시각이 없는 옛 기록의 시각 모르는 것은 풀린 것으로 읽는다. 이벤트는 `limit.handover`(역할, 원래 담당, 받은 에이전트, 원래 담당의 재개 시각)다.
  - **다음 단계에서 돌려주기** (2026-12-09, 결정 64): 단계로 나눈 의뢰(3.3절)가 다음 단계를 열 때, 넘겼던 구현·감정은 원래 담당(그 역할의 첫 `limit.handover`의 `from`)의 한도가 풀렸다고 확실히 알 때만 돌려준다(`returnRoles`, 다음 단계는 어차피 새 세션이다). 확실하다는 것은 막힌 기록에 풀리는 시각이 있고 그 시각이 지났다는 것이다(`surelyReleased`). 시각을 모르는 한도는 1시간이 지나도, 기록이 없어도(쉬었다 재개하며 지움) 돌려주지 않는다. 돌려준 뒤에도 넘길 때의 규칙(구현과 감정은 다른 에이전트, 새 감정 담당은 이 의뢰에서 구현한 적 없음)을 지킨다. 다만 길드장이 처음부터 같은 에이전트에게 구현과 감정을 맡긴 배정으로는 돌아갈 수 있다. 이벤트는 `limit.handover`에 `cause: 'returned'`.
  - **사람이 골라 재개** (2026-12-09, 결정 64): 사용 한도로 쉬는 의뢰를 사람이 다른 에이전트로 지금 재개할 수 있다(화면의 "○○에게 맡겨 이어 가기", `runs.resume`의 `agent`, `hq resume --agent`). 재개 시각을 기다리지 않는다. 고를 수 있는 것(`resumeChoices`)은 넘길 때의 규칙으로 엔진이 정하고 준비 확인(설치·로그인)이 실패하는 에이전트는 뺀다(확인 결과는 1분 둠). 막힌 기록과 길드장 몫의 사용률 상한은 사람이 넘는다(고른 에이전트의 막힌 기록은 지움). 고른 뒤는 엔진이 넘길 때와 같다(구현이면 앞 담당의 세션을 버리고 `handover` 모드로 같은 회차). 이벤트는 `limit.handover`에 `cause: 'chosen'`, 이어서 `limit.resumed`.
  - **구현을 넘기면**: 앞 담당의 세션은 버리고(`impl_session_id`), 같은 회차를 프롬프트 모드 `handover`로 다시 한다. 앞 담당이 하다 만 변경은 작업 폴더에 그대로 두고, 새 담당에게 `git status`와 `git diff`로 확인하고 이어 가라고 한다. 재시도 회차였으면 고쳐야 할 문제도 함께 준다. 구현 회차와 재시도 횟수는 늘지 않는다.
  - **감정·설계를 넘기면**: 같은 단계를 처음부터 다시 한다(감정은 E2E 테스트 작성부터).
  - 넘겨받을 에이전트가 없으면 지금처럼 쉰다. 넘겨받은 에이전트도 한도에 걸리면 다시 넘기기를 시도한다(두 번 넘긴 실물은 [validation.md](validation.md) 4절).
  - **쉬는 동안 다시 넘기기** (2026-12-09, 결정 64): 받지 못한 까닭이 재개 시각보다 먼저 풀리면 그때 엔진이 스스로 다시 넘겨 본다(사람이 고르기를 기다리지 않음). 풀리는 시각은 길드장 몫 에이전트면 80% 이상인 사용량 창이 모두 리셋되는 때(`usageDropsAt`, 사용률은 창이 리셋될 때만 내려감), 이 의뢰에서 앞서 한도에 걸린 에이전트면 막힌 것으로 보는 끝(`limitEndsAt`: 풀리는 시각, 모르면 걸린 뒤 1시간)이다. 사용량 창의 리셋 시각은 분 단위라 1분 더 기다린다. 넘기면 쉬기 전 단계로 돌아가 넘겨받은 에이전트가 이어 가고 `limit.handover` 뒤에 `limit.resumed`를 낸다. 넘겨받을 수 있는지 보는 사이(사용량 읽기는 몇 초) 사람이 골라 재개했으면 엔진은 배정을 바꾸지 않고 사람이 고른 대로 이어 간다. 다시 해 볼 시각은 엔진 프로세스에만 두므로, 엔진을 다시 켜면 쉬는 의뢰의 첫 진행에서 바로 다시 해 본다. 재개 시각을 모르는 휴식(길드장이 재개)과 준비 확인 실패처럼 풀리는 때를 모르는 까닭은 다시 해 보지 않는다. 처음에는 한도에 걸린 순간에만 넘겨 봐서, 의뢰 `20261209-0126`의 감정이 Claude의 5시간 창이 3분 뒤 리셋되는데도(99% → 4%) 2시간 반을 쉬었다.
  - 여러 의뢰를 함께 진행해도 의뢰마다 한 번씩 한도에 부딪힌 뒤 넘긴다. 막힌 에이전트를 길드 전체에 알려 미리 넘기지는 않는다(부딪히는 비용이 작아서).
  - 커밋 공동 작성자는 그 역할로 실제로 일한 에이전트를 모두 붙인다(넘겼으면 둘, 5.1절).
- **Windows 알림**: 게이트 대기(사람에게 넘길 때 포함), 완료, 실패 때 보낸다. 앱 창을 보고 있을 때는 보내지 않는다. 사용 한도 일시정지는 재개 시각을 몰라 사람이 재개해야 할 때만 알린다(2026-12-09, 결정 64. 소리 없음). 시각을 아는 일시정지와 사람이 한 취소는 알리지 않는다.
- **기록**: 단계별 결과, 재시도 횟수, 소요 시간, 토큰과 비용(제공되는 경우), 사람 개입 횟수, 무결성 위반
- **보통 걸리는 시간** (2026-12-08, 화면의 진행 줄): 서비스의 `projects.typicalTimes`가 최근에 끝낸 의뢰 20건까지에서 설계(첫 설계 단계)와 구현~감정(설계 승인부터 첫 최종 결재까지, 단계로 나눈 의뢰는 단계 수로 나눔)의 중간값을 낸다. 이 거래처의 의뢰가 3건보다 적으면 모든 거래처로 센다. 단계 시간만 더하므로 결재·사용 한도 대기는 빠지고, 길드장 호출 앞뒤는 한 구간으로 센다. 화면은 지금 구간도 같은 기준으로 세고(`shared/progress.ts`), 최종 결재 승인 뒤 기본 브랜치를 충돌 없이 합쳐 검사만 다시 하는 동안은 완료 처리로 보여 준다(9절).

## 12. 기술 스택과 구조

- Electron + TypeScript (③). 화면은 프레임워크 없는 DOM과 캔버스, 엔진은 시스템 Node에서 도는 서비스 서버 프로세스(결정 45)
- TypeScript 7(strict, ESM, NodeNext), `tsc -b`, vitest, zod(스키마 → JSON Schema)
- SQLite (better-sqlite3). DB 접근은 `core/src/store.ts` 안에만 둔다. 엔진이 Electron이 아니라 시스템 Node에서 돌아서 Electron용으로 다시 빌드하지 않는다.
  - **DB 판** (2026-12-09, 결정 63): 마이그레이션(`MIGRATIONS`)은 판(`user_version`)을 올리기만 한다. 옛 판 코드가 새 판 DB를 쓰면 새 열의 뜻을 모른 채 쓴다(예: 앞 의뢰를 모르는 옛 엔진이 기다려야 할 의뢰를 바로 시작). 그래서 코드보다 높은 판의 DB는 열지 않고(`Store.open`이 `NewerSchemaError`를 던짐: 앱의 엔진, `hq` CLI 모두), 이미 연 프로세스는 판이 올라간 것을 보면 새 단계를 시작하지 않는다(엔진의 `advance`가 단계마다 확인). 떼어 돈 엔진은 판이 오른 것을 보면 쉬는 틈에 다시 켠다(engine-detach.md 3.8절): 도는 단계를 끝내고 디스크의 지금 빌드로 다음 엔진을 띄운다. 다음 엔진도 옛 판이면 DB를 열지 못하고 그 까닭을 남긴 채 끝난다(새로 빌드해야 함). 자식 엔진은 도는 단계를 끝낸 뒤 끝나고(종료 코드 5) 화면이 까닭을 보인다. 엔진은 밖의 의뢰 맡기 차례(3초)마다 판을 보고, 화면이 띄운 떼어 돈 엔진이 붙기 전에 끝나면 화면은 기다리지 않고 `engine.log`의 끝 줄을 보인다. 막기는 이 코드가 든 빌드부터다: 그 전 빌드로 이미 떠 있는 엔진은 새 빌드로 바뀔 때까지 막지 못한다.
- Node `child_process`로 CLI 실행
- E2E 실행: `playwright-core` + 설치된 Chrome (`channel: 'chrome'`, 브라우저를 따로 내려받지 않음)
- npm workspaces 기반 monorepo
  - `--` 뒤에 인자를 받는 npm 스크립트는 빌드를 `pre<이름>`(예: `prehq`)으로 떼고 본 스크립트는 `node`로 시작한다. Windows의 npm은 스크립트의 첫 명령이 `.cmd`(`tsc`, `npm`)이면 `--` 뒤 인자를 두 번 이스케이프해서, `tsc -b && node ...`로 합치면 `--goal "로그인 잠금"` 같은 공백 있는 인자가 `^로그인^ 잠금^`으로 깨진다.
- 엔진은 화면용 이벤트(`run.status`, `stage.*`, `agent.activity`, `agent.message`, `artifact.handoff`, `gate.*`, `limit.*` 등)를 발행하고 저장한다. ②에서는 `hq log --follow`가, ③에서는 길드 본부 화면이 이 이벤트를 쓴다([ui-concept.md](ui-concept.md)).

```
packages/
  core/       파이프라인 엔진: 상태 머신, 라우팅, 무결성 검사, git/worktree, 저장, 진행(driveRun), 직접 써 보기,
              프로젝트 등록 검사 (Electron에 의존하지 않음)
  adapters/   claude-code / codex / antigravity 어댑터와 이벤트 정규화
  service/    화면과 무관한 앱 서비스: 메서드 호출과 알림(JSON). server.js로 띄우면 stdin/stdout JSON 줄로,
              HQ_ENGINE_LISTEN=1이면 named pipe로 주고받는다 (앱과 따로 사는 엔진, 결정 59~61).
              protocol/은 그 형식과 순수 함수 (브라우저 번들에도 들어감)
  cli/        개발용 CLI: hq project add, hq run, hq status ... (단계 ②)
  desktop/    Electron 앱, 길드 본부 화면 (단계 ③). 서비스 서버(엔진)에 붙거나 띄우고 그 위에 화면만 둔다.
              엔진의 트레이 도우미(desktop/src/tray/)도 여기 있다
  plain-ui/   세계관 없는 최소 화면 (평범한 작업 목록 말). 화면을 갈아끼울 수 있는지 지키는 테스트용
```

화면과 엔진의 경계 (2026-12-07): 화면을 새 컨셉으로 갈아끼워도 core·adapters·service는 고치지 않는다.

- 엔진과 서비스가 내보내는 글(오류, 로그, 이벤트 설명, 커밋 제목, 프롬프트)은 엔진 용어(프로젝트, 목표, 실행, 명세, 검증, 취소, 사람)로 쓴다. 화면 세계관 낱말(길드, 거래처, 감정, 철회 등)은 화면에만 있다.
- 화면이 자기 말로 바꿔야 하는 것은 코드로 준다: 직접 써 보기가 꺼진 까닭(`TryOutState.reason`), 알림거리(`Notice`: 결재 대기, 완료, 실패). 글은 화면이 짓는다.
- 규칙은 엔진 한 곳에 둔다: 진행(사용 한도 쉬기·재개 포함), 결재·취소 전에 직접 써 보기 끄기, 프로젝트 등록·설정 검사, 역할 배정. 화면은 저장 전에 미리 보여 줄 때도 엔진의 것(`@hq/core/agents`)을 쓴다.
- `packages/core/test/boundary.test.ts`가 이 경계를 지킨다 (import 방향, 브라우저용 규약의 의존).
- `packages/plain-ui/test/plain-ui.test.ts`가 다른 컨셉의 최소 화면으로 등록부터 머지, 사람 호출, 취소, 직접 써 보기까지 돌리고, 서비스가 화면에 건넨 모든 것(결과, 거절 까닭, 알림)에 세계관 낱말이 없는지 본다. 여기서 실패하면 화면이 아니라 엔진·서비스를 고친다.
