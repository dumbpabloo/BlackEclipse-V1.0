'use client';

// Options Lab panel: saves option structures, asks Python for deterministic
// payoff/Greeks, and renders the returned numbers. Nothing is computed here.

import React, { useCallback, useEffect, useState } from 'react';
import {
  analyzeOptionStrategy,
  createOptionStrategy,
  deleteOptionStrategy,
  listOptionStrategies,
  optionExportUrl,
  type OptionLeg,
  type OptionsAnalysis,
  type OptionStrategyRecord,
} from '@/lib/harness/clients/options-browser';
import { Loader2, Play, Trash2 } from '@/lib/icons';

const DEFAULT_LEGS: OptionLeg[] = [
  { type: 'call', side: 'long', strike: 100, premium: 5, quantity: 1 },
];

function fmt(value: number | null | undefined, digits = 2): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'UNAVAILABLE';
}

export function OptionsLabPanel({ onError }: { onError: (message: string | null) => void }) {
  const [strategies, setStrategies] = useState<OptionStrategyRecord[]>([]);
  const [name, setName] = useState('Long call 100');
  const [underlying, setUnderlying] = useState('SPY');
  const [legsText, setLegsText] = useState(() => JSON.stringify(DEFAULT_LEGS, null, 2));
  const [spotMin, setSpotMin] = useState(80);
  const [spotMax, setSpotMax] = useState(120);
  const [timeToExpiry, setTimeToExpiry] = useState(0.5);
  const [iv, setIv] = useState(0.25);
  const [selected, setSelected] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<OptionsAnalysis | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStrategies(await listOptionStrategies());
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = async () => {
    let legs: OptionLeg[];
    try {
      legs = JSON.parse(legsText) as OptionLeg[];
    } catch {
      onError('Legs must be valid JSON.');
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const saved = await createOptionStrategy({ name, underlying, legs });
      setSelected(saved.strategyId);
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const analyze = async (id: string) => {
    setBusy(true);
    onError(null);
    try {
      setSelected(id);
      setAnalysis(await analyzeOptionStrategy(id, { spotMin, spotMax, timeToExpiry, iv }));
    } catch (err) {
      setAnalysis(null);
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await deleteOptionStrategy(id);
      if (selected === id) {
        setSelected(null);
        setAnalysis(null);
      }
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="glass-card rounded-2xl p-4">
      <div className="mb-3 flex items-center gap-2">
        <Play className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-semibold">Options Lab</h2>
        <span className="font-mono text-[10px] text-muted-foreground">
          Python payoff / Greeks · computed values only
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-xs text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Underlying
          <input
            value={underlying}
            onChange={(e) => setUnderlying(e.target.value)}
            className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-xs text-foreground"
          />
        </label>
      </div>

      <label className="mt-3 flex flex-col gap-1 text-[11px] text-muted-foreground">
        Legs (JSON array: type, side, strike, premium, quantity)
        <textarea
          value={legsText}
          onChange={(e) => setLegsText(e.target.value)}
          rows={4}
          className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 font-mono text-[11px] text-foreground"
        />
      </label>

      <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] md:grid-cols-4">
        {[
          ['Spot min', spotMin, setSpotMin],
          ['Spot max', spotMax, setSpotMax],
          ['Expiry (y)', timeToExpiry, setTimeToExpiry],
          ['IV', iv, setIv],
        ].map(([label, value, setter]) => (
          <label key={String(label)} className="flex flex-col gap-1 text-muted-foreground">
            {String(label)}
            <input
              type="number"
              step="any"
              value={value as number}
              onChange={(e) => (setter as (n: number) => void)(Number(e.target.value))}
              className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-xs text-foreground"
            />
          </label>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="rounded-lg bg-primary/20 px-3 py-1 text-xs font-medium text-primary disabled:opacity-50"
        >
          Save strategy
        </button>
        {busy ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="flex flex-col gap-2">
          <div className="text-[11px] font-medium text-muted-foreground">
            Saved strategies ({strategies.length})
          </div>
          {strategies.length === 0 ? (
            <div className="text-xs text-muted-foreground">No saved option strategies yet.</div>
          ) : (
            strategies.map((item) => (
              <div
                key={item.strategyId}
                className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/20 px-2 py-1.5 text-xs"
              >
                <span className="min-w-0 flex-1 truncate">
                  {item.name} <span className="text-muted-foreground">({item.legs.length} legs)</span>
                </span>
                <button
                  type="button"
                  onClick={() => void analyze(item.strategyId)}
                  disabled={busy}
                  className="rounded bg-primary/20 px-2 py-0.5 text-[11px] text-primary disabled:opacity-50"
                >
                  Analyze
                </button>
                <button
                  type="button"
                  onClick={() => void remove(item.strategyId)}
                  disabled={busy}
                  className="rounded p-1 text-muted-foreground hover:text-red-400 disabled:opacity-50"
                  aria-label={`Delete ${item.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="rounded-lg border border-white/10 bg-black/20 p-3 text-xs">
          {analysis ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{analysis.name ?? selected}</span>
                {analysis.model ? (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    model={analysis.model}
                  </span>
                ) : null}
                {selected ? (
                  <a
                    className="ml-auto text-[11px] text-primary underline"
                    href={optionExportUrl(selected, 'csv', { spotMin, spotMax, timeToExpiry, iv })}
                  >
                    Export CSV
                  </a>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="text-muted-foreground">Max profit</div>
                  <div className="font-mono">{fmt(analysis.maxProfit)}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Max loss</div>
                  <div className="font-mono">{fmt(analysis.maxLoss)}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Breakevens</div>
                  <div className="font-mono">
                    {(analysis.breakevens ?? []).length > 0
                      ? (analysis.breakevens ?? []).map((b) => fmt(b)).join(', ')
                      : 'UNAVAILABLE'}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Payoff points</div>
                  <div className="font-mono">{analysis.payoffCurve?.length ?? 0}</div>
                </div>
              </div>
              {analysis.greeks ? (
                <div className="grid grid-cols-2 gap-1 font-mono text-[11px] sm:grid-cols-3">
                  {Object.entries(analysis.greeks).map(([key, value]) => (
                    <div key={key} className="rounded bg-white/5 px-1.5 py-0.5">
                      {key}: {fmt(value, 4)}
                    </div>
                  ))}
                </div>
              ) : null}
              {(analysis.notes ?? []).length > 0 ? (
                <ul className="list-disc pl-4 text-[11px] text-muted-foreground">
                  {(analysis.notes ?? []).map((note, i) => (
                    <li key={i}>{note}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : (
            <div className="text-muted-foreground">
              Save a structure, then Analyze to compute payoff, breakevens and Greeks in Python.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
