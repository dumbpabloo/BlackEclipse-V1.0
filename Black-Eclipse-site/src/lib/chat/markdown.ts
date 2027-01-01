// Minimal Markdown parser for assistant chat output.
//
// The Eclipse Agent (and every chat model) answers in Markdown, but the chat
// transcript used to render `msg.content` as a raw string, so `**bold**`,
// `### Heading`, lists and fenced code showed up literally. This module turns
// that subset of Markdown into a small typed AST so the view layer
// (`components/chat/markdown.tsx`) can render real elements.
//
// It is deliberately NOT a full CommonMark implementation: no new dependency,
// small bundle, and it degrades gracefully on partial/streaming input (an
// unclosed fence or trailing `**` is just text). Supported: headings (ATX),
// fenced + indented code, blockquotes, ordered/unordered lists, horizontal
// rules, paragraphs, LaTeX mathematics (`$...$`, `$$...$$`, `\(...\)`,
// `\[...\]`), and inline bold / italic / strikethrough / inline code / links,
// plus GFM pipe tables (with alignment).

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'code'; value: string }
  | { type: 'link'; href: string; children: InlineNode[] }
  /** A formula: `$x^2$` inline, `$$...$$` as a block. */
  | { type: 'math'; value: string; display: boolean };

export type TableAlign = 'left' | 'center' | 'right' | null;

export type BlockNode =
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'math'; value: string }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: InlineNode[] }
  | { type: 'code'; language: string | null; value: string }
  | { type: 'blockquote'; children: BlockNode[] }
  | {
      type: 'list';
      ordered: boolean;
      start?: number;
      items: InlineNode[][];
      sublists?: (BlockNode[] | undefined)[];
    }
  | { type: 'table'; align: TableAlign[]; header: InlineNode[][]; rows: InlineNode[][][] }
  | { type: 'hr' };

type InlineMatch =
  | { kind: 'escape'; end: number; char: string }
  | { kind: 'math'; end: number; value: string; display: boolean }
  | { kind: 'code'; end: number; value: string }
  | { kind: 'del'; end: number; children: InlineNode[] }
  | { kind: 'emphasis'; end: number; strong: boolean; children: InlineNode[] }
  | { kind: 'link'; end: number; href: string; children: InlineNode[] };

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^ {0,3}(?:`{3,}|~{3,})\s*$/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// Models routinely write a section title as a standalone bold line
// (`**What happened**`) instead of ATX (`## What happened`). Treat a whole-line
// short bold span as a heading so the transcript still gets a heading system;
// a bold sentence inside prose is left as prose.
const BOLD_HEADING_RE = /^ {0,3}\*\*([^*\n]{1,120}?)\*\*\s*:?\s*$/;
const LEAD_BOLD_HEADING_RE = /^\*\*([^*\n]{1,50}?)\*\*([.:])?\s+(\S[\s\S]*)$/;
function cleanHeadingLabel(raw: string): string {
  return raw.trim().replace(/[.:]+$/, '').trim();
}
function standaloneBoldHeading(line: string): string | null {
  const match = line.match(BOLD_HEADING_RE);
  const text = match ? cleanHeadingLabel(match[1]) : '';
  return text || null;
}
// A paragraph that opens with a short bold section label
// (`**The one rule.** Use ...` / `**Verdict:** AMD ...`) becomes a heading plus
// the rest of the paragraph. Long bold sentences and non-punctuated emphasis
// stay prose.
function leadingBoldHeading(text: string): { label: string; rest: string } | null {
  const match = text.match(LEAD_BOLD_HEADING_RE);
  if (!match) return null;
  const raw = match[1].trim();
  if (!match[2] && !/[.:]$/.test(raw)) return null;
  if (/[!?]$/.test(raw)) return null;
  const label = cleanHeadingLabel(raw);
  if (!label || label.split(/\s+/).length > 6) return null;
  return { label, rest: match[3] };
}
const UL_RE = /^ {0,3}[-*+][ \t]+(.*)$/;
const OL_RE = /^ {0,3}(\d{1,9})[.)][ \t]+(.*)$/;
const INDENTED_LIST_RE = /^(?: {2,}|\t)(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const INDENTED_CONT_RE = /^(?: {2,}|\t)(\S.*)$/;

function leadingIndentWidth(line: string): number {
  let width = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === ' ') width += 1;
    else if (line[i] === '\t') width += 2;
    else break;
  }
  return width;
}

