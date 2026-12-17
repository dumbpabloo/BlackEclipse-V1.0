// Free options-chain / flow connectors (no API keys).
//
// Crypto: Deribit public REST (`get_book_summary_by_currency` +
//   `get_last_trades_by_currency`), which carries the live option chain, IV,
//   open interest and last option prints.
// US equities: CBOE's public delayed-quotes CDN JSON, which carries the chain
//   with bid/ask/last/IV/Greeks/OI (delayed — labelled "cboe-delayed").
//
// Pure normalisers so the route and tests share one vocabulary; failures
// return an explicit unavailable payload and never fabricate contracts.

export type OptionType = 'call' | 'put';

export interface OptionChainRow {
  contract: string;
  expiry: string;
  dte: number;
  strike: number;
  type: OptionType;
  bid: number | null;
  ask: number | null;
  last: number | null;
  mark: number | null;
  iv: number | null;
  delta: number | null;
  openInterest: number | null;
  volume: number | null;
}

export interface OptionFlowPrint {
  ts: number;
  contract: string;
  expiry: string;
  strike: number;
  type: OptionType;
  price: number;
  qty: number;
  side: 'buy' | 'sell' | 'unknown';
  notional: number;
  iv: number | null;
}

export interface OptionsChainPayload {
  available: boolean;
  source: string;
  underlying: string;
  currency: string;
  spot: number | null;
  expiries: string[];
  chain: OptionChainRow[];
  flow: OptionFlowPrint[];
  reason: string | null;
}

/** Currencies with a free Deribit public option chain. */
export const DERIBIT_CURRENCIES = ['BTC', 'ETH', 'SOL', 'XRP'] as const;

const QUOTES = ['USDT', 'USDC', 'BUSD', 'USD'];

export function baseSymbol(symbol: string): string {
  const upper = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  for (const quote of QUOTES) {
    if (upper.endsWith(quote) && upper.length > quote.length) return upper.slice(0, -quote.length);
  }
  return upper;
}

export function optionsSourceForSymbol(symbol: string): 'deribit' | 'cboe' {
  const base = baseSymbol(symbol);
  return (DERIBIT_CURRENCIES as readonly string[]).includes(base) ? 'deribit' : 'cboe';
}

function num(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function positive(value: unknown): number | null {
  const n = num(value);
  return n != null && n > 0 ? n : null;
}

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

export interface ParsedOptionInstrument {
  currency: string;
  expiry: string;
  expiryMs: number;
  strike: number;
  type: OptionType;
}

/** Deribit instrument (`BTC-27DEC24-100000-C`) → structured contract. */
export function parseDeribitInstrument(name: string): ParsedOptionInstrument | null {
  const parts = String(name || '').toUpperCase().split('-');
  if (parts.length !== 4) return null;
  const [currency, dateCode, strikeCode, typeCode] = parts;
  const match = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(dateCode);
  if (!match) return null;
  const day = Number(match[1]);
  const month = MONTHS[match[2]];
  const year = 2000 + Number(match[3]);
  if (month == null || day < 1 || day > 31) return null;
  const expiryMs = Date.UTC(year, month, day, 8, 0, 0);
  const strike = Number(strikeCode);
  if (!Number.isFinite(strike) || strike <= 0) return null;
  const type: OptionType | null = typeCode === 'C' ? 'call' : typeCode === 'P' ? 'put' : null;
  if (!type) return null;
  return {
    currency,
    expiry: new Date(expiryMs).toISOString().slice(0, 10),
    expiryMs,
    strike,
    type,
  };
}

function dteFor(expiryMs: number, now: number): number {
  return Math.max(0, Math.ceil((expiryMs - now) / 86_400_000));
}

function ivFraction(value: unknown): number | null {
  const n = num(value);
  if (n == null || n <= 0) return null;
  // Deribit returns mark_iv in percent; CBOE's iv is a decimal (occasionally %).
  return n > 3 ? n / 100 : n;
}

/** Normalise Deribit public option book summaries + last option trades. */
export function normalizeDeribitOptions(input: {
  bookSummary: unknown;
  trades?: unknown;
  currency: string;
  now?: number;
}): OptionsChainPayload {
  const now = input.now ?? Date.now();
  const currency = input.currency.toUpperCase();
  const rows = Array.isArray(input.bookSummary) ? input.bookSummary : [];
  let spot: number | null = null;
  const chain: OptionChainRow[] = [];
  const expiryOrder = new Map<string, number>();
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const name = typeof row.instrument_name === 'string' ? row.instrument_name : '';
    const parsed = parseDeribitInstrument(name);
    if (!parsed) continue;
    const underlying = positive(row.underlying_price);
    if (spot == null && underlying != null) spot = underlying;
    const bid = positive(row.bid_price);
    const ask = positive(row.ask_price);
    const last = positive(row.last_price);
    const mark = positive(row.mark_price);
    const iv = ivFraction(row.mark_iv);
    chain.push({
      contract: name,
      expiry: parsed.expiry,
      dte: dteFor(parsed.expiryMs, now),
      strike: parsed.strike,
      type: parsed.type,
      bid,
      ask,
      last,
      mark: mark ?? (bid != null && ask != null ? (bid + ask) / 2 : null),
      iv,
      delta: null,
      openInterest: num(row.open_interest),
      volume: num(row.volume),
    });
    expiryOrder.set(parsed.expiry, parsed.expiryMs);
  }
  chain.sort((a, b) =>
    (expiryOrder.get(a.expiry) ?? 0) - (expiryOrder.get(b.expiry) ?? 0)
    || a.strike - b.strike
    || a.type.localeCompare(b.type));

  const flows: OptionFlowPrint[] = [];
  const rawTrades = (input.trades && typeof input.trades === 'object' && Array.isArray((input.trades as { trades?: unknown }).trades))
    ? ((input.trades as { trades: unknown[] }).trades)
    : Array.isArray(input.trades) ? input.trades : [];
  for (const raw of rawTrades) {
    if (!raw || typeof raw !== 'object') continue;
    const trade = raw as Record<string, unknown>;
    const name = typeof trade.instrument_name === 'string' ? trade.instrument_name : '';
    const parsed = parseDeribitInstrument(name);
    if (!parsed) continue;
    const price = positive(trade.price);
    const qty = positive(trade.amount);
    if (price == null || qty == null) continue;
    const direction = String(trade.direction ?? '').toLowerCase();
    flows.push({
      ts: num(trade.timestamp) ?? now,
      contract: name,
      expiry: parsed.expiry,
      strike: parsed.strike,
      type: parsed.type,
      price,
      qty,
      side: direction === 'buy' ? 'buy' : direction === 'sell' ? 'sell' : 'unknown',
      notional: price * qty,
      iv: ivFraction(trade.iv),
    });
  }
  flows.sort((a, b) => b.ts - a.ts);

  const expiries = [...new Set(chain.map((row) => row.expiry))].sort();
  return {
    available: chain.length > 0,
    source: 'deribit-public',
    underlying: currency,
    currency,
    spot,
    expiries,
    chain,
    flow: flows.slice(0, 200),
    reason: chain.length > 0 ? null : `Deribit returned no option instruments for ${currency}`,
  };
}

