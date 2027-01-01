import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import katex from 'katex';
import { Markdown } from '@/components/chat/markdown';
import { parseInline, parseMarkdown } from '@/lib/chat/markdown';

describe('a formula in the chat', () => {
  it('shows the formula source while the typesetter loads', () => {
    // A JSX attribute is not a JS string: the backslashes are written inside a
    // JS expression, so `\\frac` reaches the renderer as `\frac`.
    const content = 'the Sharpe ratio is $S = \\frac{r_p - r_f}{\\sigma}$';
    const html = renderToStaticMarkup(<Markdown content={content} />);
    expect(html).toContain('S = \\frac{r_p - r_f}{\\sigma}');
  });

  it('is typeset by KaTeX once it is loaded', () => {
    const html = katex.renderToString('S = \\frac{r_p - r_f}{\\sigma}', { throwOnError: false });
    expect(html).toContain('katex');
    expect(html).toContain('frac');
  });

  it('keeps a formula KaTeX cannot parse visible instead of throwing', () => {
    const html = katex.renderToString('\\frac{', { throwOnError: false });
    expect(html).toContain('katex');
  });

  it('leaves money alone', () => {
    const html = renderToStaticMarkup(<Markdown content="it trades at $100 and rose to $120" />);
    expect(html).toContain('$100');
    expect(html).not.toContain('katex');

    const range = parseInline('between $50 and $100 per share');
    expect(range.some((n) => n.type === 'math')).toBe(false);

    const suffix = parseInline('revenue grew from $1.5B to $2.4B');
    expect(suffix.some((n) => n.type === 'math')).toBe(false);
  });

  it('parses everyday inline math expressions without backslashes', () => {
    for (const expr of [
      '$f(x)$',
      "$f'(x)$",
      '$2x - 3$',
      '$x - y$',
      '$a / b$',
      '$-x$',
      '$|x - a|$',
      '$(x - 1)(x - 2)$',
      '$sin(x) / x$',
      '$n!$',
      '$P(A|B)$',
      '$(x, y)$',
    ]) {
      const nodes = parseInline(`value ${expr} here`);
      const math = nodes.find((n) => n.type === 'math');
      expect(math, `expected math node for ${expr}`).toBeDefined();
    }
  });

  it('does not leave the display delimiters around a formula that follows prose', () => {
    // The model writes `**Return definition**\n$$r_t = ...$$` with no blank
    // line. The block must start at the formula, so no literal `$` survives.
    const content = '**Return definition**\n$$r_t = \\frac{P_t}{P_{t-1}} - 1$$';
    const html = renderToStaticMarkup(<Markdown content={content} />);
    expect(html).toContain('r_t = \\frac{P_t}{P_{t-1}} - 1');
    expect(html).not.toContain('$$');
  });

  it('preserves trailing prose after a same-line display formula', () => {
    const blocks = parseMarkdown('$$x^2 = 4$$, so $x = \\pm 2$');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({ type: 'math', value: 'x^2 = 4' });
    expect(blocks[1].type).toBe('paragraph');
    const html = renderToStaticMarkup(<Markdown content="$$x^2 = 4$$, so $x = \pm 2$" />);
    expect(html).toContain('x^2 = 4');
    expect(html).toContain('so ');
  });

  it('parses bare LaTeX environments like align and cases as display math', () => {
    const src = '\\begin{align*}\nx^2 - 5x + 6 &= 0 \\\\\n(x - 2)(x - 3) &= 0\n\\end{align*}';
    const blocks = parseMarkdown(src);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({ type: 'math', value: src });
  });

  it('does not misread dangling currency ranges like "$50 - $x" as math', () => {
    const nodes = parseInline('cost is $50 - $x');
    expect(nodes.some((n) => n.type === 'math')).toBe(false);
  });
});
