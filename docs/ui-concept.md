# UI 콘셉트: 모험가 길드 본부 (초안)

> 상태: 초안 (2026-12-05). 화면은 개발 단계 ③에서 만든다. ②에서는 이 문서와 엔진의 화면용 이벤트만 준비한다.
> 결정: 세계관 = 모험가 길드 본부 (설계 문서 결정 36번). 그림 = 코드로 그린 도트(픽셀 아트), 건물 단면도 (결정 46번, 9절)

## 1. 목표

- 파이프라인이 지금 어디까지 왔는지, 누가 무엇을 하고 있는지를 **한눈에, 재미있게** 보여 준다.
- 사람이 해야 하는 일(결재, 호출 응답)을 놓치지 않게 한다.
- 화면은 엔진 상태를 그대로 그린다. 화면에만 있는 상태를 만들지 않는다. 그래서 엔진은 화면이 없어도(②의 CLI) 똑같이 동작한다.

## 2. 세계관

사용자는 **길드장**이다. 길드원(AI 에이전트)들이 길드장이 맡긴 의뢰를 처리한다. 앱 이름 Headquarters는 이 길드의 본부를 뜻한다.

| 파이프라인 | 길드 본부 |
|---|---|
| 프로젝트(대상 저장소) | 길드가 맡은 거래처(영지) |
| 목표 | 의뢰 |
| 대기열 | 의뢰 게시판 |
| 실행(run) | 의뢰 수행 |
| spec.md / acceptance.json | 의뢰서 / 의뢰 목표 항목 |
| 열린 질문 | 의뢰서의 확인 요청 (제안안 포함) |
| 설계 승인 게이트 | 길드장 결재 |
| 구현 | 공방 작업 |
| 정해진 검사 | 시험장 |
| 검증 | 감정소 |
| report-N.json | 감정서 |
| verdict pass / fail / blocked | 합격 / 불합격 / 감정 불가 |
| 최종 승인 게이트 + 머지/PR | 보상 수령과 장부 기록 / 거래처에 납품 |
| escalated | 길드장 호출 |
| paused_usage_limit | 길드원이 여관에서 휴식 (리셋 시각 표시) |
| cancelled / failed | 의뢰 철회 / 의뢰 실패 |
| done | 의뢰 완료 |

## 3. 길드원 (캐릭터)

- **캐릭터는 에이전트 단위다.** Claude Code, Codex, Antigravity가 각각 한 명이다.
- **역할(직무)은 옷과 소품으로 표현한다.** 프로젝트 설정에서 역할 배정을 바꿔도 이야기가 깨지지 않는다.

| 직무 | 기본 담당 | 일하는 방 | 소품 |
|---|---|---|---|
| 전략가 (설계) | Claude Code | 전략실 | 지도, 깃펜, 두루마리 |
| 대장장이 (구현) | Codex | 공방 | 망치, 모루, 작업 앞치마 |
| 감정사 (검증) | Antigravity | 감정소 | 돋보기, 저울, 감정서 |

- 캐릭터는 이 앱만의 **오리지널 디자인**으로 만든다. 각 회사의 로고나 마스코트, 기존 게임·작품의 캐릭터를 흉내 내지 않는다. 에이전트를 구분하는 색 정도만 정한다.
- 이름과 성격은 ③에서 정한다.
- 나중에 어댑터가 늘어나면(4.1절) 길드원도 늘어난다.

## 4. 본부 공간

**건물 단면도(인형의 집 시점)**로 정했다(③). 층마다 방이 나란히 있고, 캐릭터는 방 사이를 걸어서 옮긴다.

| 방 | 쓰임 | 관련 상태 |
|---|---|---|
| 접수대 / 의뢰 게시판 | 의뢰 등록, 대기열 | queued |
| 전략실 | 설계 | designing |
| 길드장 집무실 | 결재, 호출 응답 | awaiting_design_approval, awaiting_final_approval, escalated |
| 공방 | 구현 | implementing |
| 시험장 | 정해진 검사 (기준선 포함) | checking |
| 감정소 | 검증 (리뷰, E2E 테스트 작성과 판정) | verifying |
| 보물고 / 장부 | 머지, PR | completing, done |
| 여관 | 사용 한도 휴식 | paused_usage_limit |

## 5. 상태별 표현

엔진의 `agent.activity` 값에 대응한다.

