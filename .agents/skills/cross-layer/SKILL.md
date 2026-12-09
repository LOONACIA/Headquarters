---
name: cross-layer
description: 새 값·이벤트·백엔드 메서드를 엔진(core)에서 서비스, 데스크톱 화면, plain-ui, CLI, 문서까지 잇는 순서와 빠뜨리기 쉬운 곳, 바꾼 곳마다 돌릴 확인. 실행(runs)에 열을 더할 때, 새 이벤트를 낼 때, 화면이 부를 메서드를 더할 때, 엔진 값을 화면·CLI에 보일 때, 여러 패키지를 건드리는 기능을 시작하기 전에 쓴다.
---

# 새 값을 끝까지 잇기

기능 하나가 보통 여섯 층을 지난다. PR 따라가기(`b5796d2`)는 22개 파일, 파티(`1053758`)는 23개 파일을 고쳤다. 한 층을 빠뜨려도 타입 검사가 잡지 못하는 곳(이벤트 글, CLI 출력, plain-ui, 문서)이 있어서 순서대로 훑는다.

```
core (엔진·저장소, 엔진 용어)
  └→ service (메서드·알림, protocol/은 화면 번들에도 들어감)
       ├→ desktop  main(Electron) → preload → renderer (세계관 낱말은 여기만)
       └→ plain-ui (세계관 없는 최소 화면, 경계를 지키는 테스트용)
  └→ cli (hq status·list·log, 같은 DB를 다른 프로세스로 씀)
```

## 1. 층마다 고칠 곳

비슷한 기존 값을 하나 골라 `git grep`으로 따라가는 것이 가장 빠르다(예: `prState`, `pr_state`, `'pr.state'`, `followPr`). 아래는 그때 들르는 곳이다.

| 층 | 파일 | 할 일 |
|---|---|---|
| 저장 | `packages/core/src/store.ts` | `MIGRATIONS` **끝에** 새 항목(이미 있는 항목은 고치지 않는다, `user_version`으로 센다). `Run`(또는 `Project`) 타입, `toRun`에서 `?? null`(마이그레이션 전 행과 옛 사본), 쓰는 메서드 |
| 이벤트 | `packages/core/src/events.ts` | `HqEvent`에 더한다. 이벤트는 DB에 남아 다시 읽히므로 옛 이벤트에 없는 필드는 `?`로 |
| 엔진 | `packages/core/src/engine/*`, `packages/core/src/index.ts` | 규칙은 엔진 한 곳에(설계 12절). 밖에서 쓸 이름은 `index.ts`에서 내보낸다 |
| 서비스 | `packages/service/src/protocol/rpc.ts`(`Methods`, `Push`, `RunSummary`), `packages/service/src/service.ts`(`#handlers`) | 메서드 이름은 `영역.동사`(`runs.followPr`). 앱이 켜져 있는 동안 도는 일은 `packages/service/src/server.ts`에서 시작(`watchHandoffs`, `watchPrs`) |
| 화면 | `packages/desktop/src/renderer/api.ts`로 부름, `app/push.ts`의 `onPush`(이벤트를 게시판·상세에 나눔. 칸마다의 모듈은 `renderer/main.ts` 머리 주석), `shared/labels.ts`(상태·이벤트 글), `panels/*`, `dialogs/*`, `shared/scene.ts`(장면) | 글은 여기서 짓는다. 화면 번들이 엔진 값을 쓰려면 2절 |
| 다른 화면 | `packages/plain-ui/src/index.ts` | 화면에 건네는 것(알림 `Notice`, 거절 까닭)이 늘었으면 여기도 |
| CLI | `packages/cli/src/format.ts`, `commands/status.ts` | `hq status`·`hq list`·`hq log`에 보일지. `hq log`는 모르는 이벤트를 어떻게 보이는지 본다 |
| 문서 | `docs/design.md`의 그 절, `README.md`(사용자가 보는 동작), `docs/hq-skill.md`(hq 명령이 바뀌면), `docs/development.md`(스크립트·환경 변수가 바뀌면) | 결정이면 `docs/decisions.md` 끝에 절 하나. 문서마다 무엇을 쓰는지는 AGENTS.md "문서" |

이벤트를 읽는 곳은 여럿이다. 새 이벤트나 바뀐 이벤트는 다음을 모두 본다: `git grep -n "'<비슷한 이벤트 이름>'" -- packages/*/src`.
- 기록 글 `packages/desktop/src/shared/labels.ts`, 장면 `shared/scene.ts`, 진행 줄 `shared/progress.ts`
- 장부 `packages/service/src/protocol/ledger.ts`(`LEDGER_EVENT_TYPES`에 없으면 장부가 그 이벤트를 읽지 않는다), 보통 걸리는 시간 `protocol/typical.ts`(`TYPICAL_EVENT_TYPES`)
- 승인 대기 `service.ts`의 `#onAttentionEvent`, CLI `format.ts`

## 2. 경계 (테스트가 지킨다)

- `packages/core/test/boundary.test.ts`
  - core·adapters·service는 화면 쪽(desktop, cli)과 Electron을 가져오지 않는다. core는 adapters·service도 모른다.
  - `service/src/protocol/`은 브라우저 번들에도 들어간다. 규약 안의 모듈과 `@hq/core`의 **타입**(`import type`)만 가져온다.
  - 화면 번들이 엔진의 **값**을 써야 하면 의존 없는 파일 하나를 하위 경로로 낸다: `packages/core/package.json`의 `exports`에 더하고(`./pr` → `dist/pr-outcome.js`), 그 파일은 아무것도 import하지 않고, 경계 테스트의 하위 경로 목록에 더한다. 테스트 별칭은 `vitest.config.ts`가 `exports`에서 만든다.
