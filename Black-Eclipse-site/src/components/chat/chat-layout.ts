// ── Chat layout — ONE source of truth for transcript widths ──────────────────
//
// The transcript FILLS its pane. A width cap (a "readable measure") makes a chat
// answer, its chart and the activity log sit in a narrow strip — centred it
// looks like a stranded column, left-aligned it looks stuck to the left. Both
// were reported as bugs. On this desktop app the pane is the column: the answer
// is meant to use the width the user gave it.
//
// Rules (enforced by `chat-layout.test.ts`, not by memory):
//
//   * transcript surfaces import these tokens — they do not hand-type widths;
//   * the tokens are full-width and carry NO `max-w-*` cap;
//   * only small inline chips (a truncated path, a badge) may cap their width.
//
// If a surface genuinely needs a measure, that is a product decision: add it
// here as a token, consciously, so the guard and this comment agree.

/** The transcript's own column: bubbles, activity rows, tool cards. */
export const TRANSCRIPT_COLUMN = 'w-full';

/** Assistant prose. Full width — no reading-measure cap. */
export const PROSE_MEASURE = 'w-full';

/** Structured answers (charts, tables, diagrams). Full width, like prose. */
export const STRUCTURED_MEASURE = 'w-full';

/** A full-width row inside the transcript column (logs, dividers). */
export const TRANSCRIPT_ROW = 'w-full';
