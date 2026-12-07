# 에이전트 지침

Claude Code, Codex, Antigravity가 함께 읽는다. 명령과 구조는 [README.md](README.md)와 [docs/](docs/)에 있다.

## 앱 실행과 화면 확인

- 길드장 화면에 창을 띄우지 않는다. 포커스를 가져가거나 창을 활성화하지도 않는다. 데스크톱 앱은 `HQ_HIDDEN=1`로 숨겨서 띄우고, 화면은 숨긴 렌더러의 CDP 스크린샷으로 본다 (Playwright `_electron`의 `page.screenshot()`).
- 화면 점검(`npm run check:desktop`, `npm run check:desktop-live`)은 기본으로 숨긴 채 돈다. `--show`는 길드장이 직접 보겠다고 할 때만 쓴다.
- `npm run desktop`, `npm run desktop:fake`, `hq app`은 창을 띄운다. 길드장이 요청할 때만 쓴다.
- 앱을 직접 띄워 확인할 때는 `scripts/desktop-smoke.mjs`의 `launch()`처럼 `_electron.launch`에 다음 환경 변수를 준다.
  - `HQ_HIDDEN=1`: 창을 보이지 않는다. 트레이, 알림, 외부 브라우저도 끄고(`HQ_QUIET`), 숨긴 창의 초당 1프레임 제한을 푼다.
  - `HQ_HOME=<임시 폴더>`: 데이터, 화면 저장소, 단일 실행 잠금을 길드장 앱과 나눈다. 이것이 없으면 길드장 앱이 열려 있을 때 잠금에 막혀 바로 끝난다.
  - `HQ_FAKE_AGENTS=1`: 진짜 에이전트를 부르지 않는다 (사용 한도를 쓰지 않음).
- 폴더 선택 창은 숨긴 앱에서도 진짜 창으로 뜬다. `desktop-smoke.mjs`처럼 주 프로세스의 `dialog.showOpenDialog`를 바꿔 끼운다.
- 숨긴 창으로 볼 수 없는 것이 있다. 운영체제가 그리는 창 단추(최소화·최대화·닫기), 트레이, Windows 알림, 작업 표시줄 표시와 깜빡임이다. 이것을 확인해야 하면 길드장에게 창을 띄워도 되는지 먼저 묻는다.
