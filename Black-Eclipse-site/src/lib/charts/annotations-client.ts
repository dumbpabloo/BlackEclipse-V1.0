// ─── Chart annotations client + hook (W22) ───────────────────────────────────

'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ChartAnnotation } from './annotations';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { cache: 'no-store', ...init });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; detail?: { message?: string } | string };
  if (!res.ok) {
    const message =
      typeof body.detail === 'object' && body.detail && 'message' in body.detail
        ? String(body.detail.message)
        : typeof body.detail === 'string'
          ? body.detail
          : body.error ?? `request failed (${res.status})`;
    throw new Error(message);
  }
  return body;
}

export async function listAnnotations(symbol: string, timeframe = ''): Promise<ChartAnnotation[]> {
  const query = new URLSearchParams({ symbol });
  if (timeframe) query.set('timeframe', timeframe);
  const body = await request<{ annotations: ChartAnnotation[] }>(`/api/harness/annotations?${query.toString()}`);
  return body.annotations ?? [];
}

export async function addAnnotation(input: {
  symbol: string;
  timeframe?: string;
  kind: 'line' | 'zone' | 'marker';
  payload: Record<string, unknown>;
  label?: string;
  note?: string;
  source?: string;
  isOpinion?: boolean;
}): Promise<ChartAnnotation> {
  const body = await request<{ annotation: ChartAnnotation }>('/api/harness/annotations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return body.annotation;
}

export async function removeAnnotation(id: string): Promise<void> {
  await request(`/api/harness/annotations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Load annotations for one symbol/timeframe; `refresh` re-fetches after a write. */
export function useChartAnnotations(symbol: string, timeframe = '1D') {
  const [annotations, setAnnotations] = useState<ChartAnnotation[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!symbol) return;
    try {
      setAnnotations(await listAnnotations(symbol, timeframe));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load chart annotations');
    }
  }, [symbol, timeframe]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { annotations, error, refresh };
}


export interface AnnotationComment {
  id: string;
  annotationId: string;
  body: string;
  authorId?: string;
  source: string;
  isOpinion: boolean;
  createdAt: string;
}

export async function listAnnotationComments(annotationId: string): Promise<AnnotationComment[]> {
  const body = await request<{ comments: AnnotationComment[] }>(
    `/api/harness/annotations/${encodeURIComponent(annotationId)}/comments`,
  );
  return body.comments ?? [];
}

export async function addAnnotationComment(
  annotationId: string,
  input: { body: string; source?: string; isOpinion?: boolean },
): Promise<AnnotationComment> {
  const body = await request<{ comment: AnnotationComment }>(
    `/api/harness/annotations/${encodeURIComponent(annotationId)}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  return body.comment;
}
