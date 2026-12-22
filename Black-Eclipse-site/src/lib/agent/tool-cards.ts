// Deterministic data cards projected from a tool result payload.
//
// The runtime builds the card from `result.data`; this module only validates
// and bounds it. A malformed or unknown card is DROPPED (null), never rendered
// partially, so a bad payload cannot put a figure on screen.

export type ToolCardKind =
  | "quote" | "price_history" | "screener" | "options_chain"
  | "sec_filing" | "web_search" | "generic";

export interface ToolCardField {
  label: string;
  value: string;
  unit?: string;
  delta?: number;
}

export interface ToolCardColumn {
  key: string;
  label: string;
  align?: "left" | "center" | "right";
}

export interface ToolCardTable {
  columns: ToolCardColumn[];
  rows: Record<string, string>[];
}

export interface ToolCard {
  schemaVersion: number;
  kind: ToolCardKind;
  title: string;
  symbol: string;
  asOf: string;
  source: string;
  status: "ok" | "stale" | "unavailable";
  fields: ToolCardField[];
  table: ToolCardTable | null;
  note: string;
  payloadSha256: string;
}

const MAX_FIELDS = 12;
const MAX_ROWS = 12;
const MAX_COLUMNS = 8;
const MAX_TEXT = 240;

const KINDS = new Set<ToolCardKind>([
  "quote", "price_history", "screener", "options_chain",
  "sec_filing", "web_search", "generic",
]);

function text(value: unknown, limit = MAX_TEXT): string {
  if (typeof value === "string") return value.slice(0, limit);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function optionalText(value: unknown, limit = MAX_TEXT): string | undefined {
  const out = text(value, limit);
  return out || undefined;
}

function coerceField(value: unknown): ToolCardField | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const label = text(raw.label, 60);
  const body = text(raw.value);
  if (!label || !body) return null;
  const field: ToolCardField = { label, value: body };
  const unit = optionalText(raw.unit, 20);
  if (unit) field.unit = unit;
  if (typeof raw.delta === "number" && Number.isFinite(raw.delta)) field.delta = raw.delta;
  return field;
}

function coerceTable(value: unknown): ToolCardTable | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null;
  const columns: ToolCardColumn[] = [];
  for (const column of raw.columns.slice(0, MAX_COLUMNS)) {
    if (!column || typeof column !== "object") continue;
    const entry = column as Record<string, unknown>;
    const key = text(entry.key, 80);
    const label = text(entry.label, 80);
    if (!key || !label) continue;
    columns.push({
      key,
      label,
      ...(entry.align === "right" ? { align: "right" as const } : {}),
    });
  }
  if (!columns.length) return null;
  const rows: Record<string, string>[] = [];
  for (const row of raw.rows.slice(0, MAX_ROWS)) {
    if (!row || typeof row !== "object") continue;
    const source = row as Record<string, unknown>;
    const clean: Record<string, string> = {};
    for (const column of columns) clean[column.key] = text(source[column.key]);
    rows.push(clean);
  }
  return rows.length ? { columns, rows } : null;
}

const DIAGNOSTIC_FIELD_LABELS = new Set([
  "available",
  "connectionid",
  "kind",
  "mode",
  "connection",
  "terminal",
  "error",
]);

/**
 * Whether a card belongs in the chat transcript.
 *
 * `generic` is the fallback projection: a dump of whatever scalar fields and
 * rows a tool returned when no known shape matched. Unavailable results and
 * broker/connection diagnostic dumps are tool plumbing — connection ids, mode
 * and `available:false` are not answers and should stay out of the transcript.
 * Typed cards that carry real data stay.
 */
export function isDisplayableToolCard(card: ToolCard): boolean {
  if (card.kind === "generic") return false;
  if (card.status === "unavailable") return false;
  if (card.fields.length > 0 && card.fields.every((field) => DIAGNOSTIC_FIELD_LABELS.has(field.label.trim().toLowerCase()))) {
    return false;
  }
  if (card.kind === "quote" && !card.symbol.trim()) return false;
  return true;
}

export function coerceToolCard(value: unknown): ToolCard | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== 1) return null;
  const kind = text(raw.kind, 40) as ToolCardKind;
  if (!KINDS.has(kind)) return null;
  const title = text(raw.title, 120);
  if (!title) return null;
  const status = text(raw.status, 20);
  const fields = Array.isArray(raw.fields)
    ? raw.fields.map(coerceField).filter((field): field is ToolCardField => field !== null).slice(0, MAX_FIELDS)
    : [];
  const table = coerceTable(raw.table);
  if (!fields.length && !table) return null;
  return {
    schemaVersion: 1,
    kind,
    title,
    symbol: text(raw.symbol, 40),
    asOf: text(raw.asOf, 80),
    source: text(raw.source, 120),
    status: status === "stale" || status === "unavailable" ? status : "ok",
    fields,
    table,
    note: text(raw.note, 200),
    payloadSha256: text(raw.payloadSha256, 64),
  };
}
