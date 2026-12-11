// 단계별 프롬프트 (설계 6절). 순수 함수만 둔다. 사본은 엔진이 저장한다.
import { COMMIT_HOOK_CHECK } from '../checks.js';
import type { CheckConfig, Criterion, DesignOutput, StepPlan, VerifyResult } from '../schemas.js';
import { criteriaOfStep, stepOf } from '../steps.js';
import { ARTIFACTS_ENV, type CollectedArtifacts } from './artifacts.js';

export interface Guideline {
  file: string;
  content: string;
}

/** 저장소 지침 파일 한 개당 최대 크기 */
export const GUIDELINE_MAX_CHARS = 20_000;
/** 구현 재시도 때 검사 하나당 넘기는 출력 끝부분 */
export const RETRY_OUTPUT_CHARS = 3_000;

function guidelinesSection(guidelines: readonly Guideline[]): string {
  if (guidelines.length === 0) return '';
  const parts = guidelines.map((g) => {
    const body = g.content.length > GUIDELINE_MAX_CHARS ? `${g.content.slice(0, GUIDELINE_MAX_CHARS)}\n…(이하 생략)` : g.content;
    return `### ${g.file}\n\n${body.trim()}`;
  });
  return `## 저장소 지침\n\n대상 저장소에 있는 지침 파일입니다. 따르세요.\n\n${parts.join('\n\n')}\n\n`;
}

/** 앞 시도의 오류를 넘길 때 최대 길이 */
export const PREVIOUS_ERROR_CHARS = 2_000;

/** 같은 단계의 바로 앞 시도가 작업 오류로 끝나 다시 맡길 때 (자동 재시도, 사람이 시킨 재시도) */
function previousErrorSection(error: string | undefined): string {
  const text = error?.trim();
  if (!text) return '';
  const cut = text.length > PREVIOUS_ERROR_CHARS ? `${text.slice(0, PREVIOUS_ERROR_CHARS)}\n…(뒤는 줄임)` : text;
  return `## 앞 시도의 오류

이 작업의 바로 앞 시도가 아래 오류로 끝나 다시 맡깁니다. 같은 오류가 나지 않게 하세요. 응답 형식(JSON)이나 앱이 확인하는 규칙 때문이었다면 최종 응답을 낼 때 그 부분을 특히 지키세요.

${cut.replace(/^/gm, '> ')}

`;
}

function checksSection(checks: readonly CheckConfig[], baselineFailures: readonly BaselineFailure[] = []): string {
  if (checks.length === 0) return '## 정해진 검사\n\n(등록된 검사 없음)\n\n';
  let s = `## 정해진 검사\n\n앱이 구현 뒤에 아래 명령을 실행해 통과 여부를 확인합니다.\n\n${checks.map((c) => `- ${c.name}: \`${c.command}\``).join('\n')}\n\n`;
  s += `${ARTIFACT_NOTE}\n\n`;
  const known = baselineFailures.filter((b) => b.failures.length || b.unparsed);
  if (known.length) {
    s += `### 작업 전부터 실패하던 항목 (기준선)\n\n아래는 구현 전 base 커밋에서 이미 실패하던 항목입니다. 앱은 새로 생긴 실패만 결함으로 봅니다. 명세에 없으면 고치지 마세요.\n\n`;
    for (const b of known) s += `- ${b.name}: ${b.unparsed ? '(종료 코드로만 실패, 항목을 알아볼 수 없음)' : b.failures.join(', ')}\n`;
    s += '\n';
  }
  return s;
}

/** 검사 산출물 폴더 (설계 7.3절): 설계·구현 담당에게 사실만 알린다. 쓸지는 명세가 정한다 */
const ARTIFACT_NOTE = `앱은 이 검사를 돌릴 때만 환경 변수 \`${ARTIFACTS_ENV}\`로 빈 폴더를 줍니다. 검사가 거기 남긴 그림(PNG·JPEG)은 검증 담당과 의뢰한 사람이 열어 봅니다. 구현 담당이 샌드박스에서 직접 돌릴 때는 이 변수가 없으니, 테스트는 변수가 있을 때만 파일을 남기세요. 저장소 안에 산출물을 쓰지 마세요.`;

/** 화면 말풍선에 그대로 보이므로, 진행 중에 남기는 말도 한국어로 */
export const PROGRESS_LANGUAGE = '작업하면서 남기는 짧은 진행 설명과 마지막 요약은 한국어로 쓰세요.';

function criteriaList(criteria: readonly Criterion[], withStep = false): string {
  return criteria.map((c) => `- ${c.id} [${c.verify}]${withStep ? ` (단계 ${stepOf(c)})` : ''} ${c.desc}`).join('\n');
}

/** 단계 목록 한 줄씩: "1. 이름: 목표" */
function stepsList(plan: readonly StepPlan[], mark?: (n: number) => string): string {
  return plan.map((p, i) => `${i + 1}. ${p.name}: ${p.goal}${mark ? mark(i + 1) : ''}`).join('\n');
}

/** 단계로 나눈 의뢰에서 구현·검증에 넘기는 단계 정보 (설계 3.3절) */
export interface StepContext {
  /** 지금 단계 (1부터) */
  n: number;
  /** 승인된 단계 계획 (2개 이상) */
  plan: readonly StepPlan[];
}

/**
 * 설계 담당에게 주는 나누기 기준 (설계 3.3절, 길드장 결정): 한도 숫자는 적지 않고 실측만 준다.
 * 크지만 한도에 닿지 않는 작업이 필요 없이 나뉘거나 범위가 줄지 않게 하려는 것이다
 */
export const SPLIT_GUIDE = `한 번의 구현으로 끝내기 어려울 만큼 클 때만 단계로 나누세요. 나누기는 범위를 줄이는 것이 아닙니다. 모든 단계를 합치면 목표 전체가 되어야 합니다.

실측: 지금까지 가장 큰 의뢰(하위 기능 5개, 완료 기준 29개, +1,766줄)도 구현 한 번(11분)에 끝났고 검증도 정확했습니다. 다만 그 변경량은 검증 담당이 한 번에 읽을 수 있는 양의 거의 끝이었습니다.`;

export interface BaselineFailure {
  name: string;
  failures: string[];
  /** 실패했지만 항목을 알아보지 못함 */
  unparsed: boolean;
}

// ---------- 설계 ----------
export interface DesignPromptInput {
  goal: string;
  /** 브랜치 접두사를 AI가 고를 때: 저장소의 브랜치가 쓰는 접두사와 개수 (빈 배열이면 관례 없음) */
  branchPrefixes?: readonly { prefix: string; count: number }[];
  /** 기본 브랜치에서 사람이 남긴 최근 커밋 제목 (커밋 형식 관례, 결정 47). 빈 배열이면 관례 없음 */
  recentCommits?: { branch: string; subjects: readonly string[] };
  guidelines: readonly Guideline[];
  checks: readonly CheckConfig[];
  /** e2e 기준을 확인하는 방법: 개발 서버(web) 또는 데스크톱 앱 UI Automation(desktop). null이면 e2e를 쓸 수 없다 */
  e2e: 'web' | 'desktop' | null;
  /** E2E 테스트 하나의 시간 제한(초). 설계자가 기다려야 하는 시나리오를 e2e로 쓰지 않게 알려 준다 */
  e2eTestSec?: number;
  /** 데스크톱 앱 첫 화면을 찍어 검증에 쓰는 프로젝트 */
  appWindow?: boolean;
  /** 다시 설계할 때 직전 설계 */
  previous?: DesignOutput;
  /** 설계 게이트에서 받은 열린 질문 답변 */
  answers?: Readonly<Record<string, string>>;
  /** 설계 게이트의 수정 요청이나 길드장 메모 */
  feedback?: string;
  /** 검증에서 나온 스펙 결함 */
  specDefects?: readonly VerifyResult[];
  /** 작업 사본에 이전 명세로 만든 구현이 있음 */
  implemented?: boolean;
  /** 단계로 나눈 의뢰에서 이미 합격한 단계 수 (설계 복귀 때, 1..lockedSteps는 잠김) */
  lockedSteps?: number;
  /** 같은 설계 회차의 앞 시도가 작업 오류로 끝남 (그 오류) */
  previousError?: string;
}

/** 브랜치 접두사 고르기: 저장소 관례가 있으면 따르고, 없으면 정해진 종류 가운데서 */
function branchPrefixRule(prefixes: DesignPromptInput['branchPrefixes']): string {
  const kinds = 'feat(새 기능), fix(버그 수정), docs(문서), refactor(동작을 바꾸지 않는 구조 개선), test(테스트만), chore(설정·빌드·도구)';
  if (!prefixes) return `브랜치 이름 앞에 붙일 작업 종류. ${kinds} 가운데 하나.`;
  if (!prefixes.length) return `브랜치 이름 앞에 붙일 작업 종류. 이 저장소에는 정해진 관례가 없습니다. ${kinds} 가운데 하나.`;
  const used = prefixes.map((p) => `${p.prefix}(${p.count}개)`).join(', ');
  return `브랜치 이름 앞에 붙일 작업 종류. 이 저장소의 브랜치는 이런 접두사를 씁니다: ${used}. 이 관례에 맞는 것이 있으면 그것을 쓰고, 없으면 ${kinds} 가운데 하나. 영어 소문자, 사람 이름은 쓰지 마세요.`;
}

