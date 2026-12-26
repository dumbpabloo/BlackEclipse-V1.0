// Structured HTML loading for remote, untrusted pages.
//
// Backed by node-html-parser (css-select 7 + domutils 4, no unpatched
// domutils/htmlparser2 advisory chain). A minimal cheerio-compatible selection
// API keeps every extraction call site unchanged, while `isSafeHtmlInput`
// still size/depth/tag-caps every document before parsing.
import { parse, type HTMLElement } from "node-html-parser";

export type SafeHtmlOptions = { xmlMode?: boolean };

/** Hard caps well below anything a real calendar / filing / search page needs. */
export const MAX_HTML_CHARS = 4_000_000;
export const MAX_HTML_DEPTH = 256;
export const MAX_HTML_TAGS = 150_000;

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function tagNameAt(html: string, start: number): { name: string; end: number } | null {
  let i = start + 1;
  let closing = false;
  if (html[i] === "/") {
    closing = true;
    i += 1;
  }
  const nameStart = i;
  while (i < html.length) {
    const c = html.charCodeAt(i);
    const isName =
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      c === 45 ||
      c === 58 ||
      c === 95;
    if (!isName) break;
    i += 1;
  }
  if (i === nameStart) return null;
  const name = html.slice(nameStart, i).toLowerCase();
  // Find the end of the tag, skipping quoted attribute values.
  let quote = "";
  while (i < html.length) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return { name: closing ? `/${name}` : name, end: i };
    }
    i += 1;
  }
  return { name: closing ? `/${name}` : name, end: html.length - 1 };
}

/** True when the document stays inside the size, depth and tag-count caps. */
export function isSafeHtmlInput(html: string, options?: SafeHtmlOptions): boolean {
  if (typeof html !== "string") return false;
  if (html.length > MAX_HTML_CHARS) return false;
  const xmlMode = options?.xmlMode === true;
  let depth = 0;
  let tags = 0;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    const next = html[lt + 1];
    if (!next || next === "!" || next === "?" || next === "<") {
      i = lt + 1;
      continue;
    }
    const parsed = tagNameAt(html, lt);
    if (!parsed) {
      i = lt + 1;
      continue;
    }
    tags += 1;
    if (tags > MAX_HTML_TAGS) return false;
    const { name, end } = parsed;
    if (name.startsWith("/")) {
      depth = Math.max(0, depth - 1);
    } else {
      const selfClosing = html[end - 1] === "/";
      const skipDepth = selfClosing || (!xmlMode && VOID_ELEMENTS.has(name));
      if (!skipDepth) {
        depth += 1;
        if (depth > MAX_HTML_DEPTH) return false;
      }
    }
    i = end + 1;
  }
  return true;
}

export interface MappedCollection<T> {
  get(): T[];
}

export interface Selection {
  readonly length: number;
  each(callback: (index: number, element: HTMLElement) => void): Selection;
  find(selector: string): Selection;
  filter(selector: string): Selection;
  first(): Selection;
  eq(index: number): Selection;
  slice(start: number, end?: number): Selection;
  next(selector?: string): Selection;
  nextUntil(selector: string): Selection;
  closest(selector: string): Selection;
  map<T>(callback: (index: number, element: HTMLElement) => T): MappedCollection<T>;
  attr(name: string): string | undefined;
  text(): string;
  remove(): Selection;
}

export interface SafeDocument {
  (selector: string | HTMLElement): Selection;
  root(): Selection;
}

function toSelection(nodes: HTMLElement[]): Selection {
  const unique = [...new Set(nodes)];
  const selection: Selection = {
    get length() {
      return unique.length;
    },
    each(callback) {
      for (let i = 0; i < unique.length; i += 1) callback(i, unique[i]);
      return selection;
    },
    find(selector) {
      const found: HTMLElement[] = [];
      for (const node of unique) found.push(...node.querySelectorAll(selector));
      return toSelection(found);
    },
    filter(selector) {
      return toSelection(unique.filter((node) => node.matches(selector)));
    },
    first() {
      return toSelection(unique.length ? [unique[0]] : []);
    },
    eq(index) {
      const i = index < 0 ? unique.length + index : index;
      return toSelection(i >= 0 && i < unique.length ? [unique[i]] : []);
    },
    slice(start, end) {
      return toSelection(unique.slice(start, end));
    },
    next(selector) {
      const out: HTMLElement[] = [];
      for (const node of unique) {
        const sibling = node.nextElementSibling;
        if (sibling && (!selector || sibling.matches(selector))) out.push(sibling);
      }
      return toSelection(out);
    },
    nextUntil(selector) {
      const out: HTMLElement[] = [];
      for (const node of unique) {
        let sibling = node.nextElementSibling;
        while (sibling && !sibling.matches(selector)) {
          out.push(sibling);
          sibling = sibling.nextElementSibling;
        }
      }
      return toSelection(out);
    },
    closest(selector) {
      const out: HTMLElement[] = [];
      for (const node of unique) {
        const match = node.closest(selector);
        if (match) out.push(match);
      }
      return toSelection(out);
    },
    map<T>(callback: (index: number, element: HTMLElement) => T): MappedCollection<T> {
      const values: T[] = [];
      for (let i = 0; i < unique.length; i += 1) values.push(callback(i, unique[i]));
      return { get: () => values };
    },
    attr(name) {
      return unique[0]?.getAttribute(name);
    },
    text() {
      return unique.map((node) => node.textContent ?? "").join("");
    },
    remove() {
      for (const node of unique) node.remove();
      return selection;
    },
  };
  return selection;
}

/**
 * Drop-in replacement for the subset of `cheerio.load` this repo used.
 * Invalid/abusive input returns an empty document rather than feeding a deep
 * parser.
 */
export function load(html: string, options?: SafeHtmlOptions): SafeDocument {
  const safe = isSafeHtmlInput(html, options);
  const root = parse(safe ? html : "", { comment: false });
  const doc = ((input: string | HTMLElement): Selection => {
    if (typeof input === "string") return toSelection(root.querySelectorAll(input));
    return toSelection([input]);
  }) as SafeDocument;
  doc.root = () => toSelection([root]);
  return doc;
}
