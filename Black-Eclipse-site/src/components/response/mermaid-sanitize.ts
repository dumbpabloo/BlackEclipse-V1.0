/**
 * Pure Mermaid SVG sanitizer and directive guard.
 *
 * Strips dangerous elements/attributes (`foreignObject`, `script`, `image`,
 * `a`, `iframe`, `object`, `embed`, `style`, `href`, `xlink:href`, `src`,
 * `srcset`, inline `on*` handlers, and `javascript:`/`data:` URLs) before SVG
 * enters the DOM. Also flags standalone Mermaid injection directives (`%%{`,
 * `@import`, `url(`).
 */

const FORBIDDEN_TAG_BLOCKS = [
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'style',
  'image',
] as const;

export function findMermaidInjectionDirective(source: string): string | null {
  const trimmed = source || '';
  if (/%%\{/.test(trimmed)) return 'Custom Mermaid init directives (%%{...}%%) are blocked.';
  if (/@import\b/i.test(trimmed)) return '@import directives are blocked in diagrams.';
  if (/\burl\s*\(/i.test(trimmed)) return 'External url(...) references are blocked in diagrams.';
  return null;
}

export function sanitizeMermaidSvg(rawSvg: string): string {
  if (!rawSvg) return '';
  let svg = rawSvg;

  for (const tag of FORBIDDEN_TAG_BLOCKS) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
    const selfClosing = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    svg = svg.replace(paired, '').replace(selfClosing, '');
  }

  // Unwrap anchor tags while preserving label text inside diagrams
  svg = svg.replace(/<\/?a\b[^>]*>/gi, '');

  // Strip inline event handlers and dangerous URL-bearing attributes
  svg = svg.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  svg = svg.replace(/\s+(?:xlink:)?href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  svg = svg.replace(/\s+srcset\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  svg = svg.replace(/\s+src\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  svg = svg.replace(/javascript\s*:/gi, '');

  return svg;
}
