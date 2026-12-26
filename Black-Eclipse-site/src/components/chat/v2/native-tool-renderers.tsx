'use client';

/**
 * Registers the 6 crisp native UI tools (`show_chart`, `show_table`,
 * `show_metrics`, `show_diagram`, `show_calculator`, `show_media`) in
 * `eclipseToolRenderers`.
 *
 * `show_chart` renders directly through the instant client-side `<EclipseChart />`
 * (zero Python PNG round-trip); all 6 show calm progressive skeletons while
 * `status === 'inProgress'`.
 */

import React from 'react';
import {
  EclipseChart,
  type ChartControl,
  type EclipseChartKind,
  type EclipseChartSeries,
} from '@/components/charts/eclipse-chart';
import { ResponseView } from '@/components/response/response-view';
import { EclipseVisualFrame, type VisualProvenance } from '@/components/visuals';
import { finalizeResponse } from '@/lib/response/finalize';
import { eclipseToolRenderers, type ToolRenderProps } from '@/lib/ui-runtime';

function StreamingPlaceholder({ label, title }: { label: string; title?: string }) {
  return (
    <div className="glass-card-subtle flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs text-muted-foreground">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
      <span className="truncate font-medium text-foreground/85">{title || label}</span>
      <span className="ml-auto text-[10px] uppercase tracking-wider opacity-60">Live</span>
    </div>
  );
}

function ShowChartRenderer({ status, args, onFollowup }: ToolRenderProps<Record<string, unknown>>) {
  const title = typeof args.title === 'string' ? args.title : undefined;
  const series = Array.isArray(args.series) ? (args.series as EclipseChartSeries[]) : [];

  if (status === 'inProgress' && series.length === 0) {
    return <StreamingPlaceholder label="Chart" title={title} />;
  }

  return (
    <EclipseChart
      title={title}
      subtitle={typeof args.subtitle === 'string' ? args.subtitle : undefined}
      chartType={(args.chartType as EclipseChartKind) ?? 'line'}
      categories={Array.isArray(args.categories) ? (args.categories as string[]) : []}
      yCategories={Array.isArray(args.yCategories) ? (args.yCategories as string[]) : undefined}
      series={series}
      controls={Array.isArray(args.controls) ? (args.controls as ChartControl[]) : undefined}
      unit={typeof args.unit === 'string' ? args.unit : undefined}
      source={typeof args.source === 'string' ? args.source : undefined}
      asOf={typeof args.asOf === 'string' ? args.asOf : undefined}
      onApplyControls={
        onFollowup
          ? (values) =>
              onFollowup(
                `Re-run ${title ?? 'this chart'} with updated parameters: ${JSON.stringify(values)}`,
              )
          : undefined
      }
    />
  );
}

function makeFallbackBlockRenderer(blockType: string, label: string) {
  return function BlockToolRenderer({
    status,
    args,
    compact,
    onFollowup,
  }: ToolRenderProps<Record<string, unknown>>) {
    const title = typeof args.title === 'string' ? args.title : undefined;
    if (status === 'inProgress') {
      return <StreamingPlaceholder label={label} title={title} />;
    }
    const finalized = finalizeResponse({
      schemaVersion: '1.0',
      blocks: [{ type: blockType, ...args }],
    });
    return <ResponseView response={finalized.response} compact={compact} onFollowup={onFollowup} />;
  };
}

function VisualRenderToolRenderer({ status, args, result }: ToolRenderProps<Record<string, unknown>, unknown>) {
  const title = typeof args.title === 'string' ? args.title : 'Visual';
  if (status === 'inProgress') {
    return <StreamingPlaceholder label="Visual" title={title} />;
  }
  let parsed: Record<string, unknown> | null = null;
  if (typeof result === 'string') {
    try {
      parsed = JSON.parse(result) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  } else if (result && typeof result === 'object') {
    parsed = result as Record<string, unknown>;
  }
  const ref = (parsed?.visualRender ?? null) as Record<string, unknown> | null;
  const id = typeof ref?.attachmentId === 'string' ? ref.attachmentId : null;
  const url = typeof ref?.url === 'string' ? ref.url : null;
  if (!id || !url) return null;
  const provenance =
    ref?.provenance === 'jdds_verified' ||
    ref?.provenance === 'computed' ||
    ref?.provenance === 'illustrative' ||
    ref?.provenance === 'mcp_external'
      ? (ref.provenance as VisualProvenance)
      : 'computed';
  return (
    <EclipseVisualFrame
      id={id}
      title={typeof ref?.title === 'string' ? ref.title : title}
      url={url}
      initialHeight={typeof ref?.height === 'number' ? ref.height : 420}
      heights={Array.isArray(ref?.heights) ? (ref.heights as Array<{ width: number; height: number }>) : undefined}
      provenance={provenance}
      dataSources={
        Array.isArray(ref?.dataSources)
          ? ref.dataSources.filter((s): s is string => typeof s === 'string')
          : undefined
      }
    />
  );
}

let registered = false;

export function registerNativeUiToolRenderers(): void {
  if (registered) return;
  registered = true;

  eclipseToolRenderers.register('show_chart', ShowChartRenderer);
  eclipseToolRenderers.register('show_table', makeFallbackBlockRenderer('data_table', 'Data Table'));
  eclipseToolRenderers.register('show_metrics', makeFallbackBlockRenderer('metric_grid', 'Metrics'));
  eclipseToolRenderers.register('show_diagram', makeFallbackBlockRenderer('flow', 'Diagram'));
  eclipseToolRenderers.register('show_calculator', makeFallbackBlockRenderer('simulation', 'Calculator'));
  eclipseToolRenderers.register('show_media', makeFallbackBlockRenderer('gallery', 'Media'));
  eclipseToolRenderers.register('visual_render', VisualRenderToolRenderer);
}
