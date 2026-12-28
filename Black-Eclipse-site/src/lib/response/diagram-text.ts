// ── Diagram text measurement + wrapping ──────────────────────────────────────
//
// Geometry is decided from real wrapped lines, not raw string length. The SVG
// renderer uses the exact lines returned here, so a label can never be wider
// than the box the layout reserved for it.

export const DIAGRAM_FONT_FAMILY =
  'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

export const DIAGRAM_TEXT = {
  nodeFontSize: 12,
  nodeLineHeight: 16,
  nodeMaxLines: 5,
  nodeMaxTextWidth: 168,
  nodeCompactTextWidth: 124,
  nodePadX: 14,
  nodePadY: 10,
  nodeMinWidth: 88,
  nodeMinHeight: 40,
  edgeFontSize: 11,
  edgeLineHeight: 14,
  edgeMaxLines: 4,
  edgeMaxTextWidth: 136,
  edgeCompactTextWidth: 112,
  edgePadX: 8,
  edgePadY: 4,
} as const;

export interface TextBox {
  text: string;
  lines: string[];
  lineWidths: number[];
  width: number;
  height: number;
  truncated: boolean;
}

export interface MeasureBoxOptions {
  maxWidth: number;
  fontSize: number;
  lineHeight: number;
  maxLines?: number;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;

function canvasContext(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  if (typeof document === 'undefined') {
    measureCtx = null;
    return measureCtx;
  }
  try {
    const canvas = document.createElement('canvas');
    measureCtx = canvas.getContext('2d');
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

/** Width of one line in px. Browser: real canvas metrics; SSR/tests: conservative estimate. */
export function measureTextWidth(text: string, fontSize: number): number {
  if (!text) return 0;
  const ctx = canvasContext();
  if (ctx) {
    ctx.font = `${fontSize}px ${DIAGRAM_FONT_FAMILY}`;
    return ctx.measureText(text).width;
  }
  return text.length * fontSize * 0.56;
}

function normalize(text: string): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** Greedy word wrap, breaking over-long tokens by character. */
function wrapAllWords(text: string, maxWidth: number, fontSize: number): string[] {
  if (!text) return [''];
  const lines: string[] = [];
  let current = '';
  const pushCurrent = () => {
    if (current) {
      lines.push(current);
      current = '';
    }
  };

  for (const rawWord of text.split(' ')) {
    if (!rawWord) continue;
    const candidate = current ? `${current} ${rawWord}` : rawWord;
    if (measureTextWidth(candidate, fontSize) <= maxWidth) {
      current = candidate;
      continue;
    }
    pushCurrent();

    if (measureTextWidth(rawWord, fontSize) <= maxWidth) {
      current = rawWord;
      continue;
    }

    // A single token wider than the line: split at character boundaries.
    let chunk = '';
    for (const ch of rawWord) {
      const next = chunk + ch;
      if (chunk && measureTextWidth(next, fontSize) > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = next;
      }
    }
    current = chunk;
  }
  pushCurrent();
  return lines.length > 0 ? lines : [''];
}

function truncateLine(line: string, maxWidth: number, fontSize: number): string {
  const ellipsis = '…';
  let out = line;
  while (out.length > 0 && measureTextWidth(out + ellipsis, fontSize) > maxWidth) {
    out = out.slice(0, -1).trimEnd();
  }
  return `${out}${ellipsis}`;
}

/** Wrap and measure a label into a deterministic text box. */
export function measureTextBox(raw: string, options: MeasureBoxOptions): TextBox {
  const text = normalize(raw);
  const maxWidth = Math.max(16, options.maxWidth);
  const allLines = wrapAllWords(text, maxWidth, options.fontSize);
  const maxLines = options.maxLines ?? allLines.length;
  let lines = allLines;
  let truncated = false;
  if (allLines.length > maxLines) {
    truncated = true;
    lines = allLines.slice(0, maxLines);
    lines[lines.length - 1] = truncateLine(lines[lines.length - 1] ?? '', maxWidth, options.fontSize);
  }
  const lineWidths = lines.map((line) => Math.min(maxWidth, Math.ceil(measureTextWidth(line, options.fontSize))));
  return {
    text: raw,
    lines,
    lineWidths,
    width: Math.max(0, ...lineWidths),
    height: lines.length * options.lineHeight,
    truncated,
  };
}