| 활동 | 표현 (예시) |
|---|---|
| idle | 자리에 앉아 차를 마심 |
| thinking | 턱을 괴고 머리 위에 "…" 말풍선 |
| reading | 두루마리나 책을 펼쳐 읽음 |
| editing | 망치질 또는 깃펜으로 씀 |
| running | 화로나 장치를 돌림 (명령 실행) |
| testing | 시험장에서 시제품을 시험함 |
| browsing | 망원경이나 수정구를 들여다봄 |
| reporting | 서류를 작성하고 도장을 찍음 |

결과와 상태 전환:

| 이벤트 | 표현 |
|---|---|
| 검사 통과 / 실패 | 시험장 깃발 초록 / 빨강 |
| 감정 합격 / 불합격 / 감정 불가 | 감정서 도장 색과 아이콘 |
| 사용 한도 | 여관 침대에서 잠듦 (Zz, 리셋 시각 시계) |
| 길드장 호출 / 결재 대기 | 집무실 종이 울리고 캐릭터 머리 위에 느낌표 |
| 의뢰 완료 | 보물고에 상자가 쌓이고 모두 축하 |

말풍선은 `agent.message`의 요약(약 200자)을 짧게 보여 주고, 클릭하면 전체 로그를 연다.

## 6. 산출물 전달

`artifact.handoff` 이벤트가 오면 캐릭터가 아이템을 들고 방 사이를 옮겨 다닌다. 이 앱의 핵심 원칙인 "단계 사이에는 산출물만 넘긴다"를 눈으로 보여 주는 장면이다.

| 산출물 | 아이템 | 흐름 |
|---|---|---|
| spec / acceptance | 의뢰서 두루마리 | 전략실 → 집무실(결재) → 공방 |
| build (구현 결과 커밋) | 완성품 상자 | 공방 → 시험장 → 감정소 |
| check_result | 시험 결과표 | 시험장 → 공방(실패 시) 또는 감정소 |
| e2e_tests | 시험 지침서 | 감정소 → 시험장 → 감정소 |
| report | 감정서 봉투 | 감정소 → 공방(구현 결함) / 전략실(스펙 결함) / 집무실(합격) |

## 7. 길드장 상호작용

| 할 일 | 화면 | 엔진 호출 |
|---|---|---|
| 의뢰 등록 | 게시판에 의뢰서 붙이기 | `createRun` |
| 설계 결재 | 집무실 책상의 의뢰서: 질문마다 제안안 확인 또는 답변, 승인 도장 또는 수정 요청 | `submitDecision(design)` |
| 최종 결재 | 감정서와 diff 확인, 보상 수령(로컬 머지) 또는 납품(PR) | `submitDecision(final)` |
| 호출 응답 | 구현 재시도, 재검증, 재설계(메모 가능), 최종으로, 같은 단계 다시, 철회 중 넘긴 이유에 맞는 것만 선택 | `escalationForGate`, `submitDecision(escalation)` |
| 의뢰 철회 | 의뢰서 찢기 | `cancel` |
| 자세히 보기 | 캐릭터나 아이템 클릭 → 로그, diff, 스크린샷, 감정서 패널 | 조회 |

- **길드원에게 직접 지시하는 기능은 두지 않는다.** "단계 사이에는 산출물만 넘긴다"는 원칙 때문이다. 길드장이 할 수 있는 일은 결재와 호출 응답뿐이다.
- 결재가 필요하면 Windows 알림도 보낸다(설계 11절).

## 8. 엔진 이벤트 계약 (②에서 구현)

엔진은 아래 이벤트를 실시간으로 발행하고 `events` 테이블에 저장한다. 화면은 이 이벤트만 보고 그린다. 화면을 다시 열면 DB에서 현재 상태를 읽어 장면을 복원한다.

| 이벤트 | 필드 | 화면에서 쓰는 곳 |
|---|---|---|
| `run.status` | runId, status, reason | 방 배치, 집무실 종, 여관 |
| `stage.started` / `stage.ended` | stage, role, agent, round, outcome | 캐릭터가 어느 방에 있는지 |
| `agent.activity` | agent, activity, detail | 동작 애니메이션 (같은 에이전트는 초당 1회 정도로 묶음) |
| `agent.message` | agent, text(약 200자) | 말풍선 |
| `artifact.handoff` | from, to, artifact, ref | 아이템 들고 이동 |
| `gate.waiting` / `gate.decided` | gate, round | 결재 대기 표시 |
| `check.result` | name, passed, exitCode, newFailures(개수), baseline, baselineFailed | 시험장 깃발 (기준선은 "사전 점검") |
| `verify.result` | pass, fail, blocked 개수 | 감정서 도장 |
| `devserver` | state(starting / ready / failed / stopped), url, detail | 시험장 불 켜기·끄기 |
| `e2e.result` | id, pass, durationMs, error | 시험장의 시험 하나 (판정은 감정사가 따로) |
| `limit.paused` / `limit.resumed` | agent, resetAt | 여관 |
| `pr.created` | url, branch | 의뢰인에게 검수 요청서를 보냄 (보상은 PR 머지 뒤) |
| `integrity.violation` | kind | 경고 표시 (예: 길드원이 의뢰서를 몰래 고침) |
| `log` | level, message | 알림 목록 (경고, 자동 재시도, 권한 거부 등) |

