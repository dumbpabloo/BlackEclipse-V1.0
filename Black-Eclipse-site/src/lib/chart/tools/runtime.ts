// Declarative Chart Tool runtime: builds the per-bar base series from a chart
// snapshot, evaluates the closed compute expressions and resolves draw
// commands into a display list the canvas engine paints.

import { evaluateExpression, type Value } from './expression';
import { resolveParams } from './manifest';
import type {
  ChartToolAttachment, ChartToolBar, ChartToolRecord, ChartToolSnapshot,
  DeclarativeSource, DisplayCommand, MarkerPoint, ReadoutItem, ToolRenderOutput,
} from './types';

function barTimeMs(bar: ChartToolBar): number {
  const t = bar.time;
  return t < 1e12 ? t * 1000 : t;
}

function tradeTimeMs(ts: number): number {
  return ts < 1e12 ? ts * 1000 : ts;
}

function unavailableText(reason: string): DisplayCommand[] {
  return [{ t: 'unavailable', message: reason }];
}

function buildBaseSeries(snapshot: ChartToolSnapshot) {
  const bars = snapshot.bars ?? [];
  const n = bars.length;
  const times = bars.map(barTimeMs);
  const open = bars.map((b) => b.open);
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);
  const volume = bars.map((b) => b.volume ?? 0);
  const buy = new Array<number>(n).fill(0);
  const sell = new Array<number>(n).fill(0);
  const notional = new Array<number>(n).fill(0);
  const tradeCount = new Array<number>(n).fill(0);
  const trades = (snapshot.trades ?? []).filter((t) => Number.isFinite(t.ts) && Number.isFinite(t.price) && t.qty > 0);
  for (const trade of trades) {
    const ts = tradeTimeMs(trade.ts);
    // nearest bar whose open time is <= trade time
    let lo = 0;
    let hi = n - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= ts) { idx = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    if (idx < 0 || idx >= n) continue;
    if (trade.side === 'buy') buy[idx] += trade.qty; else sell[idx] += trade.qty;
    notional[idx] += trade.price * trade.qty;
    tradeCount[idx] += 1;
  }
  const delta = buy.map((b, i) => b - sell[i]);
  return {
    n, times, open, high, low, close, volume, buy, sell, delta, notional, tradeCount, tradesCount: trades.length,
    base: {
      time: times, open, high, low, close, volume, buy, sell, delta, notional, tradeCount,
    } as Record<string, Value>,
  };
}

function asSeries(value: Value | undefined, n: number): Array<number | null> {
  if (Array.isArray(value)) {
    return value.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
  }
  if (typeof value === 'number' && Number.isFinite(value)) return new Array(n).fill(value);
  return new Array(n).fill(null);
}

function formatNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  if (abs >= 1) return value.toFixed(2);
  if (abs >= 0.001) return value.toFixed(4);
  return value === 0 ? '0' : value.toPrecision(3);
}

function lastFinite(values: Array<number | null>): number | null {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const v = values[i];
    if (v != null && Number.isFinite(v)) return v;
  }
  return null;
}

function computeDomain(commands: DisplayCommand[], n: number, override?: { min?: number; max?: number }): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  const scan = (values: Array<number | null>, includeZero: boolean) => {
    if (includeZero) { min = Math.min(min, 0); max = Math.max(max, 0); }
    for (const v of values) {
      if (v == null || !Number.isFinite(v)) continue;
      min = Math.min(min, v); max = Math.max(max, v);
    }
  };
  for (const cmd of commands) {
    if (cmd.t === 'line' && Array.isArray(cmd.values)) scan(asSeries(cmd.values, n), false);
    if ((cmd.t === 'histogram' || cmd.t === 'bars') && Array.isArray(cmd.values)) scan(asSeries(cmd.values, n), true);
  }
  if (override && Number.isFinite(override.min) && Number.isFinite(override.max) && (override.max as number) > (override.min as number)) {
    return { min: override.min as number, max: override.max as number };
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * 0.08;
  return { min: min - pad, max: max + pad };
}

export interface EvaluateToolInput {
  record: ChartToolRecord;
  snapshot: ChartToolSnapshot;
  params?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  instanceId?: string;
  placement?: ToolRenderOutput['placement'];
}

