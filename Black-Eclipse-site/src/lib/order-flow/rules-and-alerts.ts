import type { OrderBlockStatus, RankedFlowStock } from './types';

export interface OrderFlowRules {
  /** Auto-poll interval in seconds (0 = manual only) */
  pollIntervalSec: 0 | 15 | 30 | 60;
  /** Minimum agreeing confluence signals (1..5) */
  minConfluence: number;
  /** Maximum OB distance % to trigger APPROACHING_OB alerts */
  obProximityPct: number;
  /** Minimum stock price filter */
  minPrice: number;
  /** Comma-separated pinned watchlist symbols */
  watchlist: string[];
  /** Comma-separated ignored symbols */
  ignoreSymbols: string[];
}

export const DEFAULT_ORDER_FLOW_RULES: OrderFlowRules = {
  pollIntervalSec: 30,
  minConfluence: 3,
  obProximityPct: 1.0,
  minPrice: 0,
  watchlist: [],
  ignoreSymbols: [],
};

const RULES_KEY = 'be_order_flow_rules_v1';
const ALERTS_KEY = 'be_order_flow_alerts_v1';

export type FlowAlertKind = 'IN_ZONE' | 'APPROACHING_OB' | 'STRONG_CONFLUENCE';

export interface OrderFlowAlert {
  id: string;
  symbol: string;
  sector: string;
  market: string;
  side: 'BULL' | 'BEAR';
  kind: FlowAlertKind;
  obStatus: OrderBlockStatus | null;
  agree: number;
  totalChecks: number;
  setupScore: number;
  strengthScore: number;
  entryPrice: number;
  refStop: number | null;
  targetPrice: number | null;
  lastPrice: number;
  returnPct: number;
  mfePct: number;
  maePct: number;
  outcome: 'OPEN' | 'TARGET_HIT' | 'STOP_HIT';
  createdAt: string;
  updatedAt: string;
}

export function loadOrderFlowRules(): OrderFlowRules {
  if (typeof window === 'undefined') return DEFAULT_ORDER_FLOW_RULES;
  try {
    const raw = window.localStorage.getItem(RULES_KEY);
    if (!raw) return DEFAULT_ORDER_FLOW_RULES;
    const parsed = JSON.parse(raw) as Partial<OrderFlowRules>;
    return {
      pollIntervalSec:
        parsed.pollIntervalSec === 0 ||
        parsed.pollIntervalSec === 15 ||
        parsed.pollIntervalSec === 30 ||
        parsed.pollIntervalSec === 60
          ? parsed.pollIntervalSec
          : DEFAULT_ORDER_FLOW_RULES.pollIntervalSec,
      minConfluence:
        typeof parsed.minConfluence === 'number'
          ? Math.max(1, Math.min(5, Math.round(parsed.minConfluence)))
          : DEFAULT_ORDER_FLOW_RULES.minConfluence,
      obProximityPct:
        typeof parsed.obProximityPct === 'number'
          ? Math.max(0.2, Math.min(3.0, parsed.obProximityPct))
          : DEFAULT_ORDER_FLOW_RULES.obProximityPct,
      minPrice:
        typeof parsed.minPrice === 'number' && parsed.minPrice >= 0
          ? parsed.minPrice
          : 0,
      watchlist: Array.isArray(parsed.watchlist)
        ? parsed.watchlist.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
        : [],
      ignoreSymbols: Array.isArray(parsed.ignoreSymbols)
        ? parsed.ignoreSymbols.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
        : [],
    };
  } catch {
    return DEFAULT_ORDER_FLOW_RULES;
  }
}

export function saveOrderFlowRules(rules: OrderFlowRules): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RULES_KEY, JSON.stringify(rules));
  } catch {
    // ignore storage quota errors
  }
}

export function loadOrderFlowAlerts(): OrderFlowAlert[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ALERTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OrderFlowAlert[]).slice(0, 120) : [];
  } catch {
    return [];
  }
}

