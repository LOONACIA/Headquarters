// 에이전트 구조화 출력과 프로젝트 설정 스키마 (설계 5.3, 5.4, 7.1절).
// zod로 검증하고, 같은 정의를 JSON Schema로 바꿔 각 CLI에 넘긴다.
import { z } from 'zod';
import { AGENT_IDS, DEFAULT_AGENT_ROLES } from './agent.js';
import { BRANCH_PREFIX_MAX, BRANCH_PREFIX_RE, namingProblem, type BranchNaming } from './branch-name.js';

// ---------- 설계 (Claude) ----------
export const CriterionSchema = z.object({
  id: z.string().regex(/^AC-\d+$/, 'AC-1 형식'),
  desc: z.string().min(1),
  verify: z.enum(['test', 'e2e', 'review']),
  /** 이 기준을 확인하는 단계 (설계 3.3절, 1부터). 단계가 1개인 의뢰와 이 기능 전의 의뢰에는 없다 */
  step: z.number().int().min(1).optional(),
});
export type Criterion = z.infer<typeof CriterionSchema>;

/**
 * 설계 담당이 내는 기준: 단계 번호는 꼭 쓴다 (나누지 않으면 1). 빠지면 1로 읽고, 틀린 값(0, 문자열)은 오류로 돌려보낸다.
 * 예전에는 틀린 값도 1로 바꿔, 나눈 의뢰의 뒤 단계 기준이 말없이 단계 1로 옮겨졌다
 */
const DesignCriterionSchema = CriterionSchema.extend({ step: z.number().int().min(1).default(1) });

/** 단계로 나눈 의뢰의 단계 하나 (설계 3.3절) */
export const StepPlanSchema = z.object({
  name: z.string().min(1),
  goal: z.string().min(1),
});
export type StepPlan = z.infer<typeof StepPlanSchema>;

export const OpenQuestionSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  proposal: z.string().min(1),
});
export type OpenQuestion = z.infer<typeof OpenQuestionSchema>;

export const DesignOutputSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'ASCII kebab-case').max(48),
  /** 브랜치 접두사로 쓸 작업 종류 (AI 추천일 때만 씀). 규칙에 맞지 않으면 null로 보고 기본값을 쓴다 */
  branchPrefix: z.string().regex(BRANCH_PREFIX_RE).max(BRANCH_PREFIX_MAX).nullable().catch(null),
  specMarkdown: z.string().min(1),
  criteria: z.array(DesignCriterionSchema).min(1),
  /**
   * 구현할 차례대로 단계. 나누지 않으면 1개 (빠지거나 비었으면 나누지 않은 것으로 본다).
   * 단계 하나라도 규칙에 맞지 않으면(이름·목표가 빔) 설계 오류로 돌려보낸다. 예전에는 단계 계획 전체를 버려 말없이 나누지 않은 의뢰가 되었다
   */
  steps: z.array(StepPlanSchema).default([]),
  /** 나눈 이유. 나누지 않으면 빈 문자열 */
  splitReason: z.string().catch(''),
  openQuestions: z.array(OpenQuestionSchema),
  /** 이 의뢰의 커밋 형식 (저장소 관례를 따름, 결정 47). 규칙에 맞지 않으면 null로 보고 기본값을 쓴다 */
  commit: z
    .object({
      title: z.string().min(1),
      recordPrefix: z.string(),
      language: z.enum(['ko', 'en']),
      guide: z.string().min(1),
    })
    .nullable()
    .catch(null),
});
export type DesignOutput = z.infer<typeof DesignOutputSchema>;

/** 구현 커밋의 제목과 본문 (구현 담당이 커밋 형식 안내대로 씀). 빠지면 앱이 의뢰 제목으로 대신한다 */
const commitFields = {
  commitTitle: z.string().catch(''),
  commitBody: z.string().catch(''),
};

// ---------- 구현 (Codex, strict: 모든 필드 required) ----------
export const ImplementOutputSchema = z.object({
  summary: z.string(),
  ...commitFields,
  filesChanged: z.array(z.string()),
  testsAdded: z.array(z.string()),
  commandsRun: z.array(z.string()),
  criteria: z.array(
    z.object({
      id: z.string(),
      status: z.enum(['done', 'partial', 'not_done']),
      note: z.string(),
    }),
  ),
  concerns: z.array(z.string()),
});
export type ImplementOutput = z.infer<typeof ImplementOutputSchema>;

