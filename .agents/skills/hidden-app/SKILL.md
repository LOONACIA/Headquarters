---
name: hidden-app
description: HQ 데스크톱 앱을 창 없이(HQ_HIDDEN) 가짜 에이전트로 띄워 화면을 스크린샷으로 보고 화면 오류를 모은다. 길드장 기록의 안전한 사본으로도 연다. 화면(packages/desktop)을 고친 뒤 확인할 때, 화면 버그를 재현할 때, 실제 데이터로 화면을 볼 때, 앱을 띄우거나 스크린샷을 찍기 전에 쓴다.
---

# 숨긴 앱으로 화면 보기

```powershell
npm run look -- --out <스크래치 폴더>\look-<이름> [--steps <스크래치 폴더>\steps.mjs] [--real] [--size 1100x700]
```

`npm run look`은 빌드한 뒤 `scripts/look.mjs`를 돌린다. 창을 띄우지 않고 포커스도 가져가지 않는다 (AGENTS.md "앱 실행과 화면 확인").
앱 데이터는 임시 폴더(`HQ_HOME`)에 두고, 에이전트는 가짜(`HQ_FAKE_AGENTS=1`), gh 로그인·git 이름·`~/.claude`는 빈 것을 쓴다.

- 결과 폴더는 스크래치 폴더(에이전트 세션의 임시 폴더. 없으면 `%TEMP%` 아래 새 폴더)의 절대 경로로 준다. 저장소 폴더에 찍지 않는다. 같은 폴더로 다시 돌리면 지난 실행이 만든 파일(`look-files.txt`에 적힌 것)을 먼저 지운다.
- 찍은 그림은 그림을 보는 도구로 직접 연다 (Claude Code는 Read, Codex는 `view_image`).
- 종료 코드: 0 끝남, 1 조작 실패나 화면 오류(콘솔 오류, 페이지 예외), 2 준비 실패(오래된 빌드, 기록 사본, 앱 띄우기).
- `node scripts/look.mjs`로 바로 부르면 빌드를 하지 않는다. 소스(화면 묶음 포함)가 빌드보다 새로우면 멈춘다.
- 조작 모듈 없이 부르면 첫 화면 한 장만 찍는다.
- 숨긴 앱에서도 진짜 창으로 뜨는 것은 바꿔 끼워 둔다: 폴더 선택 창은 취소로 돌아오고(`ctx.pickFolder`로 고를 폴더를 정함), 다운로드(장부 CSV)는 묻지 않고 결과 폴더의 `look-downloads`에 저장한다. 이번 실행에서 받은 파일만 출력과 `look-files.txt`에 적는다.
- 도구 시간 제한 등으로 look이 강제로 끝나면 숨긴 앱과 임시 폴더가 남는다. 다음 look이 시작할 때 숨긴 앱을 끝내고, 폴더를 남기기로 한 실행(`--keep`, `--out` 없음)이 아니면 임시 폴더도 지운다. 오래 기다리는 조작은 도구 시간 제한을 넉넉히 준다.

## 조작 모듈 (`--steps`)

스크래치 폴더에 쓰고 경로를 넘긴다. 저장소에 커밋하지 않는다.

```js
export default async function (ctx) {
  const repo = ctx.makeRepo();
  const p = await ctx.addProject(repo);
  const run = await ctx.call('runs.create', { projectId: p.id, goal: 'hq-look.md를 만들어' });
  await ctx.page.waitForSelector(`.run-card[data-run="${run.id}"].needs-gate`, { timeout: 60_000 });
  await ctx.page.click(`.run-card[data-run="${run.id}"]`);
  await ctx.shot('design-gate');
  await ctx.size(1100, 700);
  await ctx.shot('design-gate-small');
}
```

