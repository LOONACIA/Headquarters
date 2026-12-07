# Headquarters

여러 AI 코딩 에이전트에게 일을 나눠 맡기는 개인용 Windows 데스크톱 앱입니다.

- Claude Code가 설계합니다 (읽기 전용).
- Codex가 별도 worktree에서 구현합니다.
- Antigravity가 검증합니다 (읽기 전용, E2E는 진짜 Chrome).
- 사람은 결재만 합니다: 설계 승인, 최종 머지 또는 PR.

역할은 거래처 설정의 접힌 "고급" 칸에서 거래처마다 바꿀 수 있습니다(모델·시간 제한도). 구현은 작업 사본에 쓸 수 있는 Claude Code나 Codex만 맡습니다.

화면은 "모험가 길드 본부"입니다. 의뢰를 게시판에 붙이면 길드원 셋이 3D 도트 길드 홀을 오가며 일하고, 길드장(사용자)은 집무실에서 결재합니다.

의뢰를 고르면 가운데 아래 탭에서 기록, 의뢰서, 감정서, 변경, 단계를 봅니다. 변경 탭은 파일 목록과 파일마다 접는 칸으로 나뉘고(잠금 파일·지운 파일·아주 긴 변경은 접어 둠), 너무 큰 변경은 앞부분만 싣되 파일 목록과 줄 수는 전체를 보여 줍니다. 장부에는 의뢰마다 결과·회차·결재 수·시간·비용이 있고 CSV로 저장할 수 있습니다.

### 단축키

| 키 | 하는 일 |
|---|---|
| Ctrl+N | 새 의뢰 창 |
| Ctrl+Enter | 새 의뢰 창에서 게시판에 붙이기 |
| Ctrl+F | 게시판에서 의뢰 찾기 (낱말로: 의뢰 내용, id, 브랜치, 거래처, 상태. Esc로 지움) |
| Q / E | 본부 화면을 90도씩 돌리기 |
| Tab, ↑ / ↓, Enter | 게시판 카드로 옮겨 가 고르기 |

결재(승인)에는 단축키가 없습니다. 잘못 눌러 승인되지 않게 일부러 뺐습니다.

## 준비물

- Windows, Node.js 22.12 이상, git
- 로그인해 둔 에이전트 CLI: `claude`, `codex`, `agy` (구독 로그인. API 키는 자식 프로세스에서 지웁니다)
- E2E 검증을 쓰려면 Chrome

## 실행

```powershell
npm install
npm run desktop        # 데스크톱 앱 (진짜 길드원)
npm run desktop:fake   # 가짜 길드원으로 화면만 둘러보기 (에이전트를 부르지 않음)
npm run hq -- --help   # 개발용 CLI
```

앱 데이터는 `%APPDATA%\Headquarters`에 있습니다. `HQ_HOME` 환경 변수로 바꿀 수 있습니다.

## 점검

| 명령 | 내용 |
|---|---|
| `npm test` | 단위·통합 테스트. 느린 테스트(진짜 Chrome)를 넣으려면 `HQ_SLOW=1` |
| `npm run check:desktop` | 화면 자동 점검: 가짜 길드원으로 등록부터 머지, 사용 한도(여관), 길드장 호출, 앱 재시작까지 (약 2분). `-- --out <폴더>`로 스크린샷 |
| `npm run check:desktop-live` | 진짜 길드원으로 웹 샘플 의뢰 하나를 화면에서 끝까지 진행 (보통 3분 안팎, 길면 30분, 사용 한도를 씀). `-- --goal "<의뢰>"`, `-- --roles design=codex,implement=claude-code`(고급 칸에서 역할을 바꿔 시험), `-- --fake`(가짜 길드원으로 흐름만) |
| `npm run smoke -- --web` | CLI로 웹 샘플 의뢰 하나를 끝까지 진행 (진짜 에이전트) |

## 문서

- [docs/design.md](docs/design.md): 전체 설계와 결정 기록
- [docs/phase2-plan.md](docs/phase2-plan.md): 엔진과 CLI (M0~M7), 실제 실행에서 알게 된 것
- [docs/phase3-plan.md](docs/phase3-plan.md): 데스크톱 앱 (U0~U4)
- [docs/ui-concept.md](docs/ui-concept.md): 길드 본부 콘셉트
- [docs/review-decisions.md](docs/review-decisions.md): 사용자 부재 중에 내린 결정 (검토용)
