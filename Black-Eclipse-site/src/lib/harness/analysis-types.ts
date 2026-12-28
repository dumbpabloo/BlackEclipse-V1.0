// ─── Analysis / computed-result wire types (Phase 8) ────────────────────────
// The computed vs retrieved distinction is STRUCTURAL. This module adds NO
// agentic logic (mirrors code-client.ts): it coerces the runtime's provenance
// blob and chooses the ONE status word, so a computed number can never be shown
// as retrieved, and a computed number with no provenance renders UNAVAILABLE.

export type ProvenanceKind = "retrieved" | "computed";

export interface Provenance {
  kind: ProvenanceKind;
  label: string;
  detail: string;
  sourceDigest?: string | null;
  citation?: string | null;
}

export interface ComputedArtifact {
  name: string;
  path: string;
  sha256: string;
  bytes: number;
  mediaType: string;
  /** Artifact Center id when the runtime registered it. */
  artifactId?: string | null;
}

/** Phase 18: the figure payload that rides a computed result (never evidence). */
export interface ComputedFigure {
  kind: string;
  label: string;
  artifact: string | null;
  series: { name: string; points: number }[];
  seed: number | null;
  isEvidence: boolean;
  /** Artifact Center id (resolves the image bytes through /api/artifacts). */
  artifactId?: string | null;
  mediaType?: string | null;
  sha256?: string | null;
  bytes?: number | null;
  /** Where the figure came from: matplotlib | seaborn | plotly | recipe | artifact. */
  origin?: string | null;
  /** png | svg | plotly. */
  format?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface ComputedResult {
  status: "ok" | "failed" | "refused" | "timed_out";
  provenance: Provenance | null;
  outputs: Record<string, unknown>;
  artifacts: ComputedArtifact[];
  figure: ComputedFigure | null;
  /** Every auto-captured / recipe figure on the result (never evidence). */
  figures: ComputedFigure[];
  /** The source program that produced this result (for the Edit code button). */
  source?: string;
  sourceDigest?: string;
  durationMs?: number;
  /** The analysis recipe that produced this result, when one ran. */
  recipe?: string;
}

/** The ONE place a computed/retrieved status word is chosen. */
export function provenanceStatusKey(
  provenance: Provenance | null,
): 'analysis.computed' | 'analysis.retrieved' | 'analysis.unavailable' {
  if (!provenance) return 'analysis.unavailable';
  return provenance.kind === 'computed' ? 'analysis.computed' : 'analysis.retrieved';
}

/** A computed number whose provenance is absent is UNAVAILABLE — never bare. */
export function renderComputedValue(
  value: unknown,
  provenance: Provenance | null,
): { status: 'computed' | 'retrieved' | 'unavailable'; value: unknown } {
  if (!provenance) return { status: 'unavailable', value: null };
  return {
    status: provenance.kind === 'computed' ? 'computed' : 'retrieved',
    value,
  };
}

function coerceProvenance(raw: unknown): Provenance | null {
  if (raw === null || typeof raw !== 'object') return null;
  const blob = raw as Record<string, unknown>;
  const kind = blob.kind;
  if (kind !== 'computed' && kind !== 'retrieved') return null;
  if (!blob.label || !blob.detail) return null;
  return {
    kind,
    label: String(blob.label),
    detail: String(blob.detail),
    sourceDigest: (blob.sourceDigest as string | null) ?? null,
    citation: (blob.citation as string | null) ?? null,
  };
}

function coerceFigure(raw: unknown): ComputedFigure | null {
  if (raw === null || typeof raw !== 'object') return null;
  const blob = raw as Record<string, unknown>;
  const kind = typeof blob.kind === 'string' ? blob.kind : '';
  if (!kind) return null;
  const series = Array.isArray(blob.series)
    ? (blob.series as Record<string, unknown>[])
        .filter((s) => s && typeof s.name === 'string')
        .map((s) => ({ name: String(s.name), points: Number(s.points) || 0 }))
    : [];
  const strOrNull = (value: unknown) => (typeof value === 'string' && value ? value : null);
  const numOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  return {
    kind,
    label: typeof blob.label === 'string' ? blob.label : 'computed',
    artifact: strOrNull(blob.artifact),
    series,
    seed: typeof blob.seed === 'number' ? blob.seed : null,
    // A figure is computed, never evidence — the wire may not claim otherwise.
    isEvidence: false,
    artifactId: strOrNull(blob.artifactId),
    mediaType: strOrNull(blob.mediaType),
    sha256: strOrNull(blob.sha256),
    bytes: numOrNull(blob.bytes),
    origin: strOrNull(blob.origin),
    format: strOrNull(blob.format),
    width: numOrNull(blob.width),
    height: numOrNull(blob.height),
  };
}

/** Narrow an unknown tool/result blob to a ComputedResult, or null. */
export function coerceComputedResult(raw: unknown): ComputedResult | null {
  if (raw === null || typeof raw !== 'object') return null;
  const blob = raw as Record<string, unknown>;
  const status = blob.status;
  if (status !== 'ok' && status !== 'failed' && status !== 'refused' && status !== 'timed_out') {
    return null;
  }
  const outputs =
    blob.outputs && typeof blob.outputs === 'object' && !Array.isArray(blob.outputs)
      ? (blob.outputs as Record<string, unknown>)
      : {};
  const artifacts = Array.isArray(blob.artifacts)
    ? (blob.artifacts as ComputedArtifact[]).map((artifact) => ({
        ...artifact,
        artifactId:
          typeof (artifact as { artifactId?: unknown }).artifactId === 'string'
            ? (artifact as { artifactId: string }).artifactId
            : null,
      }))
    : [];
  const figure = coerceFigure(blob.figure);
  const rawFigures = Array.isArray(blob.figures) ? blob.figures : [];
  const figures = rawFigures
    .map((entry) => coerceFigure(entry))
    .filter((entry): entry is ComputedFigure => entry !== null);
  if (figure && !figures.some((f) => f.artifact === figure.artifact && f.kind === figure.kind)) {
    figures.unshift(figure);
  }
  return {
    status,
    provenance: coerceProvenance(blob.provenance),
    outputs,
    artifacts,
    figure: figure ?? figures[0] ?? null,
    figures,
    source: typeof blob.source === 'string' && blob.source.length > 0 ? blob.source : undefined,
    sourceDigest: typeof blob.sourceDigest === 'string' ? blob.sourceDigest : undefined,
    durationMs: typeof blob.durationMs === 'number' ? blob.durationMs : undefined,
    recipe: typeof blob.recipe === 'string' && blob.recipe.length > 0 ? blob.recipe : undefined,
  };
}
