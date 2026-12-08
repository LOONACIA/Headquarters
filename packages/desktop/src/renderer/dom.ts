// 작은 DOM 도우미. 문자열은 항상 텍스트 노드로 넣는다 (innerHTML을 쓰지 않음).
export type Child = Node | string | number | null | undefined | false | Child[];
export type Attrs = Record<string, unknown>;

function setAttrs(el: Element, attrs: Attrs | null | undefined): void {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'class') {
      el.setAttribute('class', String(v));
    } else if ((k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') && k in el) {
      (el as unknown as Record<string, unknown>)[k] = v;
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v as Record<string, string>)) (el as HTMLElement).dataset[dk] = dv;
    } else {
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
}

export function append(parent: Node, ...children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(parent, ...c);
    else parent.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  append(el, ...children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  setAttrs(el, attrs);
  append(el, ...children);
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function replace(el: Element, ...children: Child[]): void {
  clear(el);
  append(el, ...children);
}

/**
 * replace처럼 자식을 바꾸되, 같은 자리의 같은 태그 요소는 그대로 두고 속성과 글만 고친다.
 * 자주 다시 그리는 칸에서 떠 있는 툴팁·호버가 꺼지지 않게 한다.
 * 속성과 글만 옮긴다: h()의 on…처럼 속성(property)으로 단 처리기는 옮기지 않으므로 처리기가 없는 칸에만 쓴다
 */
export function morph(el: Element, ...children: Child[]): void {
  const next = document.createElement('div');
  append(next, ...children);
  morphChildren(el, [...next.childNodes]);
}

function morphChildren(cur: Node, next: Node[]): void {
  next.forEach((n, i) => {
    const c = cur.childNodes[i];
    if (c === n) return;
    if (!c) cur.appendChild(n);
    else if (c.nodeType === Node.TEXT_NODE && n.nodeType === Node.TEXT_NODE) {
      if (c.nodeValue !== n.nodeValue) c.nodeValue = n.nodeValue;
    } else if (c instanceof Element && n instanceof Element && c.tagName === n.tagName && c.tagName !== 'CANVAS') {
      for (const a of [...c.attributes]) if (!n.hasAttribute(a.name)) c.removeAttribute(a.name);
      for (const a of [...n.attributes]) if (c.getAttribute(a.name) !== a.value) c.setAttribute(a.name, a.value);
      morphChildren(c, [...n.childNodes]);
    } else cur.replaceChild(n, c);
  });
  while (cur.childNodes.length > next.length) cur.lastChild?.remove();
}

export function $(sel: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector(sel);
  if (!el) throw new Error(`요소가 없습니다: ${sel}`);
  return el as HTMLElement;
}

/** 원격 메서드 오류에서 Electron이 붙이는 머리말을 뗀다 */
export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}