export function designPrompt(i: DesignPromptInput): string {
  const verifyKinds =
    i.e2e === 'web'
      ? 'test(자동 테스트로 확인), e2e(실행 중인 앱을 브라우저로 확인), review(코드를 읽어 확인)'
      : i.e2e === 'desktop'
        ? 'test(자동 테스트로 확인), e2e(앱을 띄워 창의 컨트롤을 조작하고 읽어 확인), review(코드를 읽어 확인)'
        : 'test(자동 테스트로 확인), review(코드를 읽어 확인). 이 프로젝트는 개발 서버나 데스크톱 앱 설정이 없어 e2e는 쓸 수 없습니다';
  let p = `당신은 소프트웨어 설계 담당입니다. 현재 폴더는 대상 저장소의 작업 사본입니다.
저장소를 읽고, 아래 목표를 구현하기 위한 설계를 작성하세요.
**파일은 절대 수정하지 마세요.** 구현은 다른 에이전트가 이 설계 문서만 보고 합니다. 그 에이전트는 당신과의 대화를 볼 수 없습니다.
구현·검증 담당은 아래 목표 글도 받지 못합니다. 목표 글에만 있는 자료(코드, 원본 파일 내용, 기준값, 경로, 예시)가 필요하면 "목표의 ○○"라고 가리키지 말고 설계 문서에 그대로 옮기세요. 의뢰인이 붙인 첨부 자료(끝의 "첨부 자료" 절, 있을 때만)는 모든 담당이 읽으니 첨부 폴더의 절대 경로로 가리켜도 됩니다. 그 밖의 저장소 밖 경로는 구현 담당이 읽지 못할 수 있으니, 그 자료가 저장소에도 첨부에도 없으면 openQuestions에 적으세요.
${PROGRESS_LANGUAGE}

## 목표

${i.goal.trim()}

${guidelinesSection(i.guidelines)}${checksSection(i.checks)}${previousErrorSection(i.previousError)}`;

  if (i.previous) {
    const answers = Object.entries(i.answers ?? {}).filter(([, v]) => v.trim());
    p += `## 다시 설계하기

이전에 작성한 설계를 아래 내용에 맞게 고쳐 다시 작성하세요. **완료 기준 ID(AC-n)는 같은 기준이면 그대로 유지하세요.**
답변이 없는 열린 질문은 제안안대로 정한 것으로 보고, 더 묻지 마세요.
${i.implemented ? '\n작업 사본에는 이전 명세로 만든 구현이 이미 들어 있습니다. 구현 담당이 그 코드를 새 명세에 맞게 고칩니다. 명세를 쓸 때 참고만 하세요.\n' : ''}
### 이전 spec

${i.previous.specMarkdown.trim()}

${i.previous.steps.length > 1 ? `### 이전 단계 계획\n\n${stepsList(i.previous.steps)}\n\n` : ''}### 이전 완료 기준

${criteriaList(i.previous.criteria, i.previous.steps.length > 1)}

`;
    if (i.lockedSteps) {
      const range = i.lockedSteps === 1 ? '단계 1' : `단계 1~${i.lockedSteps}`;
      p += `### 합격한 단계 (잠김)

이미 구현되어 검증에 합격한 단계: ${range}. 이 단계들의 완료 기준(ID, 내용, 확인 방법, 단계 번호)은 그대로 두고, 단계 ${i.lockedSteps + 1}부터만 고치세요.
잠긴 기준을 바꾸지 않고는 고칠 수 없다고 판단하면 바꿔도 됩니다. 그때는 무엇을 왜 바꾸는지 openQuestions의 첫 항목에 적으세요(proposal에는 "바꾼 대로 진행"). 사람이 결재에서 판단하고, 승인하면 기준이 바뀐 가장 앞 단계부터 다시 구현합니다.

`;
    }
    // 다시 설계는 새 세션이라 앞서 낸 질문과 제안안을 모른다. 질문마다 제안안과 사람의 답을 함께 준다 (답이 없으면 제안안대로)
    const asked = i.previous.openQuestions.map((q) => {
      // 질문 ID가 constructor 같은 이름이어도 프로토타입의 것을 읽지 않게 자기 속성만
      const v = i.answers && Object.hasOwn(i.answers, q.id) ? i.answers[q.id] : undefined;
      const a = typeof v === 'string' ? v.trim() : '';
      return `- ${q.id}: ${q.question}\n  - 제안안: ${q.proposal}\n  - 사람의 답: ${a || '없음 (제안안대로 정함)'}`;
    });
    // 앞 설계의 질문 목록에 없는 답 (기록이 맞지 않을 때도 버리지 않는다)
    const stray = answers.filter(([id]) => !i.previous?.openQuestions.some((q) => q.id === id)).map(([id, v]) => `- ${id}: ${v.trim()}`);
    if (asked.length || stray.length) p += `### 앞서 낸 열린 질문과 사람의 답\n\n${[...asked, ...stray].join('\n')}\n\n`;
    if (i.feedback?.trim()) p += `### 사람의 수정 요청\n\n${i.feedback.trim()}\n\n`;
  }

  if (i.specDefects?.length) {
    p += `### 검증에서 나온 스펙 결함

구현을 검증했더니 아래 기준이 명세 자체의 문제(모순, 실현 불가, 모호함)로 판정되었습니다. 명세를 고치세요. 기준 ID는 유지하세요.

${i.specDefects.map((d) => `- ${d.id}: ${d.reason}`).join('\n')}

`;
  }

  if (i.recentCommits) {
    const { branch, subjects } = i.recentCommits;
    p += subjects.length
      ? `## 이 저장소의 최근 커밋 제목 (${branch}, 사람이 남긴 것)\n\n${subjects.map((s) => `- ${s}`).join('\n')}\n\n`
      : `## 이 저장소의 최근 커밋 제목\n\n${branch}에 사람이 남긴 커밋이 거의 없어 관례를 알 수 없습니다.\n\n`;
  }

  p += `## 단계로 나누기

${SPLIT_GUIDE}

나누면 이렇게 진행합니다.
- 단계마다 새 구현 담당이 의뢰서 전체를 받고 그 단계만 구현합니다. 앞 단계의 구현은 이미 작업 폴더에 있습니다.
- 단계가 끝날 때마다 앱이 정해진 검사를 돌리고, 검증 담당이 그 단계의 변경과 그 단계의 완료 기준만 판정합니다. 합격하면 다음 단계로 갑니다. 사람의 결재는 처음 설계와 마지막 결과에서만 합니다.
- 각 단계는 끝났을 때 정해진 검사가 통과하는 상태여야 합니다. 뒤 단계가 있어야 확인할 수 있는 기준을 앞 단계에 두지 마세요.

## 출력 규칙

- slug: 이 작업을 나타내는 영어 소문자 kebab-case 이름 (3~40자, 예: login-lockout). 브랜치 이름에 씁니다.
- branchPrefix: ${branchPrefixRule(i.branchPrefixes)}
- specMarkdown: 한국어 마크다운. 섹션은 목표, 배경, 설계, 변경 범위, 완료 기준 요약(AC ID로 참조), 범위 밖, 열린 질문.
  구현 담당이 이 문서만 보고 작업할 수 있을 만큼 구체적으로 쓰되, 코드 전체를 쓰지는 마세요.
  단계로 나누면 "단계" 섹션을 더해 나눈 이유와, 단계마다 이름, 목표, 변경 범위, 그 단계의 완료 기준(AC ID)을 적으세요.
- steps: 구현할 차례대로 단계 목록. 각 항목은 {name: 짧은 이름, goal: 그 단계의 목표 한 줄}. 나누지 않으면 항목 하나(이 작업 전체).
- splitReason: 나눈 이유 한두 문장. 나누지 않으면 빈 문자열.
- criteria: 검증 가능한 완료 기준. id는 AC-1부터. verify는 ${verifyKinds} 중 하나. step은 그 기준을 확인할 단계 번호(1부터, 나누지 않으면 모두 1). 나누면 단계마다 기준이 하나 이상 있어야 합니다.
${i.e2e === 'web' ? `- e2e 기준은 실행 중인 앱을 브라우저로 바로 확인할 수 있는 것만 쓰세요. E2E 테스트 하나는 ${i.e2eTestSec ?? 30}초 안에 끝나야 하고, 테스트는 서버의 현재 시각을 바꿀 수 없습니다. 몇 초 기다려서 만들 수 없는 상황(예: 하루 뒤, 24시간 전)은 현재 시각을 주입하는 test 기준으로 확인하세요.
` : ''}${i.e2e === 'desktop' ? `- e2e 기준은 앱을 띄워 창의 컨트롤(단추, 입력 칸, 목록, 체크 상자, 메뉴, 탭, 메시지 상자)을 찾아 누르고, 값을 넣고, 글을 읽어 바로 확인할 수 있는 것만 쓰세요. 검증 담당이 Windows UI Automation으로 조작합니다. 테스트마다 앱을 새로 띄우고, 테스트 하나는 ${i.e2eTestSec ?? 30}초 안에 끝나야 하며, 앱의 현재 시각은 바꿀 수 없습니다.
- UI Automation으로 읽거나 할 수 없는 것은 e2e로 쓰지 말고 test나 review로 확인하세요: 직접 그리는 화면(캔버스, 차트, 게임 화면)의 내용, 색·위치·크기, 마우스 끌기, 조합키(Ctrl+S 등), 파일 열기·저장 대화 상자, 앱 밖의 것(트레이, 알림, 다른 프로그램).
- e2e 기준에 쓰는 컨트롤은 창 안에서 고유한 AutomationId를 붙이도록 명세하세요(WinForms는 컨트롤 Name, WPF는 x:Name이나 AutomationProperties.AutomationId, Electron 화면은 HTML id). 결과를 보여 주는 글도 이름 있는 컨트롤(Label, TextBlock 등)로 두게 하세요.
- 앱이 데이터를 Windows 폴더 API(.NET의 Environment.GetFolderPath, Electron의 app.getPath)로 찾은 폴더에 쓰면, e2e 테스트의 저장·삭제가 이 컴퓨터의 실제 데이터를 바꿉니다. 그런 앱에서 데이터를 저장하거나 지우는 동작은 e2e로 쓰지 말고 test로 확인하세요.
` : ''}${i.appWindow ? `- 검증 담당은 코드와 함께 앱을 띄운 첫 화면 스크린샷도 봅니다(조작 없이 띄운 직후의 창 하나). 첫 화면에서 바로 보이는 배치, 문구, 잘림은 review 기준으로 쓰고 기준에 "첫 화면에서"라고 적으세요. 데이터를 넣거나 조작해야 보이는 화면은 스크린샷으로 확인할 수 없습니다${i.e2e === 'desktop' ? '(그런 동작은 e2e 기준으로 쓰세요)' : ''}. 앱 데이터 폴더 환경 변수(APPDATA, LOCALAPPDATA)는 빈 폴더로 바꿔 띄우지만, .NET의 Environment.GetFolderPath나 Electron의 app.getPath처럼 Windows 폴더 API로 위치를 찾는 앱은 이 컴퓨터에 저장된 데이터를 읽습니다. 그런 앱이면 첫 화면이 데이터가 없는 상태라고 가정하지 마세요.
` : ''}${i.checks.length ? `- 결과가 그림(렌더, 차트, 이미지 처리 등)이라 숫자만으로는 맞는지 알기 어려우면, 정해진 검사의 테스트가 \`${ARTIFACTS_ENV}\` 폴더에 그림을 남기게 명세하세요(파일 이름까지). 그 그림으로 확인할 기준은 review로 쓰고, 기준에 파일 이름과 그림에서 볼 것을 적으세요(예: "\`sphere-front.png\`에서 구가 원으로 보이고 극점이 위아래에 있다"). 숫자로 확인할 수 있는 것은 그대로 test 기준으로 쓰세요.
` : ''}- openQuestions: 사람이 정해야 할 모호한 점. **각 항목에 제안안(proposal)을 반드시 넣으세요.** 사람이 승인하면 제안안대로 진행합니다. 없으면 빈 배열.
- commit: 이 의뢰가 저장소에 남길 커밋의 형식. ${i.recentCommits?.subjects.length ? '위 최근 커밋 제목의 관례(형식, 언어, type·scope 쓰는 법)를 따르세요. 관례가 뚜렷하지 않으면' : '관례를 알 수 없으니'} \`type(scope): 한국어 메시지\` 형식을 쓰세요(type은 feat, fix, docs, refactor, test, chore 가운데 하나). 몇 번째 구현·검증인지(회차)나 의뢰 번호는 넣지 마세요.
  - title: 이 의뢰 전체를 나타내는 커밋 제목 한 줄. 머지 커밋과 PR 제목으로 씁니다.
  - recordPrefix: 머지 직전에 앱이 기본 브랜치를 의뢰 브랜치에 합치는 커밋의 제목 앞에 붙일 말. type(scope) 관례면 \`chore(hq):\`, 다른 관례면 그에 맞게(예: \`의뢰 작업:\`).
  - language: 커밋 메시지 언어. ko 또는 en.
  - guide: 구현 담당이 구현 커밋의 제목과 본문을 쓸 때 따를 안내. 형식, 언어, type·scope 고르는 법, 이 의뢰에 맞는 예시 1~2개. 구현 담당은 이 저장소의 커밋 기록을 보지 않으니 안내만 보고 쓸 수 있게 쓰세요.
`;
  return p;
}

