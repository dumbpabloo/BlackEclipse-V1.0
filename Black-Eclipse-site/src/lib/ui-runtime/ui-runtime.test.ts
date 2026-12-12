import { describe, expect, it } from 'vitest';
import {
  ActivityRendererRegistry,
  ContextStore,
  FrontendToolRegistry,
  MCP_SANDBOX_FLAGS,
  ToolRendererRegistry,
  WILDCARD_TOOL_NAME,
  applyJsonPatch,
  buildMcpSandboxHTML,
  denyDangerousSchemes,
  partialJSONParse,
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
  });
});