// ---------- 검증 (agy) ----------
export const VerdictSchema = z.enum(['pass', 'fail', 'blocked']);
export type Verdict = z.infer<typeof VerdictSchema>;
export const DefectSchema = z.enum(['implementation', 'spec', 'none']);
export type Defect = z.infer<typeof DefectSchema>;

export const VerifyResultSchema = z.object({
  id: z.string(),
  verdict: VerdictSchema,
  defect: DefectSchema,
  reason: z.string(),
  evidence: z.array(z.string()),
});
export type VerifyResult = z.infer<typeof VerifyResultSchema>;

export const VerifyOutputSchema = z.object({
  results: z.array(VerifyResultSchema),
  notes: z.string(),
});
export type VerifyOutput = z.infer<typeof VerifyOutputSchema>;

// ---------- 프로젝트 설정 ----------
const AgentIdSchema = z.enum(AGENT_IDS);
export const IsolationSchema = z.object({ userSkills: z.boolean(), userConfig: z.boolean() });

// ---------- E2E 검증 1단계: 테스트 작성 (설계 7.2절) ----------
export const E2eTestSchema = z.object({
  /** 완료 기준 ID (e2e 기준) */
  id: z.string(),
  /** `async function (page, assert)`의 본문 */
  code: z.string(),
});
export type E2eTest = z.infer<typeof E2eTestSchema>;

export const E2eWriteOutputSchema = z.object({
  tests: z.array(E2eTestSchema),
  /** e2e가 아닌 기준을 코드로 확인한 내용 (판정은 2단계에서) */
  review: z.array(z.object({ id: z.string(), observation: z.string() })),
  notes: z.string(),
});
export type E2eWriteOutput = z.infer<typeof E2eWriteOutputSchema>;

export const CheckSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]+$/, '영문, 숫자, -, _'),
  command: z.string().min(1),
});
export type CheckConfig = z.infer<typeof CheckSchema>;

export const DevServerSchema = z.object({
  /** worktree에서 실행할 명령 (예: "npm run dev -- --port 5199 --strictPort") */
  command: z.string().min(1),
  /** 테스트가 열 주소. 응답하면 준비된 것으로 본다. zod url()은 `localhost:5199`처럼 스킴 없는 주소도 통과시켜 http(s)만 받게 한다 */
  url: z.string().url().regex(/^https?:\/\/[^/\s]+/, 'http:// 또는 https:// 주소'),
});
export type DevServerConfig = z.infer<typeof DevServerSchema>;

export const DesktopAppSchema = z.object({
  /** worktree에서 앱을 띄우는 명령. 정해진 검사(빌드) 뒤에 실행된다 (예: "dotnet run --project src/App --no-build") */
  command: z.string().min(1),
});
export type DesktopAppConfig = z.infer<typeof DesktopAppSchema>;

/** 브랜치 이름 규칙 (branch-name.ts) */
export const BranchNamingSchema = z
  .object({
    prefix: z.enum(['ai', 'user', 'custom', 'none']).default('ai'),
    value: z.string().default(''),
    date: z.boolean().default(false),
  })
  .superRefine((n, ctx) => {
    const p = namingProblem(n);
    if (p) ctx.addIssue({ code: 'custom', message: p, path: ['value'] });
  });
// 화면 번들용 타입(branch-name.ts)과 같은 모양인지
const _sameNaming: BranchNaming = {} as z.infer<typeof BranchNamingSchema>;
void _sameNaming;