// ---------- 구현 ----------
export interface RetryCheck {
  name: string;
  command: string;
  exitCode: number | null;
  newFailures: string[];
  tail: string;
}

/** 구현 재시도 때 넘기는 것: 실패한 검사 출력 또는 fail/implementation 항목 (blocked와 report 전체는 넘기지 않음) */
export type RetryInput =
  | { kind: 'checks'; checks: readonly RetryCheck[] }
  | { kind: 'verify'; failures: readonly VerifyResult[] }
  /** 머지하려고 기본 브랜치를 합침: 충돌 파일이나, 합친 코드에서 실패한 검사 */
  | { kind: 'sync'; defaultBranch: string; commits: readonly string[]; conflicts: readonly string[]; checks: readonly RetryCheck[] }
  /** 사람이 최종 결재에서 결과를 보고 고쳐 달라고 함. unpassed: 검사나 검증을 통과하지 못한 채 최종 결재로 보낸 구현 */
  | { kind: 'feedback'; feedback: string; unpassed?: boolean }
  /** 사람이 단계를 처음부터 다시 시킴: 앞선 시도가 막힌 곳(검사 실패나 불합격 항목)과 메모 */
  | { kind: 'restart'; feedback: string; checks: readonly RetryCheck[]; failures: readonly VerifyResult[] };

export interface ImplementPromptInput {
  specMarkdown: string;
  criteria: readonly Criterion[];
  checks: readonly CheckConfig[];
  guidelines: readonly Guideline[];
  /**
   * - new: 첫 구현
   * - continue: 중단된 구현을 같은 세션에서 이어 감
   * - retry: 검사나 검증을 통과하지 못해 같은 세션에서 고침
   * - respec: 설계 복귀로 명세가 바뀜. 새 세션, 이전 구현은 작업 폴더에 있음
   * - sync: 머지하려고 기본 브랜치를 합쳤더니 충돌했거나 검사가 실패함
   * - restart: 길드장이 단계(나누지 않은 의뢰는 구현)를 처음부터 다시 시킴. 새 세션, 앱이 그 단계의 구현을 되돌려 둠
   * - handover: 앞 구현 담당이 사용 한도에 걸려 다른 에이전트가 이어받음 (설계 11절). 새 세션, 앞 담당이 하다 만 변경이 작업 폴더에 있음
   */
  mode: 'new' | 'continue' | 'retry' | 'respec' | 'sync' | 'restart' | 'handover';
  retry?: RetryInput;
  /** 같은 구현 회차의 앞 시도가 작업 오류로 끝남 (그 오류. 합치기 실패, 에이전트 비정상 종료 등) */
  previousError?: string;
  baselineFailures?: readonly BaselineFailure[];
  /** e2e 기준이 있을 때: 검증 담당이 띄울 개발 서버 */
  devServer?: { command: string; url: string };
  /** e2e 기준이 있고 개발 서버 대신 데스크톱 앱으로 확인할 때: 검증 담당이 띄울 앱 */
  desktopApp?: { command: string };
  /** 설계 담당이 정한 커밋 형식 안내 (결정 47) */
  commitGuide: string;
  /** 앱이 커밋할 때 돌아갈 저장소의 커밋 훅 (pre-commit 등). 없으면 빈 배열 */
  commitHooks?: readonly string[];
  /**
   * 단계를 마칠 때 커밋을 하나로 합치지 않음: 이번이 기본 브랜치 합치기이거나, 이 단계에 이미 합친 커밋이 있음.
   * 이번 커밋(충돌을 풀었으면 합치기 커밋)이 받은 제목 그대로 남는다
   */
  commitsKept?: boolean;
  /** 단계로 나눈 의뢰: 이번에 할 단계 (설계 3.3절). 없으면 나누지 않은 의뢰 */
  step?: StepContext;
}

/** 앱이 구현을 커밋할 때 쓸 제목·본문의 형식 */
function commitSection(guide: string, hooks: readonly string[] = [], kept = false): string {
  const hookNote = hooks.length
    ? `\n앱이 커밋할 때 이 저장소의 커밋 훅(${hooks.join(', ')})이 돌아갑니다. 훅이 막으면 커밋하지 않고 훅 출력을 돌려 다시 맡깁니다. 저장소의 포맷·린트·커밋 메시지 규칙을 지키세요. 훅 파일과 훅 설정은 바꾸지 마세요.\n`
    : '';
  const squash = kept
    ? '이번에는 기본 브랜치를 합친 뒤라서, 앱이 커밋을 하나로 합치지 않고 이번 커밋을 그대로 남깁니다. 그래서 이 단계 전체가 아니라 이번에 바꾼 것을 나타내게 쓰세요. 기본 브랜치와 합치며 충돌을 풀었다면 무엇을 어떻게 맞췄는지 쓰세요.'
    : '단계(나누지 않은 의뢰는 구현)가 끝나면 앱이 그동안 쌓인 커밋을 구현 커밋 하나로 합치고 마지막에 받은 제목과 본문을 씁니다. 그래서 고쳐 오라고 다시 맡겨졌을 때도 이번에 고친 것만이 아니라 이 단계에서 바꾼 것 전체를 나타내게 쓰세요.';
  return `## 커밋 형식

커밋은 앱이 합니다. 앱이 쓸 커밋 제목과 본문을 최종 응답의 commitTitle, commitBody에 적어 주세요. ${squash} 형식 안내:

${guide.trim()}
${hookNote}
`;
}

const COMMIT_ANSWER = `- commitTitle: 이 단계(나누지 않은 의뢰는 의뢰 전체)에서 바꾼 내용을 나타내는 커밋 제목 한 줄. 위 "커밋 형식"을 따르고, 몇 번째 시도인지나 의뢰 번호는 넣지 마세요.
- commitBody: 커밋 본문. 무엇을 왜 바꿨는지 1~5줄. Co-authored-by 같은 끝 표기는 넣지 마세요(앱이 붙입니다).`;

/** 단계로 나눈 의뢰: 단계 목록과 "이번에는 단계 k만" */
function implementStepSection(step: StepContext, mode: ImplementPromptInput['mode']): string {
  const { n, plan } = step;
  const mark = (k: number) => (k < n ? ' (합격, 작업 폴더에 있음)' : k === n ? ' ← 이번 단계' : ' (뒤 단계, 지금 하지 않음)');
  const before = n > 1 ? `- 앞 단계(${n === 2 ? '단계 1' : `단계 1~${n - 1}`})는 이미 작업 폴더에 구현되어 검증에 합격했습니다. 그 동작과 테스트를 깨지 마세요.\n` : '';
  // 설계 복귀로 앞 단계부터 다시 하면 작업 폴더에 뒤 단계의 코드가 이미 있을 수 있다
  const leftover = mode === 'respec' ? ' 작업 폴더에 이전 명세로 만든 뒤 단계의 코드가 있으면 지우지 말고 두세요(뒤 단계에서 새 명세에 맞춥니다).' : '';
  const after = n < plan.length ? `- 뒤 단계는 다음 구현 담당이 합니다. 미리 구현하지 마세요.${leftover}\n` : '';
  return `## 단계 (이 의뢰는 ${plan.length}단계로 나뉘어 있습니다)

${stepsList(plan, mark)}

**이번에는 단계 ${n}만 구현하세요.**
${before}${after}- 이번 단계가 끝났을 때 정해진 검사가 통과해야 합니다.
- 아래 명세는 의뢰 전체입니다. 이번 단계의 범위는 명세의 "단계" 섹션을 따르세요.

`;
}

/** 단계로 나눈 의뢰의 완료 기준: 이번 단계, 앞 단계(깨지 않게), 뒤 단계(지금 하지 않음) */
function steppedCriteria(criteria: readonly Criterion[], n: number): string {
  const now = criteriaOfStep(criteria, n);
  const before = criteria.filter((c) => stepOf(c) < n);
  const after = criteria.filter((c) => stepOf(c) > n);
  let out = `### 이번 단계 (단계 ${n})\n\n${criteriaList(now)}\n`;
  if (before.length) out += `\n### 앞 단계 (합격함, 깨지 않게)\n\n${criteriaList(before, true)}\n`;
  if (after.length) out += `\n### 뒤 단계 (지금 하지 않음)\n\n${criteriaList(after, true)}\n`;
  return out;
}

