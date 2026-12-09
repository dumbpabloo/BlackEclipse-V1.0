// ── OHLCV normalisation ────────────────────────────────────────────────────
// A connector's raw payload is provider-shaped. Charts, backtests and the
// acceptance contract need ONE shape per bar:
//
//   { timestamp, open, high, low, close, volume }
//
// This module never guesses. If a payload is a tick/order-book/quote schema it
// is refused with `NOT_OHLCV` instead of being passed through as candles. The
// provider (LSE) returns `{ columns, rows }` with `time` rather than
// `timestamp`; `trades` is carried as an extra and never folded into `volume`.

export interface OhlcvBar {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type OhlcvErrorCode = "NOT_OHLCV" | "EMPTY" | "BAD_ROW";

export class OhlcvShapeError extends Error {
  readonly code: OhlcvErrorCode;
  constructor(code: OhlcvErrorCode, message: string) {
    super(message);
    this.name = "OhlcvShapeError";
    this.code = code;
  }
}

const REQUIRED = ["open", "high", "low", "close", "volume"] as const;
const TIMESTAMP_KEYS = ["time", "timestamp", "date", "datetime", "ts"];
/** Columns that identify a non-candle feed. Seeing one is a hard refusal. */
const NON_CANDLE = ["bid_price", "ask_price", "bid_size", "ask_size", "action", "order_id", "price", "size", "kind"];

type Row = Record<string, unknown>;

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && value !== "\\N") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * LSE emits `2026-10-22 23:10:00` (UTC) and daily bars may emit `2026-10-01`.
 * Emit a single ISO-8601 UTC form so downstream code never parses two shapes.
 */
export function toIsoTimestamp(raw: unknown): string | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const text = raw.trim();
  const withT = text.includes("T") ? text : text.replace(" ", "T");
  const utc = /(?:Z|[+-]\d{2}:?\d{2})$/.test(withT) ? withT : `${withT}Z`;
  const parsed = new Date(utc);
  if (Number.isNaN(parsed.getTime())) return null;
  // A bare date stays a bare date: it is a session label, not a midnight bar.
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : parsed.toISOString();
}

function rowsOf(payload: unknown): { rows: Row[]; columns?: string[] } {
  if (Array.isArray(payload)) {
    return { rows: payload.filter((r): r is Row => Boolean(r) && typeof r === "object" && !Array.isArray(r)) };
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const columns = Array.isArray(obj.columns)
      ? obj.columns.filter((c): c is string => typeof c === "string")
      : undefined;
    const raw = obj.rows;
    if (Array.isArray(raw)) {
      if (raw.length > 0 && Array.isArray(raw[0])) {
        // Columnar form: each row is an array aligned to `columns`.
        if (!columns) throw new OhlcvShapeError("NOT_OHLCV", "rows are arrays but no columns were declared");
        const aligned = (raw as unknown[][]).map((cells) => {
          const row: Row = {};
          columns.forEach((name, i) => { row[name] = cells[i]; });
          return row;
        });
        return { rows: aligned, columns };
      }
      return { rows: raw.filter((r): r is Row => Boolean(r) && typeof r === "object"), columns };
    }
    // A single row object (e.g. a one-bar preview).
    if (TIMESTAMP_KEYS.some((k) => k in obj)) return { rows: [obj], columns };
  }
  return { rows: [] };
}

/**
 * Normalise a provider payload into OHLCV bars.
 *
 * Throws `OhlcvShapeError`:
 *   - `NOT_OHLCV` when the columns are a tick/quote/book schema or an OHLCV
 *     column is missing (no silent pass-through),
 *   - `EMPTY` when the payload carries no rows,
 *   - `BAD_ROW` when a row cannot produce a numeric bar.
 */
export function normaliseOhlcv(payload: unknown): { bars: OhlcvBar[]; extraColumns: string[] } {
  const { rows, columns } = rowsOf(payload);
  const seen = new Set<string>(columns ?? Object.keys(rows[0] ?? {}));

  const nonCandle = NON_CANDLE.filter((c) => seen.has(c));
  const missing = REQUIRED.filter((c) => !seen.has(c));
  if (nonCandle.length > 0 || missing.length > 0) {
    const detail = nonCandle.length > 0
      ? `it looks like a ${nonCandle.join("/")} feed`
      : `missing ${missing.join(", ")}`;
    throw new OhlcvShapeError(
      "NOT_OHLCV",
      `Payload is not OHLCV: ${detail}. Columns: ${[...seen].join(", ") || "none"}`
    );
  }
  if (rows.length === 0) throw new OhlcvShapeError("EMPTY", "The response carried no bars");

  const timestampKey = TIMESTAMP_KEYS.find((k) => seen.has(k));
  if (!timestampKey) {
    throw new OhlcvShapeError("NOT_OHLCV", `Payload has OHLCV columns but no timestamp (${TIMESTAMP_KEYS.join("/")})`);
  }

  let bars: OhlcvBar[];
  try {
    bars = rows.map((row, index) => {
      const timestamp = toIsoTimestamp(row[timestampKey]);
      const numbers = REQUIRED.map((key) => toNumber(row[key]));
      if (timestamp === null || numbers.some((n) => n === null)) {
        throw new OhlcvShapeError("BAD_ROW", `Bar ${index} is not a complete OHLCV row`);
      }
      const [open, high, low, close, volume] = numbers as number[];
      return { timestamp, open, high, low, close, volume };
    });
  } catch (err) {
    if (err instanceof OhlcvShapeError) throw err;
    throw new OhlcvShapeError("BAD_ROW", err instanceof Error ? err.message : "Bar could not be normalised");
  }

  const extraColumns = [...seen].filter(
    (c) => !REQUIRED.includes(c as (typeof REQUIRED)[number]) && c !== timestampKey
  );
  return { bars, extraColumns };
}
