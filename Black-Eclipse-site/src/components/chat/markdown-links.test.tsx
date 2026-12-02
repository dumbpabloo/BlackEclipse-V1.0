import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from './markdown';

// A model often writes a URL as plain text (or as a lone line) rather than
// `[label](url)`. Those answers used to render dead text; every destination
// must become an anchor, and a line that is only a link becomes a card.

describe('Markdown links are clickable', () => {
  it('turns a bare URL inside prose into an external anchor', () => {
    const out = renderToStaticMarkup(<Markdown content="Source: https://www.sec.gov/edgar" />);
    expect(out).toContain('href="https://www.sec.gov/edgar"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
  });

  it('renders a link-only paragraph as a clickable card', () => {
    const out = renderToStaticMarkup(<Markdown content="https://example.com/report" />);
    expect(out).toContain('href="https://example.com/report"');
    expect(out).toContain('target="_blank"');
    // The card shows the host and the full destination, not just the words.
    expect(out).toContain('example.com');
    expect(out).toContain('glass-card');
  });

  it('renders multiple link-only destinations as separate cards', () => {
    const out = renderToStaticMarkup(
      <Markdown content={'https://a.example/one · https://b.example/two'} />,
    );
    expect(out).toContain('href="https://a.example/one"');
    expect(out).toContain('href="https://b.example/two"');
  });

  it('keeps a labelled markdown link clickable', () => {
    const out = renderToStaticMarkup(<Markdown content={'[SEC filing](https://www.sec.gov/x "Filing")'} />);
    expect(out).toContain('href="https://www.sec.gov/x"');
    expect(out).toContain('SEC filing');
  });

  it('accepts angle-bracket autolinks', () => {
    const out = renderToStaticMarkup(<Markdown content="<https://example.com/a>" />);
    expect(out).toContain('href="https://example.com/a"');
  });

  it('makes a URL wrapped in backticks clickable', () => {
    const out = renderToStaticMarkup(<Markdown content={'`https://example.com/z`'} />);
    expect(out).toContain('href="https://example.com/z"');
  });

  it('leaves ordinary prose as a paragraph (no card)', () => {
    const out = renderToStaticMarkup(<Markdown content="Read https://example.com next" />);
    expect(out).toContain('href="https://example.com"');
    expect(out).not.toContain('glass-card');
  });
});
