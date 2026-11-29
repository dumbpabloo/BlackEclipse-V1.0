'use client';

import React, { useState, useEffect, useRef } from 'react';
import { usePageShortcuts } from '@/hooks/use-page-shortcuts';
import { RefreshCw, Loader2, Sparkles, AlertTriangle } from '@/lib/icons';

interface SnapshotMetric {
  id: string;
  label: string;
  region: string;
  kind: 'rate' | 'print' | 'yield';
  value: number | null;
  asOf: string | null;
  unit: string;
  country: string;
  source: string;
  state: 'LIVE' | 'WEB' | 'CACHED' | 'UNAVAILABLE';
  url: string | null;
  cachedAt?: string | null;
}

interface SnapshotData {
  metrics: SnapshotMetric[];
  builtAt: string;
}

interface ResearchResult {
  answer: string;
  verdict?: string;
  confidence?: number;
}

// FRED series ids are reported by the API (`metric.source`) so the card can
// never drift from what was actually fetched.

const FLAG: Record<string, string> = {
  'fed-funds': 'FED · US',
  'boe-rate': 'BOE · UK',
  'ecb-rate': 'ECB · EU',
  'boj-rate': 'BOJ · JP',
  'rba-rate': 'RBA · AU',
  'rbnz-rate': 'RBNZ · NZ',
  'boc-rate': 'BOC · CA',
  'snb-rate': 'SNB · CH',
  'rbi-rate': 'RBI · IN',
  'sbp-rate': 'SBP · PK',
  'pboc-rate': 'PBOC · CN',
  'us-cpi': 'US · CPI',
  'us-gdp': 'US · GDP',
  'us-nfp': 'US · JOBS',
  'us-unemp': 'US · LABOUR',
  'us-10y': 'US · RATES',
  'in-cpi': 'IN · CPI',
  'in-gdp': 'IN · GDP',
  'in-unemp': 'IN · LABOUR',
  'pk-cpi': 'PK · CPI',
  'pk-gdp': 'PK · GDP',
  'pk-unemp': 'PK · LABOUR',
  'cn-cpi': 'CN · CPI',
  'cn-gdp': 'CN · GDP',
  'gb-cpi': 'UK · CPI',
  'gb-unemp': 'UK · LABOUR',
  'eu-cpi': 'EU · HICP',
  'eu-unemp': 'EU · LABOUR',
  'jp-cpi': 'JP · CPI',
  'jp-unemp': 'JP · LABOUR',
  'ca-cpi': 'CA · CPI',
  'ca-unemp': 'CA · LABOUR',
  'de-cpi': 'DE · CPI', 'de-gdp': 'DE · GDP', 'de-unemp': 'DE · LABOUR',
  'fr-cpi': 'FR · CPI', 'fr-gdp': 'FR · GDP', 'fr-unemp': 'FR · LABOUR',
  'br-cpi': 'BR · CPI', 'br-gdp': 'BR · GDP', 'br-unemp': 'BR · LABOUR',
  'mx-cpi': 'MX · CPI', 'mx-gdp': 'MX · GDP', 'mx-unemp': 'MX · LABOUR',
  'kr-cpi': 'KR · CPI', 'kr-gdp': 'KR · GDP', 'kr-unemp': 'KR · LABOUR',
  'au-cpi': 'AU · CPI', 'au-gdp': 'AU · GDP', 'au-unemp': 'AU · LABOUR',
  'tr-cpi': 'TR · CPI', 'tr-gdp': 'TR · GDP', 'tr-unemp': 'TR · LABOUR',
  'za-cpi': 'ZA · CPI', 'za-gdp': 'ZA · GDP', 'za-unemp': 'ZA · LABOUR',
  'id-cpi': 'ID · CPI', 'id-gdp': 'ID · GDP', 'id-unemp': 'ID · LABOUR',
  'sa-cpi': 'SA · CPI', 'sa-gdp': 'SA · GDP', 'sa-unemp': 'SA · LABOUR',
  'ru-cpi': 'RU · CPI', 'ru-gdp': 'RU · GDP', 'ru-unemp': 'RU · LABOUR',
  'ng-cpi': 'NG · CPI', 'ng-gdp': 'NG · GDP', 'ng-unemp': 'NG · LABOUR',
  'ar-cpi': 'AR · CPI', 'ar-gdp': 'AR · GDP', 'ar-unemp': 'AR · LABOUR',
};

