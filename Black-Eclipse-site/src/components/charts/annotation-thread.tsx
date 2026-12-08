'use client';

// ─── Annotation comment thread (W22) ─────────────────────────────────────────
// A chart-side panel: list one annotation's comments, add a comment under the
// same source-or-opinion rule, and refresh the mark's count afterwards.

import { useCallback, useEffect, useState } from 'react';
import { Loader2, X } from '@/lib/icons';
import {
  addAnnotationComment,
  listAnnotationComments,
  type AnnotationComment,
} from '@/lib/charts/annotations-client';
import { validateAnnotationComment } from '@/lib/charts/annotation-picker';

export function AnnotationThreadView({
  comments,
  body,
  source,
  isOpinion,
  error,
  saving,
  onChange,
  onSubmit,
  onClose,
}: {
  comments: AnnotationComment[];
  body: string;
  source: string;
  isOpinion: boolean;
  error: string | null;
  saving: boolean;
  onChange: (patch: { body?: string; source?: string; isOpinion?: boolean }) => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const inputClass = 'w-full rounded-md border border-border/30 bg-transparent px-1.5 py-1 text-[11px]';
  return (
    <div className="rounded-xl border border-border/30 bg-black/40 p-2.5 text-[11px] backdrop-blur">
      <div className="flex items-center gap-2">
        <span className="font-medium text-foreground">Annotation thread</span>
        <button type="button" onClick={onClose} aria-label="Close annotation thread"
          className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-white/5 hover:text-foreground">
          <X size={11} />
        </button>
      </div>

      <div className="mt-1.5 max-h-40 space-y-1.5 overflow-y-auto">
        {comments.length === 0 ? (
          <p className="text-[10.5px] text-muted-foreground/60">No comments on this annotation yet.</p>
        ) : (
          comments.map((comment) => (
            <div key={comment.id} className="rounded-md bg-white/[0.03] p-1.5">
              <p className="break-words text-foreground/85">{comment.body}</p>
              <p className="mt-0.5 text-[10px] text-muted-foreground/60">
                {comment.source ? `Source: ${comment.source}` : 'Opinion'}
                {comment.isOpinion && comment.source ? ' · opinion' : ''}
              </p>
            </div>
          ))
        )}
      </div>

      <div className="mt-2 space-y-1">
        <textarea value={body} onChange={(e) => onChange({ body: e.target.value })} rows={2}
          placeholder="Add a comment about this annotation…" aria-label="Annotation comment"
          className={`${inputClass} resize-none`} />
        <input value={source} onChange={(e) => onChange({ source: e.target.value })}
          placeholder="Source (or mark as opinion)" aria-label="Comment source" className={inputClass} />
        <label className="inline-flex items-center gap-1.5 text-[10px] text-muted-foreground/80">
          <input type="checkbox" checked={isOpinion} onChange={(e) => onChange({ isOpinion: e.target.checked })} />
          This is my opinion
        </label>
      </div>

      {error && <p className="mt-1.5 text-[10px] text-rose-300">{error}</p>}
      <div className="mt-1.5 flex justify-end">
        <button type="button" onClick={onSubmit} disabled={saving}
          className="inline-flex items-center gap-1 rounded-md bg-primary/20 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-primary/30 disabled:opacity-50">
          {saving && <Loader2 size={10} className="animate-spin" />} Add comment
        </button>
      </div>
    </div>
  );
}

export function AnnotationThread({
  annotationId,
  onClose,
  onChanged,
}: {
  annotationId: string;
  onClose: () => void;
  /** Called after a comment is saved so the chart can refresh its mark count. */
  onChanged?: () => void;
}) {
  const [comments, setComments] = useState<AnnotationComment[]>([]);
  const [body, setBody] = useState('');
  const [source, setSource] = useState('');
  const [isOpinion, setIsOpinion] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setComments(await listAnnotationComments(annotationId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load comments');
    }
  }, [annotationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async () => {
    const invalid = validateAnnotationComment({ body, source, isOpinion });
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await addAnnotationComment(annotationId, { body: body.trim(), source: source.trim(), isOpinion });
      setBody('');
      setSource('');
      setIsOpinion(false);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the comment');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnnotationThreadView
      comments={comments}
      body={body}
      source={source}
      isOpinion={isOpinion}
      error={error}
      saving={saving}
      onChange={(patch) => {
        if (patch.body !== undefined) setBody(patch.body);
        if (patch.source !== undefined) setSource(patch.source);
        if (patch.isOpinion !== undefined) setIsOpinion(patch.isOpinion);
      }}
      onSubmit={() => void submit()}
      onClose={onClose}
    />
  );
}