export function evaluateDeclarativeTool(input: EvaluateToolInput): ToolRenderOutput {
  const { record, snapshot } = input;
  const manifest = record.manifest;
  const placement = input.placement ?? (manifest.kind === 'overlay' ? 'overlay' : manifest.kind === 'dock' ? 'dock' : 'pane');
  const baseOut: ToolRenderOutput = {
    instanceId: input.instanceId ?? `${record.slug}-${record.version}`,
    toolId: record.slug,
    title: manifest.name,
    placement,
    display: [],
    readout: [],
    unavailable: null,
  };
  if (manifest.render.mode === 'sandbox') {
    return {
      ...baseOut,
      display: unavailableText('Sandboxed Chart Tools are validated and stored; this build renders declarative tools only.'),
      unavailable: 'sandbox runtime unavailable',
    };
  }
  const source = record.source as DeclarativeSource;
  if (!source || !Array.isArray(source.draw)) {
    return { ...baseOut, display: unavailableText('Chart tool has no declarative source.'), unavailable: 'missing source' };
  }
  // Capability gate.
  const caps = snapshot.capabilities ?? {};
  for (const cap of manifest.capabilities) {
    const enabled = cap === 'trades' ? caps.trades
      : cap === 'depth' ? caps.depth
      : cap === 'depthHistory' ? caps.depthHistory
      : cap === 'liquidations' ? caps.liquidations
      : false;
    if (!enabled) {
      const reason = caps.reason || snapshot.provenance?.reason || `needs ${cap} data for ${snapshot.identity.symbol}`;
      return { ...baseOut, display: unavailableText(`${manifest.name} unavailable: ${reason}`), unavailable: reason };
    }
  }
  if (manifest.dataNeeds.includes('trades') && manifest.capabilities.includes('trades') && (!snapshot.trades || snapshot.trades.length === 0)) {
    const reason = `no trade prints for ${snapshot.identity.symbol} in this window`;
    return { ...baseOut, display: unavailableText(`${manifest.name} unavailable: ${reason}`), unavailable: reason };
  }
  if (!snapshot.bars || snapshot.bars.length === 0) {
    return { ...baseOut, display: unavailableText(`${manifest.name} unavailable: no bars`), unavailable: 'no bars' };
  }

  const params = resolveParams(manifest, input.params);
  const settings = { ...(manifest.settingsSchema || {}), ...(input.settings || {}) };
  const base = buildBaseSeries(snapshot);
  const context: Record<string, Value> = { ...base.base };
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'number' || typeof value === 'boolean') context[key] = value;
  }
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value === 'number' || typeof value === 'boolean') context[key] = value;
  }

  try {
    for (const [key, expression] of Object.entries(source.compute ?? {})) {
      context[key] = evaluateExpression(expression, context, base.n);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ...baseOut, display: unavailableText(`${manifest.name}: compute error: ${message}`), unavailable: message };
  }

  const resolveSeries = (value: unknown): Array<number | null> => {
    if (typeof value === 'string') {
      if (!(value in context)) throw new Error(`unknown series '${value}'`);
      return asSeries(context[value], base.n);
    }
    if (Array.isArray(value)) return asSeries(value as Value, base.n);
    throw new Error('command is missing its values series');
  };
  const resolveScalar = (value: unknown): number => {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      if (value in context) {
        const v = context[value];
        if (typeof v === 'number') return v;
      }
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    return Number.NaN;
  };
  const visible = (showIf?: string): boolean => {
    if (!showIf) return true;
    const value = settings[showIf] ?? context[showIf];
    if (value === false) return false;
    return true;
  };
  const capPoints = (values: Array<number | null>) =>
    values.slice(0, Math.min(values.length, manifest.limits.maxPoints));

  const display: DisplayCommand[] = [];
  const readout: ReadoutItem[] = [];
  try {
    for (const raw of source.draw) {
      if (!raw || typeof raw !== 'object') continue;
      const cmd = { ...(raw as Record<string, unknown>) };
      if ('showIf' in cmd && !visible(String(cmd.showIf))) continue;
      const type = cmd.t;
      if (type === 'line') {
        const values = capPoints(resolveSeries(cmd.values));
        display.push({
          t: 'line', values, color: typeof cmd.color === 'string' ? cmd.color : undefined,
          width: typeof cmd.width === 'number' ? cmd.width : 1.5,
          dashed: cmd.dashed === true || cmd.dashed === 'true',
          label: typeof cmd.label === 'string' ? cmd.label : undefined,
        });
      } else if (type === 'histogram') {
        const values = capPoints(resolveSeries(cmd.values));
        display.push({
          t: 'histogram', values,
          color: typeof cmd.color === 'string' ? cmd.color : undefined,
          upColor: typeof cmd.upColor === 'string' ? cmd.upColor : undefined,
          downColor: typeof cmd.downColor === 'string' ? cmd.downColor : undefined,
          label: typeof cmd.label === 'string' ? cmd.label : undefined,
        });
      } else if (type === 'bars') {
        const values = capPoints(resolveSeries(cmd.values));
        display.push({
          t: 'bars', values,
          color: typeof cmd.color === 'string' ? cmd.color : undefined,
          negative: cmd.negative === true || cmd.negative === 'true',
          label: typeof cmd.label === 'string' ? cmd.label : undefined,
        });
      } else if (type === 'markers') {
        const sourceKind = cmd.source;
        if (sourceKind === 'trades') {
          const minNotional = resolveScalar(cmd.minNotional);
          const limit = Math.min(manifest.limits.maxPoints, Number(cmd.maxPoints) || 300);
          const points: MarkerPoint[] = (snapshot.trades ?? [])
            .filter((t) => Number.isFinite(t.price) && t.qty > 0 && (!Number.isFinite(minNotional) || t.price * t.qty >= minNotional))
            .sort((a, b) => tradeTimeMs(a.ts) - tradeTimeMs(b.ts))
            .slice(-limit)
            .map((t) => ({
              time: tradeTimeMs(t.ts), price: t.price, side: t.side === 'buy' ? 'up' : 'down',
              size: t.price * t.qty, label: `${t.side === 'buy' ? 'B' : 'S'} ${formatNumber(t.price * t.qty)}`,
            }));
          display.push({ t: 'markers', points, label: typeof cmd.label === 'string' ? cmd.label : undefined });
        } else if (Array.isArray(cmd.points)) {
          display.push({
            t: 'markers',
            points: (cmd.points as MarkerPoint[]).slice(0, manifest.limits.maxPoints),
            label: typeof cmd.label === 'string' ? cmd.label : undefined,
          });
        }
      } else if (type === 'rule') {
        display.push({
          t: 'rule', price: resolveScalar(cmd.price), time: resolveScalar(cmd.time),
          color: typeof cmd.color === 'string' ? cmd.color : undefined,
          label: typeof cmd.label === 'string' ? cmd.label : undefined,
          dashed: cmd.dashed === true,
        });
      } else if (type === 'text') {
        display.push({
          t: 'text', text: String(cmd.text ?? ''), time: resolveScalar(cmd.time), price: resolveScalar(cmd.price),
          x: typeof cmd.x === 'number' ? cmd.x : undefined, y: typeof cmd.y === 'number' ? cmd.y : undefined,
          color: typeof cmd.color === 'string' ? cmd.color : undefined,
          align: cmd.align === 'center' || cmd.align === 'right' ? cmd.align : 'left',
          size: typeof cmd.size === 'number' ? cmd.size : undefined,
        });
      } else if (type === 'readout') {
        const values = resolveSeries(cmd.values);
        const value = lastFinite(values);
        if (value != null) {
          const label = typeof cmd.label === 'string' ? cmd.label : manifest.name;
          readout.push({ label, value: formatNumber(value) });
        }
      } else if (type === 'table') {
        display.push({
          t: 'table',
          columns: Array.isArray(cmd.columns) ? (cmd.columns as string[]).map(String) : [],
          rows: Array.isArray(cmd.rows) ? (cmd.rows as Array<Array<string | number>>) : [],
          title: typeof cmd.title === 'string' ? cmd.title : undefined,
        });
      } else if (type === 'legend') {
        const items = Array.isArray(cmd.items) ? (cmd.items as Array<{ label: string; value?: string; color?: string }>) : [];
        display.push({ t: 'legend', items });
      } else if (type === 'zone') {
        if ([cmd.time1, cmd.time2, cmd.price1, cmd.price2].every((v) => typeof v === 'number')) {
          display.push({
            t: 'zone', time1: cmd.time1 as number, time2: cmd.time2 as number,
            price1: cmd.price1 as number, price2: cmd.price2 as number,
            fill: typeof cmd.fill === 'string' ? cmd.fill : undefined,
            stroke: typeof cmd.stroke === 'string' ? cmd.stroke : undefined,
            label: typeof cmd.label === 'string' ? cmd.label : undefined,
          });
        }
      } else if (type === 'cells') {
        display.push({ t: 'cells', cells: Array.isArray(cmd.cells) ? (cmd.cells as Array<{ time: number; price: number; buy?: number; sell?: number; text?: string; bg?: string; fg?: string }>).slice(0, manifest.limits.maxCells) : [] });
      } else if (type === 'unavailable') {
        display.push({ t: 'unavailable', message: String(cmd.message ?? 'Unavailable') });
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ...baseOut, display: unavailableText(`${manifest.name}: draw error: ${message}`), unavailable: message };
  }

  return {
    ...baseOut,
    display,
    readout,
    domain: computeDomain(display, base.n, source.domain),
  };
}

export function evaluateAttachment(
  record: ChartToolRecord,
  attachment: ChartToolAttachment,
  snapshot: ChartToolSnapshot,
): ToolRenderOutput {
  return evaluateDeclarativeTool({
    record,
    snapshot,
    params: attachment.params,
    settings: attachment.settings,
    instanceId: attachment.instanceId,
    placement: attachment.placement,
  });
}