| ctx | 하는 일 |
|---|---|
| `page`, `app` | Playwright 페이지와 Electron 앱 |
| `shot(name, { selector })` | 결과 폴더에 번호를 붙여 저장하고 경로를 돌려준다. `selector`를 주면 그 요소만 찍는다 |
| `call(method, params)` | 백엔드 메서드. 이름과 인자는 `packages/service/src/protocol/rpc.ts`에 있다. 예: `runs.list`(항목은 `{ run, gate, ... }`), `runs.create`, `runs.decide`(`{ runId, gate: 'design', decision: { action: 'approve' } }`), `runs.attention`, `projects.update` |
| `makeRepo(files?)` | 임시 git 저장소(한글 경로, main에 첫 커밋). 임시 폴더 안에 있어 함께 지워진다 |
| `addProject(repo, config?)` | 백엔드로 거래처를 등록하고 화면을 다시 읽는다. 등록 창을 볼 때는 `pickFolder` 뒤에 `#add-project`를 누른다 |
| `pickFolder(dir)` | 그 뒤의 폴더 선택 창이 이 폴더를 고른 것으로 한다 |
| `size(w, h)` | 창 안쪽 크기. 기본 창은 1480×920이고, 1100×700보다 작게는 줄지 않는다 |
| `reload()`, `wait(ms)`, `log(m)` | 화면 다시 읽기, 기다리기, 출력 |
| `home`, `out`, `downloads` | 앱 데이터 폴더, 결과 폴더, 받은 파일 폴더 |

자주 쓰는 선택자: 게시판 카드 `.run-card[data-run="<id>"]`(결재 대기면 `.needs-gate`, 고르면 `.selected`), 아래 탭 `.tab[data-tab="log|spec|report|diff|stages"]`, 탭 내용 `.tab-body`, 결재 패널 `.gate-design`·`.gate-final`, 새 의뢰 `#new-run`, 거래처 등록 `#add-project`.
더 많은 흐름은 `scripts/desktop-smoke.mjs`에 있다.

## 가짜 에이전트로 상황 만들기

가짜 에이전트(`packages/service/src/fake-agents.ts`)는 어느 저장소에서든 돈다: 설계는 기준 2개(AC-1, AC-2)와 열린 질문 1개(Q1), 구현은 `hq-fake.md` 하나, 감정은 모두 합격. 의뢰 글에 다음 표식을 넣으면 그 상황을 만든다(의뢰마다 처음 한 번).

| 표식 | 상황 |
|---|---|
| `[휴식]` | 첫 구현이 사용 한도에 걸림(4초 뒤 재개). 사용 한도 넘기기가 켜져 있으면(기본) 다른 에이전트가 바로 이어받고, 끄면 여관에서 쉼 |
| `[호출]` | 구현이 두 번 오류 → 자동 재시도 뒤 길드장 호출 |
| `[불합격]` | 첫 감정에서 AC-2가 구현 결함 → 같은 세션으로 다시 구현 → 2회차 합격 |
| `[복귀]` | 첫 감정에서 AC-2가 명세 결함 → 다시 설계 → 설계 결재 → 다시 구현 → 합격 |
| `[단계]` | 2단계로 나눔(단계 1: AC-1, 단계 2: AC-2) |
| `[메모]` | 첫 감정이 합격이지만 감정사 메모(notes)를 남김 |
| `[여러 파일]` | 한글·공백 경로 파일과 잠금 파일(`package-lock.json`)도 씀 (변경 탭) |
| "안내 파일" | 설계가 작업 종류를 `docs`로 고름 (브랜치 이름 `docs/…`) |

- 열린 질문에 답하고 다시 설계하면 기준이 하나 는다(AC-3, "새 기준" 표시).
- 기본 브랜치 충돌: 의뢰가 최종 결재를 기다리는 동안 거래처 저장소의 main에서 `hq-fake.md`를 고쳐 커밋하고 머지하면, 구현 담당이 충돌을 두 쪽 모두 살려 푼다.
- 속도: `look`의 `--delay <ms>`(기본 600)가 가짜 에이전트의 한 걸음(`HQ_FAKE_DELAY_MS`)이다. 진짜처럼 이벤트가 띄엄띄엄 오는 것을 보려면 늘린다.
- PR 납품: `look`은 빈 gh 설정을 써서 PR을 만들 수 없다. 가짜 gh가 필요하면 엔진은 쉘 없이 `gh`를 띄우므로 `.cmd`가 아니라 실행 파일이어야 한다. 지난 검토는 `node.exe` 사본을 `gh.exe`로 PATH 맨 앞 폴더에 두고 같은 폴더의 스크립트를 읽게 했다(사본은 85MB라 쓰고 지운다). PR 상태 화면만 볼 때는 사본 DB의 실행에 `prUrl`·`prState`를 넣는 편이 가볍다.

