// ── trace-steps — turn a planning narration stream into readable steps ───────
// The runtime's interim narration arrives as one concatenated prose stream;
// consecutive model steps were sometimes welded together (`…gloss over.The web
// research…`) before the stepBreak fix and long single steps still read as a
// wall. Splitting on paragraph and sentence boundaries lets the trace render as
// one thought per line without rewriting a single word. Fenced code blocks are
// kept intact so a half-written snippet is never sliced mid-sentence.

/** Common abbreviations that end in a period but not a sentence. */
const ABBREVIATION = /\b(?:e\.g|i\.e|vs|Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|No|Fig|Eq|approx|Inc|Ltd|Co|Corp)\.$/i;

/** A short fragment is usually the left half of an abbreviation or initial. */
const MIN_STEP_CHARS = 24;

function pushSentences(paragraph: string, steps: string[]): void {
  const sentences = paragraph
    // Missing space between steps: `over.The` — but never split an initial
    // such as `U.S.` (the punctuation is preceded by a single capital letter).
    .replace(/(?<![A-Z])([.!?])(?=[A-Z"“(\[])/g, '$1\n')
    // Normal sentence boundary followed by whitespace and a new sentence.
    .replace(/(?<![A-Z])([.!?])\s+(?=[A-Z"“(\[])/g, '$1\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const sentence of sentences) {
    const last = steps[steps.length - 1];
    if (last && (last.length < MIN_STEP_CHARS || ABBREVIATION.test(last))) {
      steps[steps.length - 1] = `${last} ${sentence}`;
    } else {
      steps.push(sentence);
    }
  }
}

/**
 * Split interim narration into ordered steps. Paragraph breaks are hard
 * boundaries; within a paragraph, sentences become steps. Code fences stay as
 * one step. Returns `[]` for blank input.
 */
export function splitTraceSteps(content: string): string[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const steps: string[] = [];
  let paragraph: string[] = [];
  let fence: string[] | null = null;

  const flush = () => {
    if (paragraph.length === 0) return;
    const text = paragraph.join(' ').trim();
    paragraph = [];
    if (text) pushSentences(text, steps);
  };

  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      if (fence) {
        fence.push(line);
        steps.push(fence.join('\n'));
        fence = null;
      } else {
        flush();
        fence = [line];
      }
      continue;
    }
    if (fence) {
      fence.push(line);
    } else if (line.trim() === '') {
      flush();
    } else {
      paragraph.push(line.trim());
    }
  }
  if (fence) steps.push(fence.join('\n'));
  else flush();

  return steps;
}
