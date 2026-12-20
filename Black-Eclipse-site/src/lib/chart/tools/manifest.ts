// Client-side Chart Tool manifest/source validation. Mirrors the Python
// validator's closed vocabulary so the tool editor and runtime can explain a
// refusal before sending it to the runtime.

import type {
  ChartToolDataNeed, ChartToolManifest, ChartToolParamSpec, DeclarativeSource, DisplayCommand,
} from './types';

export const TOOL_KINDS = ['overlay', 'pane', 'dock', 'study', 'model'] as const;
export const TOOL_PLACEMENTS = ['overlay', 'pane', 'dock'] as const;
export const DATA_NEEDS: ChartToolDataNeed[] = [
  'bars', 'quote', 'trades', 'footprint', 'profile', 'depthSnapshot', 'depthHistory', 'liquidations', 'rollup',
];
export const TOOL_CAPABILITIES = ['trades', 'depth', 'depthHistory', 'liquidations'] as const;
export const DRAW_PRIMITIVES = [
  'line', 'band', 'regime', 'histogram', 'bars', 'candles', 'cells', 'heatmap', 'markers',
  'rule', 'zone', 'text', 'table', 'gauge', 'legend', 'readout', 'unavailable',
] as const;

const SLUG = /^[a-z0-9][a-z0-9-]{1,47}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function defaultParams(manifest: ChartToolManifest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(manifest.params || {})) out[key] = spec.default;
  return out;
}

export function resolveParams(manifest: ChartToolManifest, params: Record<string, unknown> | undefined): Record<string, unknown> {
  const out = defaultParams(manifest);
  for (const [key, spec] of Object.entries(manifest.params || {})) {
    const raw = params?.[key];
    if (raw == null) continue;
    if (spec.type === 'int' || spec.type === 'float') {
      let num = Number(raw);
      if (!Number.isFinite(num)) continue;
      if (typeof spec.min === 'number') num = Math.max(spec.min, num);
      if (typeof spec.max === 'number') num = Math.min(spec.max, num);
      if (spec.type === 'int') num = Math.round(num);
      out[key] = num;
    } else if (spec.type === 'bool') {
      out[key] = raw === true || raw === 'true' || raw === 1;
    } else if (spec.type === 'string' || spec.type === 'select') {
      out[key] = String(raw).slice(0, 128);
    }
  }
  return out;
}

export function normalizeManifest(raw: unknown): { manifest: ChartToolManifest; issues: string[] } {
  const issues: string[] = [];
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const id = String(source.id ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!SLUG.test(id)) issues.push('id must be a short lowercase slug');
  const name = String(source.name ?? '').trim().slice(0, 80);
  if (!name) issues.push('name is required');
  const version = String(source.version ?? '1.0.0').trim();
  if (!SEMVER.test(version)) issues.push('version must be semver');
  const kind = TOOL_KINDS.includes(source.kind as (typeof TOOL_KINDS)[number])
    ? (source.kind as ChartToolManifest['kind'])
    : 'pane';
  if (kind !== source.kind) issues.push('kind must be overlay, pane, dock or study');

  const params: Record<string, ChartToolParamSpec> = {};
  if (source.params && typeof source.params === 'object' && !Array.isArray(source.params)) {
    for (const [key, specRaw] of Object.entries(source.params as Record<string, unknown>).slice(0, 24)) {
      if (!IDENT.test(key)) { issues.push(`invalid param name '${key}'`); continue; }
      if (!specRaw || typeof specRaw !== 'object') { issues.push(`param '${key}' must be an object`); continue; }
      const spec = specRaw as Record<string, unknown>;
      const type = ['int', 'float', 'bool', 'string', 'select'].includes(String(spec.type))
        ? (spec.type as ChartToolParamSpec['type']) : 'float';
      params[key] = {
        type,
        default: spec.default,
        ...(typeof spec.min === 'number' ? { min: spec.min } : {}),
        ...(typeof spec.max === 'number' ? { max: spec.max } : {}),
        ...(Array.isArray(spec.options) ? { options: spec.options.slice(0, 40) } : {}),
        ...(typeof spec.label === 'string' ? { label: spec.label.slice(0, 60) } : {}),
      };
    }
  }

  const dataNeeds = (Array.isArray(source.dataNeeds) ? source.dataNeeds : ['bars'])
    .filter((item): item is ChartToolDataNeed => DATA_NEEDS.includes(item as ChartToolDataNeed));
  const capabilities = (Array.isArray(source.capabilities) ? source.capabilities : [])
    .filter((item): item is ChartToolManifest['capabilities'][number] =>
      (TOOL_CAPABILITIES as readonly string[]).includes(String(item)));
  const renderRaw = source.render && typeof source.render === 'object' ? (source.render as Record<string, unknown>) : {};
  const mode: ChartToolManifest['render']['mode'] =
    renderRaw.mode === 'sandbox' ? 'sandbox' : renderRaw.mode === 'python' ? 'python' : 'declarative';
  const limitsRaw = source.limits && typeof source.limits === 'object' ? (source.limits as Record<string, unknown>) : {};
  const manifest: ChartToolManifest = {
    id,
    name,
    version: SEMVER.test(version) ? version : '1.0.0',
    kind,
    description: String(source.description ?? '').slice(0, 400),
    params,
    dataNeeds: dataNeeds.length ? [...new Set(dataNeeds)] : ['bars'],
    capabilities: [...new Set(capabilities)],
    render: {
      mode,
      ...(typeof renderRaw.paneHeight === 'number' ? { paneHeight: renderRaw.paneHeight } : {}),
    },
    settingsSchema: source.settingsSchema && typeof source.settingsSchema === 'object' && !Array.isArray(source.settingsSchema)
      ? (source.settingsSchema as Record<string, unknown>) : {},
    limits: {
      timeoutMs: Math.max(50, Math.min(5000, Number(limitsRaw.timeoutMs) || 2000)),
      maxPoints: Math.max(10, Math.min(50000, Number(limitsRaw.maxPoints) || 5000)),
      maxCells: Math.max(10, Math.min(50000, Number(limitsRaw.maxCells) || 20000)),
    },
  };
  return { manifest, issues };
}

