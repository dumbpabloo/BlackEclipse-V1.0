// Orderflow depth history grid: snapshots -> time x price heatmap.
// Mirrors python/harness/orderflow/depth.py. Columns are time buckets, rows are
// price steps, cells are resting shares (bids + asks). Columns before the first
// snapshot are unknown (`null`), never zero.

export interface DepthSnapshotRow {
  ts: number;
  bids: Array<[number, number] | { price: number; qty?: number; size?: number }>;
  asks: Array<[number, number] | { price: number; qty?: number; size?: number }>;
}

export interface DepthGrid {
  from: number;
  to: number;
  res: number;
  columns: number;
  rows: number;
  lo: number;
  hi: number;
  stepsPerRow: number;
  tickSteps: number;
  priceScale: number;
  knownUntil: number | null;
  reference: number;
  known: boolean[];
  shares: Array<Array<number | null>>;
  reason?: string;
}

export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0.01;
  const exponent = Math.floor(Math.log10(raw));
  const fraction = raw / 10 ** exponent;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  return nice * 10 ** exponent;
}

function levels(raw: unknown): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (!Array.isArray(raw)) return out;
  for (const entry of raw) {
    let price = Number.NaN;
    let qty = Number.NaN;
    if (Array.isArray(entry) && entry.length >= 2) {
      price = Number(entry[0]);
      qty = Number(entry[1]);
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      price = Number(obj.price);
      qty = Number(obj.qty ?? obj.size);
    }
    if (Number.isFinite(price) && Number.isFinite(qty) && qty > 0) out.push([price, qty]);
  }
  return out;
}

function deriveStep(prices: number[]): number {
  const ordered = [...new Set(prices.filter((p) => Number.isFinite(p)).map((p) => Number(p.toFixed(12))))].sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i] > ordered[i - 1]) gaps.push(ordered[i] - ordered[i - 1]);
  }
  if (gaps.length) return Math.min(...gaps);
  if (ordered.length >= 2) return niceStep(Math.max((ordered[ordered.length - 1] - ordered[0]) / 60, 1e-8));
  return 0.01;
}

export function buildDepthGrid(
  snapshots: DepthSnapshotRow[],
  options: {
    from: number;
    to: number;
    res?: number;
    priceStep?: number;
    maxRows?: number;
    maxCells?: number;
  }
): DepthGrid {
  const maxRows = options.maxRows ?? 120;
  const maxCells = options.maxCells ?? 120_000;
  const from = options.from;
  const to = options.to;
  if (to <= from) throw new Error('to must be after from');
  let res = options.res && options.res > 0 ? options.res : 10_000;
  let columns = Math.max(1, Math.floor((to - from) / res) + 1);
  if (columns > 2000) {
    res = Math.ceil((to - from) / 1999);
    columns = Math.max(1, Math.floor((to - from) / res) + 1);
  }
  const parsed = snapshots
    .map((row) => ({
      ts: Number(row.ts),
      bids: levels(row.bids),
      asks: levels(row.asks),
    }))
    .filter((row) => Number.isFinite(row.ts) && row.ts > 0)
    .sort((a, b) => a.ts - b.ts);
  const base = {
    from, to, res, columns, rows: 0, lo: 0, hi: 0, stepsPerRow: 1, tickSteps: 1,
    priceScale: 1, knownUntil: null as number | null, reference: 1,
    known: new Array<boolean>(columns).fill(false), shares: [] as Array<Array<number | null>>,
  };
  if (parsed.length === 0) return { ...base, reason: 'no depth snapshots in this window' };
  const prices: number[] = [];
  for (const snap of parsed) {
    for (const [p] of snap.bids) prices.push(p);
    for (const [p] of snap.asks) prices.push(p);
  }
  if (prices.length === 0) {
    return { ...base, knownUntil: parsed[parsed.length - 1].ts, reason: 'depth snapshots have no levels' };
  }
  const step = options.priceStep && options.priceStep > 0 ? options.priceStep : deriveStep(prices);
  const loRaw = Math.min(...prices);
  const hiRaw = Math.max(...prices);
  const spanSteps = Math.ceil((hiRaw - loRaw) / step) + 1;
  let stepsPerRow = Math.max(1, Math.ceil(spanSteps / Math.max(1, maxRows)));
  let rows = Math.max(1, Math.ceil(spanSteps / stepsPerRow));
  while (rows * columns > maxCells && stepsPerRow < spanSteps) {
    stepsPerRow *= 2;
    rows = Math.max(1, Math.ceil(spanSteps / stepsPerRow));
  }
  const rowStep = step * stepsPerRow;
  const lo = Math.floor(loRaw / rowStep) * rowStep;

  const shares: Array<Array<number | null>> = Array.from({ length: rows }, () => new Array<number | null>(columns).fill(null));
  const known = new Array<boolean>(columns).fill(false);
  let cursor = 0;
  let latest: (typeof parsed)[number] | null = null;
  for (let col = 0; col < columns; col += 1) {
    const colEnd = from + (col + 1) * res;
    while (cursor < parsed.length && parsed[cursor].ts < colEnd) {
      if (parsed[cursor].ts >= from) latest = parsed[cursor];
      cursor += 1;
    }
    if (!latest) continue;
    known[col] = true;
    const acc = new Array<number>(rows).fill(0);
    for (const [price, qty] of latest.bids) {
      const idx = Math.floor((price - lo) / rowStep);
      if (idx >= 0 && idx < rows) acc[idx] += qty;
    }
    for (const [price, qty] of latest.asks) {
      const idx = Math.floor((price - lo) / rowStep);
      if (idx >= 0 && idx < rows) acc[idx] += qty;
    }
    for (let r = 0; r < rows; r += 1) shares[r][col] = acc[r];
  }
  const positives = shares.flat().filter((v): v is number => v != null && v > 0).sort((a, b) => a - b);
  const reference = positives.length
    ? positives[Math.min(positives.length - 1, Math.floor(positives.length * 0.995))]
    : 1;
  return {
    from, to, res, columns, rows, lo, hi: lo + rows * stepsPerRow * step,
    stepsPerRow, tickSteps: 1, priceScale: step,
    knownUntil: parsed[parsed.length - 1].ts,
    reference: Math.max(1, reference), known, shares,
  };
}
