'use client';

// ─── Click-to-annotate form (W22) ────────────────────────────────────────────
// Opened by a chart click or the "Annotate" button. It submits to the existing
// annotations API, then the chart refreshes its marks.

import { useState } from 'react';
import { Loader2, X } from '@/lib/icons';
import { addAnnotation } from '@/lib/charts/annotations-client';
import {
  buildAnnotationPayload,
  draftForm,
  draftSummary,
  validateAnnotationForm,
  type AnnotationFormInput,
  type AnnotationFormKind,
} from '@/lib/charts/annotation-picker';

const KINDS: { value: AnnotationFormKind; label: string }[] = [
  { value: 'line', label: 'Price level' },
  { value: 'zone', label: 'Price zone' },
  { value: 'marker', label: 'Event marker' },
];

export function AnnotationFormView({
  form,
  summary,
  error,
  saving,
  onChange,
  onSubmit,
  onCancel,
}: {
  form: AnnotationFormInput;
  summary: string;
  error: string | null;
  saving: boolean;
  onChange: (patch: Partial<AnnotationFormInput>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const inputClass = 'w-full rounded-md border border-border/30 bg-transparent px-1.5 py-1 text-[11px]';
  return (
    <div className="rounded-xl border border-border/30 bg-black/30 p-2.5 text-[11px] backdrop-blur">
      <div className="flex items-center gap-2">
        <span className="font-medium text-foreground">Annotate {summary}</span>
        <button type="button" onClick={onCancel} aria-label="Cancel annotation"
          className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-white/5 hover:text-foreground">
          <X size={11} />
        </button>
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        <label className="col-span-2 flex flex-col gap-0.5">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">Kind</span>
          <select value={form.kind} onChange={(e) => onChange({ kind: e.target.value as AnnotationFormKind })}
            className={inputClass}>
            {KINDS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        {form.kind === 'zone' ? (
          <>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">Low</span>
              <input value={form.low} onChange={(e) => onChange({ low: e.target.value })} inputMode="decimal" className={inputClass} />
            </label>
            <label className="flex flex-col gap-0.5">
              <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">High</span>
              <input value={form.high} onChange={(e) => onChange({ high: e.target.value })} inputMode="decimal" className={inputClass} />
            </label>
          </>
        ) : (
          <label className="flex flex-col gap-0.5">
            <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">Price</span>
            <input value={form.price} onChange={(e) => onChange({ price: e.target.value })} inputMode="decimal" className={inputClass} />
          </label>
        )}
        {form.kind === 'marker' && (
          <label className="flex flex-col gap-0.5">
            <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">Date</span>
            <input value={form.time} onChange={(e) => onChange({ time: e.target.value })} className={inputClass} />
          </label>
        )}
        <label className="col-span-2 flex flex-col gap-0.5">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">Label (optional)</span>
          <input value={form.label} onChange={(e) => onChange({ label: e.target.value })} className={inputClass} />
        </label>
        <label className="col-span-2 flex flex-col gap-0.5">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">Note</span>
          <input value={form.note} onChange={(e) => onChange({ note: e.target.value })} className={inputClass} />
        </label>
        <label className="col-span-2 flex flex-col gap-0.5">
          <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60">Source</span>
          <input value={form.source} onChange={(e) => onChange({ source: e.target.value })}
            placeholder="filing, article, or leave blank and mark as opinion" className={inputClass} />
        </label>
        <label className="col-span-2 inline-flex items-center gap-1.5 text-[10px] text-muted-foreground/80">
          <input type="checkbox" checked={form.isOpinion} onChange={(e) => onChange({ isOpinion: e.target.checked })} />
          This is my opinion, not a sourced fact
        </label>
      </div>
      {error && <p className="mt-1.5 text-[10px] text-rose-300">{error}</p>}
      <div className="mt-1.5 flex justify-end gap-1.5">
        <button type="button" onClick={onCancel} className="rounded-md px-2 py-1 text-[10px] text-muted-foreground hover:bg-white/5">
          Cancel
        </button>
        <button type="button" onClick={onSubmit} disabled={saving}
          className="inline-flex items-center gap-1 rounded-md bg-primary/20 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-primary/30 disabled:opacity-50">
          {saving && <Loader2 size={10} className="animate-spin" />} Save annotation
        </button>
      </div>
    </div>
  );
}

export function AnnotationForm({
  symbol,
  timeframe = '1D',
  price,
  date,
  onSaved,
  onCancel,
}: {
  symbol: string;
  timeframe?: string;
  price: number | null;
  date?: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<AnnotationFormInput>(() => draftForm(price, date));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const invalid = validateAnnotationForm(form);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = buildAnnotationPayload(form);
      await addAnnotation({ symbol, timeframe, ...payload });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the annotation');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnnotationFormView
      form={form}
      summary={draftSummary(price, date)}
      error={error}
      saving={saving}
      onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
      onSubmit={() => void submit()}
      onCancel={onCancel}
    />
  );
}
