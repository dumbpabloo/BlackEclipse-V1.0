import { describe, expect, it } from 'vitest';
import { findMermaidInjectionDirective, sanitizeMermaidSvg } from './mermaid-sanitize';

describe('mermaid sanitization', () => {
  it('blocks injection directives', () => {
    expect(findMermaidInjectionDirective("%%{init: {'theme': 'base'}}%%\ngraph TD; A-->B;")).not.toBeNull();
    expect(findMermaidInjectionDirective('graph TD; @import "evil.css";')).not.toBeNull();
    expect(findMermaidInjectionDirective('graph TD; A[url(https://evil.com)]')).not.toBeNull();
    expect(findMermaidInjectionDirective('graph TD;\n  A[Start] --> B[End];')).toBeNull();
  });

  it('strips dangerous SVG tags and attributes while keeping diagram shapes', () => {
    const dirty =
      '<svg><script>alert(1)</script><foreignObject><div>x</div></foreignObject>' +
      '<image href="https://evil.com/x.png" /><style>.x{}</style>' +
      '<a xlink:href="javascript:alert(1)"><text onclick="evil()">Node A</text></a>' +
      '<rect width="10" height="10" /></svg>';
    const clean = sanitizeMermaidSvg(dirty);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('<foreignObject');
    expect(clean).not.toContain('<image');
    expect(clean).not.toContain('<style');
    expect(clean).not.toContain('<a ');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('xlink:href');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('Node A');
    expect(clean).toContain('<rect width="10" height="10" />');
  });
});