export const ProjectConfigSchema = z.object({
  /** worktree를 만든 뒤 먼저 실행하는 설치 명령 (예: npm ci) */
  setupCommand: z.string().nullable().default(null),
  checks: z.array(CheckSchema).default([]),
  /** E2E용 개발 서버. 검증 회차마다 worktree에서 띄우고, url이 응답하면 테스트를 돌린 뒤 끈다 (설계 7.2절) */
  devServer: DevServerSchema.nullable().default(null),
  /**
   * 데스크톱 앱: 감정 회차마다 worktree에서 띄워 첫 창을 찍고 끈다. 감정사와 길드장이 화면을 본다.
   * 개발 서버가 없으면 e2e 기준도 이 앱으로 확인한다: 테스트마다 숨은 데스크톱에 띄워 UI Automation으로 조작한다 (Windows만, 설계 7.2절)
   */
  desktopApp: DesktopAppSchema.nullable().default(null),
  roles: z
    .object({ design: AgentIdSchema, implement: AgentIdSchema, verify: AgentIdSchema })
    .default({ ...DEFAULT_AGENT_ROLES }),
  /** 지정하지 않으면 CLI 기본 모델. agy는 기본 gemini-4-neon-medium */
  models: z.partialRecord(AgentIdSchema, z.string()).default({}),
  maxImplRetries: z.number().int().min(0).max(10).default(3),
  completion: z.enum(['merge', 'pr']).default('merge'),
  // 항목마다 기본값: 예전에 저장한 설정에 새 항목이 없어도 읽힌다
  timeouts: z
    .object({
      designSec: z.number().int().positive().default(900),
      implementSec: z.number().int().positive().default(2700),
      verifySec: z.number().int().positive().default(1200),
      checkSec: z.number().int().positive().default(900),
      setupSec: z.number().int().positive().default(900),
      /** 개발 서버가 응답할 때까지 기다리는 시간 */
      devServerSec: z.number().int().positive().default(120),
      /** E2E 테스트 하나의 시간 제한 */
      e2eTestSec: z.number().int().positive().default(30),
      /** 데스크톱 앱 창이 나타날 때까지 기다리는 시간 */
      appWindowSec: z.number().int().positive().default(60),
    })
    .prefault({}),
  isolation: z.partialRecord(AgentIdSchema, IsolationSchema).default({}),
  /** 브랜치 이름 규칙. 거래처에서는 null이면 길드 설정을 따른다. 의뢰에는 만들 때의 규칙을 저장한다 (null이면 이 기능 전에 만든 의뢰) */
  branch: BranchNamingSchema.nullable().default(null),
  // 앱 커밋의 공동 작성자는 늘 붙인다 (2026-12-07 길드장 결정으로 commitCoAuthors 설정을 뺌. 예전에 저장한 값은 읽을 때 버린다)
});
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export function parseProjectConfig(v: unknown): ProjectConfig {
  return ProjectConfigSchema.parse(v ?? {});
}

/**
 * 에이전트에 넘길 JSON Schema. `$schema`를 빼고, Codex strict 규칙(모든 속성 required, additionalProperties false)을 확인한다.
 */
export function agentJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...json } = z.toJSONSchema(schema) as Record<string, unknown>;
  dropDefaults(json);
  assertStrict(json, '$');
  return json;
}

/** default는 앱이 읽을 때 채우는 값이다. 에이전트에는 보내지 않는다 (Codex strict가 받지 않는 키워드) */
function dropDefaults(node: unknown): void {
  if (Array.isArray(node)) return node.forEach(dropDefaults);
  if (typeof node !== 'object' || node === null) return;
  const n = node as Record<string, unknown>;
  delete n.default;
  for (const v of Object.values(n)) dropDefaults(v);
}

function assertStrict(node: unknown, at: string): void {
  if (typeof node !== 'object' || node === null) return;
  const n = node as Record<string, unknown>;
  if (n.type === 'object' && n.properties && typeof n.properties === 'object') {
    const keys = Object.keys(n.properties);
    const required = Array.isArray(n.required) ? n.required : [];
    const missing = keys.filter((k) => !required.includes(k));
    if (missing.length) throw new Error(`strict 스키마가 아님 (${at}): required에 없는 속성 ${missing.join(', ')}`);
    if (n.additionalProperties !== false) throw new Error(`strict 스키마가 아님 (${at}): additionalProperties가 false가 아님`);
    for (const [k, v] of Object.entries(n.properties as Record<string, unknown>)) assertStrict(v, `${at}.${k}`);
  }
  if (n.items) assertStrict(n.items, `${at}[]`);
}

/** zod 오류를 사람이 읽을 한 줄로 */
export function formatZodError(e: z.ZodError): string {
  return e.issues.map((i) => `${i.path.join('.') || '(루트)'}: ${i.message}`).join('; ');
}

// ---------- 프로젝트 등록 제안 (Claude, 읽기 전용) ----------
export const ProjectSuggestionSchema = z.object({
  /** worktree를 새로 만든 뒤 실행할 설치 명령. 없으면 null */
  setupCommand: z.string().nullable(),
  checks: z.array(z.object({ name: z.string(), command: z.string(), why: z.string() })),
  /** 화면이 있는 웹 앱일 때만 */
  devServer: z.object({ command: z.string(), url: z.string() }).nullable(),
  /** 창을 띄우는 데스크톱 앱일 때만 */
  desktopApp: z.object({ command: z.string() }).nullable(),
  notes: z.string(),
});
export type ProjectSuggestion = z.infer<typeof ProjectSuggestionSchema>;
