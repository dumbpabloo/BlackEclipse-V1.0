// Chart Tool SDK contracts: manifests, data snapshots and display lists.
// Kept framework-free so the chart engine, the sandboxed runtime and pure tests
// import the same vocabulary.

export type ChartToolKind = 'overlay' | 'pane' | 'dock' | 'study' | 'model';
export type ChartToolPlacement = 'overlay' | 'pane' | 'dock';
export type ChartToolDataNeed =
  | 'bars' | 'quote' | 'trades' | 'footprint' | 'profile'
  | 'depthSnapshot' | 'depthHistory' | 'liquidations' | 'rollup';
export type ChartToolCapability = 'trades' | 'depth' | 'depthHistory' | 'liquidations';

export interface ChartToolParamSpec {
  type: 'int' | 'float' | 'bool' | 'string' | 'select';
  default?: unknown;
  min?: number;
  max?: number;
  options?: unknown[];
  label?: string;
}

export interface ChartToolManifest {
  id: string;
  name: string;
  version: string;
  kind: ChartToolKind;
  description: string;
  params: Record<string, ChartToolParamSpec>;
  dataNeeds: ChartToolDataNeed[];
  capabilities: ChartToolCapability[];
  render: { mode: 'declarative' | 'sandbox' | 'python'; paneHeight?: number };
  settingsSchema: Record<string, unknown>;
  limits: { timeoutMs: number; maxPoints: number; maxCells: number };
}

export interface ChartToolRecord {
  slug: string;
  version: string;
  manifest: ChartToolManifest;
  source: DeclarativeSource | { source: string } | string;
  status: 'draft' | 'tested' | 'active' | 'disabled' | 'retired';
  scope?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ChartToolExample {
  slug: string;
  name: string;
  description: string;
  category?: string;
  manifest: ChartToolManifest;
  source: DeclarativeSource;
}

export interface DeclarativeSource {
  compute?: Record<string, string>;
  draw: DisplayCommand[];
  domain?: { min?: number; max?: number };
}

export interface ChartToolAttachment {
  instanceId: string;
  slug: string;
  version: string;
  placement: ChartToolPlacement;
  params: Record<string, unknown>;
  settings: Record<string, unknown>;
  visible: boolean;
}

export interface ChartToolCapabilities {
  trades?: boolean;
  depth?: boolean;
  depthHistory?: boolean;
  liquidations?: boolean;
  derived?: boolean;
  venue?: string | null;
  reason?: string | null;
  freshness?: string;
}

export interface ChartToolTrade {
  ts: number;
  price: number;
  qty: number;
  side: 'buy' | 'sell';
}

export interface ChartToolBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface ChartToolSnapshot {
  identity: { symbol: string; market: string; venue?: string; timeframe: string };
  capabilities: ChartToolCapabilities;
  provenance: { source: string; retrievedAt: string; freshness: string; reason?: string | null; derived?: boolean };
  bars: ChartToolBar[];
  trades?: ChartToolTrade[];
  footprint?: unknown;
  depth?: { bids: Array<{ price: number; qty: number }>; asks: Array<{ price: number; qty: number }>; ts?: number } | null;
  liquidations?: Array<{ ts: number; price: number; qty: number; side: 'long' | 'short' }>;
  visible?: { from: number; to: number; count: number };
  params?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

export interface MarkerPoint {
  time: number;
  price: number;
  side?: 'up' | 'down' | 'neutral';
  shape?: 'circle' | 'arrowUp' | 'arrowDown' | 'triangleUp' | 'triangleDown' | 'diamond' | 'flag';
  position?: 'aboveBar' | 'belowBar' | 'inBar';
  color?: string;
  size?: number;
  label?: string;
}

export type DisplayCommand =
  | { t: 'line'; values: string | Array<number | null>; color?: string; width?: number; dashed?: boolean; label?: string; showIf?: string }
  | { t: 'band'; upper: Array<number | null>; lower: Array<number | null>; fill?: string; upperColor?: string; lowerColor?: string; label?: string; showIf?: string }
  | { t: 'regime'; states: Array<string | number | null>; palette: Record<string, string>; labels?: Record<string, string>; opacity?: number; label?: string; showIf?: string }
  | { t: 'histogram'; values: string | Array<number | null>; color?: string; upColor?: string; downColor?: string; label?: string; showIf?: string }
  | { t: 'bars'; values: string | Array<number | null>; color?: string; negative?: boolean; label?: string; showIf?: string }
  | { t: 'candles'; values?: unknown; showIf?: string }
  | { t: 'cells'; cells: Array<{ time: number; price: number; buy?: number; sell?: number; text?: string; bg?: string; fg?: string }>; decimals?: number }
  | { t: 'heatmap'; grid?: ArrayBuffer; rows?: number; cols?: number; data?: number[][]; palette?: string }
  | { t: 'markers'; source?: 'trades'; points?: MarkerPoint[]; minNotional?: number | string; sideBy?: 'side'; maxPoints?: number; label?: string; showIf?: string }
  | { t: 'rule'; price?: number; time?: number; color?: string; label?: string; dashed?: boolean; showIf?: string }
  | { t: 'zone'; time1: number; time2: number; price1: number; price2: number; fill?: string; stroke?: string; label?: string }
  | { t: 'text'; time?: number; price?: number; x?: number; y?: number; text: string; color?: string; align?: 'left' | 'center' | 'right'; size?: number; showIf?: string }
  | { t: 'table'; columns: string[]; rows: Array<Array<string | number>>; title?: string; showIf?: string }
  | { t: 'gauge'; value: number; min?: number; max?: number; label?: string; format?: string }
  | { t: 'legend'; items: Array<{ label: string; value?: string; color?: string }> }
  | { t: 'readout'; values?: string | Array<number | null>; label?: string; format?: string; showIf?: string }
  | { t: 'unavailable'; message: string };

export interface ReadoutItem {
  label: string;
  value: string;
  color?: string;
}

export interface ToolRenderOutput {
  instanceId: string;
  toolId: string;
  title: string;
  placement: ChartToolPlacement;
  display: DisplayCommand[];
  readout: ReadoutItem[];
  domain?: { min: number; max: number };
  unavailable?: string | null;
}

export type ChartToolRenderInstance = ToolRenderOutput;

export interface ModelBundleDiagnostics {
  computeMs: number;
  barCount: number;
  warnings: string[];
  provenance: {
    symbol: string;
    market?: string;
    timeframe: string;
    source: string;
    freshness: string;
    isEvidence: false;
  };
}

export interface ModelBundleOutput {
  ok: boolean;
  instanceId: string;
  toolId: string;
  title: string;
  version: string;
  params?: Record<string, unknown>;
  overlay?: ToolRenderOutput;
  panes?: ToolRenderOutput[];
  monitor?: ToolRenderOutput;
  metrics?: Record<string, number | string>;
  diagnostics: ModelBundleDiagnostics;
  cached?: boolean;
}
