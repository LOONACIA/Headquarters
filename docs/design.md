# Headquarters 설계 문서

> 상태: 확정 (2026-12-05), 기술 검증 반영. ② 엔진 + 개발용 CLI와 ③ 데스크톱 앱을 만들었고, 이 문서는 지금 코드의 동작을 적는다.
> UI 콘셉트는 [ui-concept.md](ui-concept.md)

## 1. 목적과 가설

Headquarters는 AI 코딩 에이전트 여러 개에게 역할을 나눠 맡기는 개인용 오케스트레이션 데스크톱 앱이다.

| 역할 | 에이전트 |
|---|---|
| 설계 | Claude Code |
| 구현 | Codex |
| 검증 | Antigravity |

**가설**: 서로 다른 모델이 서로의 결과를 확인하면, 에이전트 하나가 혼자 처리할 때보다 정합성(스펙대로 동작하는 정도)이 높아진다.

가설은 개발 단계 ②에서 개발용 CLI로 비교 실험을 해서 확인했다([13절](#13-가설-검증-개발-단계--끝남)). 비교 실험 기능은 그 뒤 걷어냈고(결정 49), 데스크톱 앱에도 비교 모드는 없다.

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
- `config_json`: 접수할 때 복사한 프로젝트 설정. 의뢰는 끝까지(같은 작업 다시 포함) 이 사본으로 돈다. 그래서 프로젝트 설정을 바꾸면 다음 의뢰부터 적용된다. `roles`는 접수할 때 이 의뢰만 바꿀 수 있고(`runs.create`·`runs.createMany`의 `roles`, `hq run`·`hq submit`의 `--roles`, 결정 55), 진행 중에는 사용 한도 넘기기만 바꾼다(11절).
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

한 번의 구현으로 끝내기 어려운 큰 작업은 **한 의뢰 안에서 단계로 나눠** 처리한다. 의뢰서 1개, 브랜치 1개, main 머지 1번은 그대로다. 구현, 검사, 감정만 단계마다 돈다. 버린 선택지는 이 절 끝에 있다.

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

**진행 순서**
1. **큰 의뢰 시험**: 지금 엔진으로 스튜디오 슬롯 시험 저장소에 큰 기능 하나를 맡긴다. Claude가 목표를 정하고 결재도 대신한다. 머지하지 않고 철회해서 main을 그대로 둔다.
   - **끝남**: 기준 29개, +1,766줄(앱 기록 파일 제외)짜리 의뢰가 구현 11분, 첫 감정에서 모두 합격했다. 독립 검토로도 틀린 합격은 없었다.
   - 먼저 닿는 한도는 시간이 아니라 감정 diff였다(109KB, 한도의 91%).
2. **비교 실험(13절) 걷어내기** (결정 49)
    - **끝남**: 단독 실행, `hq experiment`, 견본 스크립트를 지웠다. 의뢰 한 건의 지표(`runMetrics`)는 장부가 쓰므로 `core/src/metrics.ts`로 옮겨 남겼다.
3. **단계 구현**: 시험 결과와 상관없이 만든다. 그 뒤 같은 main에 같은 목표를 다시 맡겨 전후를 비교한다.
   - **끝남** (main에 넣음). 전후 비교: 설계 담당이 스스로 3단계로 나눴다. 단계마다 감정 diff는 한도의 36~49%였고, 전체 diff(132KB)는 나누지 않았으면 한도를 넘었다. 모든 단계가 첫 감정에서 합격했다. 대신 설계 승인부터 최종 결재까지 1.75배 걸렸다.

**버린 선택지** (2026-12-06, 길드장과 문답. 괄호는 고른 것)
- 조각마다 의뢰 1건으로 나눠 조각마다 main에 머지(Claude 추천), 조각 의뢰를 쌓고 마지막에 한 번 머지 (한 의뢰 안의 단계)
- 개요를 먼저 내고 단계마다 설계·결재 (처음에 전부 설계, 결재 1번)
- 회귀는 정해진 검사로만, 매번 모든 기준을 감정, 단계별 감정 뒤 마지막에 전체 감정 (이번 단계 + 앞 단계 E2E 다시 실행)
- 한 구현 세션을 이어 가기 (단계마다 새 세션)
- 중간에 실패하면 합격한 단계까지만 납품(Claude 추천) (일부 납품 없음)
- 나눌 기준으로 한도 숫자나 수치(기준 15개 초과 등)를 주기 (나누지 않는 게 기본, 한도 숫자는 알리지 않음). 길드장: "규모가 크지만 한도에는 닿지 않는 작업을 구현할 때도 한도에 얽매일까봐 걱정"
- 앞 단계 E2E가 다시 실패하면 옛 테스트를 그대로 불합격으로 보기 (감정사가 테스트를 새로 써서 판정. 옛 테스트가 틀렸을 수도 있다)
- 잠긴 단계의 기준을 바꾼 설계를 앱이 거절하고 호출로 (설계 결재에서 경고만. 설계 복귀는 늘 설계 결재를 거치므로 길드장이 보고 정한다)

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

세 에이전트 모두 기술 검증(15절)에서 확인했다.

| 역할 | 명령 |
|---|---|
| 설계 | `claude -p --output-format stream-json --verbose --permission-prompts none --strict-mcp-config --setting-sources project,local --json-schema '<schema>' --tools Read,Grep,Glob` (cwd = worktree, 프롬프트는 stdin, 가변 인자 `--tools`는 맨 끝) |
| 구현 | `node <codex.js> exec --json -C <worktree> <권한 프로필> -c windows.sandbox="<모드>" <격리> --output-schema <file> -o <file> -` (프롬프트는 stdin) |
| 구현 재시도 | `node <codex.js> exec resume <THREAD_ID> --json <권한 프로필> -c windows.sandbox="<모드>" <격리> --output-schema <file> -o <file> -`. **`resume`는 샌드박스 설정을 이어받지 않으므로 권한 프로필과 `windows.sandbox`를 매번 다시 넘긴다.** |
| 검증: 테스트 작성 | `agy.exe --output-format stream-json --input-format stream-json --model <Gemini 모델> --settings '{"permissions":{"deny":["write_file(*)","command(*)"]}}' --json-schema '<tests schema>' -p ''` (cwd = worktree, 환경 변수 `USERPROFILE`과 `HOME`은 앱 전용 홈, 프롬프트는 stdin에 `{"event":"user","message":{"content":…}}` 한 줄) |
| 검증: 판정 | 위와 같은 옵션 + `--conversation <conversation_id>` + `--json-schema '<report schema>'`. stdin으로 테스트 실행 결과를 넘긴다. |
| 구현을 Claude에게 맡길 때 | 설계 명령과 같고 끝부분만 `--permission-mode acceptEdits --allowedTools Bash,PowerShell --tools Read,Grep,Glob,Edit,Write,Bash,PowerShell` (결정 41, 원래 비교 실험의 단독 실행용) |
| 구현을 Antigravity에게 맡길 때 | 검증 명령의 앞부분 + `--mode accept-edits --sandbox --settings '{"toolPermission":"proceed-in-sandbox","permissions":{"allow":["read_file(<거래처>/.git)"]}}'` (결정 50, S11). 이어 가기는 `--conversation`에 같은 옵션 |
| 설계를 Codex·Antigravity에게 맡길 때 | Codex는 구현 명령과 같고 권한 프로필만 읽기 전용, `--output-schema`는 설계 스키마. agy는 검증 명령과 같은 읽기 전용(deny 규칙)에 설계 스키마. 2026-12-08 설계만 바꾸고 나머지는 기본으로 `check:desktop-live`를 돌려 둘 다 머지까지 지나갔다(설계 Codex 40초·기준 4개, agy 118초·기준 5개, 둘 다 권한 거부 없음) |

- `<codex.js>` = `%APPDATA%\npm\node_modules\@openai\codex\bin\codex.js`. npm 셈(`codex.cmd`)은 Node 20 이상에서 셸 없이 실행할 수 없다.
- `agy.exe` = `%LOCALAPPDATA%\agy\bin\agy.exe`. 설치 직후에는 이미 떠 있던 프로세스의 PATH에 없으므로 알려진 경로도 찾는다.
- agy는 **`--model`로 Gemini 모델을 반드시 지정한다.** 지정하지 않으면 어떤 모델이 쓰이는지 알 수 없고, agy에서는 Claude 모델도 고를 수 있어서 모델 다양성이 깨질 수 있다.
- agy의 `--mode plan`은 읽기 전용이 아니다(파일 쓰기 도구가 동작함, S5). 읽기 전용은 deny 규칙으로만 강제한다.
- agy에게 구현을 맡기면(결정 50, S11) 파일 도구는 `accept-edits`라 작업 폴더 안 편집만 자동 승인되고, 명령은 터미널 샌드박스 안에서만 돈다(작업 폴더와 TEMP에만 쓰고 **네트워크 없음**). 작업 폴더 밖을 읽거나 쓰려 하면 headless라 승인이 거부되고 **실행이 그 자리에서 끝난다**(구조화 출력 없음 → 단계 오류). 거래처 저장소의 `.git`은 작업 사본의 git 명령이 쓰도록 읽기만 연다. 어댑터는 init의 `permission_mode`가 `proceed-in-sandbox`가 아니면 `sandbox_mismatch`로 처리한다. 옵션 없이 띄우면(`request-review`) 파일 도구가 작업 폴더 밖과 거래처 저장소 원본까지 고쳤다.
  - 버린 조합 (S11, agy 1.5.25): `--mode auto`는 이 계정에서 쓸 수 없다며 기본 모드로 돈다. `--dangerously-skip-permissions`는 파일 도구와 명령이 모두 밖에 쓰고, `--sandbox`를 더해도 파일 도구는 밖에 쓴다. `accept-edits`만 주거나 `--sandbox`만 더하면 명령이 승인을 요구해 모두 거부된다. 여기에 `permissions.allow: command(*)`를 더해도 되지만 init의 권한 방식이 `request-review`로 남아 확인할 수 없어서 `proceed-in-sandbox`를 골랐다.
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

**확인한 것 (S9-B)**: 격리를 모두 켠 상태에서도 Codex의 worktree 쓰기, worktree 밖 쓰기 차단, TEMP 쓰기, 네트워크, resume이 S3와 같게 동작했다. agy의 `--conversation` 이어 가기와 `agy usage`도 그대로 동작했다.

**시도했지만 안 된 방법**
- Codex `skip_host_skill_discovery` 기능 플래그 (개발 중, 효과 없음)
- Codex에 `USERPROFILE`을 바꿔 주기. Windows API로 홈 폴더를 찾아서 효과가 없다.
- agy `--disable-slash-commands`. 스킬 목록은 그대로 남는다.
- agy 빈 홈에 실제 `.gemini`로 가는 정션 걸기. 스킬은 빠지지만 `~/.gemini/config/`의 전역 규칙·MCP가 따라 들어온다.
- Claude `--disable-slash-commands`. 프로젝트 스킬까지 사라진다.
- Claude `--safe-mode`. 개인 hook은 꺼지지만 개인 플러그인이 남는다.
- Codex `--ignore-user-config`나 `--disable plugins --disable apps`만 주기. 플러그인 스킬은 빠지지만 `~/.agents/skills`는 남는다(그래서 `skills.config`로 하나씩 끈다).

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

- 예전에는 `.headquarters/runs/<YYYYMMDD>-<slug>/`에 `spec.md`, `acceptance.json`, `report-<N>.json`을 커밋했다. 버린 이유:
  - 대상 저장소에 의뢰마다 폴더가 쌓인다. `.gitignore`에 넣으면 설계 승인이 실패한다(`git add`가 거부함).
  - 구현 에이전트가 같은 작업 폴더에 쓸 수 있어 보호 장치가 셋 필요했다: 구현 뒤 기록 파일 되돌리기, Codex 권한 프로필의 읽기 전용, agy의 쓰기 막기 규칙.
  - 단계 정리와 처음부터 다시가 기록 커밋을 따로 다시 만들어야 했다.
  - 잃는 것은 저장소만 보고 감정 근거를 찾는 일이다. 머지·PR 본문의 완료 기준과 끝 표기의 의뢰 번호로 앱에서 찾는다.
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
| 검증 (Antigravity) | 승인한 명세와 완료 기준, base..HEAD diff, 정해진 검사 결과(기준선 실패만 남은 검사는 그렇게 표시). blocked 재검증 때는 직전 회차의 blocked 기준과 이유. | Codex의 대화와 추론, 이전 회차의 감정서 전체 |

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

agy 브라우저 서브에이전트는 검증 품질이 좋았지만, agy 프로세스를 띄울 때마다 Chrome "허용" 클릭이 필요해 사람 없이 돌릴 수 없었다(S4). 그래서 E2E는 **검증자가 테스트를 쓰고 앱이 실행하는 방식**으로 한다(S4-P).

agy 브라우저를 다시 볼 때 알 것 (S4, agy 1.5.25): 무인 실행에서는 프롬프트를 `/browser `로 시작해야 브라우저 서브에이전트가 뜬다. 그냥 시키면 init 목록에 `browser_*`가 있어도 쓰지 못하고 기준을 모두 `pass:false`로 낸 채 `SUCCESS`로 끝난다. 허용을 누르지 않으면 60초 뒤 `chrome_devtools` MCP가 시간 초과로 끊기고, 결과는 `SUCCESS`에 `structured_output: null`이다. 미리 승인하는 방법은 문서에 없다. 스크린샷은 작업 사본에 추적되지 않는 파일로 남고 deny 규칙으로 막히지 않는다. 녹화는 홈의 `.gemini/antigravity-cli/brain/<서브에이전트 conversation_id>/recording.mp4`에 쌓인다.

1. **개발 서버**: `verify: "e2e"` 기준이 있으면 앱이 worktree에서 개발 서버를 띄우고, 준비 확인 URL이 응답할 때까지 기다린다. 명령과 URL은 프로젝트 등록 때 정한다(7.1과 같은 방식).
2. **DOM 스냅샷**: 앱이 Playwright로 첫 화면을 열어 DOM을 뜬다. 검증자는 URL·브라우저 도구를 믿을 수 없기 때문이다.
3. **테스트 작성**: 검증자가 spec, 기준, diff, 정해진 검사 결과, DOM 스냅샷을 받는다. 모든 기준을 리뷰하고, e2e 기준마다 Playwright 테스트 본문(`async function (page, assert)`)을 구조화 출력으로 낸다.
4. **테스트 실행**: 앱이 **별도 Node 프로세스**에서 `playwright-core`와 설치된 Chrome(headless)으로 실행한다. 테스트마다 새 컨텍스트, 시간 제한, 실행 후 스크린샷, 콘솔 에러를 수집한다. 스크린샷과 테스트 코드는 앱 데이터 폴더(`runs/<run-id>/e2e/`)에 저장한다.
5. **판정**: 같은 검증자 대화를 `--conversation`으로 이어서 실행 결과를 주면, 검증자가 기준별 `verdict`와 `defect`를 정해 그 회차의 감정서가 된다.

②에서 정한 세부 (M4):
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
- 감정 프롬프트에는 그 폴더의 그림 경로(PNG·JPEG, 이름순 최대 24개, 하나에 8MB 이하)와 그 밖의 파일 이름을 넣는다. 감정은 그림 기준을 그림을 열어 판정하고, 기준이 말하는 그림이 없으면 `fail(implementation)`이다. 명세가 `HQ_ARTIFACTS_DIR`를 말하는데 폴더가 비었으면 그것도 알린다.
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
    - 의뢰를 시작한 뒤 기본 브랜치가 앞으로 갔으면, 머지하기 전에 기본 브랜치를 작업 사본에 먼저 합친다. 충돌 없이 합쳐지면 검사만 다시 돌리고 통과하면 머지한다. 충돌하면 구현 담당이 같은 세션에서 풀고, 검사와 검증을 다시 거쳐 최종 게이트로 돌아온다. 기본 브랜치가 계속 앞으로 가서 3번 합쳐도 머지하지 못하면 사람에게 넘긴다.
    - 실물로 지나감 (2026-12-09, 의뢰 `20261209-120e`): 최종 결재의 머지에서 `docs/decisions.md`·`tests/determinism.rs`가 충돌해 구현 담당(Codex)이 풀고, 검사와 감정을 다시 거쳐 최종 결재로 돌아와 9분 뒤 머지했다.
    - 버린 방법 (2026-12-06): 사람이 저장소에서 직접 풀기(무인 진행과 반대이고, 사람은 코드를 쓴 맥락을 모름), AI가 풀고 바로 머지(함께 검사하지 않은 코드가 main에 들어감), rebase로 다시 쌓기(커밋마다 충돌할 수 있고 에이전트 세션이 보던 커밋이 사라짐), 합치기 전담 에이전트(코드 맥락이 없어 두 쪽을 살리는 법을 잘못 고를 수 있음).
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
      - **보이는 결과** (2026-12-08, `pr-outcome.ts`): 실행 상태 `done`은 길드가 할 일을 마쳤다는 뜻이고, PR로 납품한 의뢰가 실제로 반영됐는지는 PR이 머지됐는지로 안다. 그래서 상태 기계는 그대로 두고 보이는 결과만 PR 상태로 가른다(`prOutcome`): 머지됨은 의뢰 완료, 열림·모름은 납품·검수 중, 닫힘은 돌려보냄, 열림·모름인 채로 30일이 지나 저절로 보지 않는 것은 납품함(확인 안 함). 게시판 배지와 색, 상세, 본부 장면(축하는 머지된 뒤, 닫히면 돌려보냄), 장부 합계(완료·돌려보냄·검수 중), `hq status`·`hq list`가 이 말을 쓴다. 게시판은 검수 중인 의뢰를 진행 중과 끝난 의뢰 사이 "의뢰인 검수 중" 묶음에 둔다.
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
- **중단과 재개**: 프로세스가 죽으면 다음 `advance`가 `running`으로 남은 단계를 `interrupted`로 바꾸고, 남은 에이전트 프로세스(실행 파일 이름이 맞을 때만)를 종료한 뒤 같은 회차를 다시 실행한다. 구현은 `started` 이벤트에서 저장한 세션 ID로 Codex 세션을 이어 가고, "이전 작업이 중단되었다"는 프롬프트로 남은 작업을 마무리시킨다.
- **단계 오류**: 에이전트 오류, 출력 없음, 스키마 불일치, 시간 초과, 설치 실패는 같은 단계를 1회 자동으로 다시 하고, 또 실패하면 사람에게 넘긴다. 재시도 횟수(`impl_retries`)는 차감하지 않는다.
- **타임아웃**: 단계마다 둔다. 프로젝트별로 설정한다(`timeouts`). 기본값은 설계 15분, 구현 45분, 검증 20분, 정해진 검사 15분, 설치 15분, 개발 서버 준비 120초, E2E 테스트 하나 30초, 데스크톱 앱 창 60초다.
- **취소**: 언제든 할 수 있다. 자식 프로세스 트리 전체를 종료한다.
  - 진행 중인 프로세스가 없으면(게이트, 일시정지, 중단) 그 자리에서 취소한다. 있으면 실행에 취소 요청(`cancel_requested_at`)을 남기고, 진행 중인 프로세스가 1초마다 확인해 에이전트·검사·개발 서버를 멈춘 뒤 취소한다. 요청을 처리하기 전에 그 프로세스가 죽으면 다음에 이어 갈 때 취소한다.
  - 취소하면 worktree를 정리하고 브랜치는 남긴다. 개발용 CLI는 `hq cancel [실행 ID]`이고, 게이트에서 답을 기다리던 `hq run`은 상태가 바뀐 것을 보고 묻기를 그만둔다.
- **사용 한도**: 이벤트나 에러로 감지하면 `paused_usage_limit` 상태로 바꾸고 진행한 단계를 보존한다. 리셋 시각을 알 수 있으면 그때 자동으로 재개하고, 모르면 사람이 재개한다. 이 규칙은 엔진의 `driveRun`에 있어 앱의 진행기와 개발용 CLI가 함께 쓴다. 개발용 CLI에서는 실행 중인 `hq run`/`hq resume` 프로세스가 리셋 시각까지 기다렸다가 이어 가고, 프로세스를 닫았으면 나중에 `hq resume`으로 이어 간다.
  - Claude: `rate_limit_event.rate_limit_info`에 `status`, `resetsAt`(Unix 초), 5시간·7일 창별 `utilization`이 온다. 2026-12-08 Claude Code 2.1.339의 실제 5시간 한도에서 최상위 `status: "rejected"`와 `rateLimitType: "five_hour"`를 확인했다(S7). 뒤따른 `result`는 `subtype: "success"`, `is_error: true`, `api_error_status: 429`였고, 같은 리셋 시각을 표시했다. 구조화 이벤트는 최상위 `status`가 `rejected`일 때 한도로 처리한다.
  - Codex: 한도 신호가 메시지 텍스트로만 온다. 2026-12-09 codex-cli 0.174.0의 실제 5시간 한도에서 `error` 다음 `turn.failed`가 같은 문구 "You’ve hit your usage limit. … or try again at 1:31 AM."로 왔다(S7, 작업 도중과 시작하자마자 둘 다). 시각은 리셋 날이 오늘이면 시:분만, 아니면 `Dec 15th, 2026 8:31 PM` 꼴이고 초를 버린다(실제 리셋 01:31:40). 그래서 초가 없는 시각은 그 분이 끝날 때를 재개 시각으로 잡는다. 분의 시작으로 잡으면 리셋 전에 재개해 다시 막히고, 그때 받은 같은 문구의 시각은 지난 것이라 다음 날로 읽혀 24시간을 쉰다. 두 의뢰 모두 구현을 Claude Code에 넘겼다.
  - 재개 시각이 이미 지났으면 모르는 것으로 본다(곧바로 다시 막히는 되풀이를 막음). 자동 재개는 재개 시각에서 5초 더 기다린 뒤 한다. 사용 한도는 단계 오류로 세지 않는다.
- **사용 한도 넘기기** (2026-12-07, 결정 51): 담당이 한도에 걸리면 쉬기 전에 다른 에이전트에게 넘긴다. 넘겨받은 에이전트가 같은 단계를 새 세션으로 이어 가고, 의뢰는 쉬지 않는다. 길드 설정에서 끌 수 있다(기본 켬, 설정 키 `limitHandover`).
  - **누가 받나**(`handoverCandidates`, `engine/limit-handover.ts`): 지금 담당과 이 의뢰에서 한도에 걸린 에이전트는 받지 않는다. 감정은 이 의뢰에서 구현한 에이전트와 지금 구현 담당이 받지 않고, 구현은 지금 감정 담당이 받지 않는다(자기 코드를 자기가 감정하지 않게, 1절 가설). 설계는 감정 담당을 뒤로 미룬다. 기본 배치에서는 구현이나 감정이 막히면 Claude만 받을 수 있고, 설계가 막히면 Codex가 먼저 받는다. 길드장이 처음부터 같은 에이전트에게 구현과 감정을 맡긴 배정은 그대로 두고, 넘길 때만 이 규칙을 지킨다.
  - **받기 전에 확인**: 준비 확인(`checkReady`)이 실패하면 건너뛴다. 길드장이 직접 쓰는 에이전트(길드 설정, 기본 Claude Code)는 구독 사용량의 가장 높은 창이 80% 아래일 때만 받는다(길드장 몫을 남김). 사용량을 읽지 못하면 받지 않는다. 사용률은 넘겨받을지 정할 때만 보고, 원래 담당을 미리 멈추는 데는 쓰지 않는다(결정 27 그대로).
  - **넘기면**: 의뢰의 역할 배정 사본(`runs.config_json`의 `roles`)을 바꾼다. 그 역할은 의뢰가 끝날 때까지 넘겨받은 에이전트가 맡는다(돌아가면 세션이 또 끊김). 새 의뢰는 거래처 설정대로 시작한다. 막힌 에이전트와 풀리는 시각은 `runs.limited_agents_json`에 남겨 다시 받지 않게 하고, 시각을 모르는 것은 쉬었다 재개하면 지운다. 이벤트는 `limit.handover`(역할, 원래 담당, 받은 에이전트, 원래 담당의 재개 시각)다.
  - **구현을 넘기면**: 앞 담당의 세션은 버리고(`impl_session_id`), 같은 회차를 프롬프트 모드 `handover`로 다시 한다. 앞 담당이 하다 만 변경은 작업 폴더에 그대로 두고, 새 담당에게 `git status`와 `git diff`로 확인하고 이어 가라고 한다. 재시도 회차였으면 고쳐야 할 문제도 함께 준다. 구현 회차와 재시도 횟수는 늘지 않는다.
  - **감정·설계를 넘기면**: 같은 단계를 처음부터 다시 한다(감정은 E2E 테스트 작성부터).
  - 넘겨받을 에이전트가 없으면 지금처럼 쉰다. 넘겨받은 에이전트도 한도에 걸리면 다시 넘기기를 시도한다. 2026-12-09 의뢰 `20261209-120e`에서 실물로 지나갔다: 구현이 Codex(01:15, 5시간 한도) → Claude Code(02:04, 5시간 한도) → Codex(01:31에 풀려 다시 받음)로 두 번 넘어가 의뢰는 쉬지 않고 머지까지 갔다.
  - 여러 의뢰를 함께 진행해도 의뢰마다 한 번씩 한도에 부딪힌 뒤 넘긴다. 막힌 에이전트를 길드 전체에 알려 미리 넘기지는 않는다(부딪히는 비용이 작아서).
  - 커밋 공동 작성자는 그 역할로 실제로 일한 에이전트를 모두 붙인다(넘겼으면 둘, 5.1절).
- **Windows 알림**: 게이트 대기(사람에게 넘길 때 포함), 완료, 실패 때 보낸다. 앱 창을 보고 있을 때는 보내지 않는다. 사용 한도 일시정지와 취소는 알리지 않는다.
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

## 13. 가설 검증 (개발 단계 ②, 끝남)

비교 실험 기능(단독 실행, `hq experiment`)은 2026-12-06에 걷어냈다(결정 49). 여기에는 방법과 결과만 남긴다. 자세한 기록은 git 기록(커밋 `e0a3c01`의 `docs/history/`)에 있다.

- **방법**
  - 같은 목표를 파이프라인과 단독 실행으로 각각 돌렸다. 단독 실행은 에이전트 하나(Claude Code)가 원래 목표만 받아 혼자 끝까지 처리했다.
  - 단독 실행은 파이프라인 실행의 base 커밋과 설정(검사, 검증 에이전트·모델·격리)을 그대로 쓰고, 재시도 없이 한 번 했다.
  - 채점은 길드장이 승인한 acceptance.json으로, 같은 검사와 같은 검증 에이전트가 했다.
- **결과** (2건)

  | 목표 | 파이프라인 | 단독 (Claude) |
  |---|---|---|
  | 웹 샘플 "쿠폰 제거 버튼" (M6) | 7/7, 2분 40초 | 5/7 (fail 1, blocked 1), 3분 54초 |
  | `experiment report --markdown` (M7 T3) | 8/8, 5분 48초, Claude $0.36 | 6/8, 4분 31초, $0.66 |

- **읽는 법**
  - 두 번 모두 파이프라인은 기준을 전부 통과했고, 단독 실행은 두 개씩 놓쳤다.
  - 단독 실행이 놓친 기준은 모두 목표에 없고 설계에서 정한 세부였다(반환값 규칙, 특정 테스트, 출력 형식, 도움말 줄). 승인된 기준으로 채점하면 단독 실행은 설계 세부에서 불리하다.
  - 그래서 이 결과는 "목표를 더 잘 이룬다"보다 "설계에서 정한 것을 빠짐없이 지킨다"를 보여 준다. 표본이 2건이라 가설을 확정하지는 않았다.
- **남긴 것**
  - 의뢰 한 건의 지표(기준 통과율, 재시도, 대기를 뺀 시간, 에이전트별 비용, 사람 개입)는 `core/src/metrics.ts`의 `runMetrics`가 계산하고 장부가 쓴다.
  - DB의 `runs.kind`, `spec_from`, `solo_agent` 열과 예전 단독 실행 기록은 남긴다. 앱은 끝나지 않은 단독 실행을 만나면 취소하고, 끝난 기록은 목록에 "단독"으로만 표시한다.
- **MVP 성공 기준**: 실제 저장소의 태스크 3~5개가 사람 개입을 최소로 하고 끝까지 통과한다. M7에서 5건이 사람 입력 없이 머지까지 갔다.

## 14. 개발 순서

1. **기술 검증** (15절): 세 CLI의 무인 실행, 구조화 출력, 권한, agy 브라우저 검증을 확인한다. (완료)
2. **엔진 + 개발용 CLI**: 실제 저장소로 파이프라인을 끝까지 돌리고, 비교 실험으로 가설을 검증한다(끝남, 비교 실험은 걷어냄). 게이트는 터미널에서 묻는다.
3. **Electron UI (길드 본부)**: 프로젝트 등록, 게이트(열린 질문 답변, 승인), 진행 모니터링, diff·스크린샷·리포트 보기(끝남). 콘셉트는 [ui-concept.md](ui-concept.md). 엔진은 ②에서 화면용 이벤트를 미리 발행했다.

## 15. 기술 검증 계획 (①)

| ID | 확인할 것 | 방법 | 통과 기준 |
|---|---|---|---|
| S1 | agy 설치, 로그인, 약관 | 사용자가 설치하고 Google 로그인 → `agy -p "hello" --output-format json` | 구독 로그인으로 무인 실행 성공. 약관 §6 다시 확인. |
| S2 | Claude 설계 단계 | 샘플 저장소에서 `claude -p` + `--json-schema` + 읽기 도구만 허용 | 스키마에 맞는 출력이 나옴. 파일 변경 없음. 구독으로 실행됨. |
| S3 | Codex 구현 단계 | `codex exec --json -C … -s workspace-write` + 네트워크 허용 설정 + `--output-schema`. `exec resume`가 같은 샌드박스와 작업 폴더를 유지하는지 확인. | worktree 밖 쓰기가 막힘. 패키지 설치 성공. 재개한 세션이 같은 설정으로 동작. |
| S4 | agy 무인 브라우저 검증 | 샘플 웹앱의 dev 서버를 띄우고 `agy -p`로 E2E 확인을 요청 | 사람 클릭 없이 스크린샷 확보. 안 되면 다른 E2E 방식 (결과: 안 되어 7.2절의 Playwright 방식, S4-P) |
| S5 | agy 읽기 전용 | 권한 모드(`--mode plan` 등)에서 파일 수정을 유도 | 수정이 막힘. 막히지 않으면 최소한 앱의 사후 확인으로 잡힘. |
| S6 | 이벤트 정규화 | 세 CLI의 stream-json/JSONL 출력 샘플 수집 | 세션 ID, 결과, 사용량, 권한 거부 이벤트를 식별할 수 있음 |
| S7 | 사용 한도 신호 | 각 CLI가 한도에 걸렸을 때 내는 에러와 이벤트 형태를 문서와 이슈로 조사, 가능하면 직접 관찰 | 감지 규칙을 만들 수 있고, 리셋 시각을 뽑을 수 있는지 알게 됨 |
| S8 | Windows 프로세스 제어 | 취소 시 자식 프로세스 트리 종료, 한글 경로와 출력 인코딩 | 남는 프로세스 없음. 한글 깨짐 없음. |
| S9 | 개인 환경 격리 (추가) | 기준용 프로젝트 스킬을 넣은 저장소에서 세 CLI의 스킬 목록을 확인 (Claude `init`, Codex rollout, agy 자기 보고). 격리 방법을 켠 상태에서 S3 경계 검사와 agy 이어 가기를 다시 실행. | 사용자 스킬이 빠지고 프로젝트 스킬은 남음. 기존 검증 결과가 유지됨. |
| S10 | Claude 쓰기 모드 (추가, 2026-12-06) | 권한 조합마다 작업 폴더 안팎에 파일이 실제로 생기는지 확인 | 결과: Windows에는 Claude용 OS 샌드박스가 없어 명령 전체 허용을 택함 (4.2절, 결정 41) |
| S11 | agy 쓰기 모드 (추가, 2026-12-07) | 앱과 같은 배치(대상 저장소, `AppData\Roaming` 아래 작업 사본, 앱 전용 홈)에서 권한 조합 8가지를 파일로 판정 | 결과: `accept-edits` + 터미널 샌드박스 + `proceed-in-sandbox` (4.2절, 결정 50) |

결과는 4.2~4.4절과 7.2절에 반영했다. 검증 기록(`RESULTS.md`)과 스크립트는 커밋 `e0a3c01`의 `spikes/`에 있고, 녹화 출력은 `packages/adapters/test/fixtures/`에 있다. CLI 버전이 검증한 버전과 다르면 `hq doctor`가 알린다. 그때는 `hq agent-run`으로 출력 형식과 격리를 다시 확인한다.

**진행 상황 (2026-12-05)**: 기술 검증 완료. S1, S2, S3, S5, S6, S8, S9 통과. S4는 무인 실행 불가로 판명되어 Playwright 방식(S4-P)을 채택하고 통과. S7은 Claude만 직접 확인(Codex는 2026-12-09 실제 한도에서 확인, 11절).

## 16. 리스크

| 리스크 | 대응 |
|---|---|
| agy 브라우저는 실행마다 Chrome 허용 클릭이 필요함 (S4에서 확인) | Playwright 방식으로 대체함 (S4-P) |
| 검증자가 쓴 테스트 코드를 실행함 | 앱과 분리된 자식 프로세스에서 시간 제한을 두고 실행. 대상은 로컬 개발 서버뿐 |
| 사용자 개인 환경(전역 스킬, 플러그인, MCP)이 에이전트 컨텍스트에 섞임 | 4.4절의 방법으로 기본 격리 (S9) |
| 격리에 쓰는 옵션이 CLI 업데이트로 바뀔 수 있음 (Codex `skills.config`, agy의 홈 폴더 탐색 방식) | `hq doctor`가 검증한 CLI 버전과 다르면 경고하고, `hq agent-run`으로 출력 형식과 격리를 다시 확인하게 한다 |
| Codex는 사용자 설정을 빼면 Windows 샌드박스가 조용히 read-only로 떨어짐 | `windows.sandbox`를 앱이 직접 넘기고, rollout의 `turn_context`로 실제 샌드박스를 확인 |
| Antigravity 약관이 최근에 바뀌었고 다시 바뀔 수 있음 | 어댑터를 교체할 수 있는 구조로 대비 |
| 구독으로 자동화하는 것은 회색 지대 (Claude 플랜 한도는 "일반적인 개인 사용"을 가정) | 사용량 기록. 동시 실행은 길드 설정에서 제한 (기본 제한 없음, 사용자 결정) |
| agy가 권한 거부에도 종료 코드 0으로 끝남 | 이벤트 기반으로 판정 |
| CLI 출력 형식이 바뀔 수 있음 | 어댑터 안에서 정규화하고, `checkReady`로 버전 확인 |

## 17. 결정 기록

| # | 항목 | 결정 |
|---|---|---|
| 1 | 사용자 | 본인 전용 로컬 도구 |
| 2 | 대상 | 종류를 가리지 않는 범용 (git 저장소) |
| 3 | 실행 단위 | 기능 1건, 목표→태스크로 확장 가능한 모델 |
| 4 | 실패 처리 | 구현 재시도(기본 3회) → 설계 복귀(1회) → 사람 |
| 5 | 게이트 | 설계 승인 + 최종 승인 |
| 6 | 역할 | 교체 가능한 어댑터, 기본 배치는 Claude/Codex/Antigravity |
| 7 | 검증 | 정해진 검사는 앱이, 리뷰와 E2E는 읽기 전용 검증 에이전트가 |
| 8 | 측정 | 실행 기록은 유지. 단독 실행 비교는 개발 단계 ②에서만. **걷어냄** (결정 49) |
| 9 | 인증 | 구독 로그인 재사용 |
| 10 | 산출물 형식 | spec.md + acceptance.json + report.json → 2026-12-08부터 파일이 아니라 앱 데이터의 승인한 의뢰서와 감정서 (**52번**) |
| 11 | 정보 전달 | 산출물만 전달 |
| 12 | 설계 상호작용 | 스펙 + 열린 질문 → 게이트에서 답변 |
| 13 | 결함 판정 | 검증 에이전트가 판정 |
| 14 | UI | 데스크톱 앱 (Electron + TypeScript + React) → React는 쓰지 않음 (**45번**) |
| 15 | 작업 공간 | 실행마다 git worktree + 브랜치 |
| 16 | 검사 명령 | 등록할 때 Claude가 제안하고 사람이 확정 |
| 17 | 동시 실행 | MVP는 1개 → ③에서 기본 제한 없음, 설정으로 제한 (사용자 결정) |
| 18 | 비교 방식 | 단독 실행은 원래 목표만 입력, 같은 기준으로 채점. **걷어냄** (결정 49) |
| 19 | 비교 대상 | 원할 때만, 에이전트는 매번 선택. **걷어냄** (결정 49) |
| 20 | 완료 처리 | 로컬 머지와 PR 중 선택 (프로젝트별 기본값) |
| 21 | 구현 권한 | worktree 안에서만 쓰기 + 네트워크 허용 (기술 검증 후: `%TEMP%` 쓰기도 허용) |
| 22 | 호출 방식 | 공식 CLI 무인 모드 |
| 23 | Orca | 사용하지 않는 독립 앱 |
| 24 | E2E | 기술 검증 후 **Playwright 방식으로 확정**: 검증자(읽기 전용)가 테스트를 쓰고, 앱이 실행하고, 검증자가 판정 |
| 25 | 저장 위치 | 문서는 저장소 `.headquarters/runs/`에 단계마다 커밋, 나머지는 앱 데이터 폴더 → **52번으로 바뀜** |
| 26 | 기준 보호 | 앱이 감시하고(②에서 해시 대신 마지막 앱 커밋 대비 git diff로 구체화), 바뀌면 되돌리고 경고 → 2026-12-08부터 기준이 앱 데이터에 있어 감시할 파일이 없음 (**52번**) |
| 27 | 사용 한도 | 일시정지했다가 리셋 시각에 자동 재개. 한도에 실제로 걸렸을 때만 멈춤 (사용률 기준 선제 정지는 하지 않음). 2026-12-07부터는 먼저 다른 에이전트에게 넘긴다(결정 51) |
| 28 | 개발 순서 | 기술 검증 → 엔진 → 데스크톱 UI |
| 29 | 개인 환경 격리 | 기본은 전부 격리(사용자 스킬·설정·플러그인·MCP 제외, 프로젝트 스킬은 유지). 앱 설정에서 에이전트별로 조정할 수 있게 함 |
| 30 | 개발용 CLI 게이트 | 터미널에서 바로 묻는다. 긴 답변은 편집기로 받고, 중단되면 `hq resume`으로 이어 간다 |
| 31 | 첫 대상 | 장바구니 샘플로 끝까지 돌린 뒤 실제 저장소 3~5건 |
| 32 | 모델 | Claude·Codex는 CLI 기본 모델 + 실제 모델 기록(원할 때만 지정). agy는 Gemini 고정 |
| 33 | 재검증 뒤 blocked와 fail이 섞임 | 구현 재시도. blocked는 다음 검증 회차에서 다시 판정 |
| 34 | 설계 복귀 뒤 재시도 횟수 | 새 스펙부터 다시 셈 |
| 35 | 앱 커밋 작성자 | 사용자 git 설정 그대로 (메시지는 47번) |
| 36 | UI 세계관 | 모험가 길드 본부 (사용자 = 길드장). [ui-concept.md](ui-concept.md) |
| 37 | UI 그림 | 2D SD 일러스트, AI로 생성, 스킨 교체 가능한 구조 → **46번으로 바뀜** |
| 38 | UI 일정 | 화면은 ③에서. ②에서는 콘셉트 문서와 화면용 이벤트만 |
| 39 | PR 완료 확인 범위 | ②에서는 로컬 bare 저장소(origin)와 가짜 gh로 확인. 실제 GitHub PR은 M7 실제 저장소에서 처음 만든다 |
| 40 | 프로젝트 등록 | 설정 옵션을 주지 않으면 Claude가 저장소를 읽기만 하고 설치 명령·검사·개발 서버를 제안, 사람이 확인·편집한 뒤 등록. 2026-12-07부터 데스크톱 앱은 저장소 파일만 보고 바로 채우고 Claude 제안은 골라서 받는다(7.1절) |
| 41 | 단독 실행 권한 (S10) | 기본 Claude Code, 명령(Bash·PowerShell) 전체 허용. 파일 도구는 작업 폴더 안만. Windows에 OS 샌드박스가 없어 명령의 worktree 밖 쓰기는 막지 못함(위험을 알고 Codex와 능력을 맞춤). **단독 실행은 걷어냄** (결정 49). 같은 쓰기 모드는 구현을 Claude에게 맡길 때 쓴다 |
| 42 | 비교 실험 진행 | 파이프라인을 끝낸 뒤 같은 base에서 단독 실행. 단독 실행은 재시도 없이 한 번, 같은 검사·검증으로 채점, blocked만 1회 재검증 (자율 결정). **걷어냄** (결정 49) |
| 43 | worktree 정리 (M7) | `git worktree remove --force`와 `git clean`은 Windows에서 정션을 따라가 바깥 파일까지 지운다. worktree는 Node `rmSync`(링크만 지움) 뒤 `git worktree prune`, 추적하지 않는 파일 정리(처음부터 다시)는 `git ls-files --others`로 고른 항목만 지운다 |
| 44 | 남은 하위 프로세스 (M7) | Codex의 명령 실행기와 그 아래 테스트 서버가 Codex가 끝난 뒤에도 남아 worktree를 붙잡는다. 에이전트·검사 명령마다 자손 프로세스를 기록해 두고 끝난 뒤 남은 것을 종료한다(Windows). worktree 정리 실패는 경고만 하고 실행을 멈추지 않는다. 자손 기록은 명령이 3초를 넘기면 시작해 3초마다 하므로, 그 사이에 끝나는 중간 프로세스(cmd.exe 등) 아래의 손자는 놓칠 수 있다(M7에서 2개). 에이전트와 검사 명령까지 작업 개체로 묶으면 빠짐없이 잡지만, Codex 자체 샌드박스·작업 개체와 부딪힐 수 있어(시험하지 않은 우려) 넣지 않았다. 직접 써 보기와 감정의 앱 창 찍기는 앱 명령을 Windows 작업 개체 안에서 띄워, 실행기(`Update.exe --processStart`)가 앱을 띄우고 곧바로 끝나도 앱을 잡는다(2026-12-08, `win-job.ts`. 작업 개체 도우미를 컴파일하지 못하면 자손 기록으로). 감정의 앱 창 찍기는 도우미가 만든 숨은 데스크톱(`CreateDesktop`)에서 앱을 띄워 `PrintWindow`로 찍는다. 길드장 화면에 창이 뜨지 않고 포커스도 가져가지 않는다(WinForms·Electron 확인). WPF 창(클래스 `HwndWrapper[`, 레이어 창 빼고)이면 그림과 상관없이 보이는 화면에서 다시 띄워 찍는다. 하드웨어로 그리는 WPF는 입력을 받는 데스크톱이 아니면 내용을 그리지 않는데, 유리 틀(`WindowChrome`)이면 DWM이 창 단추와 바탕(Mica, 어두운 모드)을 그려 화소로는 가릴 수 없다(검토에서 화소 판정이 변형마다 새로 빠짐). 소프트웨어 렌더링 WPF는 숨은 데스크톱에서도 그리지만 밖에서 구별할 수 없어 함께 다시 찍는다. WPF 앱은 두 번 띄우는 셈이라 두 번째는 새 앱 데이터 폴더로 띄운다(첫 실행이 작업 폴더에 남긴 파일은 그대로). 다른 앱은 첫 화면이 정말 한 색일 수 있어(빈 폼, 로딩 화면) 다시 띄우지 않고 기록에 "내용 칸이 한 가지 색"을 남긴다. 기록의 찍기 줄에 찍은 곳(숨은 화면·보이는 화면)이 남고, 도우미가 숨은 데스크톱을 못 만들면 앱 출력에 한 줄 남긴다. 숨긴 앱과 `hq` CLI(`HQ_HIDDEN=1`)에서는 직접 써 보기와 앱 창 찍기를 숨은 데스크톱에서만 한다. 보이는 화면에서 다시 띄우지 않고, 숨은 데스크톱에서 띄울 수 없으면(도우미가 없거나 데스크톱을 못 만듦) 띄우지 않고 실패한다. 숨은 데스크톱에서 찍은 WPF 창은 감정 프롬프트와 결재 화면에 알리고, 도우미·숨은 데스크톱 때문에 띄우지 못한 것은 앱 결함이 아니라고 알린다. 앱에는 `HQ_*` 환경 변수를 넘기지 않고 `HQ_HOME`만 실행 전용 폴더로 준다(거래처가 Headquarters 자신이면 `HQ_HIDDEN`으로 창을 숨기거나, Electron이 `APPDATA`를 따르지 않아 길드장 앱의 데이터와 단일 실행 잠금을 씀). 작업 개체를 빠져나간 앱(Store판 Python 등)도 숨은 데스크톱에 창이 있으면 끝날 때 끈다(보이지 않는 곳에 남지 않게)(점검의 `--show`는 `HQ_QUIET`만 주므로 길드장이 보는 화면에서 띄운다) |
| 45 | 데스크톱 앱 구조 (③) | 엔진은 시스템 Node 백엔드 프로세스(stdio JSON 줄), 화면은 프레임워크 없는 TypeScript + DOM, 그림은 캔버스 도트(46번). 자세한 것은 12절 |
| 46 | UI 그림 (③, 2026-12-06 · 2026-12-07 고침) | **도트(픽셀 아트)**, 캐릭터 키 약 32화소, 색 외곽선(셀아웃), 따뜻한 판타지. 본부 장면은 건물 단면도에서 **정사각형 길드 홀 한 맵의 3D 도트(스프라이트 스태킹)**로 바꿨다(2026-12-07. 처음에는 90도씩 돌릴 수 있었으나 2026-12-08에 뺐다). 완료 축하 자리 '보물고'는 로비 '주점'으로. 장면과 화면 전체(패널·버튼·아이콘·글꼴)에 적용. 그림 파일이나 AI 생성 없이 코드로 그린다. 제목·버튼 글꼴은 갈무리11 Bold(OFL). 자세한 것은 [ui-concept.md](ui-concept.md) 9절 |
| 47 | 앱 커밋 메시지 (2026-12-06) | 저장소 관례를 따른다: 의뢰마다 설계 담당이 최근 커밋 제목을 보고 머지 제목·합치기 커밋 앞머리·언어·구현 담당용 안내를 정하고, 관례가 없으면 `type(scope): 한국어 메시지`. 구현 커밋은 구현 담당이 제목과 본문을 쓰고, 본문에는 짧은 요약. 회차는 넣지 않고 의뢰 번호는 끝 표기(`Headquarters-Run`). 공동 작성자는 그 일을 한 에이전트만 공식 표기로 늘 붙인다(Claude·Codex, Antigravity는 없음. 끄는 설정은 2026-12-07에 뺌). PR 제목은 머지 제목과 같다. 머지 본문에는 판정 대신 구현 커밋 제목과 승인한 완료 기준을 적는다(완료 기준은 2026-12-08부터). 구현 커밋은 저장소의 커밋 훅을 거치고, 훅이 막으면 검사 실패로 구현 담당에게 돌린다(2026-12-07). 단계를 마칠 때 그 단계의 커밋을 구현 커밋 하나로 정리한다(2026-12-07). 의뢰서·감정 보고서 기록 커밋은 2026-12-08에 없앴다(52번). 자세한 것은 5.1절 |
| 48 | 큰 작업 쪼개기 (2026-12-06, 구현함) | 한 의뢰 안의 단계로 나눈다. 의뢰서·브랜치·머지는 1개이고, 단계마다 새 구현 세션·검사·감정을 거친다. 설계 담당이 나눌지 판단한다(기본은 나누지 않음, 한도 숫자는 알리지 않음). 결재는 설계·최종 1번씩. 감정은 이번 단계의 diff·기준에 앞 단계 E2E를 다시 실행해 더한다. 재시도는 단계마다, 설계 복귀는 의뢰에 1번, 합격한 단계는 잠그고, 일부만 납품하지 않는다. 큰 의뢰 시험 뒤에 구현했다. 자세한 것과 버린 선택지는 3.3절 |
| 49 | 비교 실험 걷어냄 (2026-12-06) | 단독 실행과 `hq experiment`를 앱에서 뺐다. 가설 검증 결과는 13절에 요약으로 남긴다. 쪼개기 구현 전에 했다. DB의 단독 실행 열과 기록은 남기고, 끝나지 않은 단독 실행은 앱이 취소한다. 의뢰 지표(`runMetrics`)는 장부가 쓰므로 남긴다 |
| 50 | Antigravity도 구현을 맡음 (2026-12-07, S11) | 길드장 요청. 파일 도구는 작업 폴더 안만(`accept-edits`), 명령은 터미널 샌드박스 안만(`proceed-in-sandbox`), 거래처 `.git` 읽기는 권한 규칙으로(`.headquarters` 쓰기 막기는 2026-12-08에 뺌, 52번). 샌드박스 안은 네트워크가 없어 새 패키지를 설치하지 못한다(설치 명령은 앱이 미리 돌림). 밖을 건드리려 하면 실행이 끝나 단계 오류가 된다. 모델은 감정과 같은 Gemini 지정. 자세한 것과 버린 조합은 4.2절 |
| 51 | 사용 한도 넘기기 (2026-12-07) | 길드장 제안. 담당이 한도에 걸리면 쉬지 않고 다른 에이전트가 같은 단계를 새 세션으로 이어받는다. 기본 켬, 길드 설정에서 끔. 구현한 에이전트는 감정을 받지 않고 감정사는 구현을 받지 않는다(가설 유지, 받을 에이전트가 없으면 쉼). 길드장이 직접 쓰는 에이전트(기본 Claude Code)는 사용률 80% 아래일 때만 받는다. 넘긴 역할은 의뢰 끝까지 유지. 자세한 것은 11절 |
| 52 | 의뢰 기록은 앱 데이터에 (2026-12-08) | 길드장 결정. 대상 저장소에는 코드 커밋만 남긴다. 승인한 의뢰서는 `runs.approved_spec_json`, 감정서는 verify 단계 출력(DB). 머지 본문에 완료 기준, PR 본문에 판정 표와 접어 넣은 의뢰서를 적는다. 그래서 기록 폴더 보호 검사, Codex·agy의 기록 폴더 권한 규칙, 기록 커밋을 걷어 냈다. 저장소에 두는 안(공유·감사에 유리)은 `.gitignore`와 충돌하고 보호 장치가 셋 필요해서 버렸다. 예전 의뢰는 처음 읽을 때 기록 폴더 커밋에서 옮긴다. 자세한 것은 5.1절 |
| 53 | hq 스킬을 Codex·Antigravity에도 (2026-12-08) | 길드장 요청. 두 CLI가 함께 읽는 `~/.agents/skills`에 Claude Code와 같은 스킬 글을 설치한다(길드 설정·`hq skill install`, 곳은 Claude Code와 Codex·Antigravity 둘). hq는 읽기 명령도 앱 데이터에 써서 에이전트 샌드박스 안에서는 실패하므로, 스킬 글이 처음부터 샌드박스 밖 실행을 요청하게 한다. `hq app`은 두 CLI가 명령에 붙이는 세션 표시를 앱에 넘기지 않는다. 같은 날 설계 역할도 Codex·Antigravity로 실제 머지까지 확인했다(4.2절). 자세한 것은 [hq-skill.md](hq-skill.md) |
| 54 | 데스크톱 앱 e2e는 UI Automation (2026-12-08) | 길드장 결정. 개발 서버가 없는 데스크톱 앱 거래처도 `e2e` 기준을 쓴다(종류를 늘리지 않음). 테스트마다 앱을 숨은 데스크톱에 띄우고, 기본 데스크톱의 C# 도우미가 COM UIA3와 창 메시지로 조작한다. 검증자는 DOM 대신 UIA 트리를 받고 `async function (app, assert)`를 쓴다. WinForms·WPF·Electron 시험 앱으로 입력·고르기·체크·키·모달 대화 상자까지 포커스를 가져가지 않고 됨을 확인했다. WPF는 그림이 비어 테스트 뒤 트리 글을 준다. 버린 것: 관리형 UIA2(WinForms를 읽지 못함), 같은 숨은 데스크톱 안의 도우미(조작마다 약 2초), 보이는 화면으로 물러나기(포커스를 가져감), `SendInput`. 자세한 것은 7.2절 |
| 55 | 역할 배정은 의뢰마다 고름 (2026-12-09) | 길드장 요청. 일에 따라 잘하는 에이전트가 달라서다(예: 웹 화면 일이면 감정을 Antigravity에게). 거래처 설정의 배정은 기본값으로 두고, 새 의뢰 창이 그 값으로 채운 세 칸에서 이 의뢰만 바꾼다. 창은 보이는 세 칸을 그대로 보내고(화면의 거래처 설정이 낡았어도 본 대로), CLI는 바꿀 역할만 준다. 엔진이 거래처 배정에 덮어 의뢰의 설정 사본(`config_json`)에 넣고, 거래처 설정과 다른 역할만 접수 이벤트(`run.status` queued의 `roles`)에 남긴다. 설정 사본에는 세 역할이 다 있어 고른 것과 그때의 기본값을 가를 수 없어서다. 다시 붙이기와 초안은 이렇게 따로 고른 역할만 지금 거래처 배정 위에 덮는다(그 사이 거래처 설정을 바꿨으면 고르지 않은 역할은 새 설정을 따름). 모르는 역할·에이전트, 구현을 맡지 못하는 에이전트는 접수 전에 거절한다(`withRoleOverride`). 거래처 설정에서 역할 배정을 빼는 안은 같은 거래처의 의뢰마다 다시 골라야 해서 버렸다 |
| 56 | 결재 위임 (2026-12-09) | 길드장 제안. `hq submit --delegate`로 붙인 의뢰는 붙인 세션이 `hq gate`로 결재를 읽고 `hq decide`로 사람 대신 결재한다. 받는 것은 설계 승인·수정 요청, 고쳐 오게 하기, 호출에서 다시 시키기·최종 결재로 보내기. 머지·PR(기본 브랜치를 바꾸거나 밖으로 나감)과 철회(되돌릴 수 없음)는 사람만 하고, 사람이 고른 머지·PR이 막혀 온 호출(머지하며 기본 브랜치를 합치다 막힌 것 포함)은 최종 결재로 돌려보내기만 한다(같은 작업 다시는 머지·PR을 다시 하고, 재설계·다시 구현은 사람의 결재를 뒤집음). 허락은 의뢰마다(세션이 대화에서 묻고 붙임), 사람은 앱에서 언제든 거둔다(아직 반영하지 않은 세션의 결정도 지움). 일을 되돌려 보내는 결정은 의뢰마다 3번까지(넘으면 사람). 세션이 읽은 결재(`stop.key`)가 지금 결재가 아니거나 그 결재 대기에 결정이 이미 들어왔으면(`decisions.gate_key`, 반영한 것 포함) 받지 않고, 확인과 쓰기는 쓰기 잠금 안에서 한다. 결재마다 근거를 남긴다(`decisions.decided_by`·`note`, `gate.decided`의 `by`·`note`). 위임한 의뢰는 세션이 고를 행동이 있는 설계 결재·호출을 알리지 않고(세션이 정하거나 대화에서 묻는다) 최종 결재와 세션이 고를 게 없는 결재는 알린다. 버린 것: 거래처마다 켜기(앱에서 만든 의뢰까지 세션이 결재하게 됨), 세션 전체 허락(스킬 글로만 지켜짐). 이 경계는 실수를 막는 것이다: 세션은 사용자 권한으로 돌아 앱 데이터를 직접 고칠 수도 있다. 자세한 것은 [hq-skill.md](hq-skill.md) |
| 57 | 사람에게 넘긴 실행의 메모 (2026-12-05, 처음에 38번과 겹쳐 적어 2026-12-09에 번호를 옮김) | 재설계에 메모를 붙인다(설계자에게 수정 요청으로 전달). 구현 재시도는 산출물만 넘긴다. 2026-12-07에 더한 "처음부터 다시"는 앞선 시도의 코드가 없어지므로 막힌 곳과 메모를 함께 넘긴다(3.2절) |
| 58 | 결재 전부 맡김 (2026-12-09) | 길드장 결정. 사용자가 앱으로 일하듯 세션도 `hq`로 끝까지 일하게: `hq submit --delegate-all`로 붙인 의뢰는 결정 56에 더해 세션이 취소와 최종 결재의 완료(거래처의 완료 방식 하나)까지 한다. 머지·PR은 엔진이 조건을 확인한다(통과하지 못한 채 옴, 검증·기준·검사·단계 불합격, 바뀐 것 없음, 감정 뒤 브랜치가 바뀜, 주의할 파일, 기본 브랜치와 충돌, 이 실행에서 충돌을 구현 담당에게 맡긴 적 있음, PR 원격 없음, 앞서 완료 처리가 막힘): 하나라도 걸리면 세션은 고르지 못하고 앱이 알린다. 스킬 글이 아니라 엔진이 막는 것은 CLI가 사용자의 지시와 세션의 판단을 가를 수 없고, 판단 근거(감정서·diff)가 저장소를 읽은 에이전트의 글이기 때문이다. 취소한 사유와 알림에 세션과 근거를 남기고, 거두면 함께 꺼진다(차례를 기다리던 머지도 지움). 버린 것: 조건 없이 사용자의 지시를 전하기(스킬 글로만 지켜짐), 철회만 먼저 열기, 붙인 뒤 위임을 올리는 명령. 자세한 것은 [hq-skill.md](hq-skill.md) |
| 59 | 엔진을 화면과 떼기 (2026-12-09) | 길드장 결정. 설계안 [engine-detach.md](engine-detach.md)의 추천안대로 간다. 앱 끝내기는 화면만 끄고, 엔진은 할 일(에이전트·검사·개발 서버가 도는 단계, 사용 한도 재개 대기)이 없고 붙은 화면도 없는 채로 5분이 지나면 스스로 끝난다. 엔진까지 끄는 길은 트레이 메뉴·`hq app --quit --engine`·`engine.stop`으로 따로 둔다. 붙은 화면이 없을 때는 엔진이 Windows 알림을 보낸다(화면이 붙어 있는 동안 맡겨 둔 글 틀로). 시제품은 `HQ_ENGINE_DETACHED=1` 뒤로 main에 넣어 써 보며 3.4~3.8을 만든다 |
| 60 | 트레이는 엔진, 창은 앱 (2026-12-09) | 길드장 결정(3.4~3.8을 써 본 뒤). 엔진을 떼어 돌리면 트레이 아이콘은 엔진이다: 엔진이 자식으로 띄우는 작은 Electron 도우미가 쥐고, 엔진은 트레이의 "끄기"(화면과 엔진을 함께 끔)를 누를 때까지 산다(결정 59의 5분 뒤 스스로 끝나기를 바꿈). 창은 앱이다: 앱은 트레이를 만들지 않고, 창을 닫으면 앱이 끝난다. 길드 설정 "창을 닫으면"이 트레이로(기본)면 엔진은 트레이에 남고, 종료면 엔진도 함께 끈다. 트레이가 없는 엔진(점검·숨김 실행, 도우미가 죽음)은 결정 59대로 스스로 끝난다. 설계안 [engine-detach.md](engine-detach.md) 8절 |
| 61 | 엔진 떼기를 기본으로 (2026-12-09) | 길드장 결정(미룬 일 검토). 결정 59·60의 떼어 돌리기를 켜는 값 없이 길드장 앱의 기본으로 한다. 값을 켜야 써 볼 수 있어 "써 본 뒤 켜기"가 멈춰 있었다. `HQ_ENGINE_DETACHED=0`이면 예전처럼 자식 엔진이다. 값이 없을 때 떼지 않는 것: 숨김·조용한 실행(`HQ_HIDDEN`·`HQ_QUIET`, 점검과 숨긴 앱), 다른 앱 데이터 폴더(`HQ_HOME`: `desktop:fake`, 거래처가 HQ일 때 직접 써 보기·앱 창 찍기). 끝난 뒤 엔진·트레이가 남지 않게 하려는 것이고, 이들도 `=1`·`force`로는 뗀다(전과 같음). 자세한 것은 [engine-detach.md](engine-detach.md) 9절 |
| 62 | 차례 잇기 (2026-12-09) | 길드장 결정(다음 구현 범위). 의뢰를 붙일 때 같은 거래처의 앞 의뢰 하나를 고르면 앞 의뢰가 머지된 뒤 그 위에서 시작한다(PR이면 머지를 본 뒤 원격 기본 브랜치에서). 기다리는 의뢰는 접수 상태로 두고 진행 자리를 차지하지 않는다. 앞 의뢰가 머지되지 않고 끝나면 사람에게 넘겨 "앞 의뢰 없이 지금 시작"이나 취소를 고르게 한다. 근거: 실제 거래처 의뢰가 "1단계 → 2단계"처럼 앞 의뢰의 머지를 기다려 붙인 사슬이었고, 함께 돌던 의뢰가 먼저 머지되어 최종 머지 때 충돌을 푼 의뢰가 있었다. 엔진이 트레이에 살아 있어(결정 61) 걸어 두고 자리를 비울 수 있다. 버린 것: 새 상태(`waiting`, 상태 표·화면·CLI를 모두 고쳐야 하는데 기다림은 접수의 한 모양), 앞 의뢰 여럿(DAG, 아직 쓰임이 없음), 앞 의뢰가 실패하면 뒤 의뢰도 함께 취소(앞 의뢰 없이도 할 만한 일일 수 있음). 자세한 것은 11절 |
| 63 | DB 판 막기 (2026-12-09) | 길드장 결정(결정 62와 함께). 결정 62가 마이그레이션을 더하고, 옛 엔진은 앞 의뢰를 모른 채 기다릴 의뢰를 시작하므로. 코드보다 높은 판의 DB는 열지 않고, 연 뒤 판이 오르면 새 단계를 시작하지 않으며, 떼어 돈 엔진은 쉬는 틈에 다시 켠다. 자세한 것은 12절 |

문서를 쓰면서 추가로 정한 기본값:
- 정해진 검사가 실패하면 검증 에이전트 없이 바로 구현 재시도
- base 커밋에서 검사 기준선을 남기고, 새로 생긴 실패만 결함으로 판정
- 검증 에이전트는 매 회차 새 세션 (이전 감정서를 보지 않음)
- 커밋은 앱이 함 (Codex는 커밋하지 않음)

②를 계획하면서 정한 기본값:
- 설계는 detached worktree에서 하고, 브랜치는 승인할 때 설계 출력의 `slug`로 만듦
- 열린 질문에 제안안(`proposal`)을 붙임. 승인 = 제안안 채택, 답변이나 수정 요청이 있으면 다시 설계
- 프로젝트 설정에 설치 명령(`setupCommand`) 추가
- spec 결함만 남았는데 설계 복귀를 다 썼으면 바로 사람에게 넘김
- 중단·사용 한도·인프라 오류는 횟수를 차감하지 않음. 인프라 오류는 1회 자동 재시도
- 로컬 머지는 `--no-ff`
- worktree는 앱 데이터 폴더 아래에 만듦

기술 검증 후 추가한 기본값:
- `blocked` 판정이 나오면 검증만 1회 다시 하고(구현 재시도 횟수 차감 없음), 그래도 `blocked`면 사람에게 넘김
- e2e 기준이 있는 프로젝트는 등록할 때 개발 서버 명령과 준비 확인 URL도 함께 정함 (Claude 제안 → 사람 확정)
- 검증자에게 첫 화면 DOM 스냅샷을 함께 넘김

## 18. 열린 일

| 일 | 언제 | 관련 |
|---|---|---|
| 진짜 에이전트로 아직 지나가지 않은 길: 단계로 나눈 의뢰에서 앞 단계 E2E가 다시 실패하는 경우. 지금은 가짜 에이전트(`[불합격]`, `[복귀]`)로만 확인했다. 감정 불합격 뒤 다시 구현과 합격한 단계가 있는 설계 복귀(5단계 중 4단계 불합격)는 2026-12-08 실제 거래처 의뢰에서 머지까지 지나갔다. 2026-12-09에 다시 봤을 때 실제 단계 의뢰 5건에서 앞 단계가 다시 실패한 적은 없다 | 실제로 일어나면 기록 확인 | 3.2절, 3.3절 |
| agy의 사용 한도 신호를 실물로 확인. Claude Code와 Codex의 실제 거부는 11절에 기록하고 `s7-claude-limit.jsonl`, `s7-codex-limit.jsonl`로 재생 검증한다. Codex의 주간 한도 문구(날짜가 붙는 형식)도 아직 실물로 보지 못했다 | 실제로 걸리면 원본 로그로 규칙을 고치고 fixture를 더함 | 11절, `adapters/src/limits.ts` |
| 검사·개발 서버가 만든 파일이 구현 커밋에 섞일 수 있음: 구현 커밋은 설치가 만든 경로만 뺀다. 검사가 `.gitignore` 밖에 파일을 만들고 실패해 다시 구현하면 그 파일이 들어간다 | 실제로 보이면 | 7.1절 |
| python.org판 Python 설치 (Codex가 샌드박스에서 Python 테스트를 돌리려면). Store판은 사용자 계정마다 등록되어 샌드박스 계정에는 없는 명령이고, 권한으로 풀리지 않는다. 2026-12-09에 다시 봤을 때 아직 Store판만 있고, 지금 거래처(Rust)는 막히지 않는다 | Python 거래처가 생기면 | 4.2절 |
| 설치 파일 (Node를 함께 담을지, 코드 서명). 엔진이 시스템 Node에서 도는 것은 better-sqlite3를 Electron ABI로 다시 빌드하지 않으려고다. Node를 함께 담거나 `@electron/rebuild`로 주 프로세스에서 돌린다. 배포 전에 시험하지 못한 환경: MXC가 안 되는 Windows, elevated를 설치하지 않은 컴퓨터, `requirements.toml` 회사 정책, macOS·Linux | 배포를 정할 때 | 결정 45, 12절 |
| 사설 npm 저장소: 샌드박스가 `~/.npmrc`를 막아 안에서는 인증이 안 된다. 앱의 설치 명령은 샌드박스 밖이라 된다 | 필요해지면 | 4.2절 |
| 무인 목표 완수(자동 승인): 붙인 세션이 머지·PR·철회를 뺀 결재를 대신하는 결재 위임(결정 56)과, 조건이 맞으면 머지·PR·철회까지 하는 전부 맡김(결정 58)은 만들었다. 남은 것은 세션 없이(앱 혼자) 최종 결재까지 가는 것으로, 지금은 개발용 CLI의 `--auto-approve-design`·`--auto-final`뿐이다. 관찰한 자동 승인 후보는 설계는 제안안이 기획서 원칙과 맞을 때(질문이 의뢰 자체의 모순을 짚었거나 설계 담당이 적은 단점이 사용자 눈에 띌 일이면 사람에게), 최종은 모든 기준 합격·조심할 파일 없음·기본 브랜치 변화 없음일 때다. 필요한 것: 판단 기준 문서(기획서와 점검표. 위임의 기준은 hq 스킬 글에 있음), 승인 근거 기록(위임한 결재만 남김, 결정 56), 멈춤 조건(비용·연속 실패·조심할 파일. 위임은 되돌려 보내기 3번만). 서로 기대는 의뢰의 순서는 앞 의뢰 하나를 거는 차례 잇기(결정 62)로 걸어 둘 수 있다. 2026-12-09에 진짜 세션이 전부 맡김으로 붙인 첫 의뢰(`20261209-b3cb`)가 돌고 있다(설계 결재를 근거와 함께 승인, [hq-skill.md](hq-skill.md) 5절) | 전부 맡김을 실제로 써 본 뒤 | 2절, 결정 56·58 |
| 데스크톱 앱 e2e의 미확인 범위: 진짜 에이전트가 쓴 UIA 테스트(가짜 감정사로만 확인), WinUI·Avalonia·Qt·Java 같은 다른 UI 틀, 화면 배율이 100%가 아닐 때, 한 번에 하나만 뜨는 앱(같은 앱을 두 의뢰가 함께 감정하거나 길드장이 켜 둔 앱이 있으면 둘째가 바로 끝남, 잠금 없음), 실제 데이터 폴더를 쓰는 앱의 저장·삭제(프롬프트로만 막음) | 실제 거래처가 생기면 | 결정 54, 7.2절 |
| 숨은 데스크톱 창 찍기의 미확인 범위: Qt Quick·Flutter·Avalonia·Java, 화면 배율이 100%가 아닐 때의 좌표, 진짜 Squirrel·Electron 실행기형 앱, WPF를 보이는 화면에서 다시 찍는 길(`HQ_SLOW_VISIBLE`, 창을 띄우므로 사용자 허락 필요). 창을 띄우기 전에 작업 개체를 빠져나간 프로세스는 끄지 못한다 | 실제 거래처에서 만나면 | 결정 44 |
| 진짜 GitHub PR로 PR 따라가기 확인 | PR로 끝내는 의뢰가 생기면 | 9절 |

"결정"의 번호는 17절의 번호다.