function dedentLines(lines: string[]): string {
  let minIndent = Infinity;
  for (const l of lines) {
    if (!l.trim()) continue;
    minIndent = Math.min(minIndent, leadingIndentWidth(l));
  }
  if (!Number.isFinite(minIndent) || minIndent <= 0) return lines.join('\n');
  return lines
    .map((l) => {
      let remaining = minIndent;
      let idx = 0;
      while (idx < l.length && remaining > 0) {
        if (l[idx] === ' ') {
          remaining -= 1;
          idx += 1;
        } else if (l[idx] === '\t') {
          remaining -= 2;
          idx += 1;
        } else {
          break;
        }
      }
      return l.slice(idx);
    })
    .join('\n');
}
const BLOCKQUOTE_RE = /^ {0,3}>[ \t]?(.*)$/;
const TABLE_DELIM_CELL_RE = /^:?-{1,}:?$/;
// Display mathematics opens a block even when the previous line was prose with
// no blank line between them (`**Return definition**\n$$r_t = ...$$`).
const DISPLAY_MATH_START_RE = /^ {0,3}(?:\$\$|\\\[)/;
const LATEX_MATH_ENV_NAMES =
  'equation\\*?|align\\*?|aligned|gather\\*?|multline\\*?|cases|dcases|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|array|split';
const LATEX_ENV_START_RE = new RegExp(`^ {0,3}\\\\begin\\{(${LATEX_MATH_ENV_NAMES})\\}`);

const INLINE_MATH_WORDS = new Set([
  'sin', 'cos', 'tan', 'csc', 'sec', 'cot', 'sinh', 'cosh', 'tanh',
  'asin', 'acos', 'atan', 'arcsin', 'arccos', 'arctan', 'exp', 'log', 'ln',
  'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'lcm',
  'mod', 'arg', 'var', 'cov', 'std', 'avg', 'sum', 'abs', 'sqrt', 'sgn', 'mod',
  'pr', 're', 'im', 'tr', 'rank', 'span', 'diag', 'dom', 'ran', 'for', 'and',
]);

function looksLikeInlineMath(value: string): boolean {
  // Never treat pure currency amounts or currency-prose bridges as math.
  if (/^\d[\d,.]*(?:\s*(?:[KMBT]|bn|mn|m|k|b|t|million|billion|trillion))?$/i.test(value)) {
    return false;
  }
  if (/^\d[\d,.]*\s+[A-Za-z]{2,}\b/.test(value)) {
    return false;
  }
  // Explicit LaTeX / mathematical operators always count as math.
  if (/[\\^_{}=+<>~±×÷≤≥≠≈∞∑∫∏√∂∇∈∉⊂⊆∪∩∀∃→←↔⇒⇔]/.test(value)) {
    return true;
  }
  // Single non-digit symbol (`$x$`, `$y$`, `$α$`).
  if (/^[^\d\s]$/.test(value)) {
    return true;
  }
  // Compact algebraic term (`$2x$`, `$3y$`, `$-x$`, `$-2x$`).
  if (!/\s/.test(value) && /^-?(?:\d+[A-Za-z][A-Za-z0-9']*|[A-Za-z][A-Za-z0-9']*|\d+)$/.test(value)) {
    if (/^\d[\d,.]*[KMBT]$/i.test(value)) return false;
    // Bare positive number already filtered above; signed number like `$-5$` or variable `$-x$` passes.
    if (/^-\d+$/.test(value) || /[A-Za-z]/.test(value)) return true;
  }
  // Function notation (`$f(x)$`, `$f'(x)$`, `$g(x, y)$`, `$P(A|B)$`, `$sin(x)$`).
  if (/^[A-Za-z][A-Za-z0-9']*\s*\([^()]+\)$/.test(value)) {
    return true;
  }
  // Tuples / intervals (`$(x, y)$`, `$[a, b]$`, `$(0, 1]$`).
  if (/^[(\[][^()\[\]]+,[^()\[\]]+[)\]]$/.test(value)) {
    return true;
  }
  // Absolute value / norm (`$|x|$`, `$|x - a|$`).
  if (/^\|[^|]+\|$/.test(value)) {
    return true;
  }
  // Factorial (`$n!$`, `$(n - 1)!$`).
  if (/^[A-Za-z0-9()\s+-]+\!$/.test(value)) {
    return true;
  }
  // Arithmetic / algebraic expressions using `-`, `*`, `/`, or adjacent parens
  // (`$2x - 3$`, `$x - y$`, `$a / b$`, `$(x - 1)(x - 2)$`, `$sin(x) / x$`).
  // Require operators not to dangle at the edges so currency ranges like
  // `$50 - $x` are never misread as math.
  if (/(?:[-*/]|\)\s*\()/.test(value) && !/^[*/]|[-*/]$/.test(value)) {
    const words = value.match(/[A-Za-z]{3,}/g) ?? [];
    const proseWords = words.filter((w) => !INLINE_MATH_WORDS.has(w.toLowerCase()));
    if (proseWords.length === 0) {
      return true;
    }
  }
  return false;
}

function isTableDelimiterRow(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => TABLE_DELIM_CELL_RE.test(cell));
}

// Splits a pipe-table row, honouring `\|` escapes. Leading/trailing empty cells
// from the boundary pipes are dropped; the `|---|---|` form relies on that.
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function tableAlign(cell: string): TableAlign {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return null;
}

// GFM autolinks (`<https://…>`, `<mailto:…>`) and bare URLs. Models frequently
// answer with a raw URL — or a list of them — instead of `[label](url)`, and
// without this the transcript showed dead text that could not be opened.
const ANGLE_AUTOLINK_RE = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i;
const BARE_URL_RE = /^(?:https?:\/\/[^\s/<>"'`]|www\.[^\s/<>"'`])[^\s<>"'`]*/i;
const URL_TRAILING_PUNCT_RE = /[.,;:!?'"*_~]+$/;

/** Trim the prose punctuation a bare URL picks up, keeping balanced brackets. */
function trimUrlTail(raw: string): string {
  let url = raw.replace(URL_TRAILING_PUNCT_RE, '');
  // `…/Foo_(bar)` keeps its final `)`, but `see (https://x.com/a)` must not.
  for (const [close, open] of [
    [')', '('],
    [']', '['],
  ] as const) {
    while (url.endsWith(close)) {
      const closes = url.split(close).length - 1;
      const opens = url.split(open).length - 1;
      if (closes <= opens) break;
      url = url.slice(0, -1);
    }
  }
  return url;
}

// A scheme-less host in `[label](host/path)` is an absolute web target, not an
// app-relative route, so it must open externally instead of 404ing in-app.
const DOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]|$)/i;