export function validateDeclarativeSource(source: unknown): { source: DeclarativeSource | null; issues: string[] } {
  const issues: string[] = [];
  let spec: unknown = source;
  if (typeof source === 'string') {
    try { spec = JSON.parse(source); } catch { return { source: null, issues: ['tool.json is not valid JSON'] }; }
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { source: null, issues: ['declarative source must be an object'] };
  }
  const obj = spec as Record<string, unknown>;
  const compute = obj.compute && typeof obj.compute === 'object' && !Array.isArray(obj.compute)
    ? (obj.compute as Record<string, string>) : {};
  if (Object.keys(compute).length > 40) issues.push('too many computed values (max 40)');
  for (const [key, expr] of Object.entries(compute)) {
    if (!IDENT.test(key)) issues.push(`invalid computed value name '${key}'`);
    if (typeof expr !== 'string' || !expr.trim()) issues.push(`compute.${key} must be a non-empty expression`);
    else if (expr.length > 600) issues.push(`compute.${key} is too long`);
  }
  if (!Array.isArray(obj.draw)) {
    issues.push('draw must be an array of display-list commands');
    return { source: null, issues };
  }
  if (obj.draw.length > 80) issues.push('too many draw commands (max 80)');
  obj.draw.forEach((cmd, index) => {
    if (!cmd || typeof cmd !== 'object') { issues.push(`draw[${index}] must be an object`); return; }
    const t = (cmd as Record<string, unknown>).t;
    if (!(DRAW_PRIMITIVES as readonly string[]).includes(String(t))) {
      issues.push(`draw[${index}].t must be a known display-list primitive`);
    }
  });
  if (issues.length) return { source: null, issues };
  return {
    source: {
      compute,
      draw: obj.draw as DisplayCommand[],
      ...(obj.domain && typeof obj.domain === 'object' ? { domain: obj.domain as DeclarativeSource['domain'] } : {}),
    },
    issues,
  };
}

const BANNED_JS = [
  'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'eval', 'Function',
  'document', 'window', 'parent', 'top', 'globalThis', 'self', 'localStorage', 'sessionStorage',
  'indexedDB', 'require', 'import ', 'process', 'Deno', 'Bun', 'postMessage', 'Worker',
  'navigator', 'crypto', 'open(', 'location', 'cookie', 'sendBeacon',
];

export function validateSandboxSource(source: unknown): { code: string | null; issues: string[] } {
  let code = '';
  if (typeof source === 'string') {
    try {
      const parsed = JSON.parse(source) as unknown;
      code = parsed && typeof parsed === 'object' && typeof (parsed as { source?: unknown }).source === 'string'
        ? String((parsed as { source: string }).source) : source;
    } catch { code = source; }
  } else if (source && typeof source === 'object' && typeof (source as { source?: unknown }).source === 'string') {
    code = String((source as { source: string }).source);
  }
  const issues: string[] = [];
  if (!code.trim()) issues.push('sandbox source is empty');
  if (code.length > 64_000) issues.push('source is too large (max 64,000 bytes)');
  for (const token of BANNED_JS) {
    if (token.endsWith('(')) {
      if (code.includes(token)) issues.push(`forbidden token in sandboxed tool: ${token}`);
    } else if (new RegExp(`(?<![A-Za-z0-9_$])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_$])`).test(code)) {
      issues.push(`forbidden token in sandboxed tool: ${token}`);
    }
  }
  if (!/function|=>/.test(code)) issues.push('sandboxed tool must export render/compute functions');
  return { code: issues.length ? null : code, issues };
}
