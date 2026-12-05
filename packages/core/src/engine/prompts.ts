// 단계별 프롬프트 (설계 6절, ②계획 "단계별 프롬프트"). 순수 함수만 둔다. 사본은 엔진이 저장한다.
import type { CheckConfig, Criterion, DesignOutput, VerifyResult } from '../schemas.js';

export interface Guideline {
  file: string;
  content: string;
}

/** 저장소 지침 파일 한 개당 최대 크기 */
export const GUIDELINE_MAX_CHARS = 20_000;

function guidelinesSection(guidelines: readonly Guideline[]): string {
  if (guidelines.length === 0) return '';
  const parts = guidelines.map((g) => {
    const body = g.content.length > GUIDELINE_MAX_CHARS ? `${g.content.slice(0, GUIDELINE_MAX_CHARS)}\n…(이하 생략)` : g.content;
    return `### ${g.file}\n\n${body.trim()}`;
  });
  return `## 저장소 지침\n\n대상 저장소에 있는 지침 파일입니다. 따르세요.\n\n${parts.join('\n\n')}\n\n`;
}

function checksSection(checks: readonly CheckConfig[]): string {
  if (checks.length === 0) return '## 정해진 검사\n\n(등록된 검사 없음)\n\n';
  return `## 정해진 검사\n\n앱이 구현 뒤에 아래 명령을 실행해 통과 여부를 확인합니다.\n\n${checks.map((c) => `- ${c.name}: \`${c.command}\``).join('\n')}\n\n`;
}

function criteriaList(criteria: readonly Criterion[]): string {
  return criteria.map((c) => `- ${c.id} [${c.verify}] ${c.desc}`).join('\n');
}

// ---------- 설계 ----------
export interface DesignPromptInput {
  goal: string;
  guidelines: readonly Guideline[];
  checks: readonly CheckConfig[];
  /** 개발 서버가 설정된 프로젝트만 e2e 기준을 쓸 수 있다 */
  e2eAvailable: boolean;
  /** 게이트에서 답변이나 수정 요청을 받아 다시 설계할 때 */
  revision?: { previous: DesignOutput; answers: Readonly<Record<string, string>>; feedback: string };
  /** 검증에서 스펙 결함이 나와 설계로 돌아왔을 때 */
  specDefects?: readonly VerifyResult[];
}

export function designPrompt(i: DesignPromptInput): string {
  const verifyKinds = i.e2eAvailable
    ? 'test(자동 테스트로 확인), e2e(실행 중인 앱을 브라우저로 확인), review(코드를 읽어 확인)'
    : 'test(자동 테스트로 확인), review(코드를 읽어 확인). 이 프로젝트는 개발 서버가 없어 e2e는 쓸 수 없습니다';
  let p = `당신은 소프트웨어 설계 담당입니다. 현재 폴더는 대상 저장소의 작업 사본입니다.
저장소를 읽고, 아래 목표를 구현하기 위한 설계를 작성하세요.
**파일은 절대 수정하지 마세요.** 구현은 다른 에이전트가 이 설계 문서만 보고 합니다. 그 에이전트는 당신과의 대화를 볼 수 없습니다.

## 목표

${i.goal.trim()}

${guidelinesSection(i.guidelines)}${checksSection(i.checks)}`;

  if (i.revision) {
    const answers = Object.entries(i.revision.answers).filter(([, v]) => v.trim());
    p += `## 이전 설계에 대한 사람의 답변과 수정 요청

이전에 작성한 설계입니다. 아래 답변과 수정 요청을 반영해 다시 작성하세요. **완료 기준 ID(AC-n)는 같은 기준이면 그대로 유지하세요.**
답변이 없는 열린 질문은 제안안대로 정한 것으로 보고, 더 묻지 마세요.

### 이전 spec

${i.revision.previous.specMarkdown.trim()}

### 이전 완료 기준

${criteriaList(i.revision.previous.criteria)}

### 열린 질문에 대한 답변

${answers.length ? answers.map(([id, v]) => `- ${id}: ${v.trim()}`).join('\n') : '(없음)'}

### 수정 요청

${i.revision.feedback.trim() || '(없음)'}

`;
  }

  if (i.specDefects?.length) {
    p += `## 검증에서 나온 스펙 결함

구현을 검증했더니 아래 기준이 명세 자체의 문제로 판정되었습니다. 명세를 고치세요. 기준 ID는 유지하세요.

${i.specDefects.map((d) => `- ${d.id}: ${d.reason}`).join('\n')}

`;
  }

  p += `## 출력 규칙

- slug: 이 작업을 나타내는 영어 소문자 kebab-case 이름 (3~40자, 예: login-lockout). 브랜치 이름에 씁니다.
- specMarkdown: 한국어 마크다운. 섹션은 목표, 배경, 설계, 변경 범위, 완료 기준 요약(AC ID로 참조), 범위 밖, 열린 질문.
  구현 담당이 이 문서만 보고 작업할 수 있을 만큼 구체적으로 쓰되, 코드 전체를 쓰지는 마세요.
