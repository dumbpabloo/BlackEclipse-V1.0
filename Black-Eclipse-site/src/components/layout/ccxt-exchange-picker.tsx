"use client";

// Searchable CCXT exchange picker for the broker connection form.
// Fetches the installed `ccxt.exchanges` list from `/trading/ccxt/exchanges`
// when available, and always falls back cleanly to manual `exchangeId` entry.

import { useEffect, useMemo, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function CcxtExchangePicker({
  exchangeId,
  setExchangeId,
  defaultType,
  setDefaultType,
  sandbox,
  setSandbox,
  inputClass,
}: {
  exchangeId: string;
  setExchangeId: (value: string) => void;
  defaultType: string;
  setDefaultType: (value: string) => void;
  sandbox: boolean;
  setSandbox: (value: boolean) => void;
  inputClass: string;
}) {
  const [exchanges, setExchanges] = useState<string[]>([]);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showList, setShowList] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/trading/ccxt/exchanges")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (Array.isArray(data.exchanges)) setExchanges(data.exchanges);
        if (!data.available && data.unavailableReason) {
          setUnavailableReason(String(data.unavailableReason));
        }
      })
      .catch(() => {
        if (active) setUnavailableReason("Could not load CCXT exchange list; enter exchangeId manually.");
      });
    return () => {
      active = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = (query || exchangeId).trim().toLowerCase();
    const list = q ? exchanges.filter((id) => id.toLowerCase().includes(q)) : exchanges;
    return list.slice(0, 40);
  }, [exchanges, query, exchangeId]);

  return (
    <>
      <div className="col-span-2 space-y-1 relative">
        <span className="text-[10px] tracking-normal text-muted-foreground">
          CCXT exchange ID (required)
        </span>
        <input
          value={exchangeId}
          onFocus={() => setShowList(true)}
          onBlur={() => setTimeout(() => setShowList(false), 150)}
          onChange={(event) => {
            const val = event.target.value;
            setExchangeId(val);
            setQuery(val);
            setShowList(true);
          }}
          placeholder="e.g. hyperliquid, phemex, htx, poloniex"
          autoComplete="off"
          className={inputClass}
        />
        {showList && filtered.length > 0 && (
          <div className="absolute z-30 mt-1 max-h-40 w-full overflow-y-auto rounded-xl border border-white/15 bg-background/95 p-1 backdrop-blur-xl">
            {filtered.map((id) => (
              <button
                key={id}
                type="button"
                onMouseDown={() => {
                  setExchangeId(id);
                  setQuery("");
                  setShowList(false);
                }}
                className="block w-full rounded-lg px-2 py-1 text-left font-mono text-[11px] text-foreground hover:bg-white/10"
              >
                {id}
              </button>
            ))}
          </div>
        )}
        {unavailableReason && (
          <span className="block text-[10px] text-amber-200/80">{unavailableReason}</span>
        )}
        <span className="block text-[10px] leading-relaxed text-muted-foreground/80">
          Connects to 100+ crypto exchanges, DEXs &amp; prediction markets. Leave API keys blank for
          public quotes, or add a <span className="font-medium text-foreground">read-only</span> API
          key to view balances, positions &amp; orders. Trading stays disabled by default.
        </span>
      </div>
      <label className="space-y-1">
        <span className="text-[10px] tracking-normal text-muted-foreground">Market type</span>
        <Select value={defaultType || "spot"} onValueChange={(v) => setDefaultType(v || "spot")}>
          <SelectTrigger className={`${inputClass} h-auto w-full justify-between py-1.5`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="min-w-[var(--anchor-width)]">
            <SelectItem value="spot">Spot</SelectItem>
            <SelectItem value="swap">Swap (perpetual)</SelectItem>
            <SelectItem value="future">Future</SelectItem>
            <SelectItem value="option">Option</SelectItem>
          </SelectContent>
        </Select>
      </label>
      <label className="flex items-end gap-2 pb-1.5">
        <input
          type="checkbox"
          checked={sandbox}
          onChange={(event) => setSandbox(event.target.checked)}
          className="h-3.5 w-3.5 rounded border-white/20"
        />
        <span className="text-[10px] tracking-normal text-muted-foreground">
          Sandbox / testnet
        </span>
      </label>
    </>
  );
}
