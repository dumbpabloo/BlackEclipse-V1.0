'use client';

import React, { useState } from 'react';
import { X } from '@/lib/icons';
import {
  DEFAULT_ORDER_FLOW_RULES,
  type OrderFlowRules,
} from '@/lib/order-flow/rules-and-alerts';

interface OrderFlowRulesPanelProps {
  rules: OrderFlowRules;
  onChange: (next: OrderFlowRules) => void;
  onClose: () => void;
}

export function OrderFlowRulesPanel({
  rules,
  onChange,
  onClose,
}: OrderFlowRulesPanelProps) {
  const [watchText, setWatchText] = useState(rules.watchlist.join(', '));
  const [ignoreText, setIgnoreText] = useState(rules.ignoreSymbols.join(', '));

  const parseList = (raw: string) =>
    raw
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

  return (
    <div className="glass-card rounded-xl border border-white/15 p-3.5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground">
            Terminal Rules &amp; Poll Settings
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Saved locally — controls auto-refresh, confluence threshold, OB proximity, and symbol filters
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setWatchText('');
              setIgnoreText('');
              onChange(DEFAULT_ORDER_FLOW_RULES);
            }}
            className="rounded-md border border-white/10 px-2 py-1 text-[11px] text-muted-foreground hover:bg-white/10 hover:text-foreground"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-white/10 hover:text-foreground"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-3 lg:grid-cols-6">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">Auto-Poll</span>
          <select
            value={rules.pollIntervalSec}
            onChange={(e) =>
              onChange({
                ...rules,
                pollIntervalSec: Number(e.target.value) as OrderFlowRules['pollIntervalSec'],
              })
            }
            className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 font-mono text-xs text-foreground outline-none"
          >
            <option value={0}>Manual only</option>
            <option value={15}>Every 15s</option>
            <option value={30}>Every 30s</option>
            <option value={60}>Every 60s</option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">Min Confluence</span>
          <select
            value={rules.minConfluence}
            onChange={(e) =>
              onChange({ ...rules, minConfluence: Number(e.target.value) })
            }
            className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 font-mono text-xs text-foreground outline-none"
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}/5 signals
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">OB Proximity %</span>
          <input
            type="number"
            step={0.1}
            min={0.2}
            max={3.0}
            value={rules.obProximityPct}
            onChange={(e) =>
              onChange({
                ...rules,
                obProximityPct: Math.max(0.2, Math.min(3.0, Number(e.target.value) || 1.0)),
              })
            }
            className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 font-mono text-xs text-foreground outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">Min Price</span>
          <input
            type="number"
            min={0}
            step={1}
            value={rules.minPrice}
            onChange={(e) =>
              onChange({ ...rules, minPrice: Math.max(0, Number(e.target.value) || 0) })
            }
            className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 font-mono text-xs text-foreground outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">Watchlist (pin)</span>
          <input
            type="text"
            value={watchText}
            placeholder="NVDA, AAPL"
            onChange={(e) => {
              setWatchText(e.target.value);
              onChange({ ...rules, watchlist: parseList(e.target.value) });
            }}
            className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[10px] text-muted-foreground">Ignore List</span>
          <input
            type="text"
            value={ignoreText}
            placeholder="SYM1, SYM2"
            onChange={(e) => {
              setIgnoreText(e.target.value);
              onChange({ ...rules, ignoreSymbols: parseList(e.target.value) });
            }}
            className="rounded-lg border border-white/15 bg-black/30 px-2 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground outline-none"
          />
        </label>
      </div>
    </div>
  );
}