- criteria: 검증 가능한 완료 기준. id는 AC-1부터. verify는 ${verifyKinds} 중 하나.
- openQuestions: 사람이 정해야 할 모호한 점. **각 항목에 제안안(proposal)을 반드시 넣으세요.** 사람이 승인하면 제안안대로 진행합니다. 없으면 빈 배열.
`;
  return p;
}

// ---------- 구현 ----------
export interface ImplementPromptInput {
  specMarkdown: string;
  criteria: readonly Criterion[];
  checks: readonly CheckConfig[];
  guidelines: readonly Guideline[];
  /** 저장소 기준 run 폴더 (.headquarters/runs/…) */
  runDir: string;
  /** 'new' 첫 구현, 'continue' 중단된 구현을 같은 세션에서 이어 감 */
  mode: 'new' | 'continue';
}

export const IMPLEMENT_RULES = `- \`.headquarters/\` 폴더는 읽기만 하고 절대 수정하거나 지우지 마세요. 명세와 검증 기록이 들어 있습니다.
- git commit, git push, 브랜치 변경을 하지 마세요. 커밋은 앱이 합니다.
- verify가 test인 완료 기준마다 자동 테스트를 추가하거나 고치세요.
- 끝내기 전에 정해진 검사를 직접 실행해 통과하는지 확인하세요.
- Windows PowerShell에서는 실행 정책 때문에 \`npm\`, \`npx\`가 실패할 수 있습니다. \`npm.cmd\`, \`npx.cmd\`를 쓰세요.
- git이 "dubious ownership" 오류를 내면 \`git -c safe.directory=* <명령>\`으로 실행하세요.
- 명세에 없는 기능을 더하지 마세요. 명세가 모호하면 가장 단순한 해석을 따르고 concerns에 적으세요.`;

export function implementPrompt(i: ImplementPromptInput): string {
  const head =
    i.mode === 'continue'
      ? '이전 작업이 중단되었습니다. 지금까지 한 변경은 작업 폴더에 그대로 있습니다. 아래 명세를 다시 확인하고 남은 작업을 마무리하세요.'
      : '당신은 구현 담당입니다. 현재 폴더(작업 사본)에서 아래 명세를 구현하세요.';
  return `${head}

## 규칙

${IMPLEMENT_RULES}

## 명세 (${i.runDir}/spec.md)

${i.specMarkdown.trim()}

## 완료 기준 (${i.runDir}/acceptance.json)

${criteriaList(i.criteria)}

${checksSection(i.checks)}${guidelinesSection(i.guidelines)}## 최종 응답

JSON 하나로 답하세요.
- summary: 한 일 요약
- filesChanged: 바꾼 파일 경로
- testsAdded: 추가하거나 고친 테스트
- commandsRun: 실행한 검사 명령
- criteria: 기준마다 {id, status: done | partial | not_done, note}
- concerns: 남은 걱정거리나 명세의 모호한 점 (없으면 빈 배열)
`;
}

// ---------- 검증 ----------
export interface CheckSummary {
  name: string;
  command: string;
  exitCode: number | null;
  passed: boolean;
  tail: string;
}

export interface VerifyPromptInput {
  specMarkdown: string;
  criteria: readonly Criterion[];
  checks: readonly CheckSummary[];
  diff: string;
  diffTruncated: boolean;
  diffStat: string;
  guidelines: readonly Guideline[];
}

export function verifyPrompt(i: VerifyPromptInput): string {
  const checks = i.checks.length
    ? i.checks.map((c) => `- ${c.name} (\`${c.command}\`): ${c.passed ? '통과' : `실패 (종료 코드 ${c.exitCode})`}`).join('\n')
    : '(등록된 검사 없음)';
  return `당신은 검증 담당입니다. 다른 에이전트가 아래 명세를 구현했습니다. 구현이 완료 기준을 만족하는지 판정하세요.
**파일을 수정하거나 명령을 실행하지 마세요** (막혀 있습니다). 필요하면 현재 폴더의 파일을 읽어 확인하세요.

## 명세

${i.specMarkdown.trim()}

## 완료 기준

${criteriaList(i.criteria)}

## 정해진 검사 결과 (앱이 실행)

${checks}

${guidelinesSection(i.guidelines)}## 변경 사항 (base..HEAD, \`.headquarters/\`와 lockfile 제외)

\`\`\`
${i.diffStat.trim()}
\`\`\`

\`\`\`diff
${i.diff.trim()}
\`\`\`
${i.diffTruncated ? '\n(diff가 커서 뒷부분을 잘랐습니다. 필요하면 파일을 직접 읽으세요.)\n' : ''}
## 판정 규칙

- 완료 기준마다 결과를 하나씩 내세요. 모든 기준 ID를 빠짐없이 포함하세요.
- verdict: pass(만족) | fail(만족하지 않음) | blocked(판단할 수 없음. 이유를 reason에 적음)
- defect: fail일 때 implementation(구현이 명세와 다름) 또는 spec(명세 자체가 잘못되었거나 모순되어 구현으로는 고칠 수 없음). pass와 blocked는 none.
- test 기준: 기준을 실제로 검증하는 테스트가 있는지, 정해진 검사가 통과했는지 확인하세요.
- review 기준: 코드를 읽고 판단하세요.
- reason: 판단 근거를 한국어로 구체적으로. evidence: 근거가 된 파일 경로(필요하면 줄 번호 포함).
- notes: 기준과 별개로 눈에 띈 위험 (없으면 빈 문자열)
`;
}

/** 프롬프트 한 줄 요약 (로그용) */
export function promptTitle(p: string): string {
  return p.split('\n')[0]?.slice(0, 80) ?? '';
}
