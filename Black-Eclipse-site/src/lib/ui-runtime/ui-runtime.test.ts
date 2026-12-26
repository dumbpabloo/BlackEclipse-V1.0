import { describe, expect, it } from 'vitest';
import {
  ActivityRendererRegistry,
  ContextStore,
  FrontendToolRegistry,
  MCP_CSP_MAX_DOMAIN_LENGTH,
  MCP_CSP_MAX_DOMAINS,
  MCP_HEIGHT_MAX,
  MCP_HEIGHT_MIN,
  MCP_SANDBOX_FLAGS,
  ToolRendererRegistry,
  WILDCARD_TOOL_NAME,
  applyJsonPatch,
  buildMcpSandboxHTML,
  denyDangerousSchemes,
  describeUiError,
  mcpAppCsp,
  readMcpAppHeight,
  readMcpAppMessageText,
  sanitizeCspDomains,
  eclipseFrontendTools,
  getExecutingToolCallIds,
  partialJSONParse,
  reduceUiTurnEvent,
  repairToolCallPairs,
  runTool,
} from './index';

describe('partialJSONParse', () => {
  it('parses complete JSON cleanly', () => {
    expect(partialJSONParse('{"title":"AAPL","values":[1,2,3]}')).toEqual({
      title: 'AAPL',
      values: [1, 2, 3],
    });
  });

  it('closes unclosed strings, arrays, and objects during streaming', () => {
    expect(partialJSONParse('{"title":"BTC vs ET')).toEqual({ title: 'BTC vs ET' });
    expect(partialJSONParse('{"series":[{"name":"BTC","data":[1,2')).toEqual({
      series: [{ name: 'BTC', data: [1, 2] }],
    });
    expect(partialJSONParse('{"a":1,"b":')).toEqual({ a: 1, b: null });
    expect(partialJSONParse('{"a":1,"dangling"')).toEqual({ a: 1 });
  });

  it('returns empty object for empty or unrecoverable input', () => {
    expect(partialJSONParse('')).toEqual({});
    expect(partialJSONParse('   ')).toEqual({});
  });
});

describe('applyJsonPatch', () => {
  it('applies add, replace, and remove immutably', () => {
    const base = { symbol: 'AAPL', filters: ['1D'] };
    const next = applyJsonPatch(base, [
      { op: 'replace', path: '/symbol', value: 'MSFT' },
      { op: 'add', path: '/filters/-', value: '1W' },
      { op: 'add', path: '/theme', value: 'dark' },
      { op: 'remove', path: '/filters/0' },
    ]);

    expect(base).toEqual({ symbol: 'AAPL', filters: ['1D'] });
    expect(next).toEqual({ symbol: 'MSFT', filters: ['1W'], theme: 'dark' });
  });
});

describe('ui-runtime registries', () => {
  it('resolves exact tool renderer before wildcard and retains on unregister noop', () => {
    const reg = new ToolRendererRegistry();
    const ChartStub = () => null;
    const WildcardStub = () => null;

    const cleanup = reg.register('render_chart', ChartStub);
    reg.register(WILDCARD_TOOL_NAME, WildcardStub);

    expect(reg.resolve('render_chart')).toBe(ChartStub);
    expect(reg.resolve('unknown_tool')).toBe(WildcardStub);

    cleanup();
    expect(reg.resolve('render_chart')).toBe(ChartStub);
  });

  it('keeps hook tools over static tools and excludes wildcard from advertised list', () => {
    const tools = new FrontendToolRegistry();
    tools.setStaticTools([
      { name: 'navigate', description: 'static nav' },
      { name: WILDCARD_TOOL_NAME, description: 'catch-all' },
    ]);
    const removeHook = tools.addHookTool({ name: 'navigate', description: 'hook nav' });

    expect(tools.getTool('navigate')?.description).toBe('hook nav');
    expect(tools.listAdvertisedTools()).toEqual([{ name: 'navigate', description: 'hook nav' }]);

    removeHook();
    expect(tools.getTool('navigate')?.description).toBe('static nav');
  });

  it('deduplicates identical context updates in ContextStore', () => {
    const store = new ContextStore();
    expect(store.upsertContext('tab', 'Active tab', { tab: 'home' })).toBe(true);
    expect(store.upsertContext('tab', 'Active tab', { tab: 'home' })).toBe(false);
    expect(store.upsertContext('tab', 'Active tab', { tab: 'chat' })).toBe(true);
    expect(store.getSnapshot()).toEqual([{ description: 'Active tab', value: '{"tab":"chat"}' }]);
    store.removeContext('tab');
    expect(store.getSnapshot()).toEqual([]);
  });

  it('resolves activity renderers with wildcard fallback', () => {
    const reg = new ActivityRendererRegistry();
    const Dash = () => null;
    const Fallback = () => null;
    reg.register('dashboard', Dash);
    reg.register(WILDCARD_TOOL_NAME, Fallback);
    expect(reg.resolve('dashboard')).toBe(Dash);
    expect(reg.resolve('other')).toBe(Fallback);
  });
});