function isSafeHref(href: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href);
  return !scheme || /^(?:https?|mailto)$/i.test(scheme[1]);
}

function normalizeHref(dest: string): string {
  if (/^www\./i.test(dest)) return `https://${dest}`;
  if (!/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(dest) && DOMAIN_RE.test(dest)) {
    return `https://${dest}`;
  }
  return dest;
}

// Reads a link destination `(…)`, balancing nested parentheses so a URL such
// as `https://en.wikipedia.org/wiki/Foo_(bar)` keeps its closing bracket.
function findLinkDestinationEnd(src: string, openParen: number): number {
  let depth = 1;
  for (let i = openParen + 1; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Finds the closing delimiter of an inline span starting at `open`, skipping
// backtick runs so `**a `code` b**` nests correctly. Returns -1 when
// unterminated, letting the caller leave the marker as literal text — which is
// what partial streaming output needs.
function findClose(src: string, delimiter: string, open: number): number {
  let i = open + delimiter.length;
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2;
      continue;
    }
    if (src[i] === '`') {
      const run = src.slice(i).match(/^`+/)![0].length;
      const close = src.indexOf('`'.repeat(run), i + run);
      if (close === -1) return -1;
      i = close + run;
      continue;
    }
    if (src.startsWith(delimiter, i)) return i;
    i += 1;
  }
  return -1;
}

function matchDelimiterRun(src: string, open: number, ch: string): InlineMatch | null {
  let run = 1;
  while (src[open + run] === ch) run += 1;
  const delimiter = ch.repeat(run);
  const close = findClose(src, delimiter, open);
  if (close === -1) return null;
  const inner = src.slice(open + run, close);
  if (!inner.trim()) return null;
  return {
    kind: 'emphasis',
    end: close + run,
    strong: run >= 2,
    children: parseInline(inner),
  };
}

// Code spans bind tighter than emphasis, so callers match them first. Returns
// null when the run at `open` must be treated as plain text.
function matchInlineAt(src: string, open: number): InlineMatch | null {
  const ch = src[open];

  if (ch === '\\') {
    const next = src[open + 1];
    // The alternate LaTeX delimiters `\(...\)` / `\[...\]` appear in model
    // output often enough to recognise; `\[...\]` is display mathematics.
    const closer = next === '(' ? '\\)' : next === '[' ? '\\]' : null;
    if (closer) {
      const close = src.indexOf(closer, open + 2);
      if (close === -1) return null;
      const value = src.slice(open + 2, close).trim();
      if (!value) return null;
      return { kind: 'math', end: close + 2, value, display: next === '[' };
    }
    if (next && '\\`*_~[]()$'.includes(next)) {
      return { kind: 'escape', end: open + 2, char: next };
    }
    return null;
  }

  // Display mathematics inside a line: `$$ ... $$`. It is not money, but the
  // span may not be left unclosed (streaming output keeps the source as text).
  if (ch === '$' && src[open + 1] === '$') {
    const close = src.indexOf('$$', open + 2);
    if (close === -1) return null;
    const value = src.slice(open + 2, close).trim();
    if (!value) return null;
    return { kind: 'math', end: close + 2, value, display: true };
  }

  // A formula: `$x^2$`. Money must stay money, so a `$...$` span only counts
  // as a formula when it LOOKS like one: it carries a LaTeX operator (`\`, `^`,
  // `_`, `{`, `}`, `=`, `+`, `<`, `>`), is a single non-digit symbol (`$x$`,
  // `$\mu$`), or is a compact term mixing digits and letters (`$2x$`). The
  // opening `$` may not follow a word character or a digit (`US$100`, `1$`),
  // the span may not break over a line, and the closing `$` may not be followed
  // by a digit (`$100`). Surrounding whitespace is trimmed (`$ x $` is a
  // formula), but a money-shaped span (`$ 100 $`, `$5 and $10`) is not.
  if (ch === '$' && src[open + 1] !== '$') {
    const before = open > 0 ? src[open - 1] : '';
    if (before && /[A-Za-z0-9]/.test(before)) return null;
    const close = src.indexOf('$', open + 1);
    if (close === -1) return null;
    const raw = src.slice(open + 1, close);
    if (!raw || /\n/.test(raw)) return null;
    const value = raw.trim();
    if (!value) return null;
    const after = src[close + 1] ?? '';
    if (/\d/.test(after)) return null;
    if (!looksLikeInlineMath(value)) {
      return null;
    }
    return { kind: 'math', end: close + 1, value, display: false };
  }

  if (ch === '`') {
    const run = src.slice(open).match(/^`+/)![0];
    const close = src.indexOf(run, open + run.length);
    if (close === -1) return null;
    // Per CommonMark, newlines inside a span collapse into spaces.
    const value = src.slice(open + run.length, close).replace(/\n/g, ' ');
    return { kind: 'code', end: close + run.length, value };
  }

  if (ch === '<') {
    const auto = ANGLE_AUTOLINK_RE.exec(src.slice(open));
    if (!auto) return null;
    const href = auto[1];
    return {
      kind: 'link',
      end: open + auto[0].length,
      href,
      children: [{ type: 'text', value: href.replace(/^mailto:/i, '') }],
    };
  }

  // A bare URL is only a link when it starts at a word boundary, so text such
  // as `foohttps://…` is never silently turned into a link.
  if (ch === 'h' || ch === 'H' || ch === 'w' || ch === 'W') {
    const isHttp = (ch === 'h' || ch === 'H') && /^https?:\/\//i.test(src.slice(open, open + 8));
    const isWww = (ch === 'w' || ch === 'W') && /^www\./i.test(src.slice(open, open + 4));
    if (isHttp || isWww) {
      const before = open > 0 ? src[open - 1] : '';
      const atBoundary = !before || !/[A-Za-z0-9@._\-/]/.test(before);
      if (atBoundary) {
        const raw = BARE_URL_RE.exec(src.slice(open))?.[0];
        const display = raw ? trimUrlTail(raw) : '';
        if (display.length > 0 && display !== 'www.') {
          return {
            kind: 'link',
            end: open + display.length,
            href: isWww ? `https://${display}` : display,
            children: [{ type: 'text', value: display }],
          };
        }
      }
    }
  }

  if (ch === '[') {
    const labelEnd = findClose(src, ']', open);
    if (labelEnd === -1 || src[labelEnd + 1] !== '(') return null;
    const destEnd = findLinkDestinationEnd(src, labelEnd + 1);
    if (destEnd === -1) return null;
    let dest = src.slice(labelEnd + 2, destEnd).trim();
    // CommonMark allows a title after the destination: `[x](url "Title")`.
    const titled = /^(\S+)\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/.exec(dest);
    if (titled) dest = titled[1];
    dest = dest.replace(/^<|>$/g, '');
    if (!dest || /\s/.test(dest)) return null;
    if (!isSafeHref(dest)) return null;
    const href = normalizeHref(dest);
    return {
      kind: 'link',
      end: destEnd + 1,
      href,
      children: parseInline(src.slice(open + 1, labelEnd)),
    };
  }

  if (ch === '~' && src[open + 1] === '~') {
    const close = findClose(src, '~~', open);
    if (close === -1) return null;
    return {
      kind: 'del',
      end: close + 2,
      children: parseInline(src.slice(open + 2, close)),
    };
  }

  if (ch === '*' || ch === '_') return matchDelimiterRun(src, open, ch);

  return null;
}

export function parseInline(src: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buffer = '';
  let i = 0;

  const pushText = (value: string) => {
    const last = nodes[nodes.length - 1];
    if (last && last.type === 'text') {
      last.value += value;
    } else {
      nodes.push({ type: 'text', value });
    }
  };

  const flush = () => {
    if (buffer) {
      pushText(buffer);
      buffer = '';
    }
  };

  while (i < src.length) {
    const match = matchInlineAt(src, i);
    if (!match) {
      buffer += src[i];
      i += 1;
      continue;
    }

    flush();

    switch (match.kind) {
      case 'escape':
        pushText(match.char);
        break;
      case 'code':
        nodes.push({ type: 'code', value: match.value });
        break;
      case 'math':
        nodes.push({ type: 'math', value: match.value, display: match.display });
        break;
      case 'del':
        nodes.push({ type: 'del', children: match.children });
        break;
      case 'emphasis':
        nodes.push({
          type: match.strong ? 'strong' : 'em',
          children: match.children,
        });
        break;
      case 'link':
        nodes.push({ type: 'link', href: match.href, children: match.children });
        break;
    }

    i = match.end;
  }

  flush();
  return nodes;
}

// Reads a display formula beginning at `start` (`$$`, `\[`, or `\begin{...}`),
// on one line or across several. Returns null when the closing delimiter never
// appears, so an in-progress stream leaves the source visible rather than
// swallowing the rest. Preserves any trailing prose on the closing line.
function readDisplayMath(
  lines: string[],
  start: number,
): { value: string; next: number; trailing?: string } | null {
  const line = lines[start];
  const envMatch = line.match(LATEX_ENV_START_RE);
  if (envMatch) {
    const envName = envMatch[1];
    const closeToken = `\\end{${envName}}`;
    const at = line.indexOf(`\\begin{${envName}}`);
    const sameEnd = line.indexOf(closeToken, at + envName.length + 8);
    if (sameEnd !== -1) {
      const endPos = sameEnd + closeToken.length;
      const value = line.slice(at, endPos).trim();
      const trailing = line.slice(endPos).trim();
      return value ? { value, next: start + 1, trailing: trailing || undefined } : null;
    }
    const body = [line.slice(at)];
    for (let i = start + 1; i < lines.length; i += 1) {
      const end = lines[i].indexOf(closeToken);
      if (end !== -1) {
        const endPos = end + closeToken.length;
        body.push(lines[i].slice(0, endPos));
        const value = body.join('\n').trim();
        const trailing = lines[i].slice(endPos).trim();
        return value ? { value, next: i + 1, trailing: trailing || undefined } : null;
      }
      body.push(lines[i]);
    }
    return null;
  }

  const open = line.trimStart().startsWith('$$') ? '$$' : '\\[';
  const close = open === '$$' ? '$$' : '\\]';
  const at = line.indexOf(open);
  const rest = line.slice(at + open.length);
  const sameLine = rest.indexOf(close);
  if (sameLine !== -1) {
    const value = rest.slice(0, sameLine).trim();
    const trailing = rest.slice(sameLine + close.length).trim();
    return value ? { value, next: start + 1, trailing: trailing || undefined } : null;
  }

  const body = [rest];
  for (let i = start + 1; i < lines.length; i += 1) {
    const end = lines[i].indexOf(close);
    if (end !== -1) {
      body.push(lines[i].slice(0, end));
      const value = body.join('\n').trim();
      const trailing = lines[i].slice(end + close.length).trim();
      return value ? { value, next: i + 1, trailing: trailing || undefined } : null;
    }
    body.push(lines[i]);
  }
  return null;
}

export function parseMarkdown(src: string, promoteBoldHeadings = true): BlockNode[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = line.match(FENCE_RE);
    if (fence) {
      const language = fence[2] || null;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      // Skip the closing fence when present; leave an unterminated fence open
      // so streaming output still renders as a code block, not literal text.
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', language, value: body.join('\n') });
      continue;
    }

    // A display formula: `$$ ... $$`, `\[ ... \]`, or `\begin{align}...\end{align}`,
    // on one line or across several. Like a fence, it opens a block even when the
    // preceding prose line had no blank line after it.
    if (DISPLAY_MATH_START_RE.test(line) || LATEX_ENV_START_RE.test(line)) {
      const math = readDisplayMath(lines, i);
      if (math) {
        blocks.push({ type: 'math', value: math.value });
        if (math.trailing) {
          blocks.push({ type: 'paragraph', children: parseInline(math.trailing) });
        }
        i = math.next;
        continue;
      }
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        children: parseInline(heading[2]),
      });
      i += 1;
      continue;
    }

    const boldHeading = promoteBoldHeadings ? standaloneBoldHeading(line) : null;
    if (boldHeading) {
      blocks.push({ type: 'heading', level: 3, children: parseInline(boldHeading) });
      i += 1;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && (BLOCKQUOTE_RE.test(lines[i]) || !lines[i].trim())) {
        const m = lines[i].match(BLOCKQUOTE_RE);
        quoted.push(m ? m[1] : '');
        i += 1;
      }
      blocks.push({ type: 'blockquote', children: parseMarkdown(quoted.join('\n'), false) });
      continue;
    }

    // GFM pipe table: a header row followed by a `---|:---:` delimiter row.
    if (line.includes('|') && i + 1 < lines.length && isTableDelimiterRow(lines[i + 1])) {
      const align = splitTableRow(lines[i + 1]).map(tableAlign);
      const header = splitTableRow(line).map(parseInline);
      const rows: InlineNode[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]).map(parseInline));
        i += 1;
      }
      blocks.push({ type: 'table', align, header, rows });
      continue;
    }

    const ulFirst = line.match(UL_RE);
    const olFirst = line.match(OL_RE);
    if (ulFirst || olFirst) {
      const ordered = Boolean(olFirst);
      const baseIndent = leadingIndentWidth(line);
      const firstStart = olFirst ? Number(olFirst[1]) : 1;
      const items: InlineNode[][] = [];
      const sublists: (BlockNode[] | undefined)[] = [];
      let hasSublists = false;

      while (i < lines.length) {
        if (leadingIndentWidth(lines[i]) !== baseIndent) break;
        const m = ordered ? lines[i].match(OL_RE) : lines[i].match(UL_RE);
        if (!m) break;
        let itemText = ordered ? m[2] : m[1];
        i += 1;

        const nestedLines: string[] = [];
        while (i < lines.length && lines[i].trim()) {
          const lineIndent = leadingIndentWidth(lines[i]);
          if (lineIndent <= baseIndent) break;
          if (nestedLines.length > 0) {
            if (INDENTED_CONT_RE.test(lines[i])) {
              nestedLines.push(lines[i]);
              i += 1;
              continue;
            }
            break;
          }
          if (INDENTED_LIST_RE.test(lines[i])) {
            nestedLines.push(lines[i]);
            i += 1;
            continue;
          }
          const cont = lines[i].match(INDENTED_CONT_RE);
          if (cont && !isBlockStart(lines[i], false)) {
            itemText = `${itemText} ${cont[1]}`;
            i += 1;
            continue;
          }
          break;
        }

        items.push(parseInline(itemText));
        if (nestedLines.length > 0) {
          hasSublists = true;
          sublists.push(parseMarkdown(dedentLines(nestedLines), false));
        } else {
          sublists.push(undefined);
        }
      }

      const listBlock: Extract<BlockNode, { type: 'list' }> = {
        type: 'list',
        ordered,
        items,
      };
      if (ordered && Number.isFinite(firstStart) && firstStart > 1) {
        listBlock.start = firstStart;
      }
      if (hasSublists) {
        listBlock.sublists = sublists;
      }
      blocks.push(listBlock);
      continue;
    }

    // Paragraph: consume until a blank line or the start of another block.
    // Display math only breaks the paragraph when it actually closes; an
    // unclosed `$$` in a stream stays visible as text.
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i, promoteBoldHeadings)) {
      para.push(lines[i]);
      i += 1;
    }
    if (para.length === 0) {
      // Defensive: never loop forever if a future branch forgets to consume.
      i += 1;
      continue;
    }
    const joinedPara = para.join('\n');
    const leadHeading = promoteBoldHeadings ? leadingBoldHeading(joinedPara) : null;
    if (leadHeading) {
      blocks.push({ type: 'heading', level: 3, children: parseInline(leadHeading.label) });
      blocks.push({ type: 'paragraph', children: parseInline(leadHeading.rest) });
    } else {
      blocks.push({ type: 'paragraph', children: parseInline(joinedPara) });
    }
  }

  return blocks;
}

