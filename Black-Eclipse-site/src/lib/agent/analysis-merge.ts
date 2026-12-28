// Merge successive `analysis.completed` result blobs for one assistant turn.
// A turn may run `analysis_run` more than once; later results must not erase
// earlier artifacts, figures or captured Plotly/Matplotlib payloads.

export interface AnalysisBlob extends Record<string, unknown> {
  outputs?: Record<string, unknown>;
  artifacts?: Record<string, unknown>[];
  figures?: Record<string, unknown>[];
}

function mergeList(
  previous: AnalysisBlob,
  incoming: AnalysisBlob,
  key: 'artifacts' | 'figures',
): Record<string, unknown>[] {
  const a = Array.isArray(previous[key]) ? previous[key] : [];
  const b = Array.isArray(incoming[key]) ? incoming[key] : [];
  const keyOf = (item: Record<string, unknown>) => {
    const artifact = String(item.sha256 ?? item.artifact ?? '');
    const kind = String(item.kind ?? item.name ?? '');
    // Plotly markers have no artifact identity; keep every capture.
    return artifact ? `${artifact}:${kind}` : null;
  };
  const seen = new Set(a.map(keyOf).filter((value): value is string => Boolean(value)));
  return [
    ...a,
    ...b.filter((item) => {
      const key = keyOf(item);
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  ];
}

export function mergeAnalysisResult(
  previous: unknown,
  incoming: unknown,
): unknown {
  if (
    !incoming ||
    !previous ||
    typeof incoming !== 'object' ||
    typeof previous !== 'object' ||
    Array.isArray(incoming) ||
    Array.isArray(previous)
  ) {
    return incoming;
  }
  const prev = previous as AnalysisBlob;
  const inc = incoming as AnalysisBlob;
  const prevOut = prev.outputs ?? {};
  const incOut = inc.outputs ?? {};
  const outputs: Record<string, unknown> = { ...prevOut, ...incOut };
  for (const arrayKey of ['__plotly_figures__', '__matplotlib_figures__']) {
    const left = Array.isArray(prevOut[arrayKey]) ? (prevOut[arrayKey] as unknown[]) : [];
    const right = Array.isArray(incOut[arrayKey]) ? (incOut[arrayKey] as unknown[]) : [];
    if (left.length > 0 && right.length > 0) outputs[arrayKey] = [...left, ...right];
    else if (left.length > 0 && right.length === 0) {
      outputs[arrayKey] = left;
    }
  }
  return {
    ...prev,
    ...inc,
    artifacts: mergeList(prev, inc, 'artifacts'),
    figures: mergeList(prev, inc, 'figures'),
    outputs,
  };
}
