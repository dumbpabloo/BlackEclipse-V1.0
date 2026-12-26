'use client';

// Forward paper-trading panel over the ONE durable paper ledger. Simulation
// only: orders fill from an observed/supplied price or stay pending; missing
// marks are reported, never invented.

import React, { useCallback, useEffect, useState } from 'react';
import {
  createPaperAccount,
  listPaperAccounts,
  listPaperOrders,
  markPaperAccount,
  paperExportUrl,
  reconcilePaperAccount,
  submitPaperOrder,
  type PaperAccountView,
  type PaperOrderView,
} from '@/lib/harness/clients/paper-browser';
import { Loader2 } from '@/lib/icons';

function fmt(value: number | null | undefined, digits = 2): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'UNAVAILABLE';
}

export function ForwardPaperPanel({ onError }: { onError: (message: string | null) => void }) {
  const [accounts, setAccounts] = useState<PaperAccountView[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [orders, setOrders] = useState<PaperOrderView[]>([]);
  const [newName, setNewName] = useState('Forward paper');
  const [symbol, setSymbol] = useState('SPY');
  const [quantity, setQuantity] = useState(10);
  const [price, setPrice] = useState(100);
  const [markPrices, setMarkPrices] = useState('{}');
  const [markResult, setMarkResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadOrders = useCallback(async (id: string) => {
    try {
      setOrders(await listPaperOrders(id));
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }, [onError]);

  const refresh = useCallback(async () => {
    try {
      const rows = await listPaperAccounts();
      setAccounts(rows);
      if (selected && !rows.some((row) => row.accountId === selected)) {
        setSelected(null);
        setOrders([]);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }, [onError, selected]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const create = async () => {
    setBusy(true);
    onError(null);
    try {
      const account = await createPaperAccount({ name: newName, initialCash: 100_000 });
      setSelected(account.accountId);
      await refresh();
      await loadOrders(account.accountId);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const placeOrder = async (side: 'buy' | 'sell') => {
    if (!selected) return;
    setBusy(true);
    onError(null);
    try {
      const order = await submitPaperOrder(selected, {
        symbol,
        side,
        quantity,
        orderType: 'market',
        price,
        idempotencyKey: crypto.randomUUID(),
      });
      if (order.status !== 'filled' && order.reason) {
        onError(`${order.status}: ${order.reason}`);
      }
      await loadOrders(selected);
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const mark = async () => {
    if (!selected) return;
    let prices: Record<string, number>;
    try {
      prices = JSON.parse(markPrices) as Record<string, number>;
    } catch {
      onError('Mark prices must be a JSON object.');
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const result = await markPaperAccount(selected, prices);
      setMarkResult(`NAV ${fmt(result.nav)} · drawdown ${(result.drawdown * 100).toFixed(2)}%`);
      await refresh();
    } catch (err) {
      setMarkResult(null);
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const result = await reconcilePaperAccount(selected);
      setMarkResult(result.ok ? 'Paper book reconciles exactly from fills.' : `${result.differences.length} difference(s)`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="glass-card rounded-2xl p-4">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold">Forward paper ledger</h2>
        <span className="font-mono text-[10px] text-muted-foreground">
          simulation only · no broker access
        </span>
      </div>

      <div className="flex flex-wrap items-end gap-2 text-[11px]">
        <label className="flex flex-col gap-1 text-muted-foreground">
          New account
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-xs text-foreground"
          />
        </label>
        <button
          type="button"
          onClick={() => void create()}
          disabled={busy}
          className="rounded-lg bg-primary/20 px-3 py-1 text-xs font-medium text-primary disabled:opacity-50"
        >
          Create
        </button>
        {busy ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {accounts.map((account) => (
          <button
            key={account.accountId}
            type="button"
            onClick={() => {
              setSelected(account.accountId);
              setMarkResult(null);
              void loadOrders(account.accountId);
            }}
            className={`rounded-lg border px-2 py-1 text-[11px] ${
              selected === account.accountId
                ? 'border-primary/50 bg-primary/15 text-primary'
                : 'border-white/10 bg-black/20 text-muted-foreground'
            }`}
          >
            {account.name ?? account.accountId} · cash {fmt(account.cash)}
          </button>
        ))}
        {accounts.length === 0 ? (
          <span className="text-xs text-muted-foreground">No paper accounts yet.</span>
        ) : null}
      </div>

      {selected ? (
        <div className="mt-3 flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 text-[11px] md:grid-cols-4">
            <label className="flex flex-col gap-1 text-muted-foreground">
              Symbol
              <input
                value={symbol}
                onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-xs text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-muted-foreground">
              Quantity
              <input
                type="number"
                value={quantity}
                onChange={(e) => setQuantity(Number(e.target.value))}
                className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-xs text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-muted-foreground">
              Price
              <input
                type="number"
                step="any"
                value={price}
                onChange={(e) => setPrice(Number(e.target.value))}
                className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-xs text-foreground"
              />
            </label>
            <div className="flex items-end gap-1">
              <button
                type="button"
                onClick={() => void placeOrder('buy')}
                disabled={busy}
                className="rounded-lg bg-emerald-500/20 px-2 py-1 text-xs text-emerald-300 disabled:opacity-50"
              >
                Buy
              </button>
              <button
                type="button"
                onClick={() => void placeOrder('sell')}
                disabled={busy}
                className="rounded-lg bg-red-500/20 px-2 py-1 text-xs text-red-300 disabled:opacity-50"
              >
                Sell
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="text-xs">
              <div className="mb-1 text-[11px] text-muted-foreground">
                Orders ({orders.length})
              </div>
              {orders.length === 0 ? (
                <div className="text-muted-foreground">No paper orders yet.</div>
              ) : (
                <div className="flex max-h-40 flex-col gap-1 overflow-auto font-mono text-[11px]">
                  {orders.map((order) => (
                    <div key={order.orderId} className="rounded bg-black/20 px-2 py-1">
                      {order.side} {order.quantity} {order.symbol}
                      {order.outcome ? (
                        <span className="ml-1 rounded bg-primary/15 px-1 text-[10px] text-primary">
                          {order.outcome}
                        </span>
                      ) : null}
                      {' '}· {order.status}
                      {order.filledPrice !== null && order.filledPrice !== undefined ? ` @ ${order.filledPrice}` : ''}
                      {order.reason ? ` (${order.reason})` : ''}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 text-xs">
              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                Mark prices JSON (e.g. {'{"SPY": 101.5}'})
                <input
                  value={markPrices}
                  onChange={(e) => setMarkPrices(e.target.value)}
                  className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 font-mono text-[11px] text-foreground"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void mark()}
                  disabled={busy}
                  className="rounded-lg bg-primary/20 px-2 py-1 text-[11px] text-primary disabled:opacity-50"
                >
                  Mark to market
                </button>
                <button
                  type="button"
                  onClick={() => void reconcile()}
                  disabled={busy}
                  className="rounded-lg bg-white/10 px-2 py-1 text-[11px] disabled:opacity-50"
                >
                  Reconcile
                </button>
                <a
                  className="rounded-lg bg-white/10 px-2 py-1 text-[11px]"
                  href={paperExportUrl(selected, 'csv')}
                >
                  Export CSV
                </a>
              </div>
              {markResult ? (
                <div className="font-mono text-[11px] text-muted-foreground">{markResult}</div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