활동 분류는 어댑터가 정규화하면서 정한다(예: Claude Read/Grep/Glob → reading, Codex `command_execution` → running, 테스트 명령이면 testing).

②에서 정한 세부 (M2):
- 활동 설명(`detail`)의 worktree 절대 경로는 상대 경로로 바꾼다. 말풍선과 로그가 짧아진다.
- 에이전트의 마지막 구조화 출력(JSON)은 말풍선(`agent.message`)으로 보내지 않고 `agent.activity`의 `reporting`("결과 보고")으로 보낸다.
- 길드장(사람)은 이벤트에서 `guild-master`로 나타난다. 예: 설계가 끝나면 `artifact.handoff` spec claude-code → guild-master, 승인하면 guild-master → codex.
- 화면 쪽 리스너에서 오류가 나도 엔진은 멈추지 않는다.

②에서 정한 세부 (M3):
- 기준선 검사는 `stage.started` stage `baseline`과 `check.result` baseline=true로 온다. 같은 base로 이미 돌린 적이 있으면 outcome `cached`로 바로 끝난다.
- 정해진 검사가 실패하면 `artifact.handoff` check_result checks → codex(시험 결과표를 공방으로), 검증이 구현 결함이면 report antigravity → codex, 스펙 결함이면 report antigravity → claude-code가 온다. blocked 재검증은 handoff 없이 `run.status` verifying → verifying(감정소에서 한 번 더)으로 온다.
- 호출(escalated) 화면은 `engine.escalationForGate(runId)`로 넘긴 이유, 고를 수 있는 행동, 실패한 검사의 새 실패 항목, 마지막 감정서를 한 번에 받는다.

②에서 정한 세부 (M4):
- E2E 회차의 순서: `devserver` starting → ready → `artifact.handoff` e2e_tests antigravity → checks(감정사가 시험 지침서를 시험장에 맡김) → `e2e.result` 테스트마다 → `devserver` stopped → `artifact.handoff` e2e_tests checks → antigravity(결과와 스크린샷을 돌려줌) → `verify.result`.
- 스크린샷은 앱 데이터 `runs/<run-id>/e2e/round-N/<기준 ID>.png`에 있다. 감정서 패널에서 기준마다 보여 줄 수 있다(report의 `e2e.tests[].screenshot`).

②에서 정한 세부 (M5):
- 의뢰 철회(취소)는 `engine.requestCancel(runId)`. 진행 중이면 1초 안에 에이전트를 멈추고 `stage.ended` interrupted → `run.status` cancelled가 온다. 화면은 요청한 순간 "철회 중"을 보여 주면 된다.
- 여관(사용 한도): `limit.paused`에 resetAt이 있으면 재개 시각을 보여 주고, ③ 앱은 그 시각에 `advance()`를 다시 부른다(개발용 CLI는 `engine.waitForResume()`). resetAt이 없으면 길드장이 깨워야 한다.
- 최종 결재에서 머지와 PR 중 고른다(`finalGateInfo`의 `completion`이 프로젝트 기본, `remote`가 없으면 PR 비활성). PR이면 `pr.created` 뒤 `run.status` done이 오고, 실행에 `prUrl`이 남는다.

## 9. 그림 (③, 2026-12-06 결정)

처음에는 AI로 생성한 SD 일러스트를 계획했다. 실제로는 **코드로 그린 도트(픽셀 아트)**로 정했다. 사용자가 스타일·외곽선·캐릭터 시안을 골랐다.

