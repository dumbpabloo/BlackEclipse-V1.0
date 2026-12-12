'use client';

import React, { useMemo, useState } from 'react';
import type { OrderFlowSortMode, RankedFlowStock } from '@/lib/order-flow/types';

interface OrderFlowFunnelProps {
  stocks: RankedFlowStock[];
  topBull: RankedFlowStock[];
  topBear: RankedFlowStock[];
  sortMode: OrderFlowSortMode;
  selectedSymbol: string | null;
  onSelectSymbol: (symbol: string) => void;
}

const W = 960;
const H = 300;
const PAD_L = 56;
const PAD_R = 230;
const PAD_T = 22;
const PAD_B = 22;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

function buildSmoothPath(pts: Array<[number, number]>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const mx = (x0 + x1) / 2;
    d += ` C ${mx.toFixed(1)} ${y0.toFixed(1)}, ${mx.toFixed(1)} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  return d;
}

export function OrderFlowFunnel({
  stocks,
  topBull,
  topBear,
  sortMode,
  selectedSymbol,
  onSelectSymbol,
}: OrderFlowFunnelProps) {
  const [hoveredSymbol, setHoveredSymbol] = useState<string | null>(null);

  const bullPicks = useMemo(() => topBull.slice(0, 3), [topBull]);
  const bearPicks = useMemo(() => topBear.slice(0, 3), [topBear]);
  const pickRankMap = useMemo(() => {
    const m = new Map<string, { side: 'BULL' | 'BEAR'; rank: number }>();
    bullPicks.forEach((s, i) => m.set(s.symbol, { side: 'BULL', rank: i + 1 }));
    bearPicks.forEach((s, i) => m.set(s.symbol, { side: 'BEAR', rank: i + 1 }));
    return m;
  }, [bullPicks, bearPicks]);

  const { zeroY, hiPct, loPct, lanes, sectorFlows } = useMemo(() => {
    const bullCount = stocks.filter((s) => s.chgPct >= 0).length;
    const total = Math.max(1, stocks.length);
    const bullShare = Math.max(0.28, Math.min(0.72, bullCount / total));
    const zY = PAD_T + PLOT_H * bullShare;

    let hi = 0.5;
    let lo = -0.5;
    for (const s of stocks) {
      const path = s.pctPath && s.pctPath.length >= 2 ? s.pctPath : [0, s.chgPct];
      for (const v of path) {
        if (v > hi) hi = v;
        if (v < lo) lo = v;
      }
      if (s.chgPct > hi) hi = s.chgPct;
      if (s.chgPct < lo) lo = s.chgPct;
    }

    const yForPct = (pct: number): number => {
      if (pct >= 0) {
        return Math.max(PAD_T, zY - (pct / hi) * (zY - PAD_T));
      }
      return Math.min(H - PAD_B, zY + (Math.abs(pct) / Math.abs(lo)) * (H - PAD_B - zY));
    };

    const computedLanes = stocks.map((s) => {
      const raw = s.pctPath && s.pctPath.length >= 2 ? s.pctPath : [0, s.chgPct * 0.35, s.chgPct * 0.7, s.chgPct];
      // Anchor start at 0% (open) and end at s.chgPct (NOW) so every stream fans out from the origin
      const pts: Array<[number, number]> = raw.map((v, idx) => {
        const frac = raw.length > 1 ? idx / (raw.length - 1) : 1;
        const x = PAD_L + frac * PLOT_W;
        const val = idx === 0 ? 0 : idx === raw.length - 1 ? s.chgPct : v;
        return [x, yForPct(val)];
      });
      const endPt = pts[pts.length - 1];
      const pick = pickRankMap.get(s.symbol);
      const isBull = s.side === 'BULL' || (s.side === 'FLAT' && s.chgPct >= 0);
      return {
        stock: s,
        d: buildSmoothPath(pts),
        endX: endPt[0],
        endY: endPt[1],
        isBull,
        pick,
        weight: Math.max(1, (s.strengthScore / 100) * 2.8 + (pick ? 1.4 : 0)),
      };
    });

    // Aggregate sector money flow (net directional flow)
    const bySec = new Map<string, { inflow: number; outflow: number; count: number }>();
    for (const s of stocks) {
      const sec = s.sector || 'Other';
      const cur = bySec.get(sec) ?? { inflow: 0, outflow: 0, count: 0 };
      const mag = Math.max(1, Math.abs(s.chgPct) * (s.strengthScore / 50));
      if (s.side === 'BULL') cur.inflow += mag;
      else if (s.side === 'BEAR') cur.outflow += mag;
      cur.count += 1;
      bySec.set(sec, cur);
    }
    const secList = [...bySec.entries()]
      .map(([sector, v]) => ({ sector, net: v.inflow - v.outflow, count: v.count }))
      .sort((a, b) => b.net - a.net);

    return {
      zeroY: zY,
      hiPct: hi,
      loPct: lo,
      lanes: computedLanes,
      sectorFlows: {
        leading: secList[0] ?? null,
        lagging: secList.length > 1 ? secList[secList.length - 1] : null,
      },
    };
  }, [stocks, pickRankMap]);

  const activeSymbol = hoveredSymbol ?? selectedSymbol;

  if (!stocks.length) return null;

  return (
    <div className="glass-card relative overflow-hidden rounded-xl border border-white/10 p-3">
      {/* Top callout strip: Where the money is going */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Money Flow Funnel
          </span>
          <span className="text-muted-foreground">·</span>
          <span className="font-mono text-[11px] text-emerald-300">
            Inflow: {topBull.length} bulls
            {sectorFlows.leading && sectorFlows.leading.net > 0
              ? ` · Leading: ${sectorFlows.leading.sector}`
              : ''}
          </span>
          <span className="text-white/20">|</span>
          <span className="font-mono text-[11px] text-rose-300">
            Outflow: {topBear.length} bears
            {sectorFlows.lagging && sectorFlows.lagging.net < 0
              ? ` · Lagging: ${sectorFlows.lagging.sector}`
              : ''}
          </span>
        </div>

        <div className="font-mono text-[10px] text-muted-foreground">
          OPEN (0.0%) → NOW · Click any stream to inspect
        </div>
      </div>

      {/* Main River / Funnel SVG */}
      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-[260px] w-full select-none md:h-[300px]"
          role="img"
          aria-label="Order Flow Money Funnel"
        >
          <defs>
            <linearGradient id="of-bull-ribbon" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(16, 185, 129, 0.12)" />
              <stop offset="60%" stopColor="rgba(16, 185, 129, 0.55)" />
              <stop offset="100%" stopColor="rgba(110, 231, 183, 0.95)" />
            </linearGradient>
            <linearGradient id="of-bear-ribbon" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="rgba(244, 63, 94, 0.12)" />
              <stop offset="60%" stopColor="rgba(244, 63, 94, 0.55)" />
              <stop offset="100%" stopColor="rgba(253, 164, 175, 0.95)" />
            </linearGradient>
            <linearGradient id="of-bull-bg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(16, 185, 129, 0.09)" />
              <stop offset="100%" stopColor="rgba(16, 185, 129, 0.0)" />
            </linearGradient>
            <linearGradient id="of-bear-bg" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(244, 63, 94, 0.0)" />
              <stop offset="100%" stopColor="rgba(244, 63, 94, 0.09)" />
            </linearGradient>
          </defs>

          {/* Subtle directional background wash */}
          <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={Math.max(0, zeroY - PAD_T)} fill="url(#of-bull-bg)" rx={4} />
          <rect x={PAD_L} y={zeroY} width={PLOT_W} height={Math.max(0, H - PAD_B - zeroY)} fill="url(#of-bear-bg)" rx={4} />

          {/* Left % axis labels */}
          <g className="font-mono text-[10px]" fill="rgba(148, 163, 184, 0.75)">
            <text x={PAD_L - 8} y={PAD_T + 4} textAnchor="end">
              +{hiPct.toFixed(1)}%
            </text>
            <text x={PAD_L - 8} y={zeroY + 3} textAnchor="end" fill="rgba(226, 232, 240, 0.9)">
              0.0%
            </text>
            <text x={PAD_L - 8} y={H - PAD_B} textAnchor="end">
              {loPct.toFixed(1)}%
            </text>
          </g>

          {/* Zero spine line + NOW vertical guide */}
          <line
            x1={PAD_L}
            x2={PAD_L + PLOT_W}
            y1={zeroY}
            y2={zeroY}
            stroke="rgba(226, 232, 240, 0.35)"
            strokeWidth={1}
            strokeDasharray="4 4"
          />
          <line
            x1={PAD_L + PLOT_W}
            x2={PAD_L + PLOT_W}
            y1={PAD_T}
            y2={H - PAD_B}
            stroke="rgba(255, 255, 255, 0.2)"
            strokeWidth={1}
          />
          <text
            x={PAD_L + PLOT_W}
            y={PAD_T - 7}
            textAnchor="middle"
            className="font-mono text-[9px]"
            fill="rgba(226, 232, 240, 0.7)"
          >
            NOW
          </text>

          {/* Flow streams (non-picks first, then top picks on top) */}
          {lanes
            .slice()
            .sort((a, b) => Number(Boolean(a.pick)) - Number(Boolean(b.pick)))
            .map((lane) => {
              const isHighlighted = activeSymbol === lane.stock.symbol;
              const dimmed = activeSymbol !== null && !isHighlighted;
              const baseOpacity = lane.pick ? 0.9 : 0.32;
              const opacity = isHighlighted ? 1 : dimmed ? 0.12 : baseOpacity;
              const strokeWidth = isHighlighted ? lane.weight + 1.5 : lane.weight;

              return (
                <g
                  key={lane.stock.symbol}
                  className="cursor-pointer transition-opacity"
                  style={{ opacity }}
                  onMouseEnter={() => setHoveredSymbol(lane.stock.symbol)}
                  onMouseLeave={() => setHoveredSymbol(null)}
                  onClick={() => onSelectSymbol(lane.stock.symbol)}
                >
                  <path
                    d={lane.d}
                    fill="none"
                    stroke={lane.isBull ? 'url(#of-bull-ribbon)' : 'url(#of-bear-ribbon)'}
                    strokeWidth={strokeWidth}
                    strokeLinecap="round"
                  />
                  <circle
                    cx={lane.endX}
                    cy={lane.endY}
                    r={isHighlighted ? 4.5 : lane.pick ? 3.5 : 2}
                    fill={lane.isBull ? '#34d399' : '#fb7185'}
                  />
                </g>
              );
            })}

          {/* Right-side NOW Ladder: Top 3 Bulls & Top 3 Bears */}
          <g className="font-mono">
            {bullPicks.map((s, idx) => {
              const y = PAD_T + 14 + idx * 28;
              const isSelected = activeSymbol === s.symbol;
              const metric =
                sortMode === 'SETUP_SCORE'
                  ? s.setupScore
                  : sortMode === 'FLOW_SCORE'
                    ? s.strengthScore
                    : Math.min(100, Math.abs(s.chgPct) * 15);
              const barW = Math.max(8, (metric / 100) * 110);
              return (
                <g
                  key={s.symbol}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredSymbol(s.symbol)}
                  onMouseLeave={() => setHoveredSymbol(null)}
                  onClick={() => onSelectSymbol(s.symbol)}
                >
                  <rect
                    x={PAD_L + PLOT_W + 10}
                    y={y - 11}
                    width={PAD_R - 18}
                    height={22}
                    rx={5}
                    fill={isSelected ? 'rgba(16, 185, 129, 0.22)' : 'rgba(16, 185, 129, 0.08)'}
                    stroke={isSelected ? 'rgba(52, 211, 153, 0.7)' : 'rgba(16, 185, 129, 0.22)'}
                  />
                  <rect
                    x={PAD_L + PLOT_W + 10}
                    y={y + 8}
                    width={barW}
                    height={2.5}
                    rx={1}
                    fill="#34d399"
                  />
                  <text x={PAD_L + PLOT_W + 16} y={y + 2} fontSize={10} fill="#6ee7b7" fontWeight={600}>
                    #{idx + 1} {s.symbol}
                  </text>
                  <text x={W - 14} y={y + 2} fontSize={10} textAnchor="end" fill="#a7f3d0">
                    +{s.chgPct.toFixed(2)}%
                  </text>
                </g>
              );
            })}

            {bearPicks.map((s, idx) => {
              const y = H - PAD_B - 14 - (bearPicks.length - 1 - idx) * 28;
              const isSelected = activeSymbol === s.symbol;
              const metric =
                sortMode === 'SETUP_SCORE'
                  ? s.setupScore
                  : sortMode === 'FLOW_SCORE'
                    ? s.strengthScore
                    : Math.min(100, Math.abs(s.chgPct) * 15);
              const barW = Math.max(8, (metric / 100) * 110);
              return (
                <g
                  key={s.symbol}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredSymbol(s.symbol)}
                  onMouseLeave={() => setHoveredSymbol(null)}
                  onClick={() => onSelectSymbol(s.symbol)}
                >
                  <rect
                    x={PAD_L + PLOT_W + 10}
                    y={y - 11}
                    width={PAD_R - 18}
                    height={22}
                    rx={5}
                    fill={isSelected ? 'rgba(244, 63, 94, 0.22)' : 'rgba(244, 63, 94, 0.08)'}
                    stroke={isSelected ? 'rgba(251, 113, 133, 0.7)' : 'rgba(244, 63, 94, 0.22)'}
                  />
                  <rect
                    x={PAD_L + PLOT_W + 10}
                    y={y + 8}
                    width={barW}
                    height={2.5}
                    rx={1}
                    fill="#fb7185"
                  />
                  <text x={PAD_L + PLOT_W + 16} y={y + 2} fontSize={10} fill="#fda4af" fontWeight={600}>
                    #{idx + 1} {s.symbol}
                  </text>
                  <text x={W - 14} y={y + 2} fontSize={10} textAnchor="end" fill="#fecdd3">
                    {s.chgPct.toFixed(2)}%
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}
