// 역할 배정 칸: 설계·구현·감정을 맡을 에이전트 고르기와 그 조합의 알림.
// 거래처 설정의 고급 칸(거래처의 기본 배정)과 새 의뢰 창(이 의뢰만 다르게, 2026-12-09 길드장 요청)이 함께 쓴다.
import { h } from '../dom.js';
import { agentText } from '../../shared/labels.js';
import { AGENTS, DEFAULT_ROLES, isDefaultRoles, isTestedRoles, TESTED_ROLES, WRITERS, type Roles } from '../../shared/agents.js';

const ROLE_TEXT: [keyof Roles, string][] = [
  ['design', '설계 (전략가)'],
  ['implement', '구현 (대장장이)'],
  ['verify', '감정 (감정사)'],
];

/** 주격 조사를 붙인다: 받침이 있으면 '이', 없으면 '가' (엘린이, 미라가) */
function withSubject(name: string): string {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  return name + (c >= 0 && c < 11172 && c % 28 !== 0 ? '이' : '가');
}

export function rolesText(x: Roles): string {
  return `${agentText(x.design)} 설계 · ${agentText(x.implement)} 구현 · ${agentText(x.verify)} 감정`;
}

/**
 * 고를 칸(label.field 셋)과 알림 줄.
 * base: 견줄 배정 (새 의뢰 창의 거래처 설정). 주면 같을 때는 조합 알림을 하지 않는다 (거래처 설정에서 이미 본 것)
 */
export function rolePicker(o: { base?: () => Roles | null; onChange?: () => void } = {}) {
  const sel = Object.fromEntries(
    ROLE_TEXT.map(([role]) => [
      role,
      h(
        'select',
        { class: 'input', dataset: { role } },
        AGENTS.filter((a) => role !== 'implement' || WRITERS.includes(a)).map((a) => h('option', { value: a }, agentText(a))),
      ) as HTMLSelectElement,
    ]),
  ) as Record<keyof Roles, HTMLSelectElement>;
  const note = h('small', { class: 'hint', dataset: { roleNote: '' } });
  const read = (): Roles => ({ design: sel.design.value, implement: sel.implement.value, verify: sel.verify.value });
  const refresh = () => {
    const r = read();
    const base = o.base?.() ?? null;
    const notes: string[] = [];
    // 시험해 지나간 조합은 알리기만, 시험하지 않은 조합과 스스로 감정은 경고
    let warn = false;
    const same = base !== null && ROLE_TEXT.every(([role]) => r[role] === base[role]);
    // 새 의뢰 창에서는 짧게: 시험한 조합 목록은 거래처 설정의 고급 칸에서 본다
    if (base && !same) notes.push('이 의뢰만 거래처 설정과 다르게 맡깁니다.');
    if (!same) {
      if (isTestedRoles(r)) notes.push(base ? '실제 에이전트로 시험해 머지까지 지나간 조합입니다.' : '기본 조합은 아니지만 실제 에이전트로 한 번 시험해 머지까지 지나간 조합입니다.');
      else if (!isDefaultRoles(r)) {
        notes.push(
          base
            ? '실제 에이전트로 시험하지 않은 조합입니다.'
            : `실제 에이전트로 시험하지 않은 조합입니다. 시험한 조합은 기본 조합(${rolesText(DEFAULT_ROLES)})${TESTED_ROLES.map((t) => `, ${rolesText(t)}`).join('')}입니다.`,
        );
        warn = true;
      }
    }
    if (r.verify === r.implement) {
      notes.push(`${withSubject(agentText(r.verify))} 만든 것을 스스로 감정하게 됩니다.`);
      warn = true;
    }
    // agy 쓰기 모드의 제약 (S11): 명령은 샌드박스 안에서만, 네트워크 없음. 밖을 건드리면 실행이 그 자리에서 끝난다
    if (r.implement === 'antigravity') notes.push(`${withSubject(agentText('antigravity'))} 구현하면 명령이 샌드박스 안에서만 돌아 인터넷을 쓰지 못합니다(새 패키지 설치 불가, 설치 명령은 앱이 미리 돌림).`);
    note.textContent = notes.join(' ');
    note.hidden = !notes.length;
    note.classList.toggle('bad', warn);
  };
  for (const s of Object.values(sel)) {
    s.onchange = () => {
      refresh();
      o.onChange?.();
    };
  }
  return {
    fields: ROLE_TEXT.map(([role, text]) => h('label', { class: 'field' }, h('span', null, text), sel[role])),
    note,
    read,
    fill(r: Roles): void {
      for (const [role] of ROLE_TEXT) sel[role].value = r[role];
      refresh();
    },
  };
}
