// Template language for staff-defined copy-paste texts.
//
//   {name}      placeholder
//   {{  }}      a literal { or }
//   [[ ... ]]   optional part: left out whole if any placeholder directly inside it is empty
//               (a nested optional part that drops out does not empty its parent)
//   {ifName}    flag: prints nothing, but counts as empty unless true (simple conditions)
//
// In a run of brackets, pairs open/close parts and an odd one is literal text on the inside:
// "[[[{x}] ]]" and "[[ [{penalty} pen.]]]" work as expected.
// Unknown placeholders are printed as written.

export type TemplateValue = string | boolean | null | undefined;
export type TemplateVars = Readonly<Record<string, TemplateValue>>;

type Node =
  | { kind: 'text'; value: string }
  | { kind: 'var'; name: string; raw: string }
  | { kind: 'opt'; children: Node[] };

export interface TemplateIssues {
  /** Placeholder names used in the template, in order of first use. */
  names: string[];
  /** Number of [[ without a matching ]]. */
  unclosed: number;
  /** Number of ]] without a matching [[ (printed as written). */
  stray: number;
}

const NAME = /^[A-Za-z][A-Za-z0-9_.]*$/;

interface Parsed {
  nodes: Node[];
  issues: TemplateIssues;
}

const cache = new Map<string, Parsed>();

export function parseTemplate(src: string): Parsed {
  const hit = cache.get(src);
  if (hit) return hit;
  const names: string[] = [];
  let stray = 0;
  const root: Node[] = [];
  const stack: Node[][] = [root];
  /** Literal "[[" of each open part, to put back if it is never closed. */
  let buf = '';
  const cur = () => stack[stack.length - 1]!;
  const flush = () => {
    if (buf) cur().push({ kind: 'text', value: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '{') {
      if (src[i + 1] === '{') {
        buf += '{';
        i += 2;
        continue;
      }
      const end = src.indexOf('}', i + 1);
      const name = end > 0 ? src.slice(i + 1, end) : '';
      if (end > 0 && NAME.test(name)) {
        flush();
        cur().push({ kind: 'var', name, raw: src.slice(i, end + 1) });
        if (!names.includes(name)) names.push(name);
        i = end + 1;
        continue;
      }
      buf += c;
      i++;
      continue;
    }
    if (c === '}') {
      buf += '}';
      i += src[i + 1] === '}' ? 2 : 1;
      continue;
    }
    if (c === '[' || c === ']') {
      let n = 0;
      while (src[i + n] === c) n++;
      if (n < 2) {
        buf += c;
        i++;
        continue;
      }
      if (c === '[') {
        // Each pair opens a part; an odd one left over is literal text inside the innermost part.
        for (let k = 0; k < Math.floor(n / 2); k++) {
          flush();
          const part: Node = { kind: 'opt', children: [] };
          cur().push(part);
          stack.push(part.children);
        }
        buf += '['.repeat(n % 2);
      } else {
        // Pairs close open parts from the end of the run; what is left is literal text before them.
        const closes = Math.min(Math.floor(n / 2), stack.length - 1);
        buf += ']'.repeat(n - 2 * closes);
        if (!closes) stray++;
        for (let k = 0; k < closes; k++) {
          flush();
          stack.pop();
        }
      }
      i += n;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  const unclosed = stack.length - 1;
  // Unclosed parts: put their "[[" back and keep their content as plain text.
  const unwrap = (nodes: Node[]): Node[] =>
    nodes.flatMap((n) => (n.kind === 'opt' && isOpen(n) ? [{ kind: 'text', value: '[[' } as Node, ...unwrap(n.children)] : [n]));
  const open = new Set(stack.slice(1));
  const isOpen = (n: Extract<Node, { kind: 'opt' }>) => open.has(n.children);
  const parsed: Parsed = { nodes: unclosed ? unwrap(root) : root, issues: { names, unclosed, stray } };
  if (cache.size > 500) cache.clear();
  cache.set(src, parsed);
  return parsed;
}

/** Template problems, for editors: names used, unclosed [[ and stray ]]. */
export const templateIssues = (src: string): TemplateIssues => parseTemplate(src).issues;

const isEmpty = (v: TemplateValue) => v === false || v === null || v === '';

function renderNodes(nodes: Node[], vars: TemplateVars): { out: string; empty: boolean } {
  let out = '';
  let empty = false;
  for (const n of nodes) {
    if (n.kind === 'text') out += n.value;
    else if (n.kind === 'var') {
      if (!Object.prototype.hasOwnProperty.call(vars, n.name) || vars[n.name] === undefined) out += n.raw;
      else {
        const v = vars[n.name];
        if (isEmpty(v)) empty = true;
        else if (typeof v === 'string') out += v;
      }
    } else {
      const r = renderNodes(n.children, vars);
      if (!r.empty) out += r.out;
    }
  }
  return { out, empty };
}

/** Fill a template. Blank lines at the very start and end are dropped; everything else is kept as written. */
export function renderTemplate(src: string, vars: TemplateVars): string {
  return renderNodes(parseTemplate(src).nodes, vars).out.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*)+$/, '');
}

/** Fill a list item template; '' if an optional part made it empty or nothing is left. No trimming. */
export function renderItem(src: string, vars: TemplateVars): string {
  return renderNodes(parseTemplate(src).nodes, vars).out;
}
