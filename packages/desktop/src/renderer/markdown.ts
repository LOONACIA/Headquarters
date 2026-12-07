// 의뢰서(spec.md)용 작은 마크다운 렌더러. 결과는 DOM 노드이고 HTML을 해석하지 않는다.
// 제목, 목록, 인용, 코드 블록, 표, 굵게, 기울임, 인라인 코드, 링크(http/https만)를 지원한다.
import { api } from './api.js';
import { h, type Child } from './dom.js';

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*\*)/g;

export function inline(text: string): Child[] {
  const out: Child[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    const t = m[0];
    if (m[1]) out.push(code(t.slice(1, -1)));
    else if (m[2]) out.push(h('strong', null, inline(t.slice(2, -2))));
    else if (m[3]) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t);
      const label = lm?.[1] ?? t;
      const href = lm?.[2] ?? '';
      out.push(
        /^https?:\/\//.test(href)
          ? h('a', { href: '#', title: href, onclick: (e: Event) => (e.preventDefault(), void api.openExternal(href)) }, label)
          : h('span', { class: 'md-link', title: href }, label),
      );
    } else if (m[4]) out.push(h('em', null, t.slice(1, -1)));
    last = i + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** 이보다 긴, 줄을 바꿀 자리가 없는 토막이 있으면 긴 코드(long): 좁은 결재 칸의 표에서만 아무 데서나 끊는다 */
const LONG_RUN = 12;

/**
 * 인라인 코드: 긴 경로(/admin/pass-products/:id/sale, C:\work\app)는 "/"·"\" 뒤에서도 줄을 바꿀 수 있게 한다.
 * 아무 글자 사이에서나 끊던 overflow-wrap: anywhere 대신이다. 브라우저 기본 자리(하이픈·"?" 뒤 등)는 그대로 남는다.
 * 좁은 설계 결재 칸의 표는 긴 코드만 어디서든 끊는다 (detail.css .spec .md td code.long).
 * 모든 코드를 끊게 하면 표가 칸 너비를 나눌 때 짧은 코드 열까지 줄어 itemCo|unt처럼 끊긴다 (2026-12-08 검토)
 */
function code(text: string): HTMLElement {
  const parts = text.split(/(?<=[^\s/\\][/\\])(?=[^/\\])/);
  // 실제로 끊을 수 있는 자리(위 <wbr>, 공백, 하이픈)로 잰다. "//"·"\\"처럼 겹친 구분자 뒤는 <wbr>도 브라우저도 끊지 않는다 (https://…)
  const long = parts.some((p) => p.split(/[\s-]+/).some((run) => run.length > LONG_RUN));
  return h('code', long ? { class: 'long' } : null, ...parts.flatMap((p, i) => (i ? [h('wbr'), p] : [p])));
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

export function markdown(src: string): HTMLElement {
  const root = h('div', { class: 'md' });
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (para.length) root.appendChild(h('p', null, inline(para.join(' '))));
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const fence = /^\s*(```|~~~)(.*)$/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith(fence[1] ?? '```')) body.push(lines[i++] ?? '');
      i++;
      root.appendChild(h('pre', null, h('code', null, body.join('\n'))));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = Math.min(6, (heading[1]?.length ?? 1) + 2) as 3 | 4 | 5 | 6;
      root.appendChild(h(`h${level}`, null, inline(heading[2] ?? '')));
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      flush();
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] ?? '')) rows.push(cells(lines[i++] ?? ''));
      root.appendChild(
        h('table', null, h('thead', null, h('tr', null, head.map((c) => h('th', null, inline(c))))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, inline(c))))))),
      );
      continue;
    }
    const list = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (list) {
      flush();
      const ordered = /\d/.test(list[2] ?? '');
      const items: HTMLElement[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i] ?? '');
        if (m) {
          const depth = Math.floor((m[1]?.length ?? 0) / 2);
          items.push(h('li', depth ? { class: `depth-${Math.min(depth, 3)}` } : null, inline(m[3] ?? '')));
          i++;
        } else if (/^\s{2,}\S/.test(lines[i] ?? '') && items.length) {
          items.at(-1)?.append(' ', ...inline((lines[i] ?? '').trim()).map((c) => (typeof c === 'string' ? document.createTextNode(c) : (c as Node))));
          i++;
        } else break;
      }
      root.appendChild(h(ordered ? 'ol' : 'ul', null, items));
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] ?? '')) body.push((lines[i++] ?? '').replace(/^\s*>\s?/, ''));
      root.appendChild(h('blockquote', null, markdown(body.join('\n'))));
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flush();
      root.appendChild(h('hr'));
      i++;
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line.trim());
    i++;
  }
  flush();
  return root;
}