## 길드장 기록 사본 (`--real`)

가짜 에이전트는 작은 그림, 짧은 경로, 오류 없는 결과만 만든다. 긴 감정서, 큰 변경, 실제 스크린샷 크기, 여러 단계로 나눈 의뢰는 사본으로 본다 (넷째 밤에 이 방법이 버그를 가장 많이 찾았다).

`--real`은 `%APPDATA%\Headquarters`(또는 `--source <폴더>`)를 읽기만 한다.

- 기록(`hq.db`)은 `VACUUM INTO`로 복사하고, `runs/`(감정서 그림, 검사 기록)도 복사한다. 길드장 앱이 열려 있어도 된다.
- 거래처 저장소는 원본 객체를 빌려 쓰는 복제(`git clone --shared`, 원격 없음)로 바꾸고, 작업 사본 경로는 임시 폴더로 바꾼다. 그래서 사본 안에서 새 의뢰를 붙이거나 결재·머지해도 원본 저장소와 GitHub에 닿지 않는다. 변경 탭은 원본 커밋을 그대로 읽는다.
- 프로세스 기록(써 보기 `pid.json`, 에이전트 pid, 진행 중 표시)은 빼고 복사한다. 그대로 두면 사본 앱이 그것을 "남은 프로세스"로 보고 길드장 앱이 돌리는 써 보기와 에이전트를 끝낸다.
- 끝나지 않은 의뢰가 있으면 출력에 목록이 나온다. 사본의 앱이 그 의뢰를 가짜 에이전트로 이어 가려 하므로 상태가 바뀌거나 작업 사본이 없어 실패할 수 있다. 원본에는 닿지 않는다.
- 사본에서 결재를 시험하려면 `projects.update`로 사본의 거래처 설정을 가볍게 바꾼다 (예: `{ setupCommand: null, checks: [{ name: 'ok', command: 'node -e 0' }], devServer: null }`). 그대로 두면 검사와 개발 서버가 의존성 없는 작업 사본에서 실패한다.

## 볼 때 점검할 것

- **고치기 전에 한 장 찍는다.** 같은 조작 모듈로 고치기 전과 뒤를 찍어야 그 조작이 문제를 실제로 보여 주는지 안다.
- **같은 요소가 나오는 다른 칸도 본다.** 넓은 탭과 좁은 결재 칸, 기본 창(1480×920)과 가장 작은 창(1100×700).
- **"없어야 할 것"도 본다.** 남은 패널, 흐린 단추, 잘린 글, 겹친 이름표. 그림을 직접 보고 판단한다.
- **키보드로 쓰면? 이미 쓰던 사람이 열면?** 앱은 늘 빈 화면 저장소로 열린다. 이미 쓰던 사람의 상태(필터 `hq.filter`, 끝난 의뢰 접힘 `hq.finishedFolded`, 본부 높이, 새 의뢰 초안)는 조작 모듈에서 `page.evaluate`로 `localStorage`에 넣고 `reload()`해서 만든다.
- **기준값은 재고 넣는다.** 크기·배율 같은 숫자는 `page.evaluate`로 실제 값을 찍어 보고 정한다.

## 이 스킬로 볼 수 없는 것

- 운영체제가 그리는 창 단추, 트레이, Windows 알림, 작업 표시줄: 길드장에게 창을 띄워도 되는지 먼저 묻는다.
- 진짜 에이전트의 타이밍과 긴 말: `npm run check:desktop-live` (사용 한도를 씀, 동시 진행 1건).
- 중요한 흐름 전체(등록 → 의뢰 → 결재 → 머지, 여관, 길드장 호출)가 깨지지 않았는지: `npm run check:desktop` (약 3분).
