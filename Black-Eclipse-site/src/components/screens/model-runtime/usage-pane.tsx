'use client';

// ── Usage pane ───────────────────────────────────────────────────────────────
// Charts + tables over the runtime's persisted model-request ledger:
// tokens/requests/latency/cost over time, token share by model/provider/task,
// hour-of-day and response-time spread, plus provider allowances and recent
// requests. Unknown cost is reported as unknown, never $0.

import React from 'react';
import { useT } from '@/lib/i18n/use-t';
import type { RuntimeUsageView } from '@/lib/harness/clients/model-runtime-browser';
import { cn } from '@/lib/utils';
import { EmptyState } from './providers-pane';
import {
  UsageBreakdown,
  UsageDailyCostChart,
  UsageDailyLatencyChart,
  UsageDailyRequestsChart,
  UsageDailyTokensChart,
  UsageHourChart,
  UsageLatencyBucketsChart,
  cacheHitRate,
  formatLatency,
  formatPercent,
  formatTokens,
  formatUsd,
} from './usage-charts';

const WINDOWS = [7, 30, 90] as const;

interface StatCard {
  label: string;
  value: string;
  sub?: string;
}

export function UsagePane({
  usage,
  days = 30,
  onDaysChange,
}: {
  usage: RuntimeUsageView | null;
  days?: number;
  onDaysChange?: (days: number) => void;
}) {
  const t = useT();
  if (!usage) return <EmptyState text={t('modelRuntime.usage.empty')} />;

  const analytics = usage.analytics;
  const totals = analytics?.totals;
  const recent = usage.persisted?.recentRequests ?? [];
  const quotas = usage.quotas ?? [];
  const budgets = usage.budgets ?? [];
  const quotaLabel = (status: string) => status === 'available'
    ? t('modelRuntime.quota.available')
    : status === 'disabled'
      ? t('modelRuntime.quota.disabled')
      : t('modelRuntime.quota.unavailable');

  const cards: StatCard[] = totals
    ? [
        {
          label: t('modelRuntime.usage.requests'),
          value: totals.requests.toLocaleString(),
          sub: totals.requests > 0
            ? `${formatPercent(totals.successful / totals.requests)} ${t('modelRuntime.usage.successful').toLowerCase()}`
            : undefined,
        },
        {
          label: t('modelRuntime.usage.totalTokens'),
          value: formatTokens(totals.totalTokens),
          sub: t('modelRuntime.usage.tokensSub', {
            input: formatTokens(totals.inputTokens),
            output: formatTokens(totals.outputTokens),
          }),
        },
        {
          label: t('modelRuntime.usage.cacheReuse'),
          value: formatPercent(cacheHitRate(totals.cachedTokens, totals.inputTokens)),
          sub: t('modelRuntime.usage.cacheReuseSub', {
            cached: formatTokens(totals.cachedTokens),
            input: formatTokens(totals.inputTokens),
          }),
        },
        {
          label: t('modelRuntime.usage.cost'),
          value: totals.costTotal !== null ? formatUsd(totals.costTotal) : t('modelRuntime.usage.costUnknown'),
          sub: t('modelRuntime.usage.costSub', {
            priced: totals.pricedRequests.toLocaleString(),
            unpriced: totals.unpricedRequests.toLocaleString(),
          }),
        },
        {
          label: t('modelRuntime.usage.avgLatency'),
          value: formatLatency(totals.avgLatencyMs),
          sub: t('modelRuntime.usage.latencySub', {
            p50: formatLatency(totals.p50LatencyMs),
            p95: formatLatency(totals.p95LatencyMs),
          }),
        },
        {
          label: t('modelRuntime.usage.failureRate'),
          value: formatPercent(totals.requests > 0 ? totals.failed / totals.requests : null),
          sub: t('modelRuntime.usage.failureRateSub', {
            failed: totals.failed.toLocaleString(),
            retries: totals.retries.toLocaleString(),
          }),
        },
      ]
    : [
        { label: t('modelRuntime.usage.requests'), value: String(usage.requests) },
        { label: t('modelRuntime.usage.successful'), value: String(usage.successful) },
        { label: t('modelRuntime.usage.failed'), value: String(usage.failed) },
        { label: t('modelRuntime.usage.inputTokens'), value: formatTokens(usage.inputTokens) },
        { label: t('modelRuntime.usage.outputTokens'), value: formatTokens(usage.outputTokens) },
        { label: t('modelRuntime.usage.totalTokens'), value: formatTokens(usage.totalTokens) },
        {
          label: t('modelRuntime.usage.cost'),
          value: usage.estimatedCost > 0 ? formatUsd(usage.estimatedCost) : t('modelRuntime.usage.costUnknown'),
        },
        {
          label: t('modelRuntime.usage.avgLatency'),
          value: usage.averageLatencyMs === null ? t('modelRuntime.unknown') : formatLatency(usage.averageLatencyMs),
        },
      ];

  const lastRequest = totals?.lastRequestAt
    ? new Date(totals.lastRequestAt).toLocaleString()
    : null;

  return (
    <div className="space-y-3">
      {onDaysChange && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="inline-flex rounded-lg border border-white/10 bg-white/[0.02] p-0.5"
            role="tablist"
            aria-label={t('modelRuntime.usage.window', { days })}
          >
            {WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                role="tab"
                aria-selected={days === w}
                onClick={() => onDaysChange(w)}
                className={cn(
                  'rounded-md px-2.5 py-1 font-mono text-[11px] transition-colors',
                  days === w ? 'bg-white/10 text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {w}d
              </button>
            ))}
          </div>
          {lastRequest && (
            <span className="font-mono text-[10px] text-muted-foreground">
              {t('modelRuntime.usage.lastRequest', { when: lastRequest })}
            </span>
          )}
        </div>
      )}

      <div className={cn('grid gap-2', totals ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-4')}>
        {cards.map((c) => (
          <div key={c.label} className="glass-card-subtle rounded-xl p-3">
            <div className="truncate text-[10px] tracking-wide text-muted-foreground">{c.label}</div>
            <div className="mt-0.5 truncate font-mono text-[15px] font-semibold text-foreground tabular-nums">{c.value}</div>
            {c.sub && <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/80">{c.sub}</div>}
          </div>
        ))}
      </div>

      {analytics && totals && totals.requests > 0 && (
        <>
          <section className="glass-card rounded-2xl p-3">
            <UsageDailyTokensChart days={analytics.byDay} height={230} />
          </section>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <section className="glass-card rounded-2xl p-3">
              <UsageDailyRequestsChart days={analytics.byDay} height={190} />
            </section>
            <section className="glass-card rounded-2xl p-3">
              <UsageDailyLatencyChart
                days={analytics.byDay}
                p50={totals.p50LatencyMs}
                p95={totals.p95LatencyMs}
                height={190}
              />
            </section>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <section className="glass-card rounded-2xl p-3">
              <UsageDailyCostChart analytics={analytics} height={190} />
            </section>
            <section className="glass-card rounded-2xl p-3">
              <UsageLatencyBucketsChart analytics={analytics} height={190} />
            </section>
          </div>

          <UsageBreakdown analytics={analytics} />

          <section className="glass-card rounded-2xl p-3">
            <UsageHourChart analytics={analytics} height={190} />
          </section>

          {analytics.byModel.length > 0 && (
            <section className="glass-card overflow-x-auto rounded-2xl p-1">
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">
                  {t('modelRuntime.usage.byModel')}
                </span>
                <span className="font-mono text-[10px] text-muted-foreground/70">
                  {t('modelRuntime.usage.window', { days: analytics.windowDays })}
                </span>
              </div>
              <table className="w-full min-w-[720px] border-collapse text-[12px] text-foreground">
                <thead>
                  <tr className="text-left text-[10px] tracking-wide text-muted-foreground">
                    <th className="px-3 py-1.5 font-semibold">{t('modelRuntime.usage.col.model')}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{t('modelRuntime.usage.col.requests')}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{t('modelRuntime.usage.col.success')}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{t('modelRuntime.usage.col.tokens')}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{t('modelRuntime.usage.col.cache')}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{t('modelRuntime.usage.col.latency')}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{t('modelRuntime.usage.col.cost')}</th>
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums">
                  {analytics.byModel.map((m) => {
                    const key = `${m.provider}/${m.model}`;
                    const hit = cacheHitRate(m.cachedTokens, m.inputTokens);
                    return (
                      <tr key={key} className="odd:bg-white/[0.02]">
                        <td className="max-w-[220px] px-3 py-1.5">
                          <span className="block truncate text-foreground">{m.model}</span>
                          <span className="block truncate text-[10px] text-muted-foreground">{m.provider}</span>
                        </td>
                        <td className="px-3 py-1.5 text-right">{m.requests.toLocaleString()}</td>
                        <td className="px-3 py-1.5 text-right">
                          <span className={m.failed > 0 ? 'text-amber-300' : 'text-emerald-300'}>
                            {formatPercent(m.requests > 0 ? m.successful / m.requests : null)}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <span className="block">{formatTokens(m.totalTokens)}</span>
                          <span className="block text-[10px] text-muted-foreground">
                            {formatTokens(m.inputTokens)} in · {formatTokens(m.outputTokens)} out
                          </span>
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <span className="block">{formatPercent(hit)}</span>
                          <span className="block text-[10px] text-muted-foreground">{formatTokens(m.cachedTokens)} cached</span>
                        </td>
                        <td className="px-3 py-1.5 text-right">{formatLatency(m.avgLatencyMs)}</td>
                        <td className="px-3 py-1.5 text-right">
                          {m.costTotal !== null ? (
                            <span className="block">{formatUsd(m.costTotal)}</span>
                          ) : (
                            <span className="block text-muted-foreground">{t('modelRuntime.usage.costUnknown')}</span>
                          )}
                          {m.unpricedRequests > 0 && m.pricedRequests > 0 && (
                            <span className="block text-[10px] text-muted-foreground">
                              {m.unpricedRequests} {t('modelRuntime.usage.costUnknown').toLowerCase()}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}

          {analytics.errors.length > 0 && (
            <section className="glass-card rounded-2xl p-3">
              <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
                {t('modelRuntime.usage.errors')}
              </div>
              <ul className="flex flex-wrap gap-1.5">
                {analytics.errors.map((e) => (
                  <li
                    key={e.errorClass}
                    className="rounded-lg border border-white/10 bg-white/[0.02] px-2 py-1 font-mono text-[10px] text-muted-foreground"
                  >
                    {e.errorClass} · <span className="text-rose-300">{e.count.toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {totals.tokensEstimatedRequests > 0 && (
            <p className="px-1 font-mono text-[10px] text-amber-300/80">
              {totals.tokensEstimatedRequests.toLocaleString()} request(s) reported estimated token counts.
            </p>
          )}
        </>
      )}

      {budgets.length > 0 && (
        <section className="glass-card rounded-2xl p-3" aria-label={t('modelRuntime.usage.budgets')}>
          <div className="mb-2 text-[11px] font-semibold tracking-wide text-muted-foreground">
            {t('modelRuntime.usage.budgets')}
          </div>
          <ul className="space-y-2">
            {budgets.map((b, i) => {
              const key = String(b.key ?? `budget-${i}`);
              const pressure = Math.max(0, Math.min(1, Number(b.pressure) || 0));
              const spent = Number(b.spent) || 0;
              const amount = Number(b.amount) || 0;
              return (
                <li key={key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate text-foreground">{key}</span>
                    <span className="shrink-0 font-mono text-muted-foreground">
                      {formatUsd(spent)} / {formatUsd(amount)}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/5">
                    <div
                      className={cn(
                        'h-full rounded-full',
                        pressure >= 1 ? 'bg-rose-400' : pressure >= 0.8 ? 'bg-amber-300' : 'bg-primary',
                      )}
                      style={{ width: `${pressure * 100}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="glass-card rounded-2xl p-3" aria-label={t('modelRuntime.quota.title')}>
        <div className="mb-2 text-[11px] font-semibold tracking-wide text-muted-foreground">
          {t('modelRuntime.quota.title')}
        </div>
        {quotas.length === 0 ? (
          <div className="text-[12px] text-muted-foreground">{t('modelRuntime.quota.unavailable')}</div>
        ) : (
          <ul className="space-y-1.5">
            {quotas.map((q) => (
              <li key={q.providerId} className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="text-foreground">{q.label || q.providerId}</span>
                <span className="text-muted-foreground">
                  {quotaLabel(q.status)}{q.detail ? ` — ${q.detail}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {recent.length > 0 && (
        <section className="glass-card overflow-x-auto rounded-2xl p-1">
          <table className="w-full min-w-[640px] border-collapse text-[12px] text-foreground">
            <thead>
              <tr className="text-left text-[11px] tracking-wide text-muted-foreground">
                <th className="px-3 py-2 font-semibold">{t('modelRuntime.col.model')}</th>
                <th className="px-3 py-2 font-semibold">{t('modelRuntime.col.task')}</th>
                <th className="px-3 py-2 font-semibold">{t('modelRuntime.col.tokens')}</th>
                <th className="px-3 py-2 font-semibold">{t('modelRuntime.col.latency')}</th>
                <th className="px-3 py-2 font-semibold">{t('modelRuntime.col.status')}</th>
              </tr>
            </thead>
            <tbody>
              {recent.slice(0, 25).map((r) => (
                <tr key={String(r.requestId ?? r.id)} className="odd:bg-white/[0.02]">
                  <td className="px-3 py-1.5">
                    <span className="text-muted-foreground">{String(r.provider)}</span>/{String(r.model)}
                  </td>
                  <td className="px-3 py-1.5 text-muted-foreground">{r.task ? String(r.task) : '—'}</td>
                  <td className="px-3 py-1.5 font-mono text-muted-foreground">
                    {formatTokens(Number(r.totalTokens) || 0)}
                  </td>
                  <td className="px-3 py-1.5 font-mono text-muted-foreground">
                    {r.latencyMs ? formatLatency(Number(r.latencyMs)) : '—'}
                  </td>
                  <td className="px-3 py-1.5">
                    <span className={r.success ? 'text-emerald-300' : 'text-rose-300'}>
                      {r.success ? t('modelRuntime.ok') : t('modelRuntime.failed')}
                    </span>
                    {!!r.createdAt && (
                      <span className="ml-2 font-mono text-[10px] text-muted-foreground">
                        {new Date(String(r.createdAt)).toLocaleString()}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
