// Local paper-trading account (demo fills, no broker).
//
// Simulated only: orders fill immediately at the supplied live quote/book price
// and are persisted in localStorage. Clearly named "paper"/"demo" everywhere;
// this never claims to be a broker order or real position. Pure reducers so the
// DOM ticket and tests share one accounting model.

export type PaperSide = 'buy' | 'sell';

export interface PaperOrder {
  id: string;
  symbol: string;
  side: PaperSide;
  qty: number;
  price: number;
  notional: number;
  ts: number;
}

export interface PaperPosition {
  symbol: string;
  qty: number;
  avgPrice: number;
}

export interface PaperAccount {
  startingCash: number;
  cash: number;
  positions: Record<string, PaperPosition>;
  orders: PaperOrder[];
}

export const PAPER_STORAGE_KEY = 'be.paper.account.v1';
export const DEFAULT_PAPER_CASH = 100_000;
const EPS = 1e-9;

export function createPaperAccount(startingCash = DEFAULT_PAPER_CASH): PaperAccount {
  const cash = Number.isFinite(startingCash) && startingCash > 0 ? startingCash : DEFAULT_PAPER_CASH;
  return { startingCash: cash, cash, positions: {}, orders: [] };
}

export interface PaperOrderInput {
  symbol: string;
  side: PaperSide;
  qty: number;
  price: number;
  ts?: number;
}

/** Execute a simulated market fill at `price` against the paper account. */
export function executePaperOrder(
  account: PaperAccount,
  input: PaperOrderInput
): { account: PaperAccount; order?: PaperOrder; error?: string } {
  const symbol = String(input.symbol || '').trim().toUpperCase();
  const qty = Number(input.qty);
  const price = Number(input.price);
  if (!symbol) return { account, error: 'symbol is required' };
  if (!Number.isFinite(qty) || qty <= 0) return { account, error: 'Quantity must be greater than 0' };
  if (!Number.isFinite(price) || price <= 0) return { account, error: 'No live price available for paper fill' };
  const notional = qty * price;
  const ts = input.ts ?? Date.now();
  const positions = { ...account.positions };

  if (input.side === 'buy') {
    if (notional > account.cash + EPS) {
      return { account, error: `Insufficient paper cash (need ${notional.toFixed(2)})` };
    }
    const existing = positions[symbol];
    const nextQty = (existing?.qty ?? 0) + qty;
    const nextAvg = ((existing?.qty ?? 0) * (existing?.avgPrice ?? 0) + notional) / nextQty;
    positions[symbol] = { symbol, qty: nextQty, avgPrice: nextAvg };
    const order: PaperOrder = { id: paperOrderId(ts), symbol, side: 'buy', qty, price, notional, ts };
    return {
      account: {
        ...account,
        cash: account.cash - notional,
        positions,
        orders: [order, ...account.orders].slice(0, 200),
      },
      order,
    };
  }

  const existing = positions[symbol];
  if (!existing || existing.qty < qty - EPS) {
    return { account, error: `No paper position to sell (have ${existing?.qty ?? 0})` };
  }
  const remaining = existing.qty - qty;
  if (remaining <= EPS) delete positions[symbol];
  else positions[symbol] = { ...existing, qty: remaining };
  const order: PaperOrder = { id: paperOrderId(ts), symbol, side: 'sell', qty, price, notional, ts };
  return {
    account: {
      ...account,
      cash: account.cash + notional,
      positions,
      orders: [order, ...account.orders].slice(0, 200),
    },
    order,
  };
}

function paperOrderId(ts: number): string {
  return `paper-${ts.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function paperEquity(account: PaperAccount, prices: Record<string, number> = {}): number {
  let equity = account.cash;
  for (const position of Object.values(account.positions)) {
    const mark = prices[position.symbol] ?? position.avgPrice;
    equity += position.qty * mark;
  }
  return equity;
}

export function paperPositionPnl(
  account: PaperAccount,
  symbol: string,
  price: number | null
): { qty: number; avgPrice: number; pnl: number | null } {
  const position = account.positions[symbol.toUpperCase()];
  if (!position) return { qty: 0, avgPrice: 0, pnl: null };
  const mark = price != null && Number.isFinite(price) ? price : null;
  return {
    qty: position.qty,
    avgPrice: position.avgPrice,
    pnl: mark != null ? (mark - position.avgPrice) * position.qty : null,
  };
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Load the paper account from storage; corrupt payloads fall back cleanly. */
export function loadPaperAccount(storage?: StorageLike | null): PaperAccount {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return createPaperAccount();
    const raw = store.getItem(PAPER_STORAGE_KEY);
    if (!raw) return createPaperAccount();
    const parsed = JSON.parse(raw) as Partial<PaperAccount> | null;
    if (!parsed || typeof parsed !== 'object') return createPaperAccount();
    const startingCash = Number(parsed.startingCash);
    const cash = Number(parsed.cash);
    if (!Number.isFinite(startingCash) || !Number.isFinite(cash)) return createPaperAccount();
    const positions: Record<string, PaperPosition> = {};
    if (parsed.positions && typeof parsed.positions === 'object') {
      for (const [symbol, pos] of Object.entries(parsed.positions)) {
        if (!pos || typeof pos !== 'object') continue;
        const qty = Number((pos as PaperPosition).qty);
        const avgPrice = Number((pos as PaperPosition).avgPrice);
        if (Number.isFinite(qty) && qty > 0 && Number.isFinite(avgPrice) && avgPrice > 0) {
          positions[symbol.toUpperCase()] = { symbol: symbol.toUpperCase(), qty, avgPrice };
        }
      }
    }
    const orders = Array.isArray(parsed.orders)
      ? parsed.orders.filter((order): order is PaperOrder => Boolean(order && typeof order === 'object' && typeof (order as PaperOrder).id === 'string')).slice(0, 200)
      : [];
    return { startingCash, cash, positions, orders };
  } catch {
    return createPaperAccount();
  }
}

export function savePaperAccount(account: PaperAccount, storage?: StorageLike | null): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    store?.setItem(PAPER_STORAGE_KEY, JSON.stringify(account));
  } catch {
    /* storage unavailable — keep the in-memory account */
  }
}

export function resetPaperAccount(storage?: StorageLike | null): PaperAccount {
  const fresh = createPaperAccount();
  savePaperAccount(fresh, storage);
  return fresh;
}
