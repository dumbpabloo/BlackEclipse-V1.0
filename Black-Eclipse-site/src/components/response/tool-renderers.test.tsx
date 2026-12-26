import { describe, expect, it } from 'vitest';
import { readMcpAppPayload } from './tool-renderers';

describe('readMcpAppPayload', () => {
  it('reads an MCP app document from streamed args', () => {
    expect(readMcpAppPayload({ html: '<p>app</p>' }, undefined)).toEqual({
      html: '<p>app</p>',
    });
    expect(
      readMcpAppPayload(
        { html: '<p>app</p>', extraCspDomains: ['https://api.example.com', 12] },
        undefined,
      ),
    ).toEqual({
      html: '<p>app</p>',
      extraCspDomains: ['https://api.example.com'],
    });
  });

  it('reads nested result envelopes and ignores blank or missing documents', () => {
    expect(
      readMcpAppPayload({}, { structuredContent: { mcpApp: { html: '<div>ok</div>' } } }),
    ).toEqual({ html: '<div>ok</div>' });
    expect(readMcpAppPayload({}, { result: { data: { html: '<p>deep</p>' } } })).toEqual({
      html: '<p>deep</p>',
    });
    // The authoritative result wins over streamed args, even when nested.
    expect(readMcpAppPayload({ html: '<p>args</p>' }, { structuredContent: { html: '<p>result</p>' } }))
      .toEqual({ html: '<p>result</p>' });
    expect(readMcpAppPayload({ html: '<p>args</p>' }, {})).toEqual({ html: '<p>args</p>' });
    expect(readMcpAppPayload({ html: '   ' }, {})).toBeNull();
    expect(readMcpAppPayload({}, { content: [{ type: 'text', text: 'no app' }] })).toBeNull();
    expect(readMcpAppPayload(null, undefined)).toBeNull();
  });

  it('stops on cyclic results', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.result = cyclic;
    expect(readMcpAppPayload(cyclic, null)).toBeNull();
  });
});
