'use client';

// ── Metric grid block (adaptive equal-card grid) ─────────────────────────────
// Every metric is always rendered as an equal-sized responsive tile; nothing
// is hidden and no card stretches across extra columns. Column count adapts to
// panel width; every card keeps an equal column and long values wrap instead of
// collapsing the grid. Cards use
// the plain glass-card recipe, theme-primary icons/charts, brand fonts. Charts
// appear only when the metric carries `series` or a naturally visual value
// (0–100% share, "x of y" segments).

import { useEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  ChartLine,
  Clock,
  Coins,
  Gauge,
  Layers,
  Minus,
  Percent,
  PieChart,
  Timer,
  TrendingDown,
  TrendingUp,
} from '@/lib/icons';
import { cn } from '@/lib/utils';
import { headingTypeClass, isUnavailableText } from '@/lib/chat/markdown';
import type { Metric } from '@/lib/response/contract';
import {
  DEFAULT_METRIC_PANEL_WIDTH,
  planMetricGrid,
  type MetricGridLayout,
} from '@/lib/response/metric-grid-layout';

type MetricIcon = ComponentType<{ size?: number | string; className?: string }>;

function numericValue(metric: Metric): number | null {
  if (typeof metric.value === 'number') return Number.isFinite(metric.value) ? metric.value : null;
  if (typeof metric.value !== 'string') return null;
  const raw = metric.value.trim().replace(/[$,%\s]/g, '').replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseOfHint(hint?: string): { part: number; total: number } | null {
  if (!hint) return null;
  const m = hint.match(/(\d[\d,]*)\s+of\s+(\d[\d,]*)/i);
  if (!m) return null;
  const part = Number(m[1].replace(/,/g, ''));
  const total = Number(m[2].replace(/,/g, ''));
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return null;
  return { part: Math.max(0, Math.min(part, total)), total };
}

function metricIcon(metric: Metric): MetricIcon {
  const label = metric.label.toLowerCase();
  if (/bucket|layer|segment|stack/.test(label)) return Layers;
  if (/percentile|decile|quartile|distribution|histogram/.test(label)) return BarChart3;
  if (/share|ratio|proportion|weight/.test(label)) return /event|count/.test(label) ? Percent : PieChart;
  if (/median|average|mean|midpoint/.test(label)) return Activity;
  if (/last|window|period|minute|hour|day|week|month|session|today|\bmin\b/.test(label)) {
    return /hour|day|week|month|60|window/.test(label) ? Timer : Clock;
  }
  if (/largest|max|high|peak|top/.test(label)) return ArrowUp;
  if (/smallest|min|low|bottom|drop/.test(label)) return ArrowDown;
  if (metric.unit === '%' || metric.unit === 'percent') return Percent;
  if (metric.prefix === '$' || /usd|price|value|amount|cost|notional|dollar/.test(label)) return Coins;
  return Gauge;
}

interface ChartSpec {
  kind: 'bar' | 'bars' | 'dots';
  pct: number;
  caption?: string;
  maxLabel?: string;
  bars?: { height: number; current: boolean }[];
  dots?: { on: number; total: number };
}

function chartFor(metric: Metric): ChartSpec | null {
  if (metric.unavailable || (typeof metric.value === 'string' && isUnavailableText(metric.value))) return null;

  // A chart is drawn only when the metric actually carries one (`series`), or
  // when its own value is inherently visual: an "x of y" segment count or a
  // 0–100% share. Plain magnitudes never get a forced comparison chart.
  const series = Array.isArray(metric.series)
    ? metric.series.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    : [];
  if (series.length >= 2) {
    const min = Math.min(...series);
    const max = Math.max(...series);
    const span = max - min;
    const last = series.length - 1;
    const bars = series.map((v, i) => ({
      height: span > 0 ? 12 + ((v - min) / span) * 88 : 100,
      current: i === last,
    }));
    const prefix = metric.prefix ?? '';
    const unit = metric.unit ?? '';
    const maxLabel = `${prefix}${max.toLocaleString(undefined, { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`;
    return { kind: 'bars', pct: 100, bars, caption: 'series', maxLabel };
  }

  const of = parseOfHint(metric.hint);
  if (of && of.total <= 12) {
    return { kind: 'dots', pct: (of.part / of.total) * 100, dots: { on: of.part, total: of.total } };
  }

  const n = numericValue(metric);
  if (n == null) return null;
  const isPercent = metric.unit === '%' || metric.unit === 'percent';
  if (isPercent && n >= 0 && n <= 100) {
    return { kind: 'bar', pct: n, caption: 'share of 100%', maxLabel: '100%' };
  }

  return null;
}

function DeltaBadge({ delta, tone }: { delta: string | number; tone?: Metric['deltaTone'] }) {
  const numeric = typeof delta === 'number' ? delta : Number(String(delta).replace(/[%,$\s]/g, ''));
  const resolved = tone ?? (Number.isFinite(numeric) ? (numeric > 0 ? 'up' : numeric < 0 ? 'down' : 'flat') : 'neutral');
  const Icon = resolved === 'up' ? TrendingUp : resolved === 'down' ? TrendingDown : Minus;
  const cls = resolved === 'flat' || resolved === 'neutral' ? 'text-muted-foreground/70' : 'text-foreground/80';
  return (
    <span className={cn('inline-flex items-center gap-1 text-[11px] font-medium tabular-nums', cls)}>
      <Icon size={12} />
      {typeof delta === 'number' ? `${delta > 0 ? '+' : ''}${delta}` : delta}
    </span>
  );
}

function Chart({ spec, variant }: { spec: ChartSpec; variant: 'hero' | 'tile' }) {
  if (spec.kind === 'dots' && spec.dots) {
    return (
      <span className="be-metric-dots" aria-hidden="true">
        {Array.from({ length: spec.dots.total }, (_, i) => (
          <i key={i} data-on={i < spec.dots!.on ? 'true' : undefined} />
        ))}
      </span>
    );
  }

  if (spec.kind === 'bars' && spec.bars) {
    const bars = spec.bars.map((b, i) => (
      <i key={i} data-current={b.current ? 'true' : undefined} style={{ height: `${b.height}%` }} />
    ));
    if (variant === 'hero') {
      return (
        <div className="be-metric-hero-chart">
          <div className="be-metric-bars be-metric-bars--hero" role="img" aria-label={spec.caption ?? 'relative magnitude'}>
            {bars}
          </div>
          <div className="be-metric-axis">
            <span>{spec.caption ?? 'relative magnitude · log'}</span>
            <span>{spec.maxLabel}</span>
          </div>
        </div>
      );
    }
    return (
      <span className="be-metric-bars be-metric-bars--tile" role="img" aria-label="Relative magnitude, log scale">
        {bars}
      </span>
    );
  }

  const width = Math.max(0, Math.min(100, spec.pct));
  if (variant === 'hero') {
    return (
      <div className="be-metric-hero-chart">
        <div
          className="be-metric-track be-metric-track--hero"
          role="img"
          aria-label={`${spec.caption ?? 'relative scale'}: ${Math.round(width)}%`}
        >
          <span className="be-metric-fill" style={{ width: `${width}%` }} />
        </div>
        <div className="be-metric-axis">
          <span>{spec.caption ?? 'relative scale'}</span>
          <span>{spec.maxLabel}</span>
        </div>
      </div>
    );
  }

  return (
    <span className="be-metric-track be-metric-track--tile" aria-hidden="true">
      <span className="be-metric-fill" style={{ width: `${width}%` }} />
    </span>
  );
}

function formatValue(metric: Metric): string {
  if (typeof metric.value === 'number') return metric.value.toLocaleString();
  if (typeof metric.value === 'string') return metric.value;
  return '';
}

function MetricProvenance({ metric }: { metric: Metric }) {
  const source = metric.provenance?.source;
  const asOf = metric.provenance?.asOf;
  const formula = metric.provenance?.formula;
  if (!source && !asOf && !formula) return null;
  return (
    <>
      {(source || asOf) && (
        <p className="be-metric-prov" title={metric.provenance?.method ?? source}>
          {source}
          {source && asOf ? ' · ' : ''}
          {asOf}
        </p>
      )}
      {formula && (
        <p className="be-metric-formula" title={formula}>
          {formula}
        </p>
      )}
    </>
  );
}

type MetricVariant = 'hero' | 'secondary' | 'tile';

function ValueRow({ metric, variant }: { metric: Metric; variant: MetricVariant }) {
  const unavailable =
    metric.unavailable || (typeof metric.value === 'string' && isUnavailableText(metric.value));
  return (
    <div className={cn('be-metric-valrow', `be-metric-valrow--${variant}`)}>
      {unavailable ? (
        <span className="be-metric-unavailable">UNAVAILABLE</span>
      ) : (
        <>
          {metric.prefix && <span className="be-metric-cur">{metric.prefix}</span>}
          <span className={cn('be-metric-value', `be-metric-value--${variant}`)} title={formatValue(metric)}>
            {formatValue(metric)}
          </span>
          {metric.unit && <span className="be-metric-unit">{metric.unit}</span>}
        </>
      )}
    </div>
  );
}

function StatTile({ metric }: { metric: Metric }) {
  const Icon = metricIcon(metric);
  const chart = chartFor(metric);
  const hasFoot = metric.delta != null || Boolean(metric.hint) || chart != null;
  return (
    <article className="be-metric-tile glass-card-subtle">
      <div className="be-metric-top">
        <span className="be-metric-chip">
          <Icon size={18} />
        </span>
        <span className="be-metric-label" title={metric.label}>
          {metric.label}
        </span>
      </div>
      <ValueRow metric={metric} variant="tile" />
      {hasFoot && (
        <div className="be-metric-tile-foot">
          <div className="be-metric-tile-meta">
            {metric.delta != null && <DeltaBadge delta={metric.delta} tone={metric.deltaTone} />}
            {metric.hint && (
              <span className="be-metric-note" title={metric.hint}>
                {metric.hint}
              </span>
            )}
          </div>
          {chart && (
            <span className="be-metric-tile-chart">
              <Chart spec={chart} variant="tile" />
            </span>
          )}
        </div>
      )}
      <MetricProvenance metric={metric} />
    </article>
  );
}

export function MetricGridBlock({
  title,
  source,
  asOf,
  columns,
  layout,
  metrics,
  compact,
}: {
  title?: string;
  source?: string;
  asOf?: string;
  columns?: number;
  layout?: MetricGridLayout;
  metrics: Metric[];
  compact?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelWidth, setPanelWidth] = useState<number>(DEFAULT_METRIC_PANEL_WIDTH);

  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const apply = (width: number) => {
      if (Number.isFinite(width) && width > 0) setPanelWidth(Math.round(width));
    };
    apply(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => apply(el.getBoundingClientRect().width);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) apply(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const plan = useMemo(
    () => planMetricGrid({ metrics, panelWidth, compact, layout, columns }),
    [metrics, panelWidth, compact, layout, columns],
  );
  const hasHeader = Boolean(title || source || asOf);
  const slotStyle = (span: number): CSSProperties => ({
    gridColumn: `span ${Math.max(1, span)} / span ${Math.max(1, span)}`,
  });

  return (
    <div
      ref={panelRef}
      className={cn('be-metric-panel glass-card', compact && 'be-metric-panel--compact')}
      data-columns={columns}
      data-layout={plan.mode}
    >
      {hasHeader && (
        <div className="be-metric-panel-head">
          {title && (
            <h3 className={cn('be-metric-panel-title', headingTypeClass(3, Boolean(compact)))}>
              <ChartLine size={17} />
              <span>{title}</span>
            </h3>
          )}
          {(source || asOf) && (
            <span className="be-metric-panel-src">
              {source}
              {source && asOf ? ' · ' : ''}
              {asOf}
            </span>
          )}
        </div>
      )}
      <div className="be-metric-body">
        <div
          className={cn('be-metric-bento', plan.columns === 1 && 'be-metric-bento--single')}
          style={{ '--met-cols': plan.columns } as CSSProperties}
        >
          {plan.supporting.map((card) => (
            <div key={card.index} className="be-metric-slot" style={slotStyle(card.span)}>
              <StatTile metric={card.metric} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