**스타일**
- 도트(픽셀 아트), 따뜻한 판타지(나무, 촛불, 양피지), 건물 단면도
- 캐릭터: 2등신, 키 약 32화소. 한 프레임은 42×42화소이고, 모든 캐릭터의 발이 같은 바닥선에 놓인다.
- 외곽선: **색 외곽선(셀아웃)**. 검은 선을 쓰지 않는다. 맞닿은 재질의 가장 어두운 색으로 1화소 외곽선을 긋고, 재질 경계에도 안쪽 선을 넣는다.
- 색: 재질마다 색조를 옮긴 5단계 램프(외곽선, 어둠, 기본, 밝음, 하이라이트). 빛은 왼쪽 위에서 온다.
- 건물: 500×320화소. 화면에서는 도트 1화소 = 무대 2px(무대 1000×640)이다.

**만드는 방식** (`packages/desktop/src/renderer/pixel/`)
- 그림 파일 없이 코드로 그린다. 순서는 다음과 같다.
  1. 도형(타원, 다각형, 캡슐, 선)을 화소판에 래스터화
  2. 재질 경계선
  3. 외곽선
  4. 얼굴 화소
- 그래서 몸짓, 소품, 길드원이 늘어도 그림체가 흔들리지 않는다. 저장소에 이미지 파일도 쌓이지 않는다.
- AI 그림 생성은 쓰지 않는다(외부 서비스에 프롬프트를 보내지 않는다).
- 캔버스에는 화면 배율의 약 2.5배(3~8배)로 크게 그리고, CSS로 줄여 보인다. 무대 배율이 정수가 아니어도 화소 폭이 고르게 나온다.

**움직임**
- 몸짓마다 프레임 시퀀스가 있다(프레임마다 시간이 다르다). 타이머 하나(40ms)가 모든 재생기를 돌린다.
- 몸짓 종류: 걷기 4프레임, 대기(깜빡임, 고개 끄덕임), 턱 괴고 생각, 두루마리 읽기, 깃펜 쓰기, 망치질(불꽃), 돋보기, 침대에서 잠, 축하 점프, 손 들고 결재 기다림
- 소품은 직무를 따른다: 설계는 두루마리, 구현과 단독 실행은 망치, 검증은 돋보기.
- 운영체제의 "동작 줄이기"가 켜져 있으면 첫 프레임만 보여 준다.

**화면 전체**
- 패널, 버튼, 탭, 배지, 대화 상자: 2px 테두리, 모서리 한 화소 깎기, 위는 밝고 아래는 어두운 경사면, 눌린 상태
- 의뢰 게시판은 나무 벽과 코르크 판, 의뢰 카드는 압정을 꽂은 양피지로 그린다.
- 아이콘은 문자 격자로 그린 도트 아이콘이다(이모지를 쓰지 않는다).

**글꼴**
- 제목, 버튼, 이름표, 간판: 갈무리11 Bold (`src/renderer/fonts/Galmuri11-Bold.woff2`, SIL OFL 1.1, 라이선스 `fonts/Galmuri-OFL.txt`)
  - 갈무리 일반 굵기는 한글 일부가 기존 게임기 글꼴을 바탕으로 했다고 밝혀져 있다. 그래서 쓰지 않았다.
  - Bold는 제작자가 직접 그린 글자라서 이것만 쓴다.
  - 설치 파일을 만들 때 라이선스 파일을 함께 넣어야 한다(OFL 조건).
- 긴 본문, 기록, 코드: 읽기 쉬운 시스템 글꼴(맑은 고딕, Cascadia Mono)

**바꾸는 곳**
| 바꿀 것 | 위치 |
|---|---|
| 길드원 생김새(재질 색, 옷, 머리) | `pixel/sprites.ts`의 `DEFS` |
| 이름표 색 | `CHARACTER_COLOR` |
| 방 | `pixel/building.ts`의 `ROOM_PAINT` |
| 움직이는 소품 | `pixel/props.ts` |
| 아이콘 | `pixel/icons.ts`의 `GRIDS` |
| 이름과 성격 | `skin.ts` |

- 기존 게임이나 작품의 캐릭터, 그림, 배경을 흉내 내지 않는다. 길드 문장(방패와 별)도 오리지널이다.

## 10. ③에서 정할 것

- ~~시점~~ → 단면도 (9절)
- ~~길드원 이름, 성격, 색~~ → 엘린, 도른, 미라 ([review-decisions.md](review-decisions.md) P4)
- ~~이미지 생성 도구와 스타일 시트~~ → 코드로 그린 도트 (9절)
- ~~렌더링 방식~~ → 프레임워크 없는 DOM + 캔버스 (P2)
- 사운드 (결재 종, 망치질 등)와 끄기 옵션
- 화면 크기별 배치, 트레이 아이콘·알림 문구
