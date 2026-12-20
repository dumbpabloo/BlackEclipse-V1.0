'use client';

// React hook that executes attached Python Quant Models (`render.mode === 'python'`)
// against the active chart's OHLCV bars via `/api/chart-tools/{slug}/compute`.
// Debounces param tweaks, cancels stale requests, and expands each
// `ModelBundleOutput` into standard `ToolRenderOutput[]` layers for Canvas2D.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChartToolLayoutItem } from '@/lib/charts/layout';
import { computePythonModel } from './store';
import type {
  ChartToolBar,
  ChartToolRecord,
  ModelBundleOutput,
  ToolRenderOutput,
} from './types';

export interface UsePythonModelsInput {
  attachments: ChartToolLayoutItem[];
  records: ChartToolRecord[];
  symbol: string;
  market: string;
  timeframe: string;
  bars: ChartToolBar[];
  freshness?: string;
  source?: string;
  debounceMs?: number;
}

export interface PythonModelsState {
  bundles: Map<string, ModelBundleOutput>;
  errors: Map<string, string>;
  loading: Set<string>;
  expandedOutputs: ToolRenderOutput[];
  recompute: (instanceId?: string) => void;
}

export function expandModelBundle(bundle: ModelBundleOutput): ToolRenderOutput[] {
  const out: ToolRenderOutput[] = [];
  if (bundle.overlay) out.push(bundle.overlay);
  if (Array.isArray(bundle.panes)) {
    for (const pane of bundle.panes) {
      if (pane) out.push(pane);
    }
  }
  if (bundle.monitor) out.push(bundle.monitor);
  return out;
}

export function usePythonModels({
  attachments,
  records,
  symbol,
  market,
  timeframe,
  bars,
  freshness = 'live',
  source = 'chart',
  debounceMs = 250,
}: UsePythonModelsInput): PythonModelsState {
  const [bundles, setBundles] = useState<Map<string, ModelBundleOutput>>(() => new Map());
  const [errors, setErrors] = useState<Map<string, string>>(() => new Map());
  const [loading, setLoading] = useState<Set<string>>(() => new Set());
  const [nonce, setNonce] = useState(0);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const lastKeyRef = useRef<Map<string, string>>(new Map());

  const recordMap = useMemo(() => {
    const m = new Map<string, ChartToolRecord>();
    for (const r of records) m.set(r.slug, r);
    return m;
  }, [records]);

  const pythonAttachments = useMemo(
    () =>
      attachments.filter((a) => {
        if (!a.visible) return false;
        const rec = recordMap.get(a.slug);
        return rec?.manifest?.render?.mode === 'python';
      }),
    [attachments, recordMap],
  );

  const lastBar = bars.length ? bars[bars.length - 1] : null;
  const barSig = `${bars.length}:${lastBar?.time ?? 0}:${lastBar?.close ?? 0}`;

  const recompute = useCallback((instanceId?: string) => {
    if (instanceId) {
      lastKeyRef.current.delete(instanceId);
    } else {
      lastKeyRef.current.clear();
    }
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const activeIds = new Set(pythonAttachments.map((a) => a.instanceId));

    // Abort & prune detached models
    for (const [iid, ctrl] of controllersRef.current.entries()) {
      if (!activeIds.has(iid)) {
        ctrl.abort();
        controllersRef.current.delete(iid);
        lastKeyRef.current.delete(iid);
      }
    }
    setBundles((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const iid of next.keys()) {
        if (!activeIds.has(iid)) { next.delete(iid); changed = true; }
      }
      return changed ? next : prev;
    });
    setErrors((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const iid of next.keys()) {
        if (!activeIds.has(iid)) { next.delete(iid); changed = true; }
      }
      return changed ? next : prev;
    });

    if (pythonAttachments.length === 0 || bars.length === 0) return;

    const timer = window.setTimeout(() => {
      for (const att of pythonAttachments) {
        const key = JSON.stringify({
          slug: att.slug,
          version: att.version,
          symbol,
          market,
          timeframe,
          params: att.params ?? {},
          barSig,
        });
        if (lastKeyRef.current.get(att.instanceId) === key) continue;
        lastKeyRef.current.set(att.instanceId, key);

        controllersRef.current.get(att.instanceId)?.abort();
        const ctrl = new AbortController();
        controllersRef.current.set(att.instanceId, ctrl);

        setLoading((prev) => {
          const next = new Set(prev);
          next.add(att.instanceId);
          return next;
        });

        void computePythonModel(
          att.slug,
          {
            symbol,
            market,
            timeframe,
            bars,
            params: att.params ?? {},
            instanceId: att.instanceId,
            version: att.version,
            freshness,
            source,
          },
          ctrl.signal,
        ).then(({ bundle, error }) => {
          if (ctrl.signal.aborted) return;
          setLoading((prev) => {
            const next = new Set(prev);
            next.delete(att.instanceId);
            return next;
          });
          if (bundle) {
            setBundles((prev) => {
              const next = new Map(prev);
              next.set(att.instanceId, bundle);
              return next;
            });
            setErrors((prev) => {
              if (!prev.has(att.instanceId)) return prev;
              const next = new Map(prev);
              next.delete(att.instanceId);
              return next;
            });
          } else if (error) {
            setErrors((prev) => {
              const next = new Map(prev);
              next.set(att.instanceId, error);
              return next;
            });
          }
        });
      }
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [pythonAttachments, symbol, market, timeframe, barSig, bars, freshness, source, debounceMs, nonce]);

  useEffect(() => () => {
    for (const ctrl of controllersRef.current.values()) ctrl.abort();
    controllersRef.current.clear();
  }, []);

  const expandedOutputs = useMemo(() => {
    const list: ToolRenderOutput[] = [];
    for (const att of pythonAttachments) {
      const b = bundles.get(att.instanceId);
      if (b) {
        list.push(...expandModelBundle(b));
      } else {
        const err = errors.get(att.instanceId);
        if (err) {
          const rec = recordMap.get(att.slug);
          list.push({
            instanceId: `${att.instanceId}:error`,
            toolId: att.slug,
            title: rec?.manifest?.name ?? att.slug,
            placement: 'pane',
            display: [{ t: 'unavailable', message: `Model error: ${err}` }],
            readout: [],
            unavailable: err,
          });
        }
      }
    }
    return list;
  }, [pythonAttachments, bundles, errors, recordMap]);

  return { bundles, errors, loading, expandedOutputs, recompute };
}
