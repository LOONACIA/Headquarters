// 화면 개발과 자동화 점검용 가짜 에이전트 (HQ_FAKE_AGENTS=1일 때만, 백엔드 전용. 엔진에는 개발용 우회를 넣지 않는다).
// 어느 저장소에서든 돌도록: 설계는 기준 2개와 열린 질문 1개, 구현은 파일 하나, 검증은 모두 합격.
// 목표의 첫 문단에 다음 낱말이 있으면 화면 점검용 상황을 만든다 (의뢰마다 처음 몇 번만. 가짜 의뢰서가 첫 문단만 담아서). 구현은 어느 에이전트가 맡아도 같다:
//   [휴식]  도른의 첫 구현이 사용 한도에 걸림(4초 뒤 재개) → 여관에서 쉬다가 자동으로 이어 감.
//           길드 설정에서 사용 한도 넘기기를 켜 두면(기본) 다른 에이전트가 바로 이어받는다 (길드장이 직접 쓰는 에이전트, 기본 Claude Code의 가짜 사용률은 상한 80% 아래. 도른의 주간은 경고 색을 보려고 86).
//           [단계]와 함께 쓰면 단계 2를 열 때 한도가 풀린 원래 담당에게 구현을 돌려준다 (설계 결정 64)
//   [긴휴식] [휴식]과 같지만 언제 풀리는지 모르는 한도 → 넘기기를 껐으면 길드장이 이어 가거나 다른 에이전트를 고를 때까지 쉰다 (알림이 감)
//   [호출]  도른의 구현이 두 번 오류 → 자동 재시도 1회 뒤 길드장 호출 → "같은 작업 다시"로 이어 감
//   [불합격] AC-2의 첫 감정에서 구현 결함으로 불합격 → 도른이 같은 세션으로 다시 구현 → 다음 감정 합격
//   [복귀]  AC-2의 첫 감정에서 명세 결함 → 엘린이 다시 설계(AC-2가 바뀜) → 설계 결재 → 다시 구현 → 합격
//   [보류]  AC-2의 첫 감정에서 판단할 수 없음(blocked) → 구현 없이 감정만 한 번 더 → 합격
//   [단계]  엘린이 의뢰를 2단계로 나눔(단계 1: AC-1, 단계 2: AC-2) → 단계마다 구현·감정 → 최종 결재.
//           [불합격]·[복귀]·[보류]와 함께 쓰면 단계 2의 첫 감정에서 일어난다 (복귀는 합격한 단계 1을 잠근 채 다시 설계)
//   [테스트] AC-2의 확인 방법이 review가 아니라 test
//   [메모]  미라의 첫 감정은 모두 합격이지만 기준 밖에서 본 것을 메모(notes)로 남김 → 최종 결재의 감정사 메모
// 머지할 때 기본 브랜치와 충돌하면 도른은 충돌 표시를 풀어 두 쪽을 모두 남긴다.
// 구독 사용량은 정해 둔 값을 돌려준다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gitRaw, type AgentAdapter, type AgentRunRequest, type DesignOutput, type ImplementOutput, type VerifyOutput } from '@hq/core';
import { FakeAdapter, type FakeResponse } from '@hq/core/testing';

const delayMs = () => Number(process.env.HQ_FAKE_DELAY_MS ?? 1500);

function goalOf(prompt: string): string {
  return /## 목표\s+([\s\S]*?)\n\n/.exec(prompt)?.[1]?.trim() ?? '의뢰';
}

/**
 * 의뢰 목표에 표식이 있는가. 프롬프트 전체를 보지 않는다: 같은 저장소에서 앞 의뢰가 머지한 hq-fake.md의 표식이
 * 감정 프롬프트의 diff(지운 줄)에 들어가 다른 상황으로 읽힌다
 */
function marked(prompt: string, mark: string): boolean {
  return goalOf(prompt).includes(mark);
}

/** 충돌한 파일마다 충돌 표시를 풀어 "이 의뢰 쪽 + 기본 브랜치 쪽"을 모두 남긴다 */
function resolveKeepingBoth(cwd: string): string[] {
  const files = gitRaw(cwd, ['diff', '--name-only', '--diff-filter=U']).stdout.split(/\r?\n/).filter(Boolean);
  for (const f of files) {
    const file = path.join(cwd, f);
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/^<{7}[^\n]*\n([\s\S]*?)^={7}\r?\n([\s\S]*?)^>{7}[^\n]*\n/gm, (_m, ours: string, theirs: string) => ours + theirs));
  }
  return files;
}

