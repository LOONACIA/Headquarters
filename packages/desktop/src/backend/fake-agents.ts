// 화면 개발과 자동화 점검용 가짜 에이전트 (HQ_FAKE_AGENTS=1일 때만, 백엔드 전용. 엔진에는 개발용 우회를 넣지 않는다).
// 어느 저장소에서든 돌도록: 설계는 기준 2개와 열린 질문 1개, 구현은 파일 하나, 검증은 모두 합격.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentAdapter, DesignOutput, ImplementOutput, SoloOutput, VerifyOutput } from '@hq/core';
import { FakeAdapter } from '@hq/core/testing';

const delayMs = () => Number(process.env.HQ_FAKE_DELAY_MS ?? 1500);

function goalOf(prompt: string): string {
  return /## 목표\s+([\s\S]*?)\n\n/.exec(prompt)?.[1]?.trim() ?? '의뢰';
}

export function createFakeAgents(): Record<string, AgentAdapter> {
  const design = (prompt: string): DesignOutput => {
    const goal = goalOf(prompt);
    return {
      slug: 'fake-request',
      specMarkdown: `# 가짜 의뢰서\n\n## 목표\n\n${goal}\n\n## 할 일\n\n- \`hq-fake.md\`에 의뢰 내용을 적는다.\n`,
      criteria: [
        { id: 'AC-1', desc: 'hq-fake.md 파일이 있다', verify: 'review' },
        { id: 'AC-2', desc: '파일에 의뢰 내용이 들어 있다', verify: 'review' },
      ],
      openQuestions: prompt.includes('## 이전 설계') ? [] : [{ id: 'Q1', question: '파일 이름은 hq-fake.md로 할까요?', proposal: '네, hq-fake.md로 합니다' }],
    };
  };
  const write = (cwd: string, text: string) => {
    mkdirSync(cwd, { recursive: true });
    writeFileSync(path.join(cwd, 'hq-fake.md'), `# 가짜 구현\n\n${text}\n`);
  };
  const implemented: ImplementOutput = {
    summary: 'hq-fake.md를 만들었습니다',
    filesChanged: ['hq-fake.md'],
    testsAdded: [],
    commandsRun: [],
    criteria: [
      { id: 'AC-1', status: 'done', note: '' },
      { id: 'AC-2', status: 'done', note: '' },
    ],
    concerns: [],
  };
  const solo: SoloOutput = { summary: 'hq-fake.md를 만들었습니다', filesChanged: ['hq-fake.md'], testsAdded: [], commandsRun: [], concerns: [] };
  const verify = (prompt: string): VerifyOutput => ({
    results: [...new Set(prompt.match(/AC-\d+/g) ?? ['AC-1'])].map((id) => ({ id, verdict: 'pass' as const, defect: 'none' as const, reason: '파일을 확인했습니다', evidence: ['hq-fake.md'] })),
    notes: '',
  });

  return {
    'claude-code': new FakeAdapter('claude-code', (req) =>
      req.logName === 'project-suggest'
        ? { delayMs: delayMs(), structured: { setupCommand: null, checks: [], devServer: null, notes: '가짜 에이전트의 제안입니다. 검사를 직접 넣으세요.' } }
        : {
            delayMs: delayMs() * 2,
            events: [
              { type: 'activity', activity: 'reading', detail: 'Read README.md' },
              { type: 'message', text: req.role === 'solo' ? '목표를 읽고 혼자 처리합니다.' : '저장소를 읽고 의뢰서를 씁니다.' },
              { type: 'activity', activity: 'thinking' },
            ],
            ...(req.role === 'solo' ? { structured: solo, act: (r) => write(r.cwd, goalOf(r.prompt)) } : { structured: design(req.prompt) }),
          },
    ),
    codex: new FakeAdapter('codex', (req) => ({
      delayMs: delayMs() * 2,
      events: [
        { type: 'tool', name: 'file_change', status: 'started', activity: 'editing', detail: 'hq-fake.md' },
        { type: 'file_change', paths: ['hq-fake.md'] },
        { type: 'message', text: '망치질 끝! hq-fake.md를 만들었습니다.' },
      ],
      structured: req.role === 'solo' ? solo : implemented,
      act: (r) => write(r.cwd, 'implemented'),
    })),
    antigravity: new FakeAdapter('antigravity', (req) => ({
      delayMs: delayMs(),
      events: [
        { type: 'activity', activity: 'reading', detail: 'hq-fake.md' },
        { type: 'message', text: '감정 결과: 모두 합격입니다.' },
      ],
      structured: verify(req.prompt),
    })),
  };
}