// ── Incremental parsing for a streaming turn ────────────────────────────────
//
// A streaming answer grows one delta at a time and the render layer re-renders
// several times a second. Re-parsing the WHOLE document every time is O(n) per
// frame (O(n²) over the turn) and, worse, hands React a brand-new object for
// every block, so no block can ever be skipped.
//
// `parseMarkdownIncremental` parses only the part after the last STABLE block
// boundary (a blank line that no open fence / display-math / blockquote spans)
// and returns the earlier blocks by identity. The renderer memoizes each block,
// so already-written prose is neither re-parsed nor re-diffed.
//
// It is pure and always agrees with `parseMarkdown` on the same input; a test
// compares the two over growing documents (fences, tables, blockquotes, math).

export interface MarkdownParseCache {
  /** The exact source prefix the cached `blocks` were parsed from. */
  prefix: string;
  /** `prefix.length` (kept separately so the compare is a length check first). */
  cut: number;
  /** Blocks produced for `prefix`, in order. */
  blocks: BlockNode[];
}

/** The cache to keep, plus every block for the current source (incl. the tail). */
export interface MarkdownStreamParse {
  cache: MarkdownParseCache;
  blocks: BlockNode[];
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_ANY_CLOSE_RE = /^ {0,3}(?:`{3,}|~{3,})\s*$/;

/**
 * The length of the longest prefix of `src` that ends on a block boundary.
 *
 * A boundary is a blank line (the next character is the start of a new block)
 * that is NOT inside a fenced code block or display mathematics, and that does
 * not fall inside a blockquote that continues on the next non-blank line (this
 * parser lets a blockquote absorb blank lines).
 *
 * Conservative by design: whenever the state is ambiguous the answer is an
 * earlier (or zero) cut, which only costs caching, never correctness.
 */
export function stableBoundary(src: string): number {
  const candidates: number[] = [];
  let inFence = false;
  let mathOpen = false;
  let openEnv: string | null = null;
  let candidateBeforeFence = 0;
  let prevNonBlank = '';
  let i = 0;

  while (i < src.length) {
    const nl = src.indexOf('\n', i);
    const end = nl === -1 ? src.length : nl;
    const line = src.slice(i, end);
    const trimmed = line.trim();

    if (inFence) {
      if (FENCE_ANY_CLOSE_RE.test(line)) inFence = false;
    } else if (FENCE_OPEN_RE.test(line)) {
      inFence = true;
      candidateBeforeFence = candidates.length ? candidates[candidates.length - 1] : 0;
    } else if (openEnv) {
      if (trimmed.includes(`\\end{${openEnv}}`)) openEnv = null;
    } else if (mathOpen) {
      if (trimmed.includes('$$') || trimmed.includes('\\]')) mathOpen = false;
    } else if (LATEX_ENV_START_RE.test(line)) {
      const envMatch = line.match(LATEX_ENV_START_RE);
      if (envMatch && !trimmed.includes(`\\end{${envMatch[1]}}`)) {
        openEnv = envMatch[1];
      }
    } else if (/^ {0,3}(?:\$\$|\\\[)/.test(line)) {
      // A one-line $$...$$ / \[...\] closes on itself; anything else stays open.
      const rest = line.replace(/^ {0,3}(?:\$\$|\\\[)/, '');
      mathOpen = !(rest.includes('$$') || rest.includes('\\]'));
    }

    if (nl === -1) break;

    // A blank line whose previous line was prose is a candidate boundary.
    if (!inFence && !mathOpen && !openEnv && trimmed === '' && prevNonBlank !== '') {
      candidates.push(nl + 1);
    } else if (!inFence && !mathOpen && !openEnv && trimmed !== '') {
      prevNonBlank = line;
    }

    i = nl + 1;
  }

  // An unterminated fence is still being written: everything after the last
  // boundary before it is unstable.
  if (inFence) return candidateBeforeFence;

  // Newest candidate that a blockquote does not continue across.
  for (let c = candidates.length - 1; c >= 0; c -= 1) {
    const at = candidates[c];
    const before = lastNonBlankLine(src.slice(0, at));
    const after = firstNonBlankLine(src.slice(at));
    if (!(BLOCKQUOTE_RE.test(before) && BLOCKQUOTE_RE.test(after))) return at;
  }
  return 0;
}

function lastNonBlankLine(text: string): string {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim()) return lines[i];
  }
  return '';
}

function firstNonBlankLine(text: string): string {
  for (const line of text.split('\n')) {
    if (line.trim()) return line;
  }
  return '';
}

/**
 * Parse a growing document in time proportional to what was added.
 *
 * `prev` is the previous result's cache (or `null`). When the new source still
 * starts with the cached prefix, only the tail after the cached boundary is
 * parsed and the earlier blocks are returned by identity — so a memoized render
 * skips them. Any mismatch (edited/rewritten text) falls back to one full parse,
 * which is always correct.
 */
export function parseMarkdownStream(
  prev: MarkdownParseCache | null,
  source: string,
): MarkdownStreamParse {
  const cut = stableBoundary(source);
  let cache: MarkdownParseCache;
  if (prev && cut >= prev.cut && source.startsWith(prev.prefix)) {
    cache = cut === prev.cut
      ? prev
      : {
          prefix: source.slice(0, cut),
          cut,
          // The segment that just became stable is complete blocks; parse it on
          // its own so the blocks cached earlier keep their identity.
          blocks: prev.blocks.concat(parseMarkdown(source.slice(prev.cut, cut))),
        };
  } else {
    cache = { prefix: source.slice(0, cut), cut, blocks: parseMarkdown(source.slice(0, cut)) };
  }
  if (cache.cut === source.length) return { cache, blocks: cache.blocks };
  return { cache, blocks: cache.blocks.concat(parseMarkdown(source.slice(cache.cut))) };
}

export function isBlockStart(line: string, promoteBoldHeadings = true): boolean {
  return (
    FENCE_RE.test(line) ||
    DISPLAY_MATH_START_RE.test(line) ||
    LATEX_ENV_START_RE.test(line) ||
    HEADING_RE.test(line) ||
    (promoteBoldHeadings && standaloneBoldHeading(line) !== null) ||
    HR_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  );
}

function startsBlock(lines: string[], i: number, promoteBoldHeadings = true): boolean {
  const line = lines[i];
  if (DISPLAY_MATH_START_RE.test(line) || LATEX_ENV_START_RE.test(line)) {
    return readDisplayMath(lines, i) !== null;
  }
  return isBlockStart(line, promoteBoldHeadings);
}

/** Flatten inline nodes back to plain text (for copy actions). */
export function inlineText(nodes: InlineNode[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
        case 'code':
          return n.value;
        case 'math':
          // A formula reads as its source in plain text (PDF, CSV, copy).
          return n.value;
        default:
          return inlineText(n.children);
      }
    })
    .join('');
}

/** Serialize a parsed table to TSV so a paste into a spreadsheet stays aligned. */
export function tableToTsv(header: InlineNode[][], rows: InlineNode[][][]): string {
  const line = (cells: InlineNode[][]) => cells.map((c) => inlineText(c)).join('\t');
  return [line(header), ...rows.map(line)].join('\n');
}

// ── Financial presentation helpers (pure; the view layer styles with them) ───
// These never invent data. They only recognise what the model actually wrote:
// numeric cells, explicit "unavailable" markers, and source/reference sections.

/**
 * A cell that reads as a number, so it can be right-aligned like a financial
 * table. Accepts thousands separators, currency symbols, signs, percent and
 * magnitude suffixes, and parenthesised negatives — but never a bare word (so
 * a ticker like `AAPL` is NOT treated as numeric).
 */
const NUMERIC_CELL_RE = /^[($€£¥]?\s*[+-]?\d[\d,]*(?:\.\d+)?\s*(?:%|[KMBT])?\)?$/i;
export function isNumericText(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return NUMERIC_CELL_RE.test(t);
}

/** A negative value: leading minus or accounting-style parentheses. */
export function isNegativeValue(text: string): boolean {
  const t = text.trim();
  return /^\(.*\)$/.test(t) || /^[($€£¥]?\s*-/.test(t);
}

/**
 * Markers the agent/backend use for data that is genuinely not available. They
 * are rendered distinctly so "we don't have this" never looks like a value.
 */
const UNAVAILABLE_RE = /^(unavailable|n\/?a|not available|—|-{2,}|null|nil|unknown)$/i;
export function isUnavailableText(text: string): boolean {
  return UNAVAILABLE_RE.test(text.trim());
}

/** Heading text that introduces a list of sources / references / citations. */
const SOURCE_HEADING_RE = /^(sources?|references?|citations?|further reading|see also)\b/i;
export function isSourceHeading(text: string): boolean {
  return SOURCE_HEADING_RE.test(text.trim());
}

/**
 * Visual hierarchy for a Markdown heading. Compact chat (the floating dock)
 * still needs distinct heading levels — collapsing every level to one body-size
 * class made headings indistinguishable from prose.
 */
/**
 * The type scale of a heading, WITHOUT vertical margins. Use this when a
 * heading sits inside a structured block header/flex row where margin would
 * push the title out of alignment with its icon, badge or source line.
 */
export function headingTypeClass(level: number, compact: boolean): string {
  if (compact) {
    return level === 1
      ? 'text-[18px] font-semibold'
      : level === 2
        ? 'text-[16px] font-semibold'
        : level === 3
          ? 'text-[14.5px] font-semibold'
          : 'text-[13.5px] font-semibold';
  }
  return level === 1
    ? 'text-2xl md:text-[28px] font-semibold'
    : level === 2
      ? 'text-xl md:text-[22px] font-semibold'
      : level === 3
        ? 'text-[17px] md:text-[18px] font-semibold'
        : level === 4
          ? 'text-[15px] md:text-[16px] font-semibold'
          : 'text-[14px] font-semibold';
}

/** Heading type scale plus vertical rhythm for Markdown documents. */
export function headingSizeClass(level: number, compact: boolean): string {
  if (compact) {
    const spacing =
      level === 1
        ? 'mt-3 pt-1.5'
        : level === 2
          ? 'mt-2.5 pt-1'
          : level === 3
            ? 'mt-2 pt-0.5'
            : 'mt-1.5';
    return `${headingTypeClass(level, compact)} ${spacing}`;
  }
  // Top padding creates real visual separation above a heading even inside a
  // `space-y-*` container (whose `margin-top` would otherwise flatten `mt-2`),
  // so headings group visually with the section they introduce.
  const spacing =
    level === 1
      ? 'mt-3 pt-3'
      : level === 2
        ? 'mt-2 pt-2.5'
        : level === 3
          ? 'mt-1.5 pt-1.5'
          : 'mt-1.5 pt-1';
  return `${headingTypeClass(level, compact)} ${spacing}`;
}

/** The display host of a URL, e.g. `https://www.sec.gov/x` → `sec.gov`. */
export function extractHost(href: string): string | null {
  try {
    const h = new URL(href).hostname.replace(/^www\./, '');
    return h || null;
  } catch {
    return null;
  }
}

/** Collect every link node in an inline tree (for source-list rendering). */
export function collectLinks(nodes: InlineNode[]): { href: string; label: string }[] {
  const out: { href: string; label: string }[] = [];
  const walk = (list: InlineNode[]) => {
    for (const n of list) {
      if (n.type === 'link') out.push({ href: n.href, label: inlineText(n.children) });
      else if ('children' in n) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

// Separators a model may put between links on one line ("a · b", "a | b").
const LINK_ONLY_SEPARATOR_RE = /^[\s·•|,;/&+\-–—]*$/;
const PURE_URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;

/** True when an inline-code span is literally just a web address. */
export function isUrlText(text: string): boolean {
  return PURE_URL_RE.test(text.trim());
}

/**
 * True when an inline tree is nothing but link destinations (and separators).
 * Such a paragraph/list item is rendered as clickable cards instead of prose —
 * a bare URL line in an answer should be an obvious place to click.
 */
export function isLinkOnly(nodes: InlineNode[]): boolean {
  let links = 0;
  for (const n of nodes) {
    if (n.type === 'link') {
      if (!inlineText(n.children).trim()) return false;
      links += 1;
      continue;
    }
    if (n.type === 'text' && LINK_ONLY_SEPARATOR_RE.test(n.value)) continue;
    return false;
  }
  return links > 0;
}

export { splitTableRow };
