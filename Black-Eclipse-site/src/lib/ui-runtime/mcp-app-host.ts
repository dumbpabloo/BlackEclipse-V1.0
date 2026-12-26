/**
 * MCP Apps (`io.modelcontextprotocol/ui` 2026-01-26) Host Protocol Controller.
 *
 * Enforces:
 * - 256 KiB max serialized JSON-RPC message size
 * - 16 max concurrent pending RPC requests
 * - One-time proof token + `alive` probe check (defeats `document.open()` rewrites)
 * - Approval requirement for non-read-only `tools/call`, `ui/message`, `ui/download-file`
 * - 25 MiB max download size
 */

export const MCP_PROTOCOL_VERSION = '2026-01-26';
export const MCP_MAX_MESSAGE_BYTES = 256 * 1024;
export const MCP_MAX_PENDING_RPCS = 16;
export const MCP_MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
export const MCP_TEARDOWN_GRACE_MS = 2_000;

export type McpDisplayMode = 'inline' | 'fullscreen';

export interface McpHostRpcMessage {
  jsonrpc: '2.0';
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
}

export type McpHostAction =
  | { kind: 'reply'; payload: Record<string, unknown> }
  | { kind: 'approval_required'; method: 'tools/call' | 'ui/message' | 'ui/download-file'; id?: string | number; summary: string; params: Record<string, unknown> }
  | { kind: 'open_link'; id?: string | number; url: string }
  | { kind: 'display_mode'; id?: string | number; mode: McpDisplayMode }
  | { kind: 'model_context'; id?: string | number; context: Record<string, unknown> }
  | { kind: 'resize'; height: number }
  | { kind: 'ignore' };

export function checkMcpMessageSize(data: unknown): boolean {
  try {
    const raw = JSON.stringify(data);
    return raw.length <= MCP_MAX_MESSAGE_BYTES;
  } catch {
    return false;
  }
}

export function createMcpProofToken(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID().replace(/-/g, '');
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

export class McpAppHostController {
  private readonly proofToken: string;
  private pendingCount = 0;
  private alive = true;

  constructor(proofToken = createMcpProofToken()) {
    this.proofToken = proofToken;
  }

  get token(): string {
    return this.proofToken;
  }

  markDead(): void {
    this.alive = false;
  }

  isAlive(tokenFromFrame?: string): boolean {
    if (!this.alive) return false;
    if (tokenFromFrame !== undefined && tokenFromFrame !== this.proofToken) return false;
    return true;
  }

  beginPending(): boolean {
    if (this.pendingCount >= MCP_MAX_PENDING_RPCS) return false;
    this.pendingCount += 1;
    return true;
  }

  endPending(): void {
    this.pendingCount = Math.max(0, this.pendingCount - 1);
  }

  handleMessage(raw: unknown, opts: { proofToken?: string; isReadOnlyTool?: (name: string) => boolean } = {}): McpHostAction {
    if (!this.isAlive(opts.proofToken)) return { kind: 'ignore' };
    if (!raw || typeof raw !== 'object') return { kind: 'ignore' };
    if (!checkMcpMessageSize(raw)) {
      const id = (raw as { id?: string | number }).id;
      return {
        kind: 'reply',
        payload: {
          jsonrpc: '2.0',
          ...(id !== undefined ? { id } : {}),
          error: { code: -32600, message: 'Message exceeds 256 KiB limit.' },
        },
      };
    }

    const msg = raw as McpHostRpcMessage;
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { kind: 'ignore' };
    const id = msg.id;
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

    switch (msg.method) {
      case 'ui/initialize':
        return {
          kind: 'reply',
          payload: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              hostInfo: { name: 'BlackEclipse', version: '1.0' },
              capabilities: { displayModes: ['inline', 'fullscreen'] },
            },
          },
        };
      case 'ping':
        return { kind: 'reply', payload: { jsonrpc: '2.0', id, result: {} } };
      case 'ui/notifications/size-changed': {
        const h = Number(params.height);
        if (!Number.isFinite(h)) return { kind: 'ignore' };
        return { kind: 'resize', height: Math.round(Math.max(80, Math.min(2000, h))) };
      }
      case 'ui/open-link': {
        const url = typeof params.url === 'string' ? params.url : '';
        return { kind: 'open_link', id, url };
      }
      case 'ui/request-display-mode': {
        const mode: McpDisplayMode = params.mode === 'fullscreen' ? 'fullscreen' : 'inline';
        return { kind: 'display_mode', id, mode };
      }
      case 'ui/update-model-context':
        return { kind: 'model_context', id, context: params };
      case 'ui/message':
        return {
          kind: 'approval_required',
          method: 'ui/message',
          id,
          summary: 'Send message from MCP app to thread',
          params,
        };
      case 'ui/download-file': {
        const size = typeof params.size === 'number' ? params.size : 0;
        if (size > MCP_MAX_DOWNLOAD_BYTES) {
          return {
            kind: 'reply',
            payload: {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Download exceeds 25 MiB limit.' },
            },
          };
        }
        return {
          kind: 'approval_required',
          method: 'ui/download-file',
          id,
          summary: `Download file from MCP app (${String(params.filename ?? 'file')})`,
          params,
        };
      }
      case 'tools/call': {
        const toolName = typeof params.name === 'string' ? params.name : 'unknown';
        const readOnly = opts.isReadOnlyTool?.(toolName) === true;
        if (!readOnly) {
          return {
            kind: 'approval_required',
            method: 'tools/call',
            id,
            summary: `Run MCP tool "${toolName}"`,
            params,
          };
        }
        return { kind: 'reply', payload: { jsonrpc: '2.0', id, result: { queued: true } } };
      }
      default:
        if (id !== undefined) {
          return {
            kind: 'reply',
            payload: {
              jsonrpc: '2.0',
              id,
              error: { code: -32601, message: `Method not found: ${msg.method}` },
            },
          };
        }
        return { kind: 'ignore' };
    }
  }
}