export function saveOrderFlowAlerts(alerts: OrderFlowAlert[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ALERTS_KEY, JSON.stringify(alerts.slice(0, 120)));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Picks top N stocks per side with a max-2-per-sector cap (tredye-noti `pickSide()`).
 */
export function pickHeroSide(
  stocks: RankedFlowStock[],
  side: 'BULL' | 'BEAR',
  count = 3,
  maxPerSector = 2,
): RankedFlowStock[] {
  const out: RankedFlowStock[] = [];
  const sectorCounts = new Map<string, number>();
  for (const s of stocks) {
    if (s.side !== side) continue;
    const sec = s.sector || 'Other';
    const cur = sectorCounts.get(sec) ?? 0;
    if (cur >= maxPerSector) continue;
    sectorCounts.set(sec, cur + 1);
    out.push(s);
    if (out.length >= count) break;
  }
  return out;
}

/**
 * Updates existing alerts with latest prices (MFE/MAE, T1/Stop hit) and appends new
 * alerts for IN_ZONE, APPROACHING_OB, and STRONG_CONFLUENCE setups (deduped per 30m).
 */
export function reconcileFlowAlerts(
  existing: OrderFlowAlert[],
  stocks: RankedFlowStock[],
  market: string,
  rules: OrderFlowRules,
): OrderFlowAlert[] {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const bySymbol = new Map(stocks.map((s) => [s.symbol, s]));

  // 1. Update outcomes for existing alerts
  const updated = existing.map((a) => {
    if (a.market !== market) return a;
    const live = bySymbol.get(a.symbol);
    if (!live || live.ltp <= 0) return a;
    const dir = a.side === 'BULL' ? 1 : -1;
    const ret = Number((((live.ltp - a.entryPrice) / a.entryPrice) * 100 * dir).toFixed(2));
    const mfePct = Math.max(a.mfePct, ret);
    const maePct = Math.min(a.maePct, ret);
    let outcome = a.outcome;
    if (outcome === 'OPEN') {
      if (a.targetPrice !== null && (a.side === 'BULL' ? live.ltp >= a.targetPrice : live.ltp <= a.targetPrice)) {
        outcome = 'TARGET_HIT';
      } else if (a.refStop !== null && (a.side === 'BULL' ? live.ltp <= a.refStop : live.ltp >= a.refStop)) {
        outcome = 'STOP_HIT';
      }
    }
    return {
      ...a,
      lastPrice: live.ltp,
      returnPct: ret,
      mfePct,
      maePct,
      outcome,
      updatedAt: nowIso,
    };
  });

  // 2. Detect new alerts (dedupe same symbol+kind within 30 minutes)
  const recentKey = new Set(
    updated
      .filter((a) => nowMs - Date.parse(a.createdAt) < 30 * 60_000)
      .map((a) => `${a.market}|${a.symbol}|${a.kind}`),
  );

  const additions: OrderFlowAlert[] = [];
  for (const s of stocks) {
    if (s.side === 'FLAT') continue;
    if (s.agree < rules.minConfluence) continue;

    let kind: FlowAlertKind | null = null;
    if (s.actionableOb?.status === 'IN_ZONE') {
      kind = 'IN_ZONE';
    } else if (s.actionableOb && s.actionableOb.distPct <= rules.obProximityPct) {
      kind = 'APPROACHING_OB';
    } else if (s.agree >= Math.max(4, rules.minConfluence) && s.setupScore >= 65) {
      kind = 'STRONG_CONFLUENCE';
    }

    if (!kind) continue;
    const key = `${market}|${s.symbol}|${kind}`;
    if (recentKey.has(key)) continue;
    recentKey.add(key);

    const refStop = s.actionableOb?.refStop ?? null;
    let targetPrice: number | null = null;
    if (refStop !== null) {
      const risk = Math.abs(s.ltp - refStop);
      if (risk > 0) {
        targetPrice = Number(
          (s.side === 'BULL' ? s.ltp + risk * 1.5 : s.ltp - risk * 1.5).toFixed(2),
        );
      }
    }

    additions.push({
      id: `${market}-${s.symbol}-${kind}-${nowMs}`,
      symbol: s.symbol,
      sector: s.sector,
      market,
      side: s.side,
      kind,
      obStatus: s.actionableOb?.status ?? null,
      agree: s.agree,
      totalChecks: s.confluence.n,
      setupScore: s.setupScore,
      strengthScore: s.strengthScore,
      entryPrice: s.ltp,
      refStop,
      targetPrice,
      lastPrice: s.ltp,
      returnPct: 0,
      mfePct: 0,
      maePct: 0,
      outcome: 'OPEN',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  return [...additions, ...updated].slice(0, 120);
}

export interface EdgeBucket {
  label: string;
  count: number;
  winRate: number;
  avgReturnPct: number;
  avgMfePct: number;
  avgMaePct: number;
  t1Hits: number;
  stopHits: number;
}

export function computeEdgeBuckets(alerts: OrderFlowAlert[]): EdgeBucket[] {
  const groups = new Map<string, OrderFlowAlert[]>();
  for (const a of alerts) {
    const k = a.kind.replace('_', ' ');
    const list = groups.get(k) ?? [];
    list.push(a);
    groups.set(k, list);
  }

  return [...groups.entries()].map(([label, list]) => {
    const count = list.length;
    const wins = list.filter((a) => a.returnPct > 0).length;
    const avgReturnPct = list.reduce((s, a) => s + a.returnPct, 0) / count;
    const avgMfePct = list.reduce((s, a) => s + a.mfePct, 0) / count;
    const avgMaePct = list.reduce((s, a) => s + a.maePct, 0) / count;
    const t1Hits = list.filter((a) => a.outcome === 'TARGET_HIT').length;
    const stopHits = list.filter((a) => a.outcome === 'STOP_HIT').length;
    return {
      label,
      count,
      winRate: Number(((wins / count) * 100).toFixed(1)),
      avgReturnPct: Number(avgReturnPct.toFixed(2)),
      avgMfePct: Number(avgMfePct.toFixed(2)),
      avgMaePct: Number(avgMaePct.toFixed(2)),
      t1Hits,
      stopHits,
    };
  });
}