// Order in which macro-print regions render on the Snapshot.
const REGION_ORDER = [
  'North America',
  'Americas',
  'Europe',
  'Asia-Pacific',
  'Africa & Middle East',
];

export function SnapshotView() {
  const [data, setData] = useState<SnapshotData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [research, setResearch] = useState<ResearchResult | null>(null);
  const [researchLoading, setResearchLoading] = useState(false);

  const load = async (force = false) => {
    setError(null);
    try {
      const res = await fetch(`/api/economics/snapshot${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const d = await res.json();
      setData(d);
    } catch {
      setError('Failed to load the global macro snapshot');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const refresh = async () => {
    setRefreshing(true);
    try { await load(true); } finally { setRefreshing(false); }
  };

  const runAnalysis = async () => {
    const metrics = data?.metrics.filter((m) => m.value !== null) ?? [];
    if (metrics.length === 0) return;
    setResearchLoading(true);
    setResearch(null);
    try {
      const summary = metrics.map((m) => `${m.label}: ${Number(m.value!.toFixed(3))}${m.unit} (as of ${m.asOf})`).join('; ');
      const res = await fetch('/api/agent/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `Analyze the current global macro environment from these central-bank rates and key prints: ${summary}. What is the policy stance mix across regions, and what should investors watch next?`,
          market: 'US',
        }),
      });
      const d = await res.json();
      if (d.success) setResearch({ answer: d.answer, verdict: d.verdict, confidence: d.confidence });
      else setError(d.error || 'Research failed');
    } catch {
      setError('Failed to reach the research engine');
    } finally {
      setResearchLoading(false);
    }
  };

  const rootRef = useRef<HTMLDivElement>(null);
  usePageShortcuts(rootRef, [
    { id: 'economics.snapshot.refresh', label: 'Refresh macro snapshot', keys: 'R', run: refresh, enabled: !loading && !refreshing },
  ]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 gap-2 text-muted-foreground text-xs font-mono">
        <Loader2 size={14} className="animate-spin" /> Loading global macro snapshot…
      </div>
    );
  }

  if (error && !data) {
    return (
      <div ref={rootRef} data-keyboard-scope="Macro snapshot" className="p-4 rounded-xl bg-rose-500/5 border border-rose-500/30 text-[12px] text-rose-400 font-mono">{error}</div>
    );
  }

  const rates = data?.metrics.filter((m) => m.kind === 'rate') ?? [];
  const prints = data?.metrics.filter((m) => m.kind !== 'rate') ?? [];
  const builtAt = data?.builtAt ? new Date(data.builtAt) : null;
  const counts = { LIVE: 0, WEB: 0, CACHED: 0, UNAVAILABLE: 0 };
  for (const metric of data?.metrics ?? []) counts[metric.state] += 1;
  const total = data?.metrics.length ?? 0;

  return (
    <div ref={rootRef} data-keyboard-scope="Macro snapshot" className="flex flex-col gap-6">
      {/* Vintage + controls */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <p className="text-[10px] font-mono text-muted-foreground/70">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-primary mr-1.5 align-middle" />
          {builtAt ? `Global Macro Snapshot · built ${builtAt.toUTCString()}` : 'Global Macro Snapshot'}
          {total > 0 && (
            <span className="ml-2 text-muted-foreground/60">
              · {counts.LIVE} live · {counts.WEB} web · {counts.CACHED} cached · {counts.UNAVAILABLE} unavailable
            </span>
          )}
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => void runAnalysis()}
            disabled={researchLoading}
            className="h-8 px-3 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary border border-primary/20 text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-40"
          >
            {researchLoading ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />} Analyze macro regime
          </button>
          <button
            onClick={() => void refresh()}
            disabled={refreshing}
            className="h-8 px-3 rounded-lg bg-accent/40 hover:bg-accent/70 border border-border/40 text-muted-foreground hover:text-foreground text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50"
          >
            <RefreshCw size={11} className={refreshing ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>
      </div>

      {/* AI analysis panel */}
      {research && (
        <div className="p-4 rounded-xl bg-primary/[0.04] border border-primary/20 animate-fade-in-up">
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <Sparkles size={13} className="text-primary" />
            <span className="text-[11px] font-bold text-primary uppercase tracking-wider">Macro Regime Analysis</span>
            {research.verdict && (
              <span className="text-[10px] font-bold font-mono uppercase px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">{research.verdict}</span>
            )}
            {typeof research.confidence === 'number' && (
              <span className="text-[10px] font-mono text-muted-foreground">confidence {Math.round(research.confidence * 100)}%</span>
            )}
          </div>
          <p className="text-[12px] text-foreground/90 leading-relaxed whitespace-pre-wrap">{research.answer}</p>
        </div>
      )}

      {/* Central-bank policy rates */}
      <div>
        <p className="text-[12px] font-semibold uppercase tracking-[0.05em] text-muted-foreground mb-2.5">
          Central-bank policy rates · FRED
        </p>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
          {rates.map((m) => <SnapCard key={m.id} m={m} />)}
        </div>
      </div>

      {/* Global macro prints, grouped by region */}
      {REGION_ORDER.map((region) => {
        const regionPrints = prints.filter((m) => m.region === region);
        if (regionPrints.length === 0) return null;
        return (
          <div key={region}>
            <p className="text-[12px] font-semibold uppercase tracking-[0.05em] text-muted-foreground mb-2.5">
              {region} · FRED
            </p>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
              {regionPrints.map((m) => <SnapCard key={m.id} m={m} />)}
            </div>
          </div>
        );
      })}

      {/* Data provenance */}
      <div className="rounded-xl glass-card border border-border/10 p-5">
        <p className="text-[12px] font-semibold uppercase tracking-[0.05em] text-muted-foreground mb-2">
          Data provenance
        </p>
        <p className="text-[13px] text-muted-foreground leading-relaxed">
          Each metric shows its value, the <span className="font-mono text-foreground">“as of”</span> vintage, and its
          exact source. <span className="font-mono text-foreground">LIVE</span> comes from the FRED public CSV feed;{' '}
          <span className="font-mono text-foreground">WEB</span> is a labelled value found on an official statistical
          page when the feed was unavailable; <span className="font-mono text-foreground">CACHED</span> is the last
          confirmed value while providers recover. No number on this screen is invented — a card with no data stays
          marked <span className="font-mono text-foreground">unavailable</span>.
        </p>
      </div>
    </div>
  );
}

function SnapCard({ m }: { m: SnapshotMetric }) {
  const isNfp = m.id === 'us-nfp';
  const displayValue = isNfp && m.value !== null ? (m.value / 1000).toFixed(1) : m.value !== null ? Number(m.value.toFixed(3)) : null;
  const displayUnit = isNfp ? 'M' : m.unit;
  return (
    <div className="rounded-xl glass-card border border-border/10 p-3.5 flex flex-col">
      <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
        {FLAG[m.id] ?? m.country}
      </div>
      <div className="text-[12px] text-muted-foreground mt-0.5">{m.label}</div>
      {m.value !== null ? (
        <>
          <div className="font-mono text-[22px] font-semibold mt-1.5 text-foreground">
            {displayValue}
            {displayUnit && <span className="text-[12px] text-muted-foreground ml-0.5">{displayUnit}</span>}
          </div>
          <div className="font-mono text-[10px] text-muted-foreground mt-1">as of {m.asOf ?? '—'}</div>
          {m.state === 'WEB' && m.url ? (
            <a
              href={m.url}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-[10px] text-amber-300 hover:underline mt-0.5"
              title="Found on an official page via search — not a structured feed"
            >
              WEB · {m.source.replace(/^WEB · /, '')}
            </a>
          ) : (
            <div className={`font-mono text-[10px] mt-0.5 ${m.state === 'CACHED' ? 'text-amber-300/80' : 'text-primary'}`}>{m.source}</div>
          )}
          {m.state === 'CACHED' && m.cachedAt && (
            <div className="font-mono text-[9px] text-muted-foreground/60 mt-0.5">
              last confirmed {m.cachedAt.slice(0, 10)}
            </div>
          )}
        </>
      ) : (
        <div className="text-[11px] text-muted-foreground/60 font-mono flex items-center gap-1 mt-1.5">
          <AlertTriangle size={10} /> unavailable
        </div>
      )}
    </div>
  );
}