function e2eSection(dev: { command: string; url: string } | undefined, desktop: { command: string } | undefined, criteria: readonly Criterion[]): string {
  const e2e = criteria.filter((c) => c.verify === 'e2e');
  if (e2e.length === 0) return '';
  if (!dev && desktop) {
    return `## 화면 확인 (e2e 기준: ${e2e.map((c) => c.id).join(', ')})

검증 담당이 작업 폴더에서 앱(\`${desktop.command}\`)을 화면에 보이지 않게 띄우고, Windows UI Automation으로 컨트롤을 찾아 조작하며 이 기준들을 확인합니다. 테스트마다 앱을 새로 띄웁니다.
- 기준에 나오는 컨트롤(누를 단추, 입력 칸, 고를 목록, 결과를 보여 주는 글)에 창 안에서 고유한 AutomationId를 붙이세요. WinForms는 컨트롤의 Name, WPF는 x:Name(또는 AutomationProperties.AutomationId), Electron 화면은 HTML id입니다. 명세가 이름을 정했으면 그대로 쓰세요.
- 결과는 읽을 수 있는 컨트롤의 글로 보여 주세요(Label, TextBlock, 입력 칸의 값 등). 직접 그린 그림 속 글은 읽을 수 없습니다.
- 화면에 보이는 동작(누른 뒤 표시 값, 대화 상자 등)이 명세대로인지 코드를 따라가며 꼼꼼히 확인하세요.
- 실행 명령을 바꾸지 마세요.

`;
  }
  if (!dev) return '';
  return `## 화면 확인 (e2e 기준: ${e2e.map((c) => c.id).join(', ')})

검증 담당이 작업 폴더에서 개발 서버(\`${dev.command}\`, ${dev.url})를 띄우고 브라우저로 이 기준들을 확인합니다.
- 화면에 보이는 동작(클릭 뒤 표시 값, 다시 그리기 등)이 명세대로인지 코드를 따라가며 꼼꼼히 확인하세요.
- 개발 서버 명령과 주소(포트)를 바꾸지 마세요.

`;
}

export const IMPLEMENT_RULES = `- git commit, git push, 브랜치 변경을 하지 마세요. 커밋은 앱이 합니다.
- verify가 test인 완료 기준마다 자동 테스트를 추가하거나 고치세요.
- 끝내기 전에 정해진 검사를 직접 실행해 통과하는지 확인하세요.
- 작업 폴더 밖의 파일은 읽거나 만들거나 고치지 마세요(끝에 "첨부 자료" 절이 있으면 그 폴더는 읽기만 해도 됩니다). 임시 파일도 작업 폴더나 시스템 임시 폴더(명령으로)에만 두세요. 에이전트에 따라 그런 시도가 거부되면 실행이 그 자리에서 끝납니다.
- 검사가 작업 폴더 밖 경로의 권한 오류(Access denied 등)로 실패하면 샌드박스 제약입니다. 프로젝트 파일이나 설정을 바꿔 우회하지 마세요. 명령줄 옵션으로 확인했다면 그렇게 했다고 concerns에 적으세요. 앱이 샌드박스 밖에서 정해진 검사를 그대로 다시 돌립니다.
- 패키지 설치나 내려받기가 네트워크 오류로 실패하면 인터넷이 막힌 환경일 수 있습니다. 우회하지 말고, 설치하지 못한 것을 concerns에 적으세요.
- Windows PowerShell에서는 실행 정책 때문에 \`npm\`, \`npx\`가 실패할 수 있습니다. \`npm.cmd\`, \`npx.cmd\`를 쓰세요.
- git이 "dubious ownership" 오류를 내면 \`git -c safe.directory=* <명령>\`으로 실행하세요.
- 명세에 없는 기능을 더하지 마세요. 명세가 모호하면 가장 단순한 해석을 따르고 concerns에 적으세요.`;

function checkFailures(checks: readonly RetryCheck[]): string {
  return checks
    .map((c) => {
      const tail = c.tail.length > RETRY_OUTPUT_CHARS ? `…${c.tail.slice(-RETRY_OUTPUT_CHARS)}` : c.tail;
      return `### ${c.name} (\`${c.command}\`, 종료 코드 ${c.exitCode})

새로 생긴 실패:
${c.newFailures.map((f) => `- ${f}`).join('\n')}

출력 끝부분:

\`\`\`
${tail.trim()}
\`\`\``;
    })
    .join('\n\n');
}

function syncSection(s: Extract<RetryInput, { kind: 'sync' }>): string {
  const commits = s.commits.length ? `기본 브랜치에 새로 들어온 커밋:\n${s.commits.map((c) => `- ${c}`).join('\n')}\n\n` : '';
  const conflicts = s.conflicts.length
    ? `아래 파일에서 충돌이 났습니다. 파일 안의 충돌 표시(\`<<<<<<<\`, \`=======\`, \`>>>>>>>\`)를 모두 없애고 **두 쪽의 변경을 모두 살려** 합치세요.
${s.conflicts.map((f) => `- ${f}`).join('\n')}

- 기본 브랜치 쪽 변경은 다른 작업이 이미 검사를 거쳐 들어온 것입니다. 지우거나 되돌리지 마세요.
- 이 의뢰의 명세와 완료 기준도 그대로 만족해야 합니다.
- 충돌 파일 밖이라도 두 변경이 맞물리지 않는 곳(바뀐 함수 이름, 겹치는 경로나 화면 요소, 테스트)이 있으면 고치세요.
- \`git merge --abort\`, \`git reset\`, \`git checkout -- <파일>\`, \`git commit\`으로 합치기를 되돌리거나 끝내지 마세요. 합치기는 앱이 마무리합니다.

`
    : '';
  const checks = s.checks.length ? `합친 코드에서 정해진 검사가 실패했습니다. 두 변경이 함께 동작하도록 고치세요.\n\n${checkFailures(s.checks)}\n\n` : '';
  return `## 고쳐야 할 문제: 기본 브랜치(${s.defaultBranch})와 합치기

${commits}${conflicts}${checks}끝내기 전에 정해진 검사를 실행해 통과하는지 확인하세요.

`;
}

/** 처음부터 다시: 앞선 시도의 코드는 없으니, 막힌 곳만 알려 같은 길을 되풀이하지 않게 한다 (출력 전문은 주지 않음) */
function restartSection(r: Extract<RetryInput, { kind: 'restart' }>): string {
  const memo = r.feedback.trim()
    ? `사람의 메모:\n\n${r.feedback
        .trim()
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join('\n')}\n\n`
    : '';
  const checks = r.checks.length
    ? `실패한 검사:\n${r.checks.map((c) => `- ${c.name}: ${c.newFailures.slice(0, 5).join(', ')}${c.newFailures.length > 5 ? ` 외 ${c.newFailures.length - 5}개` : ''}`).join('\n')}\n\n`
    : '';
  const failures = r.failures.length ? `검증에서 불합격한 기준:\n${r.failures.map((f) => `- ${f.id}: ${f.reason}`).join('\n')}\n\n` : '';
  const none = memo || checks || failures ? '' : '사람이 처음부터 다시 맡겼습니다. 명세와 완료 기준을 처음부터 확인하세요.\n\n';
  return `## 앞선 시도가 막힌 곳

앞선 시도의 코드는 되돌려 작업 폴더에 없습니다. 아래를 참고해 같은 문제를 되풀이하지 않게 처음부터 구현하세요.

${memo}${checks}${failures}${none}`;
}

function retrySection(retry: RetryInput): string {
  if (retry.kind === 'sync') return syncSection(retry);
  if (retry.kind === 'feedback') {
    const state = retry.unpassed
      ? '정해진 검사나 검증을 통과하지 못한 채 최종 결재로 넘어온 구현입니다. 의뢰한 사람이 결과를 직접 보고 아래를 고쳐 달라고 했습니다. 고친 뒤 앱이 정해진 검사와 검증을 다시 돌립니다.'
      : '정해진 검사와 검증은 통과했지만, 의뢰한 사람이 결과를 직접 보고 아래를 고쳐 달라고 했습니다.';
    return `## 고쳐야 할 문제: 사람의 수정 요청

${state} 요청을 그대로 반영하세요. 요청이 명세와 어긋나면 요청을 따르고 그 점을 concerns에 적으세요. 고친 동작에 맞게 테스트도 고치거나 더하세요.

${retry.feedback
  .trim()
  .split(/\r?\n/)
  .map((l) => `> ${l}`)
  .join('\n')}

`;
  }
  if (retry.kind === 'restart') return restartSection(retry);
  if (retry.kind === 'checks') {
    const hook = retry.checks.some((c) => c.name === COMMIT_HOOK_CHECK)
      ? `\n"${COMMIT_HOOK_CHECK}"는 앱이 변경을 커밋하려 했는데 저장소의 커밋 훅이 막은 것입니다. 변경은 커밋되지 않은 채 작업 폴더에 그대로 있습니다. 훅 출력대로 코드를 고치고(포맷, 린트 등), 커밋 메시지 규칙 때문이면 commitTitle·commitBody를 규칙에 맞게 쓰세요. 훅 파일과 훅 설정은 바꾸지 마세요.\n`
      : '';
    return `## 고쳐야 할 문제: 정해진 검사 실패

앱이 정해진 검사를 실행했더니 아래 검사가 실패했습니다.
${hook}
${checkFailures(retry.checks)}

`;
  }
  if (retry.failures.length === 0) {
    return `## 고쳐야 할 문제: 다시 확인

사람이 구현을 다시 맡겼습니다. 명세와 완료 기준을 처음부터 다시 확인하고, 빠졌거나 테스트로 확인되지 않는 부분을 고치세요.

`;
  }
  return `## 고쳐야 할 문제: 검증 결과

검증 담당이 아래 완료 기준을 만족하지 않는다고 판정했습니다. 판정 이유를 보고 구현을 고치세요.

${retry.failures.map((f) => `- ${f.id}: ${f.reason}${f.evidence.length ? `\n  근거: ${f.evidence.join(', ')}` : ''}`).join('\n')}

`;
}