export function createFakeAgents(): Record<string, AgentAdapter> {
  // 의뢰(worktree)마다 상황과 구현 호출 횟수
  const scenario = new Map<string, { kind: 'limit' | 'longLimit' | 'escalate' | null; calls: number }>();
  const kindOf = (prompt: string) => (marked(prompt, '[긴휴식]') ? ('longLimit' as const) : marked(prompt, '[휴식]') ? ('limit' as const) : marked(prompt, '[호출]') ? ('escalate' as const) : null);
  const implScenario = (req: { cwd: string; prompt: string }) => {
    const sc = scenario.get(req.cwd) ?? { kind: kindOf(req.prompt), calls: 0 };
    sc.calls += 1;
    scenario.set(req.cwd, sc);
    return sc;
  };
  // 의뢰(worktree)마다 감정 호출 횟수, AC-2를 이미 감정한 의뢰 ([불합격]·[복귀]·[보류]는 AC-2의 첫 감정에서 한 번)
  const verifyCalls = new Map<string, number>();
  const ac2Seen = new Set<string>();
  const design = (prompt: string): DesignOutput => {
    const goal = goalOf(prompt);
    const respec = prompt.includes('### 검증에서 나온 스펙 결함');
    // 진짜 설계 담당처럼 작업 종류를 고른다: 안내 파일을 만드는 의뢰는 문서
    const kind = /안내 파일/.test(goal) ? 'docs' : 'feat';
    const split = marked(prompt, '[단계]');
    return {
      slug: 'fake-request',
      branchPrefix: kind,
      commit: {
        title: `${kind}: 가짜 의뢰 처리`,
        recordPrefix: 'chore(hq):',
        language: 'ko',
        guide: '`type(scope): 메시지` 형식, 메시지는 한국어. 예: `feat: hq-fake.md 추가`',
      },
      specMarkdown: `# 가짜 의뢰서\n\n## 목표\n\n${goal}\n\n## 할 일\n\n- \`hq-fake.md\`에 의뢰 내용을 적는다.\n`,
      criteria: [
        { id: 'AC-1', desc: 'hq-fake.md 파일이 있다', verify: 'review', step: 1 },
        { id: 'AC-2', desc: respec ? '파일에 의뢰 목표 문장이 그대로 들어 있다' : '파일에 의뢰 내용이 들어 있다', verify: marked(prompt, '[테스트]') ? 'test' : 'review', step: split ? 2 : 1 },
        // 다시 설계할 때 답변이 있으면 기준이 하나 는다 (화면의 "새 기준" 표시를 점검)
        ...(/- 사람의 답: (?!없음)/.test(prompt) ? [{ id: 'AC-3', desc: '사람의 답변을 반영한다', verify: 'review' as const, step: split ? 2 : 1 }] : []),
      ],
      steps: split
        ? [
            { name: '파일 만들기', goal: 'hq-fake.md를 만든다' },
            { name: '내용 채우기', goal: '파일에 의뢰 내용을 적는다' },
          ]
        : [{ name: '가짜 의뢰', goal }],
      splitReason: split ? '파일을 만드는 일과 내용을 채우는 일을 따로 검증하려고 나눴습니다 (가짜 에이전트)' : '',
      openQuestions: prompt.includes('## 다시 설계하기') ? [] : [{ id: 'Q1', question: '파일 이름은 hq-fake.md로 할까요?', proposal: '네, hq-fake.md로 합니다' }],
    };
  };
  const write = (cwd: string, text: string) => {
    mkdirSync(cwd, { recursive: true });
    writeFileSync(path.join(cwd, 'hq-fake.md'), `# 가짜 구현\n\n${text}\n`);
    // [여러 파일]: 변경 탭의 파일 목록을 점검하려고 한글·공백 경로와 잠금 파일도 쓴다
    if (text.includes('[여러 파일]')) {
      mkdirSync(path.join(cwd, 'notes'), { recursive: true });
      writeFileSync(path.join(cwd, 'notes', '한글 목록.md'), '# 한글 목록\n\n- 하나\n- 둘\n- 셋\n');
      writeFileSync(path.join(cwd, 'package-lock.json'), `${JSON.stringify({ name: 'fake', lockfileVersion: 3, packages: {} }, null, 2)}\n`);
    }
  };
  const commitText = { commitTitle: 'feat: hq-fake.md 추가', commitBody: '의뢰 내용을 hq-fake.md에 적었습니다.' };
  const implemented: ImplementOutput = {
    summary: 'hq-fake.md를 만들었습니다',
    ...commitText,
    filesChanged: ['hq-fake.md'],
    testsAdded: [],
    commandsRun: [],
    criteria: [
      { id: 'AC-1', status: 'done', note: '' },
      { id: 'AC-2', status: 'done', note: '' },
    ],
    concerns: [],
  };
  const verify = (cwd: string, prompt: string): { out: VerifyOutput; message: string } => {
    const n = (verifyCalls.get(cwd) ?? 0) + 1;
    verifyCalls.set(cwd, n);
    const ids = [...new Set(prompt.match(/AC-[0-9]+/g) ?? ['AC-1'])];
    // 단계로 나눈 의뢰는 단계 1의 감정에 AC-2가 없다. 표식은 AC-2를 처음 감정할 때 쓴다
    const firstAc2 = ids.includes('AC-2') && !ac2Seen.has(cwd);
    if (ids.includes('AC-2')) ac2Seen.add(cwd);
    const mark: 'implementation' | 'spec' | 'blocked' | null = firstAc2 ? (marked(prompt, '[불합격]') ? 'implementation' : marked(prompt, '[복귀]') ? 'spec' : marked(prompt, '[보류]') ? 'blocked' : null) : null;
    const results = ids.map((id) =>
      mark && id === 'AC-2'
        ? mark === 'blocked'
          ? { id, verdict: 'blocked' as const, defect: 'none' as const, reason: '확인할 화면이 뜨지 않아 판단할 수 없습니다 (가짜 에이전트)', evidence: [] }
          : {
              id,
              verdict: 'fail' as const,
              defect: mark,
              reason: mark === 'implementation' ? '파일에 "implemented" 한 줄뿐이고 의뢰 내용이 없습니다' : '"의뢰 내용"이 목표 문장인지 요약인지 정해져 있지 않아 판정할 수 없습니다',
              evidence: ['hq-fake.md'],
            }
        : { id, verdict: 'pass' as const, defect: 'none' as const, reason: '파일을 확인했습니다', evidence: ['hq-fake.md'] },
    );
    const message =
      mark === 'implementation'
        ? '검증 결과: AC-2 불합격, 다시 만들어 주세요.'
        : mark === 'spec'
          ? '검증 결과: AC-2는 명세가 모호해요. 설계로 돌려보냅니다.'
          : mark === 'blocked'
            ? '검증 결과: AC-2는 판단할 수 없어요. 한 번 더 볼게요.'
            : '검증 결과: 모두 합격입니다.';
    const notes = n === 1 && marked(prompt, '[메모]') ? "폭 360px에서 '요일' 이름표가 첫 줄 끝에 남고 선택 상자는 다음 줄로 떨어집니다. 가로 넘침은 없고 모든 완료 기준을 만족합니다." : '';
    return { out: { results, notes }, message };
  };

  // 거래처 설정 고급 칸에서 역할을 바꿔도 돌도록, 에이전트마다 맡은 역할대로 답한다
  const designReply = (req: AgentRunRequest): FakeResponse => ({
    delayMs: delayMs() * 2,
    events: [
      { type: 'activity', activity: 'reading', detail: 'Read README.md' },
      { type: 'message', text: '저장소를 읽고 의뢰서를 씁니다.' },
      { type: 'activity', activity: 'thinking' },
    ],
    structured: design(req.prompt),
  });
  const verifyReply = (req: AgentRunRequest): FakeResponse => {
    const v = verify(req.cwd, req.prompt);
    return {
      delayMs: delayMs(),
      events: [
        { type: 'activity', activity: 'reading', detail: 'hq-fake.md' },
        { type: 'message', text: v.message },
      ],
      structured: v.out,
    };
  };

  // 구현: 어느 에이전트가 맡아도 같은 상황을 만든다 ([휴식]·[호출], 머지 충돌 풀기, [불합격]의 첫 구현)
  const implementReply = (req: AgentRunRequest): FakeResponse => {
    const sc = implScenario(req);
    if (sc.kind === 'limit' && sc.calls === 1) {
      return { delayMs: delayMs(), events: [{ type: 'message', text: '힘이 다 빠졌어요… 잠깐 쉬고 올게요.' }], outcome: 'limit', error: '사용 한도 (가짜)', limit: { resetAt: Date.now() + 4_000, detail: '가짜 사용 한도: 4초 뒤 재개' } };
    }
    if (sc.kind === 'longLimit' && sc.calls === 1) {
      return { delayMs: delayMs(), events: [{ type: 'message', text: '힘이 다 빠졌어요… 언제 돌아올지 모르겠어요.' }], outcome: 'limit', error: '사용 한도 (가짜)', limit: { detail: '가짜 사용 한도: 언제 풀리는지 모름' } };
    }
    if (sc.kind === 'escalate' && sc.calls <= 2) {
      return { delayMs: delayMs(), events: [{ type: 'message', text: '앗, 망치가 부러졌어요!' }], outcome: 'agent_error', error: '가짜 오류: 망치가 부러짐' };
    }
    // 머지하려고 기본 브랜치를 합치다 충돌함: 두 쪽을 모두 살린다
    if (req.prompt.includes('## 고쳐야 할 문제: 기본 브랜치(')) {
      return {
        delayMs: delayMs() * 2,
        events: [
          { type: 'tool', name: 'file_change', status: 'started', activity: 'editing', detail: 'hq-fake.md' },
          { type: 'message', text: '두 쪽 변경을 모두 살려서 합쳤습니다.' },
        ],
        structured: implemented,
        act: (r) => void resolveKeepingBoth(r.cwd),
      };
    }
    return {
      delayMs: delayMs() * 2,
      events: [
        { type: 'activity', activity: 'reading', detail: 'Read README.md' },
        { type: 'tool', name: 'file_change', status: 'started', activity: 'editing', detail: 'hq-fake.md' },
        { type: 'file_change', paths: ['hq-fake.md'] },
        { type: 'message', text: '망치질 끝! hq-fake.md를 만들었습니다.' },
      ],
      structured: implemented,
      // [불합격]의 새 세션 구현은 내용을 빠뜨린다 (같은 세션으로 다시 구현하면 의뢰 내용을 적음)
      act: (r) => write(r.cwd, marked(r.prompt, '[불합격]') && !r.resumeSessionId ? 'implemented' : goalOf(r.prompt)),
    };
  };

  const agents = {
    'claude-code': new FakeAdapter('claude-code', (req) =>
      req.logName === 'project-suggest'
        ? { delayMs: delayMs(), structured: { setupCommand: null, checks: [], devServer: null, desktopApp: null, notes: '가짜 에이전트의 제안입니다. 검사를 직접 넣으세요.' } }
        : req.role === 'verify'
          ? verifyReply(req)
          : req.role === 'implement'
            ? implementReply(req)
            : designReply(req),
    ),
    codex: new FakeAdapter('codex', (req) => (req.role === 'design' ? designReply(req) : req.role === 'verify' ? verifyReply(req) : implementReply(req))),
    antigravity: new FakeAdapter('antigravity', (req) => (req.role === 'design' ? designReply(req) : req.role === 'implement' ? implementReply(req) : verifyReply(req))),
  };
  // 구독 사용량: 화면 점검이 보도록 정해 둔 값 (도른의 주간은 경고 색이 나오게 높게)
  const usage: Record<string, [number, number]> = { 'claude-code': [35, 62], codex: [12, 86], antigravity: [0, 8] };
  for (const [id, a] of Object.entries(agents)) {
    const [five, week] = usage[id] ?? [0, 0];
    a.readUsage = () => {
      const now = Date.now();
      return Promise.resolve({ agent: id, ok: true, checkedAt: now, windows: [{ label: '5시간', usedPercent: five, resetsAt: now + 2 * 3_600_000 }, { label: '주간', usedPercent: week, resetsAt: now + 3 * 86_400_000 }] });
    };
  }
  return agents;
}