- `packages/plain-ui/test/plain-ui.test.ts`: 서비스가 화면에 건넨 모든 글(결과, 거절 까닭, 알림)에 세계관 낱말(길드, 거래처, 감정, 철회 …)이 없어야 한다. 엔진·서비스 글은 엔진 용어(프로젝트, 목표, 실행, 명세, 검증, 취소, 사람)로. 여기서 실패하면 화면이 아니라 엔진·서비스를 고친다.
- 낱말: 길드원은 직무(엘린 전략가, 도른 대장장이, 미라 감정사)이고 에이전트는 프로그램(Claude Code, Codex, Antigravity)이다. 에이전트 프로그램을 가리킬 때 "길드원"이라 쓰지 않는다(`b85d9e4`).

## 3. 빠뜨리기 쉬운 것 (지난 검토가 찾은 것)

- **옛 데이터**: 마이그레이션 전 행(새 열이 null), 기능 전 이벤트, 화면 저장소(`localStorage`)의 옛 값(파티 번호만 있던 의뢰, 새 의뢰 초안). `npm run look -- --real`(사용자 실제 데이터의 사본)로 열어 본다.
- **다른 프로세스**: `hq` CLI와 앱이 같은 DB를 쓰고, 주기 작업과 사용자 단추가 겹친다. 상태를 바꾸는 쓰기는 지금 값을 조건으로 건다(`setPrState`의 `expected` → `AND pr_state IS ?`, 바꿨을 때만 이벤트). 상태는 한 방향으로만 가게.
- **끝난 실행**: 끝난 실행의 `status`·`updated_at`을 바꾸면 실행 목록(화면의 게시판) 순서와 "끝난 의뢰" 묶음이 흔들린다. 보이는 결과만 바꿀 때는 따로 계산한다(`prOutcome`).
- **이벤트 순서**: 가짜 에이전트는 이벤트를 한꺼번에 낸다. 진짜 에이전트처럼 따로따로 오거나, 의뢰를 여는 동안 오거나, 늦게 온 옛 응답이 새 것을 덮는 경우를 생각한다(차례 번호, 순번).
- **처음 켤 때 쏟아짐**: 기능 전에 쌓인 데이터를 처음 확인하면서 알림·기록을 한꺼번에 내지 않는다(PR 따라가기는 처음 확인한 "열림"을 알리지 않음).
- **실패를 숨기지 않기**: 바깥 명령(gh, git)이 실패하면 까닭을 남기고 보인다. 실패한 시도의 시각을 성공처럼 보이지 않는다.
- **비밀**: 화면·기록·커밋에 나가는 바깥 출력은 `redact`를 거친 뒤 자른다(자른 뒤 가리면 일부가 남는다).

## 4. 바꾼 곳마다 돌릴 확인

AGENTS.md "테스트"가 기준이다: 변경은 직접 돌려서 증명하고, 테스트는 조용히 망가지면 비싼 논리에만 남긴다.

| 바꾼 곳 | 돌릴 것 |
|---|---|
| 어디든 | `npm run typecheck` (`tsc -b` 빌드와 화면 타입 검사. 화면 코드는 `tsc -b`에 들지 않는다), `npm test` (관련 파일만 먼저: `npx vitest run <파일>`) |
| 테스트 파일 | `npm run typecheck:test` (테스트는 `tsc -b`에도 vitest에도 타입 검사를 받지 않는다) |
| 저장소·마이그레이션 | 저장 테스트(`packages/core/test/store*.test.ts`), 옛 DB 사본으로 열기(`npm run look -- --real`) |
| 엔진 상태 전이·게이트·lease | 엔진 테스트(`packages/core/test/engine*.test.ts`). 가짜 에이전트 `packages/core/src/testing/fake-adapter.ts` |
| 어댑터 파서 | 녹화 fixture(`packages/adapters/test/fixtures/`)와 가짜 CLI(`packages/adapters/test/fake-cli.mjs`) |
| 화면 | `npm run look` 스크린샷(hidden-app 스킬). 1480×920과 1100×700, 넓은 탭과 좁은 승인 칸 |
| 가짜 에이전트(`packages/service/src/fake-agents.ts`) | 바꾼 표식을 `npm run look`의 조작 모듈로 끝까지 돌려 단계 흐름(`runs.get`의 `stages`)을 본다. 그리고 `npm run check:desktop` |
| 깨지면 앱을 못 쓰는 흐름(등록 → 의뢰 → 승인 → 머지, 사용 한도 휴식, 사용자 호출) | `npm run check:desktop` (약 3분, 숨긴 창) |
| `hq submit`·`hq wait`·넘기기 | `npm run check:handoff` |
| 엔진과 화면 사이(`service/src/server.ts`·`pipe-hub.ts`·`engine-tray.ts`, `desktop/src/main/backend.ts`, 트레이 도우미 `desktop/src/tray/`), `hq app --quit` | `npm run check:engine-detach` (약 2분 30초, 숨긴 창. 엔진을 떼어 돌리기, 트레이 도우미는 가짜로) |
| 프로세스를 띄우는 것(직접 써 보기, 작업 개체, E2E 러너) | 그 파일의 느린 테스트: `HQ_SLOW=1 npx vitest run <파일>` (PowerShell은 `$env:HQ_SLOW = '1'; npx vitest run <파일>`) |
| 진짜 에이전트가 있어야 보이는 것 | `npm run check:desktop-live` (사용 한도를 씀, 동시 진행 1건). 사용자가 원할 때만. `npm run smoke`(CLI로 끝까지)와 `npm run check:cancel`(취소 때 프로세스 정리)도 진짜 에이전트를 부른다 |

여러 층을 건드렸으면 넣기 전에 second-eye 스킬로 한 번 본다.
