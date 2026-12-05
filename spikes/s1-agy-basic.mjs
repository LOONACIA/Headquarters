// S1: agy 무인 실행 기본 — 구독(Google 계정) 인증, 기본 모델, stdin 프롬프트, 구조화 출력, 이벤트 형태.
// usage: node spikes/s1-agy-basic.mjs <work-dir>
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { runAgent, loadState, workArg, countBy, hasReplacementChar } from './lib.mjs';

const work = workArg();
const st = loadState(work);
const cwd = path.join(work, 'iso-git'); // 작은 git 저장소 (s2d에서 만듦)

function summarize(r) {
  const init = r.events.find((e) => e.event === 'init')?.init;
  const result = r.events.findLast((e) => e.event === 'result')?.result;
  return {
    exitCode: r.code,
    ms: r.ms,
    timedOut: r.timedOut,
    spawnError: r.spawnError,
    stderr: r.stderr.slice(0, 1200),
    eventTypes: countBy(r.events, (e) => e.event ?? (e._raw ? '_raw' : '?')),
    stepTypes: countBy(r.events.filter((e) => e.event === 'step_update'), (e) => e.step_update?.step_type),
    init,
    resultKeys: result && Object.keys(result),
    result: result && { ...result, response: undefined },
    resultText: typeof result?.response === 'string' ? result.response.slice(0, 400) : undefined,
    rawHead: r.events.filter((e) => e._raw).slice(0, 5).map((e) => e._raw.slice(0, 300)),
  };
}

const results = {};

// A) 프롬프트를 -p 값으로, 모델 지정 없이 (기본 모델 확인)
results.a_argPrompt_defaultModel = summarize(await runAgent({
  agent: 'agy',
  args: ['--output-format', 'stream-json', '-p', '한 단어로 OK라고만 답하세요.'],
  cwd,
  outFile: path.join(st.out, 's1a-agy.jsonl'),
  timeoutMs: 300_000,
}));

// B) 프롬프트를 stdin(stream-json 입력)으로, Gemini 모델 고정, 구조화 출력
const schema = { type: 'object', properties: { answer: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } }, required: ['answer', 'files'] };
const userLine = JSON.stringify({ event: 'user', message: { content: '이 폴더의 파일 목록을 확인하고, answer에는 "확인 완료"를, files에는 파일 이름 목록을 넣으세요.' } }) + '\n';
results.b_stdinPrompt_gemini_schema = summarize(await runAgent({
  agent: 'agy',
  args: ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-low', '--json-schema', JSON.stringify(schema), '-p', ''],
  cwd,
  stdin: userLine,
  outFile: path.join(st.out, 's1b-agy.jsonl'),
  timeoutMs: 300_000,
}));
results.b_stdinPrompt_gemini_schema.hangulBroken = hasReplacementChar(JSON.stringify(results.b_stdinPrompt_gemini_schema.result ?? ''));

writeFileSync(path.join(st.out, 's1-summary.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