export interface ParsedCboeContract {
  root: string;
  expiry: string;
  expiryMs: number;
  strike: number;
  type: OptionType;
}

/** CBOE/OCC option symbol (`AAPL240621C00150000`) → contract details. */
export function parseOccOptionSymbol(symbol: string): ParsedCboeContract | null {
  const s = String(symbol || '').trim().toUpperCase();
  if (s.length < 15) return null;
  const tail = s.slice(-15);
  const root = s.slice(0, -15);
  const date = /^(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(tail);
  if (!root || !date) return null;
  const yy = 2000 + Number(date[1]);
  const mm = Number(date[2]);
  const dd = Number(date[3]);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const expiryMs = Date.UTC(yy, mm - 1, dd, 20, 0, 0); // ~16:00 ET
  const strike = Number(date[5]) / 1000;
  if (!Number.isFinite(strike) || strike <= 0) return null;
  return {
    root,
    expiry: new Date(expiryMs).toISOString().slice(0, 10),
    expiryMs,
    strike,
    type: date[4] === 'C' ? 'call' : 'put',
  };
}

/** Normalise CBOE's public delayed-quotes chain JSON. */
export function normalizeCboeOptions(raw: unknown, symbol: string, now = Date.now()): OptionsChainPayload {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).data as Record<string, unknown> | undefined : undefined;
  const options = root && Array.isArray(root.options) ? root.options : [];
  const spot = root ? positive(root.current_price) : null;
  const chain: OptionChainRow[] = [];
  const expiryOrder = new Map<string, number>();
  for (const entry of options) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const name = typeof row.option === 'string' ? row.option : '';
    const parsed = parseOccOptionSymbol(name);
    if (!parsed) continue;
    const bid = positive(row.bid);
    const ask = positive(row.ask);
    const last = positive(row.last_trade_price);
    const mark = bid != null && ask != null ? (bid + ask) / 2 : last;
    chain.push({
      contract: name,
      expiry: parsed.expiry,
      dte: dteFor(parsed.expiryMs, now),
      strike: parsed.strike,
      type: parsed.type,
      bid,
      ask,
      last,
      mark,
      iv: ivFraction(row.iv),
      delta: num(row.delta),
      openInterest: num(row.open_interest),
      volume: num(row.volume),
    });
    expiryOrder.set(parsed.expiry, parsed.expiryMs);
  }
  chain.sort((a, b) =>
    (expiryOrder.get(a.expiry) ?? 0) - (expiryOrder.get(b.expiry) ?? 0)
    || a.strike - b.strike
    || a.type.localeCompare(b.type));
  const expiries = [...new Set(chain.map((row) => row.expiry))].sort();
  return {
    available: chain.length > 0,
    source: 'cboe-delayed',
    underlying: String(symbol || '').trim().toUpperCase() || parsedRoot(chain[0]?.contract),
    currency: 'USD',
    spot: spot ?? null,
    expiries,
    chain,
    flow: [],
    reason: chain.length > 0 ? null : `CBOE delayed quotes returned no option chain for ${symbol}`,
  };
}

function parsedRoot(contract: string | undefined): string {
  if (!contract || contract.length < 16) return '';
  return contract.slice(0, -15);
}

/** Honest unavailable payload for any source. */
export function unavailableOptions(source: string, symbol: string, reason: string): OptionsChainPayload {
  return {
    available: false,
    source,
    underlying: symbol.toUpperCase(),
    currency: source === 'cboe-delayed' ? 'USD' : baseSymbol(symbol),
    spot: null,
    expiries: [],
    chain: [],
    flow: [],
    reason,
  };
}
