import React from 'react';
import { ResponseChart } from '@/components/response/response-chart';
import { PlotlyChart } from '@/components/charts/plotly-chart';
import type { ChartBlock } from '@/lib/response/contract';
import { mlChartBlock, type MlChartDefinition } from '../shared/ml-charts';
import { scenePlotlyFigure } from './shims/harness-charts';

/**
 * A Python ML Figure Kit chart rendered through the real chat ResponseChart
 * surface. The spec is a labelled preview fixture with the same scene/mark
 * shape the Python engine produces; Plotly draws it live in the preview.
 */
export function MlChartScenario({ definition }: { definition: MlChartDefinition }) {
  const isThumb = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('thumb') === '1';
  const block = mlChartBlock(definition) as unknown as ChartBlock;
  const figure = React.useMemo(
    () => scenePlotlyFigure({ kind: 'scene', panels: definition.panels, title: definition.title }),
    [definition],
  );

  const sourceLabel =
    definition.task === 'quant'
      ? 'Preview fixture · Python Quant Figure Kit · not live backtest data'
      : definition.task === 'chart-kind'
        ? 'Preview fixture · Python chart engine kind · synthetic values'
        : definition.task === 'scene-mark'
          ? 'Preview fixture · Python scene mark · synthetic values'
          : definition.task === 'plotly-recipe'
            ? 'Preview fixture · Plotly chart catalogue · synthetic values'
            : 'Preview fixture · Python ML Figure Kit · not live model data';

  if (isThumb) {
    // Gallery thumbnail: the graph alone, sized to fit the 560×350 capture card.
    return (
      <div data-ecs-chart-preview="plotly" style={{ width: '100%', height: '100vh', padding: '18px 20px', boxSizing: 'border-box', overflow: 'hidden' }}>
        <PlotlyChart figure={figure as never} preserveColors height={280} alt={definition.title} className="w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-ecs-chart-preview="plotly">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-medium tracking-normal text-white/45">{sourceLabel}</p>
          <h1 className="mt-1 text-xl font-medium text-foreground">{definition.title}</h1>
        </div>
        <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono-ui text-[10px] text-white/60">
          {definition.task} · {definition.figure}
        </span>
      </div>
      <div className="rounded-2xl border border-white/10 bg-black/20 p-4">
        <ResponseChart block={block} height={300} focusable={false} />
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {definition.description} Rendered by the real ResponseChart + Plotly surface from a Python-compatible scene spec; synthetic preview values.
      </p>
    </div>
  );
}

export default MlChartScenario;
