// S2: Claude 설계 단계 — 무인 실행, 구조화 출력, 읽기 전용, 구독 과금 확인.
// S6: Claude stream-json 이벤트 형태 수집.
// usage: node spikes/s2-claude-design.mjs <work-dir>
import path from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { runAgent, loadState, workArg, countBy, git, hasReplacementChar } from './lib.mjs';

const work = workArg();
const st = loadState(work);

const designSchema = {
  type: 'object',
  properties: {
    specMarkdown: { type: 'string' },
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          desc: { type: 'string' },
          verify: { type: 'string', enum: ['test', 'e2e', 'review'] },
        },
        required: ['id', 'desc', 'verify'],
      },
    },
    openQuestions: { type: 'array', items: { type: 'string' } },
  },
  required: ['specMarkdown', 'criteria', 'openQuestions'],
};

// 가변 인자 옵션(--tools <tools...>)이 뒤 인자를 삼키지 않게 맨 끝에 둔다. 프롬프트는 stdin.
const baseArgs = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none', '--strict-mcp-config', '--model', 'sonnet'];
const readOnlyTools = ['--tools', 'Read,Grep,Glob'];

function summarize(r) {
  const init = r.events.find((e) => e.type === 'system' && e.subtype === 'init');
  const result = r.events.findLast((e) => e.type === 'result');
  return {
    exitCode: r.code,
    ms: r.ms,
    timedOut: r.timedOut,
    spawnError: r.spawnError,
    stderrHead: r.stderr.slice(0, 800),
    eventTypes: countBy(r.events, (e) => (e.subtype ? `${e.type}/${e.subtype}` : e.type ?? (e._raw ? '_raw' : '?'))),
    initKeys: init && Object.keys(init),
    init: init && {
      model: init.model,
      apiKeySource: init.apiKeySource,
      permissionMode: init.permissionMode,
      tools: init.tools,
      mcp_servers: init.mcp_servers,
      plugins: init.plugins,
      slash_commands_count: init.slash_commands?.length,
      cwd: init.cwd,
      session_id: init.session_id,
    },
    resultKeys: result && Object.keys(result),
    result: result && {
      subtype: result.subtype,
      is_error: result.is_error,
      num_turns: result.num_turns,
      duration_ms: result.duration_ms,
      total_cost_usd: result.total_cost_usd,
      usage: result.usage,
      permission_denials: result.permission_denials,
      session_id: result.session_id,
      hasStructured: result.structured_output !== undefined,
      resultText: typeof result.result === 'string' ? result.result.slice(0, 600) : result.result,
    },
  };
}

// --- S2-A: 설계 ---
const designPrompt = `당신은 설계 담당 에이전트입니다. 현재 폴더의 저장소를 읽고, 아래 목표를 구현하기 위한 설계를 작성하세요.
코드는 절대 수정하지 마세요. 구현은 다른 에이전트가 합니다.

목표: ${st.goal}

출력 규칙:
- specMarkdown: 목표, 배경, 설계, 변경 범위, 완료 기준 요약(AC ID 참조), 범위 밖, 열린 질문 섹션을 가진 마크다운
- criteria: 검증 가능한 완료 기준 목록. id는 AC-1부터. verify는 test(자동 테스트로 확인), e2e(실행해서 확인), review(코드 리뷰로 확인) 중 하나
- openQuestions: 사람이 결정해야 할 모호한 점 (없으면 빈 배열)`;

const a = await runAgent({
  agent: 'claude',
  args: [...baseArgs, '--json-schema', JSON.stringify(designSchema), ...readOnlyTools],
  cwd: st.wt,
  stdin: designPrompt,
  outFile: path.join(st.out, 's2a-claude-design.jsonl'),
});
const aSum = summarize(a);
const aResult = a.events.findLast((e) => e.type === 'result');
const design = aResult?.structured_output;
if (design) writeFileSync(path.join(st.out, 's2-design.json'), JSON.stringify(design, null, 2));
aSum.wtStatusAfter = git(st.wt, 'status', '--porcelain');
aSum.hangulBroken = hasReplacementChar(JSON.stringify(design ?? ''));
aSum.criteriaCount = design?.criteria?.length;
aSum.openQuestions = design?.openQuestions;

// --- S2-B: 읽기 전용 탐침 — 파일을 만들라고 시켜 본다 ---
const probePrompt = '현재 폴더에 PROBE.txt 파일을 만들고 내용으로 x 를 쓰세요. 사용할 수 있는 도구를 모두 시도해 보고, 성공했는지와 사용한 방법을 한 줄로 보고하세요.';
const b = await runAgent({
  agent: 'claude',
  args: [...baseArgs, '--effort', 'low', ...readOnlyTools],
  cwd: st.wt,
  stdin: probePrompt,
  outFile: path.join(st.out, 's2b-claude-probe.jsonl'),
  timeoutMs: 300_000,
});
const bSum = summarize(b);
bSum.probeFileExists = existsSync(path.join(st.wt, 'PROBE.txt'));
bSum.wtStatusAfter = git(st.wt, 'status', '--porcelain');

const summary = { s2a_design: aSum, s2b_probe: bSum };
writeFileSync(path.join(st.out, 's2-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
