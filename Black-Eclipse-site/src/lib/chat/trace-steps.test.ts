import { describe, expect, it } from 'vitest';

import { splitTraceSteps } from './trace-steps';

describe('splitTraceSteps', () => {
  it('splits welded sentences into separate steps without dropping words', () => {
    const steps = splitTraceSteps(
      "I'll start by checking what's already registered. The request has a known bias trap that I want to quantify rather than gloss over.The web research route is returning junk, so I'll check a built-in list.",
    );
    expect(steps).toEqual([
      "I'll start by checking what's already registered.",
      'The request has a known bias trap that I want to quantify rather than gloss over.',
      "The web research route is returning junk, so I'll check a built-in list.",
    ]);
  });

  it('keeps paragraphs as hard boundaries', () => {
    const steps = splitTraceSteps('First paragraph has one sentence.\n\nSecond paragraph has two. And it continues here.');
    expect(steps).toEqual([
      'First paragraph has one sentence.',
      'Second paragraph has two.',
      'And it continues here.',
    ]);
  });

  it('does not split initials or abbreviations', () => {
    const steps = splitTraceSteps('The U.S. economy matters for this backtest. See e.g. the 2005 baseline. Done.');
    expect(steps).toEqual([
      'The U.S. economy matters for this backtest.',
      'See e.g. the 2005 baseline.',
      'Done.',
    ]);
  });

  it('keeps fenced code as one step and handles an unclosed fence', () => {
    const steps = splitTraceSteps('Before the snippet.\n\n```py\nx = 1\nprint(x)\n```\n\nAfter the snippet.');
    expect(steps).toEqual(['Before the snippet.', '```py\nx = 1\nprint(x)\n```', 'After the snippet.']);
    expect(splitTraceSteps('Intro sentence.\n```\nlate')).toEqual(['Intro sentence.', '```\nlate']);
  });

  it('returns no steps for blank input', () => {
    expect(splitTraceSteps('  \n\n ')).toEqual([]);
  });
});
