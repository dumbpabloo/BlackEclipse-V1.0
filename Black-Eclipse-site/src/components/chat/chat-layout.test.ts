// ── Chat layout guard ─────────────────────────────────────────────────────────
// Two regressions shipped from the same mistake: a width cap was added to chat
// surfaces. Left-aligned it pinned the answer to the left edge ("everything is
// stuck to the left"); centred it turned the answer into a narrow strip in the
// middle of a wide pane ("everything is centered and not full width").
//
// The rule this file enforces: THE TRANSCRIPT FILLS ITS PANE. Transcript
// surfaces take their width from `chat-layout.ts` and never add a column cap.
// Only small inline chips (a truncated path, a badge) may cap width.
//
// Modal cards are exempt: they are sized by a `fixed inset-0 flex items-center
// justify-center` parent, so their `max-w-*` is a dialog width, not a reading
// column. They are named explicitly below — a new surface joins the rule, not
// the exemption.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { PROSE_MEASURE, STRUCTURED_MEASURE, TRANSCRIPT_COLUMN, TRANSCRIPT_ROW } from './chat-layout';

const CHAT_DIR = fileURLToPath(new URL('.', import.meta.url));

/** Modal cards: a centred dialog width, not a transcript measure. */
const CENTRED_BY_PARENT_MODALS = new Set([
  'attachment-preview.tsx',
  'command-dialog.tsx',
  'image-gallery.tsx',
  'parallel-agents-dialog.tsx',
]);

// A COLUMN cap: wide enough to be a reading/answer column rather than a chip or
// truncate label (small `max-w-[13rem]` chip caps stay untouched).
const CAP = /max-w-\[(\d+)(px|ch|rem)\]|max-w-(2xl|3xl|4xl|5xl|6xl|7xl)\b/g;

function isColumnCap(match: RegExpExecArray): boolean {
  // Tailwind named sizes from 2xl (42rem / 672px) up are columns.
  if (match[3]) return true;
  const value = Number(match[1]);
  if (match[2] === 'px') return value >= 600;
  if (match[2] === 'ch') return value >= 40;
  return value >= 38; // rem ≈ 608px
}

function chatSurfaces(): string[] {
  return readdirSync(CHAT_DIR)
    .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
    .filter((file) => !CENTRED_BY_PARENT_MODALS.has(file));
}

describe('chat layout — the transcript fills its pane', () => {
  it('the layout tokens are full width with no cap', () => {
    for (const token of [TRANSCRIPT_COLUMN, PROSE_MEASURE, STRUCTURED_MEASURE, TRANSCRIPT_ROW]) {
      expect(token, `token must be full width: ${token}`).toContain('w-full');
      expect(token, `token must not cap width: ${token}`).not.toContain('max-w-');
    }
  });

  it('no transcript surface caps its width to a column', () => {
    const offenders: string[] = [];
    for (const file of chatSurfaces()) {
      const source = readFileSync(`${CHAT_DIR}${file}`, 'utf8');
      const lines = source.split(/\r?\n/);
      lines.forEach((line, index) => {
        CAP.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = CAP.exec(line)) !== null) {
          if (!isColumnCap(match)) continue;
          offenders.push(`${file}:${index + 1} — ${line.trim()}`);
        }
      });
    }
    expect(
      offenders,
      'A wide width cap strands the transcript in a narrow strip.\n' +
        'Use TRANSCRIPT_COLUMN / PROSE_MEASURE / STRUCTURED_MEASURE from\n' +
        'components/chat/chat-layout.ts (all full width):\n' +
        offenders.join('\n'),
    ).toEqual([]);
  });

  it('chat surfaces take their width from the layout tokens', () => {
    // No re-typed measure literals: that is how the cap got in twice.
    const LITERAL_MEASURE = /max-w-\[74ch\]|max-w-4xl|max-w-\[1200px\]/;
    const offenders: string[] = [];
    for (const file of chatSurfaces()) {
      const lines = readFileSync(`${CHAT_DIR}${file}`, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        if (LITERAL_MEASURE.test(line) && !line.includes('chat-layout')) {
          offenders.push(`${file}:${index + 1} — ${line.trim()}`);
        }
      });
    }
    expect(
      offenders,
      'Import the width token from components/chat/chat-layout.ts instead of retyping it:\n' +
        offenders.join('\n'),
    ).toEqual([]);
  });
});