export function implementPrompt(i: ImplementPromptInput): string {
  const step = i.step && i.step.plan.length > 1 ? i.step : undefined;
  const head: Record<ImplementPromptInput['mode'], string> = {
    new: step
      ? `당신은 구현 담당입니다. 현재 폴더(작업 사본)에서 아래 명세를 구현하세요. 이 의뢰는 단계로 나뉘어 있고, 이번에 맡을 것은 단계 ${step.n}입니다.${step.n > 1 ? ' 앞 단계는 이미 작업 폴더에 있습니다.' : ''}`
      : '당신은 구현 담당입니다. 현재 폴더(작업 사본)에서 아래 명세를 구현하세요.',
    continue: `이전 작업이 ${i.previousError ? '오류로 멈췄습니다(아래 "앞 시도의 오류")' : '중단되었습니다'}. 지금까지 한 변경은 작업 폴더에 그대로 있습니다. 아래 명세를 다시 확인하고 남은 작업을 마무리하세요.`,
    retry: '이전 구현이 아직 통과하지 못했습니다. 아래 "고쳐야 할 문제"를 해결하세요. 지금까지 한 변경은 작업 폴더에 그대로 있습니다.',
    respec:
      '당신은 구현 담당입니다. 명세가 바뀌었습니다. 작업 폴더에는 이전 명세로 만든 구현이 이미 들어 있습니다. 아래의 새 명세에 맞게 코드와 테스트를 고치세요. 새 명세에 없는 이전 동작은 정리하세요.',
    sync: '이 구현을 기본 브랜치에 머지하려고, 그사이 기본 브랜치에 들어온 변경을 작업 폴더에 합쳤습니다. 아래 "고쳐야 할 문제"를 해결하세요. 이 의뢰의 구현은 작업 폴더에 그대로 있습니다.',
    restart: step
      ? `당신은 구현 담당입니다. 현재 폴더(작업 사본)에서 아래 명세를 구현하세요. 이 의뢰는 단계로 나뉘어 있고, 이번에 맡을 것은 단계 ${step.n}입니다. 앞선 시도가 검사나 검증을 통과하지 못해 사람이 이 단계를 처음부터 다시 하기로 했습니다. 앱이 이 단계에서 바꾼 코드를 되돌려, 작업 폴더는 단계 ${step.n}을 시작할 때 상태입니다.${step.n > 1 ? ' 앞 단계는 작업 폴더에 그대로 있습니다.' : ''}`
      : '당신은 구현 담당입니다. 현재 폴더(작업 사본)에서 아래 명세를 구현하세요. 앞선 구현이 검사나 검증을 통과하지 못해 사람이 처음부터 다시 하기로 했습니다. 앱이 구현을 되돌려, 작업 폴더는 의뢰를 시작할 때 상태입니다.',
    handover: `당신은 구현 담당입니다. 앞 구현 담당이 사용 한도에 걸려 일하던 중에 멈췄고, 당신이 이어받았습니다.${step ? ` 이 의뢰는 단계로 나뉘어 있고, 이번에 맡을 것은 단계 ${step.n}입니다.` : ''} 앞 담당이 한 변경은 작업 폴더에 그대로 있습니다(커밋하지 않은 변경이 있을 수 있음). 먼저 \`git status\`와 \`git diff\`로 어디까지 했는지 확인하세요. 명세에 맞는 부분은 살려서 이어 가고, 틀린 부분은 고쳐서 아래 명세를 끝까지 구현하세요.`,
  };
  return `${head[i.mode]}
${PROGRESS_LANGUAGE}

## 규칙

${IMPLEMENT_RULES}

${step ? implementStepSection(step, i.mode) : ''}${i.retry ? retrySection(i.retry) : ''}${previousErrorSection(i.previousError)}## 명세

${i.specMarkdown.trim()}

## 완료 기준

${step ? steppedCriteria(i.criteria, step.n) : criteriaList(i.criteria)}

${checksSection(i.checks, i.baselineFailures)}${e2eSection(i.devServer, i.desktopApp, step ? criteriaOfStep(i.criteria, step.n) : i.criteria)}${guidelinesSection(i.guidelines)}${commitSection(i.commitGuide, i.commitHooks, i.commitsKept)}## 최종 응답

JSON 하나로 답하세요.
- summary: 한 일 요약
${COMMIT_ANSWER}
- filesChanged: 바꾼 파일 경로
- testsAdded: 추가하거나 고친 테스트
- commandsRun: 실행한 검사 명령
- criteria: ${step ? '이번 단계의 ' : ''}기준마다 {id, status: done | partial | not_done, note}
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
  /** 작업 전(base)에도 실패하던 검사 */
  baselineFailed?: boolean;
  newFailures?: string[];
  warning?: string;
}

export interface VerifyPromptInput {
  specMarkdown: string;
  criteria: readonly Criterion[];
  checks: readonly CheckSummary[];
  diff: string;
  diffTruncated: boolean;
  diffStat: string;
  /** diff와 같은 범위의 커밋 메시지 (git.ts commitMessagesForReview) */
  commits?: { text: string; truncated: boolean };
  guidelines: readonly Guideline[];
  /** blocked 재검증: 직전 회차에서 판단하지 못한 기준과 이유 */
  previouslyBlocked?: readonly { id: string; reason: string }[];
  /** 사람이 최종 결재에서 고쳐 오게 한 요청 (오래된 것부터) */
  guildRequests?: readonly string[];
  /** 데스크톱 앱 첫 화면 (앱이 띄워 찍음). 찍지 못했으면 error */
  appWindow?: AppWindowContext;
  /** 이번 회차의 정해진 검사가 산출물 폴더에 남긴 파일 (설계 7.3절) */
  artifacts?: CollectedArtifacts;
  /** 단계로 나눈 의뢰: 이번에 판정할 단계 (설계 3.3절). criteria는 이번 단계의 기준이고 diff는 이번 단계의 변경이다 */
  step?: StepContext;
  /** 앞 단계에서 합격한 E2E를 앱이 다시 돌렸더니 실패한 기준 (criteria에 더해져 있음) */
  priorFailures?: readonly { id: string; step: number; error: string }[];
  /** 같은 감정 회차의 앞 시도가 작업 오류로 끝남 (그 오류) */
  previousError?: string;
}

/** e2eAppDown: 첫 창 찍기 뒤 e2e 테스트를 쓰려고 다시 띄운 앱이 창 없이 끝나 테스트를 돌리지 않았다 (그 오류) */
export type AppWindowContext = { command: string; e2eAppDown?: string } & (
  | { file: string; title: string; width: number; height: number; blank: boolean; contentBlank?: boolean; hiddenWpf?: boolean }
  /**
   * e2eSkipped: 데스크톱 앱 e2e 기준이 있었지만 앱 창이 없어 테스트를 돌리지 않았다.
   * priorSkipped: 앞 단계에서 합격한 e2e 기준도 다시 돌리지 못해 이번 감정에 넣었다
   */
  | { error: string; environment?: boolean; e2eSkipped?: boolean; priorSkipped?: string[] }
);

/** 앞 단계 e2e 기준을 다시 돌리지 못해 이번에 함께 판정한다는 문장 */
const priorSkippedLine = (ids: readonly string[] | undefined) =>
  ids?.length ? ` 앞 단계에서 합격한 e2e 기준(${ids.join(', ')})도 다시 돌려 보지 못해 이번에 함께 판정합니다. 앱이 이번 단계의 변경 때문에 뜨지 않으면 그 기준도 fail입니다.` : '';

const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))}KB`;

/**
 * 검사 산출물 (설계 7.3절). 명세가 산출물을 말하는데(expected) 아무것도 없으면 그것도 알린다:
 * 그림 기준을 코드만 보고 합격시키지 않게
 */
function artifactsSection(a: CollectedArtifacts | undefined, expected: boolean): string {
  if (!a) {
    return expected ? `## 검사가 남긴 산출물\n\n앱이 정해진 검사를 돌릴 때 \`${ARTIFACTS_ENV}\`로 준 폴더에 검사가 아무 파일도 남기지 않았습니다. 산출물(그림)로 확인하는 기준은 확인할 그림이 없으니 fail(implementation)로 판정하세요.\n\n` : '';
  }
  const list = (fs: readonly { file: string; name: string; bytes: number }[]) => fs.map((f) => `- ${f.file} (${f.name}, ${kb(f.bytes)})`).join('\n');
  const parts = [`앱이 정해진 검사를 돌릴 때 \`${ARTIFACTS_ENV}\`로 준 폴더(${a.dir})에 검사가 남긴 파일입니다.`];
  if (a.images.length) parts.push(`그림:\n${list(a.images)}`);
  if (a.moreImages) parts.push(`(그림이 많아 ${a.moreImages}개는 목록에서 뺐습니다. 필요하면 폴더에서 직접 여세요.)`);
  if (a.tooLarge.length) parts.push(`너무 커서 뺀 그림: ${a.tooLarge.map((f) => `${f.name} (${kb(f.bytes)})`).join(', ')}`);
  if (a.others.length) parts.push(`그 밖의 파일 (필요하면 읽으세요):\n${list(a.others)}${a.moreOthers ? `\n(외 ${a.moreOthers}개)` : ''}`);
  parts.push('산출물(그림)로 확인하는 기준은 코드만 보지 말고 그 그림을 열어 보고 판정하세요. 근거로 쓰면 evidence에 그림 경로를 넣으세요. 기준이 말하는 그림이 없으면 구현이 명세대로 남기지 않은 것이니 fail(implementation)로 판정하세요.');
  return `## 검사가 남긴 산출물\n\n${parts.join('\n\n')}\n\n`;
}

function appWindowSection(w: AppWindowContext | undefined): string {
  if (!w) return '';
  if (!w.e2eAppDown) return appWindowBody(w);
  return `${appWindowBody(w)}e2e 테스트를 쓰려고 앱을 다시 띄웠더니 앱이 끝나(아래 오류), e2e 기준의 테스트를 돌리지 못했습니다:

\`\`\`
${w.e2eAppDown.trim()}
\`\`\`

가끔 시작하다 끝나는 것도 결함일 수 있습니다. 이번 변경 때문으로 보이면 e2e 기준을 fail로, 아니면 코드로 판단하고 판단할 수 없으면 blocked로 두세요.

`;
}

function appWindowBody(w: AppWindowContext): string {
  if ('error' in w && w.environment) {
    return `## 앱 첫 화면 (띄우지 못함)

Headquarters가 \`${w.command}\`로 앱을 띄우지 못했습니다. 앱이나 이번 변경과는 무관한 이 컴퓨터의 문제입니다.

\`\`\`
${w.error.trim()}
\`\`\`

이것을 근거로 fail하지 마세요. 화면에 관한 기준은 코드로 판단하세요.${w.e2eSkipped ? ' e2e 기준도 같은 까닭으로 테스트를 돌리지 못했습니다. 코드로 판단할 수 없으면 blocked로 두세요.' : ''}${w.priorSkipped?.length ? ` 앞 단계에서 합격한 e2e 기준(${w.priorSkipped.join(', ')})도 같은 까닭으로 다시 돌리지 못해 이번에 함께 판정합니다.` : ''}

`;
  }
  if ('error' in w) {
    return `## 앱 첫 화면 (찍지 못함)

Headquarters가 \`${w.command}\`로 앱을 띄웠지만 첫 창을 찍지 못했습니다.

\`\`\`
${w.error.trim()}
\`\`\`

앱이 시작하자마자 끝났거나 창을 띄우지 못했다면 이번 변경 때문인지 코드로 확인하고, 그렇다면 관련 기준을 fail로 판정하세요. 실행 명령이나 환경 문제로 보이면 notes에 적고, 화면에 관한 기준은 코드로 판단하세요.${w.e2eSkipped ? ' e2e 기준도 앱 창이 없어 테스트를 돌리지 못했습니다. 앱이 이번 변경 때문에 뜨지 않으면 e2e 기준도 fail입니다.' : ''}${priorSkippedLine(w.priorSkipped)}

`;
  }
  return `## 앱 첫 화면

Headquarters가 \`${w.command}\`로 앱을 띄워 첫 창을 찍었습니다: ${w.file} (창 제목 "${w.title}", ${w.width}×${w.height})
${w.blank ? '그림이 한 가지 색뿐입니다. 제대로 찍히지 않았을 수 있으니 이 그림만으로 판정하지 마세요.\n' : w.hiddenWpf ? 'WPF 창을 화면에 보이지 않는 곳에서 찍었습니다. WPF는 그런 곳에서 내용을 그리지 않는 경우가 많습니다(흰색·검정 바탕이나 창 단추만 보임). 그림에 앱의 내용이 없으면 이 그림으로 판정하지 말고 코드로 확인하세요.\n' : w.contentBlank ? '창의 내용 칸(제목 줄 안쪽)이 한 가지 색입니다. 첫 화면이 정말 비었거나 제대로 찍히지 않았을 수 있습니다. 이 그림만으로 판정하지 말고 코드로도 확인하세요.\n' : ''}
화면에 관한 기준(배치, 문구, 잘림, 겹침)은 코드와 함께 이 그림을 열어 보고 판정하세요. 조작은 하지 않았습니다. 앱 데이터 폴더 환경 변수(APPDATA, LOCALAPPDATA)는 빈 폴더로 바꿔 띄웠지만, Windows 폴더 API(.NET의 Environment.GetFolderPath, Electron의 app.getPath 등)로 위치를 찾는 앱은 이 컴퓨터에 저장된 데이터를 읽으므로 데이터가 없는 첫 실행 화면이 아닐 수 있습니다. 그림에 보이는 내용이 이번 변경 때문인지 저장된 데이터 때문인지 코드로 확인하세요. 데이터를 넣거나 조작해야 보이는 화면은 코드로 판단하세요. 근거로 쓰면 evidence에 그림 경로를 넣으세요.

`;
}

function checkLine(c: CheckSummary): string {
  if (c.passed && c.baselineFailed && c.exitCode !== 0) {
    return `- ${c.name} (\`${c.command}\`): 통과로 봄. 종료 코드 ${c.exitCode}이지만 작업 전부터 실패하던 항목만 실패함${c.warning ? ` (${c.warning})` : ''}`;
  }
  if (c.passed) return `- ${c.name} (\`${c.command}\`): 통과`;
  return `- ${c.name} (\`${c.command}\`): 실패 (종료 코드 ${c.exitCode})`;
}

/** 검증 공통 맥락: 명세, 기준, 검사 결과, blocked 이유, 지침, diff */
function verifyContext(i: VerifyPromptInput): string {
  const checks = i.checks.length ? i.checks.map(checkLine).join('\n') : '(등록된 검사 없음)';
  const blocked = i.previouslyBlocked?.length
    ? `## 다시 확인할 기준

직전 검증에서 아래 기준은 판단할 수 없음(blocked)으로 나왔습니다. 이유를 참고해 이번에는 판단할 수 있는지 특히 주의해서 확인하세요. 그래도 판단할 수 없으면 blocked로 두고 이유를 구체적으로 적으세요.

${i.previouslyBlocked.map((b) => `- ${b.id}: ${b.reason}`).join('\n')}

`
    : '';
  const requests = i.guildRequests?.length
    ? `## 의뢰한 사람의 추가 요청 (최종 결재에서)

의뢰한 사람이 결과를 보고 아래를 고쳐 달라고 해서 구현 담당이 반영했습니다. 명세 밖이어도 이 요청을 반영한 변경은 정상입니다. 요청대로 고쳐졌는지 확인해 notes에 적고, 그 변경 때문에 완료 기준이 깨졌다면 그 기준을 fail로 판정하세요.

${i.guildRequests.map((r) => `- ${r.trim().replace(/\s*\r?\n\s*/g, ' / ')}`).join('\n')}

`
    : '';
  const step = i.step && i.step.plan.length > 1 ? i.step : undefined;
  const stepNote = step
    ? `## 단계

이 의뢰는 ${step.plan.length}단계로 나뉘어 있고, 지금 단계 ${step.n}까지 구현했습니다.

${stepsList(step.plan, (k) => (k < step.n ? ' (합격)' : k === step.n ? ' ← 이번 검증' : ' (아직 구현하지 않음)'))}

- 아래 완료 기준(이번 단계의 기준)만 판정하세요. 명세는 의뢰 전체라서 뒤 단계의 일이 아직 없는 것은 정상입니다.
- 아래 변경 사항은 이번 단계의 변경입니다(${step.n > 1 ? '앞 단계가 합격한 뒤부터' : '작업을 시작한 뒤부터'}). 앞 단계의 코드는 필요하면 파일을 직접 읽으세요.

`
    : '';
  const prior = i.priorFailures?.length
    ? `## 앞 단계 기준의 E2E 다시 실행 (실패)

앞 단계에서 합격한 아래 기준의 E2E 테스트를 앱이 이번 단계 뒤에 다시 돌렸더니 실패했습니다. 이 기준들도 완료 기준에 넣었습니다. 이번 단계의 변경이 이 기준을 깨뜨렸는지 판정하세요. 이번 단계의 정당한 화면 변경 때문에 예전 테스트가 낡았을 수도 있으니, e2e 기준이면 테스트를 새로 작성해 확인하세요.

${i.priorFailures.map((f) => `- ${f.id} (단계 ${f.step}): ${oneLineError(f.error)}`).join('\n')}

`
    : '';
  return `## 명세

${i.specMarkdown.trim()}

${stepNote}## 완료 기준

${criteriaList(i.criteria)}

${prior}${requests}## 정해진 검사 결과 (앱이 실행)

${checks}

${blocked}${previousErrorSection(i.previousError)}${appWindowSection(i.appWindow)}${artifactsSection(i.artifacts, i.specMarkdown.includes(ARTIFACTS_ENV))}${guidelinesSection(i.guidelines)}${commitsSection(i.commits, step)}## 변경 사항 (${step ? `이번 단계: 단계 ${step.n} 시작..HEAD` : 'base..HEAD'}, lockfile 제외)

\`\`\`
${i.diffStat.trim()}
\`\`\`

\`\`\`diff
${i.diff.trim()}
\`\`\`
${i.diffTruncated ? '\n(diff가 커서 뒷부분을 잘랐습니다. 필요하면 파일을 직접 읽으세요.)\n' : ''}`;
}

/** 이번 변경의 커밋 메시지: 감정 담당이 git을 못 써도 커밋 본문을 보는 기준을 판단하게 */
function commitsSection(c: VerifyPromptInput['commits'], step: StepContext | undefined): string {
  if (!c?.text.trim()) return '';
  return `## 커밋 메시지 (${step ? `이번 단계: 단계 ${step.n} 시작..HEAD` : 'base..HEAD'}, 오래된 것부터)

앱이 \`git log\`로 뽑았습니다. 각 커밋은 짧은 해시와 메시지(제목, 빈 줄, 본문)입니다. 끝 표기(\`Headquarters-Run:\`, \`Co-authored-by:\`)는 앱이 붙인 것입니다.

\`\`\`text
${c.text.trim()}
\`\`\`
${c.truncated ? '\n(커밋 메시지가 길어 뒷부분을 잘랐습니다.)\n' : ''}
`;
}

/** 테스트 오류를 한 줄로 (프롬프트에 넣을 길이로) */
function oneLineError(e: string): string {
  const t = e.replace(/\s+/g, ' ').trim() || '(오류 메시지 없음)';
  return t.length > 300 ? `${t.slice(0, 300)}…` : t;
}

const VERDICT_RULES = `- 완료 기준마다 결과를 하나씩 내세요. 모든 기준 ID를 빠짐없이 포함하세요.
- verdict: pass(만족) | fail(만족하지 않음) | blocked(판단할 수 없음. 이유를 reason에 적음)
- defect: fail일 때 implementation(구현이 명세와 다름) 또는 spec(명세 자체가 잘못되었거나 모순되어 구현으로는 고칠 수 없음). pass와 blocked는 none.
- test 기준: 기준을 실제로 검증하는 테스트가 있는지, 정해진 검사가 통과했는지 확인하세요.
- review 기준: 코드를 읽고 판단하세요. 기준이 검사 산출물(그림)을 말하면 그 그림을 열어 보고 판단하세요.`;

/**
 * 검증 담당의 손: 쓰기는 어느 에이전트든 막혀 있지만 명령은 다르다.
 * Claude(읽기 도구만)와 Antigravity(명령 거부)는 명령이 막히고, Codex는 읽기 전용 샌드박스에서 명령이 돌며 파일도 명령으로 읽는다.
 * 그래서 "명령이 막혀 있다"고 하지 않고, 앱이 돌리는 것(검사·빌드·서버)만 돌리지 말라고 한다
 */
const VERIFY_HANDS_OFF = '**파일을 수정하지 마세요** (쓰기는 막혀 있습니다). 정해진 검사·빌드·테스트·개발 서버는 앱이 돌리니 명령으로 실행하지 마세요.';

export function verifyPrompt(i: VerifyPromptInput): string {
  return `당신은 검증 담당입니다. 다른 에이전트가 아래 명세를 구현했습니다. 구현이 완료 기준을 만족하는지 판정하세요.
${VERIFY_HANDS_OFF} 필요하면 현재 폴더의 파일을 읽어 확인하세요.
${PROGRESS_LANGUAGE}

${verifyContext(i)}
## 판정 규칙

${VERDICT_RULES}
- reason: 판단 근거를 한국어로 구체적으로. evidence: 근거가 된 파일 경로(필요하면 줄 번호 포함).
- notes: 기준과 별개로 눈에 띈 위험 (없으면 빈 문자열)
`;
}

// ---------- E2E 검증 (설계 7.2절): ① 테스트 작성 → 앱이 실행 → ② 같은 대화에서 판정 ----------
export interface VerifyE2eWriteInput extends VerifyPromptInput {
  /** 앱이 띄운 개발 서버 주소 */
  url: string;
  /** 앱이 Playwright로 뜬 첫 화면 DOM (스크립트·스타일 본문 제외) */
  dom: string;
  domTruncated: boolean;
}

export function verifyE2eWritePrompt(i: VerifyE2eWriteInput): string {
  const e2e = i.criteria.filter((c) => c.verify === 'e2e');
  return `당신은 검증 담당입니다. 다른 에이전트가 아래 명세를 구현했습니다. 검증은 두 단계로 합니다.
1. 지금: 모든 완료 기준을 검토하고, e2e 기준마다 브라우저 테스트 코드를 작성합니다.
2. 다음: 앱이 테스트를 실행한 결과(스크린샷 포함)를 이 대화에 이어서 주면, 그때 기준별로 판정합니다.
${VERIFY_HANDS_OFF} 필요하면 현재 폴더의 파일을 읽어 확인하세요.
앱이 ${i.url} 에 이 구현의 개발 서버를 띄워 두었습니다. 브라우저나 URL 도구는 쓰지 말고, 아래 "첫 화면 DOM"과 저장소 코드로 화면 구조를 파악하세요.
${PROGRESS_LANGUAGE}

${verifyContext(i)}
## 첫 화면 DOM (앱이 ${i.url} 을 열어 뜬 것, 스크립트·스타일 본문 제외)

\`\`\`html
${i.dom.trim()}
\`\`\`
${i.domTruncated ? '\n(DOM이 커서 뒷부분을 잘랐습니다. 화면 코드는 저장소에서 읽으세요.)\n' : ''}
## E2E 테스트 작성 규칙

테스트할 기준: ${e2e.map((c) => c.id).join(', ')}

- 기준마다 테스트 하나. id는 기준 ID(예: ${e2e[0]?.id ?? 'AC-1'}) 그대로.
- code는 \`async function (page, assert)\`의 **본문**입니다. page는 Playwright Page이고, 이미 ${i.url} 로 이동해 로드가 끝난 상태입니다. assert는 Node의 assert/strict입니다.
- import, require, process, 파일·네트워크 접근은 쓸 수 없습니다. page, assert, setTimeout·setInterval, URL·URLSearchParams, console.log만 쓰세요. Playwright Test의 expect는 없습니다.
- 기준이 기대하는 화면 값을 assert로 확인하세요. 값은 화면에 표시된 문자열 그대로 비교하세요(예: '7,000').
- 클릭이나 입력 뒤에는 화면 갱신을 기다리세요(예: \`await page.waitForFunction(...)\` 또는 \`page.locator(...).textContent()\`).
- 테스트마다 페이지가 새로 열려 상태를 공유하지 않습니다. 앞선 상태가 필요하면 테스트 안에서 다시 만드세요.
- 테스트 하나의 시간 제한은 짧습니다(수십 초). 스크린샷은 테스트가 끝난 뒤 앱이 찍습니다.

## 출력

- tests: e2e 기준마다 {id, code}
- review: e2e가 아닌 기준마다 {id, observation}. 코드와 검사 결과를 보고 확인한 내용(판정은 다음 단계에서).
- notes: 테스트를 쓰면서 본 위험이나 확인하지 못한 점 (없으면 빈 문자열)
`;
}

// 데스크톱 앱 E2E (설계 7.2절 "데스크톱 앱"): 앱이 숨은 데스크톱에 띄운 앱을 UI Automation 도우미로 조작한다. app API는 e2e/uia-runner.ts
export interface VerifyDesktopE2eWriteInput extends VerifyPromptInput {
  /** 앱을 띄운 명령 */
  command: string;
  /** 앱을 띄워 뜬 첫 화면 UIA 트리 */
  tree: string;
  treeTruncated: boolean;
  /** 첫 창 제목 */
  title: string;
  /** 첫 화면 그림 (못 찍었으면 null) */
  screenshot: string | null;
  /** WPF 창: 숨은 데스크톱에서는 그림이 빈다 */
  wpf: boolean;
}

export function verifyDesktopE2eWritePrompt(i: VerifyDesktopE2eWriteInput): string {
  const e2e = i.criteria.filter((c) => c.verify === 'e2e');
  return `당신은 검증 담당입니다. 다른 에이전트가 아래 명세를 구현했습니다. 검증은 두 단계로 합니다.
1. 지금: 모든 완료 기준을 검토하고, e2e 기준마다 데스크톱 앱 테스트 코드를 작성합니다.
2. 다음: 앱이 테스트를 실행한 결과(스크린샷 포함)를 이 대화에 이어서 주면, 그때 기준별로 판정합니다.
${VERIFY_HANDS_OFF} 앱도 직접 띄우지 마세요. 필요하면 현재 폴더의 파일을 읽어 확인하세요.
앱이 \`${i.command}\`로 이 구현의 앱을 화면에 보이지 않는 곳에 띄워, Windows UI Automation(UIA)으로 컨트롤 트리를 떠 두었습니다. 아래 "첫 화면 UIA 트리"와 저장소 코드로 화면 구조를 파악하세요.
${PROGRESS_LANGUAGE}

${verifyContext(i)}
## 첫 화면 UIA 트리 (창 "${i.title}")

한 줄이 요소 하나입니다: \`종류 "이름" #AutomationId value="값" (상태)\`. 들여쓰기가 포함 관계입니다. 이름 없는 틀(Pane, Group)은 줄 없이 그 안만 보입니다. 창마다 "## 창" 줄로 나눕니다.

\`\`\`
${i.tree.trim()}
\`\`\`
${i.treeTruncated ? '\n(트리가 커서 뒷부분을 잘랐습니다. 화면 코드는 저장소에서 읽으세요.)\n' : ''}${i.screenshot ? `\n첫 화면 그림: ${i.screenshot}${i.wpf ? ' (WPF 창이라 화면에 보이지 않는 곳에서는 내용이 그려지지 않아 비어 있을 수 있습니다. 트리를 믿으세요)' : ''}\n` : ''}
## E2E 테스트 작성 규칙

테스트할 기준: ${e2e.map((c) => c.id).join(', ')}

- 기준마다 테스트 하나. id는 기준 ID(예: ${e2e[0]?.id ?? 'AC-1'}) 그대로.
- code는 \`async function (app, assert)\`의 **본문**입니다. 앱은 이미 떠서 첫 창이 나타난 상태입니다. assert는 Node의 assert/strict입니다.
- import, require, process, 파일·네트워크 접근은 쓸 수 없습니다. app, assert, setTimeout·setInterval, console.log만 쓰세요.
- 테스트마다 앱을 새로 띄워 상태를 공유하지 않습니다(앱 데이터 폴더 환경 변수 APPDATA, LOCALAPPDATA도 빈 폴더). 앞선 상태가 필요하면 테스트 안에서 다시 만드세요.
- 선택자(sel)는 AutomationId 문자열(예: \`'saveButton'\`)이거나 객체 \`{ id, name, nameContains, type, window, index }\`입니다. 트리에 #이 있으면 id를 쓰고, 없으면 name과 type(Button, Edit, Text, CheckBox, RadioButton, ComboBox, List, ListItem, Menu, MenuItem, Tab, TabItem, DataGrid, DataItem, TreeItem 등)을 쓰세요. window는 창 제목의 일부로 창을 좁힙니다(대화 상자). 여럿이 맞으면 index(0부터)로 고릅니다.
- app의 메서드 (모두 await). 요소를 찾는 메서드는 나타나기를 5초까지 기다립니다(마지막 인자 \`{ timeoutMs }\`로 바꿈).
  - \`app.click(sel)\`: 누르기 (단추, 메뉴 항목, 목록 항목, 링크)
  - \`app.fill(sel, text)\`: 입력 칸의 값을 바꾸기 (키를 하나씩 치지 않고 값을 넣음)
  - \`app.select(sel, option)\`: 콤보 상자·목록에서 보이는 글이 option인 항목 고르기. 고른 뒤의 글을 돌려줌
  - \`app.check(sel, on = true)\`: 체크 상자 켜기·끄기, 라디오 단추 고르기
  - \`app.press(key, sel?)\`: 키 하나 보내기. key는 Enter, Escape, Tab, Space, Backspace, Delete, Home, End, PageUp, PageDown, Up, Down, Left, Right, F1~F12, 글자 하나. sel을 주면 그 요소에 초점을 준 뒤 보냄. 조합키(Ctrl+S 등)는 안 됩니다
  - \`app.text(sel)\`: 요소의 글 (입력 칸은 값, 콤보 상자는 고른 항목, 그 밖은 이름이나 안의 글)
  - \`app.find(sel)\`: 요소 정보 \`{ type, name, id, value, enabled, focused, toggled('on'|'off'), selected, expanded, rect }\`
  - \`app.waitFor(sel)\`: 나타날 때까지 (기본 10초). \`app.waitGone(sel)\`: 사라질 때까지
  - \`app.exists(sel)\`, \`app.count(sel)\`: 기다리지 않고 지금 있는지, 몇 개인지
  - \`app.dialog()\`: 새로 뜬 대화 상자(메시지 상자 등) \`{ title, text, buttons }\`. 단추는 \`app.click({ window: title, name: '예(Y)' })\`처럼 누르세요(Windows 메시지 상자의 단추 이름에는 (Y) 같은 바로 가기 글자가 붙습니다)
  - \`app.windows()\`: 앱의 창 목록 \`{ title, width, height, main }\`. \`app.close(window?)\`: 창 닫기 (닫기 단추와 같음)
  - \`app.screenshot(name)\`: 중간 화면을 그림으로 남기기
- 예:
\`\`\`js
await app.fill('nameBox', '홍길동');
await app.click('greetButton');
assert.equal(await app.text('result'), '안녕하세요, 홍길동');
\`\`\`
- 조작 뒤 화면이 바뀌는 데 시간이 걸릴 수 있습니다. 바뀐 결과를 기다려 읽으세요(app.waitFor, 또는 원하는 글이 될 때까지 짧게 되풀이해 읽기).
- 값은 화면에 표시된 문자열 그대로 비교하세요(예: '7,000').
- 저장·삭제처럼 데이터를 바꾸는 조작은 앱이 데이터를 어디에 쓰는지 코드로 확인한 뒤에만 하세요. APPDATA·LOCALAPPDATA 환경 변수를 따르지 않고 Windows 폴더 API(.NET의 Environment.GetFolderPath, Electron의 app.getPath)로 찾은 실제 폴더나 문서 폴더, 레지스트리에 쓰는 앱이면 이 컴퓨터의 실제 데이터가 바뀝니다. 그런 조작이 필요한 기준은 테스트를 쓰지 말고 까닭을 notes에 적으세요.
- 테스트 하나의 시간 제한은 짧습니다(수십 초). 스크린샷은 테스트가 끝난 뒤 앱이 주 창을 찍습니다.

## 출력

- tests: e2e 기준마다 {id, code}
- review: e2e가 아닌 기준마다 {id, observation}. 코드와 검사 결과를 보고 확인한 내용(판정은 다음 단계에서).
- notes: 테스트를 쓰면서 본 위험이나 확인하지 못한 점 (없으면 빈 문자열)
`;
}

export interface E2eResultForJudge {
  id: string;
  pass: boolean;
  error: string | null;
  durationMs: number;
  screenshot: string | null;
  consoleErrors: string[];
  logs: string[];
  /** 데스크톱 앱의 WPF 창: 테스트가 끝난 직후의 UIA 트리 (그림이 비어서) */
  uiTree?: string;
}

export interface VerifyE2eJudgeInput {
  results: readonly E2eResultForJudge[];
  /** 테스트를 쓰지 않은 e2e 기준 */
  missing: readonly string[];
  /** 기준이 아닌 ID로 와서 실행하지 않은 테스트 */
  ignored: readonly string[];
  /** 데스크톱 앱 E2E (UI Automation). wpf면 스크린샷이 비어 uiTree를 본다 */
  desktop?: { wpf: boolean };
  /** 1단계 대화를 이어 가지 못할 때(세션 ID 없음) 앞 단계 맥락 전체 */
  standalone?: { context: VerifyPromptInput; tests: readonly { id: string; code: string }[]; review: readonly { id: string; observation: string }[] };
}

export function verifyE2eJudgePrompt(i: VerifyE2eJudgeInput): string {
  const head = i.standalone
    ? `당신은 검증 담당입니다. 다른 에이전트가 아래 명세를 구현했고, 검증자가 쓴 E2E 테스트를 앱이 실행했습니다. 기준별로 판정하세요.
${VERIFY_HANDS_OFF}

${verifyContext(i.standalone.context)}
## 검증자가 쓴 E2E 테스트

${i.standalone.tests.map((t) => `### ${t.id}\n\n\`\`\`js\n${t.code.trim()}\n\`\`\``).join('\n\n')}

## 1단계 검토 메모

${i.standalone.review.map((r) => `- ${r.id}: ${r.observation}`).join('\n') || '(없음)'}
`
    : '앱이 당신의 E2E 테스트를 실행했습니다. 결과를 보고 모든 완료 기준을 판정하세요.\n';
  const results = i.results.map((r) => ({
    id: r.id,
    pass: r.pass,
    error: r.error,
    durationMs: r.durationMs,
    screenshot: r.screenshot,
    // 데스크톱 앱에는 콘솔이 없다
    ...(i.desktop ? {} : { consoleErrors: r.consoleErrors }),
    ...(r.logs.length ? { logs: r.logs } : {}),
  }));
  // WPF의 테스트 뒤 UIA 트리는 JSON 밖에 그대로 (줄바꿈이 이스케이프되지 않게)
  const trees = i.results.filter((r) => r.uiTree);
  const shots = !i.desktop
    ? '스크린샷은 테스트가 끝난 직후의 화면입니다. 필요하면 경로의 이미지를 열어 확인하세요.'
    : i.desktop.wpf
      ? '스크린샷은 테스트가 끝난 직후의 앱 주 창입니다. 다만 이 앱은 WPF라 화면에 보이지 않는 곳에서는 내용이 그려지지 않아 그림이 비어 있을 수 있습니다. 그림 대신 아래 "테스트 뒤 UIA 트리"를 보세요.'
      : '스크린샷은 테스트가 끝난 직후의 앱 주 창입니다. 필요하면 경로의 이미지를 열어 확인하세요.';
  return `${head}
## 실행 결과

\`\`\`json
${JSON.stringify(results, null, 2)}
\`\`\`
${i.missing.length ? `\n테스트가 없어 실행하지 못한 e2e 기준: ${i.missing.join(', ')}\n` : ''}${i.ignored.length ? `\n기준 ID가 아니어서 실행하지 않은 테스트: ${i.ignored.join(', ')}\n` : ''}
${shots}
${trees.length ? `\n## 테스트 뒤 UIA 트리\n\n${trees.map((r) => `### ${r.id}\n\n\`\`\`\n${(r.uiTree ?? '').trim()}\n\`\`\``).join('\n\n')}\n` : ''}
## 판정 규칙

${VERDICT_RULES}
- e2e 기준: 테스트가 통과했고 스크린샷이 기준과 맞으면 pass. 제품이 기준을 어겨 실패했으면 fail.
- **테스트 코드 자체의 실수**(선택자 오류, 잘못된 기다림, 문법 오류 등)로 실패했으면 fail이 아니라 blocked로 하고, reason에 테스트를 어떻게 고쳐야 하는지 적으세요. 테스트가 없는 기준도 blocked.
${
  i.desktop
    ? `- "UiaError: 요소를 찾지 못했습니다"는 선택자가 틀렸거나(테스트 실수) 그 컨트롤이 화면에 없는 것(제품 결함)입니다. 오류에 나온 앱 창 목록과 코드로 어느 쪽인지 가리세요. 명세가 정한 AutomationId를 구현이 붙이지 않았으면 제품 결함입니다.
- "앱 창을 잡지 못했습니다"로 시작하는 오류는 앱이 창을 띄우지 못한 것입니다. 오류에 붙은 앱 출력과 코드로 이번 변경 때문인지 확인하세요.`
    : '- 기준과 상관없는 콘솔 오류(예: favicon 404)는 무시하세요.'
}
- reason: 판단 근거를 한국어로 구체적으로. evidence: 근거(파일 경로, 테스트 ID, 스크린샷 경로).
- notes: 기준과 별개로 눈에 띈 위험 (없으면 빈 문자열)
`;
}

/** 프롬프트 한 줄 요약 (로그용) */
export function promptTitle(p: string): string {
  return p.split('\n')[0]?.slice(0, 80) ?? '';
}

// ---------- 프로젝트 등록 제안 (설계 7.1절) ----------
export function projectSuggestPrompt(i: { repoName: string }): string {
  return `당신은 저장소 "${i.repoName}"를 Headquarters에 등록하기 위한 실행 설정을 제안합니다. 현재 폴더가 그 저장소입니다.
**파일은 절대 수정하지 마세요.** 읽기만 합니다.

Headquarters는 이 저장소에서 작업할 때마다 새 git worktree(의존성이 설치되지 않은 깨끗한 작업 사본)를 만들고,
구현이 끝날 때마다 아래 검사를 직접 실행해 종료 코드로 통과 여부를 정합니다. 명령은 Windows의 cmd.exe에서 실행합니다.

## 확인할 것

package.json의 scripts와 lockfile, README, CI 설정(.github/workflows 등), 빌드·테스트 도구 설정(vite, next, tsconfig, pyproject.toml 등).

## 정할 것

- **setupCommand**: 새 worktree에서 의존성을 설치하는 명령. lockfile에 맞는 명령을 씁니다(npm ci, pnpm install --frozen-lockfile, yarn install --immutable, uv sync 등). lockfile이 없으면 npm install처럼 그 도구의 기본 설치 명령. 설치할 것이 없으면 null.
- **checks**: 구현이 끝날 때마다 실행할 검사(테스트, 타입 검사, 린트). 저장소에 이미 있는 스크립트나 설정으로 실행할 수 있는 것만 고릅니다.
  - 사람 입력을 기다리거나 감시 모드(watch)로 끝나지 않는 명령은 안 됩니다. 필요하면 끝나게 하는 옵션을 붙입니다(예: vitest run, jest --ci).
  - 수 분 안에 끝나야 합니다. 배포, 데이터베이스나 외부 서비스가 필요한 검사는 넣지 않습니다.
  - name은 영어 소문자 한 단어(test, typecheck, lint 등), why에 고른 이유를 한 줄로.
- **devServer**: 화면이 있는 웹 앱이면 E2E 확인에 쓸 개발 서버 명령과 주소. 아니면 null.
  - 포트를 명령에 고정하고, 그 포트가 이미 쓰이면 다른 포트로 옮겨 가지 말고 실패하게 합니다(예: vite --port 5199 --strictPort).
  - 사용자가 평소 띄우는 개발 서버와 겹치지 않게 흔하지 않은 포트(예: 5199)를 씁니다.
  - 브라우저를 자동으로 열지 않게 합니다. url은 그 포트의 첫 화면 주소입니다(예: http://localhost:5199/).
- **desktopApp**: 창을 띄우는 데스크톱 앱(WPF, WinForms, WinUI, Avalonia, Electron 등)이면 앱을 띄우는 명령. 아니면 null.
  - Headquarters가 검증할 때마다 이 명령으로 앱을 띄워 첫 창을 찍고 끕니다. 검증 담당과 사람이 그 화면을 봅니다. 개발 서버가 없으면 e2e 기준도 이 명령으로 띄운 앱을 Windows UI Automation으로 조작해 확인합니다(화면에 보이지 않는 곳에서, 테스트마다 새로 띄움).
  - 정해진 검사(빌드)가 끝난 작업 사본에서 실행하므로 빌드를 건너뛰는 명령이 좋습니다(예: dotnet run --project src/App --no-build).
  - 실행 파일이 여럿이면 사용자가 처음 보는 주 창을 띄우는 것 하나만.
  - 앱 데이터: Headquarters는 APPDATA, LOCALAPPDATA 환경 변수를 빈 폴더로 바꿔 띄웁니다. 앱이 이 환경 변수를 직접 읽으면 처음 실행한 화면이 찍히지만, .NET의 Environment.GetFolderPath, Electron의 app.getPath, Win32의 SHGetKnownFolderPath처럼 Windows 폴더 API로 위치를 찾으면 사용자의 실제 데이터 폴더를 그대로 씁니다(검증 전의 코드가 그 데이터를 읽고, 시작할 때 쓰는 앱이면 고칠 수도 있습니다). 코드에서 데이터 위치를 어떻게 찾는지 확인해서, 위치를 바꾸는 옵션(명령줄 인자나 환경 변수)이 있으면 명령에 넣고, 없으면 notes에 실제 데이터 경로와 이 점을 적습니다. 문서 폴더나 레지스트리에 쓰는 앱도 notes에 적습니다.
- **notes**: 사람이 등록 전에 확인할 점(한국어, 짧게). 없으면 빈 문자열.

## 출력

정한 내용을 구조화 출력으로 돌려주세요.
`;
}
