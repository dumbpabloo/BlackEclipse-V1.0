import { describe, expect, it } from 'vitest';
import {
  MCP_MAX_DOWNLOAD_BYTES,
  MCP_MAX_MESSAGE_BYTES,
  MCP_PROTOCOL_VERSION,
  McpAppHostController,
} from './mcp-app-host';

describe('McpAppHostController (2026-01-26)', () => {
  it('handles ui/initialize, ping, and enforces proof/alive checks', () => {
    const host = new McpAppHostController('tok-1');
    const init = host.handleMessage(
      { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} },
      { proofToken: 'tok-1' },
    );
    expect(init.kind).toBe('reply');
    if (init.kind === 'reply') {
      expect((init.payload.result as { protocolVersion: string }).protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    }

    // Wrong proof token is ignored (defeats document.open() rewrite)
    expect(host.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ping' }, { proofToken: 'forged' }).kind).toBe('ignore');

    host.markDead();
    expect(host.handleMessage({ jsonrpc: '2.0', id: 3, method: 'ping' }, { proofToken: 'tok-1' }).kind).toBe('ignore');
  });

  it('requires approval for non-read-only tools/call, ui/message, and bounded downloads', () => {
    const host = new McpAppHostController('tok-2');
    const writeTool = host.handleMessage(
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'delete_order' } },
      { proofToken: 'tok-2', isReadOnlyTool: (n) => n === 'get_quote' },
    );
    expect(writeTool.kind).toBe('approval_required');

    const readTool = host.handleMessage(
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'get_quote' } },
      { proofToken: 'tok-2', isReadOnlyTool: (n) => n === 'get_quote' },
    );
    expect(readTool.kind).toBe('reply');

    const hugeDownload = host.handleMessage(
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'ui/download-file',
        params: { filename: 'dump.bin', size: MCP_MAX_DOWNLOAD_BYTES + 1 },
      },
      { proofToken: 'tok-2' },
    );
    expect(hugeDownload.kind).toBe('reply');

    const hugeMsg = host.handleMessage(
      {
        jsonrpc: '2.0',
        id: 13,
        method: 'ui/message',
        params: { text: 'a'.repeat(MCP_MAX_MESSAGE_BYTES + 10) },
      },
      { proofToken: 'tok-2' },
    );
    expect(hugeMsg.kind).toBe('reply');
  });
});
