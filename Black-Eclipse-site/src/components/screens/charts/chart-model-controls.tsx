'use client';

// Inline parameter controls for attached Chart Tools & Python Quant Models.
// Renders frosted-glass sliders, number inputs, toggles, and selects directly
// from `manifest.params`. Changes debounce a live recompute in `usePythonModels`.

import React from 'react';
import type { ChartToolParamSpec } from '@/lib/chart/tools/types';

export interface ChartModelControlsProps {
  paramsSpec: Record<string, ChartToolParamSpec>;
  values: Record<string, unknown>;
  onChange: (nextParams: Record<string, unknown>) => void;
  disabled?: boolean;
}

export function ChartModelControls({
  paramsSpec,
  values,
  onChange,
  disabled = false,
}: ChartModelControlsProps) {
  const entries = Object.entries(paramsSpec ?? {});
  if (entries.length === 0) return null;

  const update = (key: string, val: unknown) => {
    onChange({ ...values, [key]: val });
  };

  return (
    <div className="mt-2 space-y-1.5 rounded-lg border border-white/[0.08] bg-black/25 p-2">
      {entries.map(([key, spec]) => {
        const label = spec.label || key;
        const current = values[key] ?? spec.default;

        if (spec.type === 'bool') {
          return (
            <label key={key} className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
              <span className="truncate">{label}</span>
              <input
                type="checkbox"
                checked={Boolean(current)}
                disabled={disabled}
                onChange={(e) => update(key, e.target.checked)}
                className="h-3 w-3 accent-white/80 cursor-pointer"
              />
            </label>
          );
        }

        if (spec.type === 'select' && Array.isArray(spec.options)) {
          return (
            <label key={key} className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
              <span className="truncate">{label}</span>
              <select
                value={String(current ?? '')}
                disabled={disabled}
                onChange={(e) => update(key, e.target.value)}
                className="rounded border border-white/10 bg-black/50 px-1.5 py-0.5 font-mono text-[10px] text-foreground outline-none"
              >
                {spec.options.map((opt) => (
                  <option key={String(opt)} value={String(opt)} className="bg-zinc-900">
                    {String(opt)}
                  </option>
                ))}
              </select>
            </label>
          );
        }

        if (spec.type === 'int' || spec.type === 'float') {
          const min = typeof spec.min === 'number' ? spec.min : 0;
          const max = typeof spec.max === 'number' ? spec.max : 100;
          const num = Number(current ?? spec.default ?? min);
          const step = spec.type === 'int' ? 1 : Number(((max - min) / 100).toPrecision(2)) || 0.01;
          const hasRange = typeof spec.min === 'number' && typeof spec.max === 'number' && max > min;
          return (
            <div key={key} className="space-y-0.5">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="truncate text-muted-foreground">{label}</span>
                <input
                  type="number"
                  value={Number.isFinite(num) ? num : ''}
                  min={min}
                  max={max}
                  step={step}
                  disabled={disabled}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (Number.isFinite(parsed)) {
                      update(key, spec.type === 'int' ? Math.round(parsed) : parsed);
                    }
                  }}
                  className="w-16 rounded border border-white/10 bg-black/40 px-1 py-0.5 text-right font-mono text-[10px] tabular-nums text-foreground outline-none focus:border-white/25"
                />
              </div>
              {hasRange && (
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : min}
                  disabled={disabled}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    if (Number.isFinite(parsed)) {
                      update(key, spec.type === 'int' ? Math.round(parsed) : parsed);
                    }
                  }}
                  className="h-1 w-full cursor-pointer appearance-none rounded bg-white/15 accent-sky-400"
                />
              )}
            </div>
          );
        }

        return (
          <label key={key} className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
            <span className="truncate">{label}</span>
            <input
              type="text"
              value={String(current ?? '')}
              disabled={disabled}
              onChange={(e) => update(key, e.target.value)}
              className="w-24 rounded border border-white/10 bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-foreground outline-none focus:border-white/25"
            />
          </label>
        );
      })}
    </div>
  );
}