describe('MCP double-sandbox utilities', () => {
  it('omits allow-same-origin and blocks dangerous URL schemes', () => {
    expect(MCP_SANDBOX_FLAGS).not.toContain('allow-same-origin');
    expect(denyDangerousSchemes('https://example.com/chart')).toBe('https://example.com/chart');
    expect(denyDangerousSchemes('javascript:alert(1)')).toBeNull();
    expect(denyDangerousSchemes('data:text/html,<h1>x</h1>')).toBeNull();
    expect(denyDangerousSchemes('https://user:pass@example.com')).toBeNull();

    const html = buildMcpSandboxHTML(['https://api.example.com', 'javascript:bad']);
    expect(html).toContain('https://api.example.com');
    expect(html).not.toContain('javascript:bad');
    expect(html).toContain('ui/notifications/sandbox-proxy-ready');
    // The proxy never accepts wider sandbox flags from a message.
    expect(html).not.toContain('msg.params.sandbox');
    expect(html).toContain("inner.setAttribute('sandbox', 'allow-scripts allow-forms')");
    // Inner widgets can only forward JSON-RPC 2.0 objects.
    expect(html).toContain("out.jsonrpc !== '2.0'");
    // The outer proxy scrubs Tauri IPC before any inner document exists.
    expect(html).toContain('window.__TAURI_INTERNALS__=undefined');
    expect(html).toContain('window.__TAURI__=undefined');
    // A post-load navigation removes the inner frame, stops forwarding, and
    // notifies the host so any pending prompt is dismissed and a Reload notice
    // can be shown.
    expect(html).toContain("inner.addEventListener('load'");
    expect(html).toContain('stopInner()');
    expect(html).toContain('ui/notifications/sandbox-inner-stopped');
  });

  it('builds a valid locked-down CSP and allowlists declared domains', () => {
    const locked = mcpAppCsp();
    expect(locked).toContain("default-src 'none'");
    expect(locked).toContain("connect-src 'none'");
    expect(locked).toContain('img-src data: blob:');
    expect(locked).toContain("object-src 'none'");
    expect(locked).toContain("base-uri 'none'");
    expect(locked).toContain("form-action 'none'");
    expect(locked).not.toContain("'none' https://");

    const allowed = mcpAppCsp(['https://api.example.com', 'https://api.example.com', 'not a url']);
    expect(allowed).toContain('connect-src https://api.example.com');
    expect(allowed).toContain('script-src \'unsafe-inline\' https://api.example.com');
    expect(allowed).not.toContain("connect-src 'none'");
    expect(allowed).not.toContain('not a url');

    // Wildcard subdomains and encrypted WebSocket origins are valid; wss stays
    // out of fetch directives that only understand https.
    const ws = mcpAppCsp(['https://*.example.com', 'wss://stream.example.com']);
    expect(ws).toContain('connect-src https://*.example.com wss://stream.example.com');
    expect(ws).toContain("script-src 'unsafe-inline' https://*.example.com");
    expect(ws).not.toContain("script-src 'unsafe-inline' https://*.example.com wss://stream.example.com");

    // Plaintext and loopback/private hosts are rejected.
    const blocked = [
      'http://example.com',
      'ws://example.com',
      'http://127.0.0.1:3100',
      'ws://127.0.0.1:8767',
      'https://localhost:3100',
      'https://*.localhost',
      'https://127.0.0.1',
      'https://127.0.0.1.nip.io',
      'https://0.0.0.0',
      'https://10.0.0.5',
      'https://192.168.1.5',
      'https://169.254.1.1',
      'https://172.16.0.1',
      'https://172.31.255.255',
      'https://[::1]',
      'https://user:pass@example.com',
      'https://example.com:99999',
      // Non-canonical IPv4 spellings and local/mDNS/single-label hosts.
      'https://0177.0.0.1',
      'https://2130706433',
      'https://0x7f000001',
      'https://0',
      'https://127.1',
      'https://10.1',
      'https://intranet',
      'https://box.local',
      'https://printer.internal',
      'wss://localhost:8767',
      'https://example.com:0',
      // Commas act as CSP policy separators.
      'https://example.com/a,b',
    ];
    expect(sanitizeCspDomains(blocked)).toEqual([]);
    expect(mcpAppCsp(blocked)).toContain("connect-src 'none'");

    // Public 172.x outside the private range is not blocked by the prefix check.
    expect(sanitizeCspDomains(['https://172.32.0.1', 'https://8.8.8.8'])).toEqual([
      'https://172.32.0.1',
      'https://8.8.8.8',
    ]);
    // Public alternate IPv4 spellings are canonicalized by WHATWG URL parsing.
    expect(sanitizeCspDomains(['https://134744072', 'https://EXAMPLE.com:0443/v1'])).toEqual([
      'https://8.8.8.8',
      'https://example.com:443/v1',
    ]);
  });

  it('caps declared CSP domains by count and length', () => {
    const many = Array.from({ length: MCP_CSP_MAX_DOMAINS + 5 }, (_, i) => `https://d${i}.example.com`);
    expect(sanitizeCspDomains(many)).toHaveLength(MCP_CSP_MAX_DOMAINS);
    const long = `https://${'a'.repeat(MCP_CSP_MAX_DOMAIN_LENGTH)}.example.com`;
    expect(sanitizeCspDomains([long])).toEqual([]);
  });

  it('validates MCP app heights and message payloads', () => {
    expect(readMcpAppHeight(10)).toBe(MCP_HEIGHT_MIN);
    expect(readMcpAppHeight(9999)).toBe(MCP_HEIGHT_MAX);
    expect(readMcpAppHeight(420.6)).toBe(421);
    expect(readMcpAppHeight('420')).toBeNull();
    expect(readMcpAppHeight(Number.NaN)).toBeNull();

    expect(readMcpAppMessageText({ role: 'user', content: [{ type: 'text', text: ' hi ' }] })).toBe('hi');
    expect(readMcpAppMessageText({ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }))
      .toBe('a\nb');
    expect(readMcpAppMessageText({ text: 'legacy' })).toBe('legacy');
    expect(readMcpAppMessageText({ text: 'x'.repeat(10_000) })).toHaveLength(4_000);
    expect(readMcpAppMessageText({ role: 'assistant', content: [{ type: 'text', text: 'no' }] })).toBeNull();
    expect(readMcpAppMessageText({ content: [{ type: 'image', data: 'x' }] })).toBeNull();
    expect(readMcpAppMessageText({ content: [] })).toBeNull();
    expect(readMcpAppMessageText({ text: '   ' })).toBeNull();
  });
});

