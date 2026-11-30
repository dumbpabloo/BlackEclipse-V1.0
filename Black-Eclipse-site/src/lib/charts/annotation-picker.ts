// ─── Click-to-annotate form model (W22) ──────────────────────────────────────
// A chart click or the "Annotate" button produces a draft (price + date). This
// module turns that into the tool/API payload and enforces the SAME rule the
// store enforces: a source or an explicit opinion.

export type AnnotationFormKind = 'line' | 'zone' | 'marker';

export interface AnnotationFormInput {
  kind: AnnotationFormKind;
  price: string;
  low: string;
  high: string;
  time: string;
  label: string;
  note: string;
  source: string;
  isOpinion: boolean;
}

export function draftForm(price: number | null, date?: string): AnnotationFormInput {
  const usable = price !== null && price !== undefined && Number.isFinite(Number(price));
  const value = usable ? String(Number(price)) : '';
  return {
    kind: 'line',
    price: value,
    low: value,
    high: value,
    time: date ?? '',
    label: '',
    note: '',
    source: '',
    isOpinion: false,
  };
}

function numeric(value: string): number | null {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function validateAnnotationForm(input: AnnotationFormInput): string | null {
  if (input.kind === 'line' && numeric(input.price) === null) return 'A line needs a price.';
  if (input.kind === 'zone') {
    const low = numeric(input.low);
    const high = numeric(input.high);
    if (low === null || high === null) return 'A zone needs both a low and a high price.';
    if (high <= low) return 'The zone high must be above the low.';
  }
  if (input.kind === 'marker') {
    if (numeric(input.price) === null) return 'A marker needs a price.';
    if (!String(input.time ?? '').trim()) return 'A marker needs a date.';
  }
  if (String(input.note ?? '').length > 500) return 'Keep the note under 500 characters.';
  if (!String(input.source ?? '').trim() && !input.isOpinion) {
    return 'Cite a source, or mark this as an opinion.';
  }
  return null;
}

export function buildAnnotationPayload(input: AnnotationFormInput): {
  kind: AnnotationFormKind;
  payload: Record<string, unknown>;
  label: string;
  note: string;
  source: string;
  isOpinion: boolean;
} {
  const price = numeric(input.price);
  const low = numeric(input.low);
  const high = numeric(input.high);
  const payload =
    input.kind === 'line'
      ? { price }
      : input.kind === 'zone'
        ? { low, high }
        : { price, time: String(input.time).trim() };
  return {
    kind: input.kind,
    payload,
    label: String(input.label ?? '').trim().slice(0, 80),
    note: String(input.note ?? '').trim().slice(0, 500),
    source: String(input.source ?? '').trim().slice(0, 500),
    isOpinion: input.isOpinion,
  };
}

/** A short label for the toolbar: the clicked point, or the latest close. */
export function draftSummary(price: number | null, date?: string): string {
  if (price === null || !Number.isFinite(Number(price))) return 'No price selected';
  const amount = Number(price).toLocaleString('en-US', { maximumFractionDigits: 4 });
  return date ? `${amount} on ${date}` : amount;
}


/** Validate an annotation-thread comment with the same policy as the store. */
export function validateAnnotationComment(input: {
  body: string;
  source: string;
  isOpinion: boolean;
}): string | null {
  const body = String(input.body ?? '').trim();
  if (!body) return 'A comment needs text.';
  if (body.length > 1_000) return 'Keep the comment under 1,000 characters.';
  if (!String(input.source ?? '').trim() && !input.isOpinion) {
    return 'Cite a source, or mark this comment as an opinion.';
  }
  return null;
}
