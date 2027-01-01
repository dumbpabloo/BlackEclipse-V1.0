'use client';

// Renders the computed figures attached to an assistant turn (`analysis.completed`):
// auto-captured Matplotlib/Seaborn/mplfinance/Plotly figures and recipe figures.
// Figures are always labelled computed and resolved through the Artifact Center;
// a missing artifact is shown honestly as UNAVAILABLE, never a broken image.

import { useMemo } from 'react';
import { ComputedFigureView } from '@/components/response/computed-figure';
import type { PlotlyFigure } from '@/components/charts/plotly-chart';
import { useNotebook } from '@/components/chat/notebook-provider';
import {
  entryFor,
  indexArtifacts,
  useRunArtifactIndex,
} from '@/components/chat/artifact-view';
import { inlineUrl } from '@/lib/harness/clients/artifacts-browser';
import {
  coerceComputedResult,
  type ComputedArtifact,
  type ComputedFigure,
} from '@/lib/harness/analysis-types';

function artifactIdFor(
  figure: ComputedFigure,
  artifacts: ComputedArtifact[],
  index: ReturnType<typeof indexArtifacts>,
): string | null {
  const match =
    (figure.sha256 && artifacts.find((a) => a.sha256 === figure.sha256)) ||
    (figure.artifact && artifacts.find((a) => a.name === figure.artifact)) ||
    null;
  if (figure.artifactId) return figure.artifactId;
  if (match?.artifactId) return match.artifactId;
  if (figure.sha256 && index[`sha:${figure.sha256}`]?.id) return index[`sha:${figure.sha256}`].id;
  if (figure.artifact && index[`name:${figure.artifact}`]?.id) return index[`name:${figure.artifact}`].id;
  if (match) return entryFor(index, match)?.id ?? null;
  return null;
}

export function ComputedFigures({
  analysis,
  runId,
  compact = false,
}: {
  analysis: unknown;
  runId?: string;
  compact?: boolean;
}) {
  const result = useMemo(() => coerceComputedResult(analysis), [analysis]);
  const artifactIndex = useRunArtifactIndex(runId);
  const notebook = useNotebook();

  if (!result || result.status !== 'ok') return null;

  const outputs = result.outputs;
  const plotlyFigures = Array.isArray(outputs.__plotly_figures__)
    ? (outputs.__plotly_figures__ as PlotlyFigure[]).filter(
        (fig) => fig && typeof fig === 'object' && Array.isArray(fig.data),
      )
    : [];

  let figures = result.figures;
  if (figures.length === 0 && plotlyFigures.length > 0) {
    figures = plotlyFigures.map(() => ({
      kind: 'plotly',
      label: 'computed',
      artifact: null,
      series: [],
      seed: null,
      isEvidence: false as const,
      format: 'plotly',
      origin: 'plotly',
    }));
  }
  if (figures.length === 0) return null;

  let plotlyCursor = 0;
  const source = result.source;
  const starterCode = source?.trim()
    ? source
    : '# Computed figure\n# Paste or re-run the analysis code that produced this figure.\n';
  const onEditCode = notebook ? () => notebook.openWithCode(starterCode) : undefined;

  return (
    <div className="mt-3 flex w-full flex-col gap-3" data-testid="computed-figures">
      {figures.map((figure, i) => {
        const isPlotly =
          figure.format === 'plotly' ||
          figure.kind === 'plotly' ||
          (figure.origin === 'plotly' && plotlyFigures.length > 0);
        const plotly = isPlotly ? plotlyFigures[plotlyCursor++] ?? null : null;
        const imageId = isPlotly ? null : artifactIdFor(figure, result.artifacts, artifactIndex);
        const imageSrc = imageId ? inlineUrl(imageId) : null;
        const unavailableNote = isPlotly
          ? plotly
            ? undefined
            : 'The interactive figure payload was not attached to this result.'
          : imageSrc
            ? undefined
            : `The figure artifact ${figure.artifact ?? '(unnamed)'} was not found in the Artifact Center for this run.`;
        return (
          <ComputedFigureView
            key={`${figure.artifact ?? figure.kind}-${figure.sha256 ?? i}-${i}`}
            title={
              isPlotly
                ? 'Interactive Plotly figure'
                : figure.origin === 'recipe'
                  ? 'Computed figure'
                  : figure.artifact ?? 'Computed figure'
            }
            caption={
              isPlotly
                ? 'Captured from Python · computed, never evidence'
                : figure.format === 'svg'
                  ? 'SVG artifact · computed, never evidence'
                  : `${(figure.mediaType ?? 'image/png').replace('image/', '').toUpperCase()} artifact · computed, never evidence`
            }
            label={figure.label || 'computed'}
            plotly={plotly}
            imageSrc={imageSrc}
            imageAlt={figure.artifact ?? 'Computed figure'}
            code={source}
            onEditCode={unavailableNote ? undefined : onEditCode}
            compact={compact}
            unavailableNote={unavailableNote}
          />
        );
      })}
    </div>
  );
}

export default ComputedFigures;