describe('pair repair, runTool, and error taxonomy', () => {
  it('strips orphaned tool messages and closes unanswered tool calls', () => {
    const repaired = repairToolCallPairs([
      { role: 'tool', toolCallId: 'orphan', content: 'x' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'tc_1', name: 'show_chart' }] },
    ]);
    expect(repaired).toHaveLength(2);
    expect(repaired[1].role).toBe('tool');
    expect(repaired[1].toolCallId).toBe('tc_1');
  });

  it('executes a frontend tool programmatically via runTool and maps typed errors', async () => {
    const remove = eclipseFrontendTools.addHookTool({
      name: 'set_timeframe',
      description: 'Change timeframe',
      handler: (args) => ({ applied: args.tf }),
    });
    const res = await runTool('set_timeframe', { tf: '1H' });
    expect(res.outcome.ok).toBe(true);
    expect(res.outcome.result).toEqual({ applied: '1H' });
    remove();

    expect(describeUiError('THREAD_LOCKED').retryable).toBe(true);
    expect(describeUiError('ABORTED').retryable).toBe(false);
  });

  it('reduces out-of-band UI tool calls, activities, state deltas, and suggestions', () => {
    let turn = {};
    turn = reduceUiTurnEvent(turn, { kind: 'ui_tool_call_start', toolCallId: 'tc1', name: 'show_chart' });
    turn = reduceUiTurnEvent(turn, { kind: 'ui_tool_call_args', toolCallId: 'tc1', delta: '{"title":"ROC"}' });
    turn = reduceUiTurnEvent(turn, { kind: 'ui_tool_call_end', toolCallId: 'tc1' });
    expect(getExecutingToolCallIds(turn)).toEqual(['tc1']);

    turn = reduceUiTurnEvent(turn, {
      kind: 'ui_tool_call_result',
      toolCallId: 'tc1',
      name: 'show_chart',
      status: 'completed',
      result: { ok: true },
    });
    expect(getExecutingToolCallIds(turn)).toEqual([]);

    turn = reduceUiTurnEvent(turn, {
      kind: 'ui_state_snapshot',
      snapshot: { symbol: 'AAPL' },
    });
    turn = reduceUiTurnEvent(turn, {
      kind: 'ui_state_delta',
      patch: [{ op: 'replace', path: '/symbol', value: 'NVDA' }],
    });
    turn = reduceUiTurnEvent(turn, {
      kind: 'ui_suggestions',
      suggestions: ['Compare vs QQQ'],
    });

    expect((turn as { uiSharedState?: Record<string, unknown> }).uiSharedState).toEqual({ symbol: 'NVDA' });
    expect((turn as { uiSuggestions?: string[] }).uiSuggestions).toEqual(['Compare vs QQQ']);
  });
});
