'use client';

// ─── Plugin gallery (W26) ────────────────────────────────────────────────────
// Browse the registry (or the bundled offline gallery), review what an entry
// asks for, then install it disabled. The runtime already validates the bundle,
// verifies the checksum and installs skills as drafts; this surface only shows
// the truth before the operator commits.

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Plus, Search, ShieldCheck } from '@/lib/icons';
import {
  registryInstall,
  registryPreview,
  registrySearch,
  type RegistryEntry,
  type RegistryPreview,
} from '@/lib/harness/clients/plugins-browser';

export function PluginsGalleryView({
  entries,
  query,
  bundled,
  loading,
  error,
  review,
  installingId,
  onQuery,
  onReview,
  onInstall,
  onCloseReview,
}: {
  entries: RegistryEntry[];
  query: string;
  bundled: boolean;
  loading: boolean;
  error: string | null;
  review: RegistryPreview | null;
  installingId: string | null;
  onQuery: (value: string) => void;
  onReview: (entry: RegistryEntry) => void;
  onInstall: (preview: RegistryPreview) => void;
  onCloseReview: () => void;
}) {
  return (
    <div className="rounded-md border border-white/10 p-2 text-xs" aria-label="Plugin gallery">
      <div className="mb-1.5 flex items-center gap-2">
        <ShieldCheck className="h-3.5 w-3.5 text-zinc-400" />
        <span className="font-medium text-zinc-200">Gallery</span>
        {bundled && (
          <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-zinc-400">
            offline
          </span>
        )}
      </div>
      <div className="mb-2 flex items-center gap-1 rounded-md border border-white/10 px-1.5 py-1">
        <Search className="h-3 w-3 text-zinc-500" />
        <input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="Search the gallery"
          aria-label="Search the plugin gallery"
          className="w-full bg-transparent text-[11px] outline-none placeholder:text-zinc-500"
        />
      </div>
      {error && (
        <p role="alert" className="mb-2 flex items-start gap-1 rounded-md border border-rose-500/30 bg-rose-500/5 p-1.5 text-[10px] text-rose-300">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {error}
        </p>
      )}
      {loading && entries.length === 0 ? (
        <p className="flex items-center gap-1 p-1 text-[10px] text-zinc-500">
          <Loader2 className="h-3 w-3 animate-spin" /> Loading the gallery?
        </p>
      ) : entries.length === 0 ? (
        <p className="p-1 text-[10px] text-zinc-500">No entries match that search.</p>
      ) : (
        <ul className="max-h-56 space-y-1 overflow-y-auto">
          {entries.map((entry) => (
            <li key={`${entry.id}:${entry.version}`} className="rounded-md border border-white/5 p-1.5">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate font-medium text-zinc-200">{entry.name}</span>
                <span className="shrink-0 text-[9px] text-zinc-500">v{entry.version}</span>
                <button
                  type="button"
                  onClick={() => onReview(entry)}
                  className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-200 hover:bg-white/15"
                >
                  Review
                </button>
              </div>
              <p className="mt-0.5 line-clamp-2 text-[10px] text-zinc-500">{entry.description}</p>
              <p className="mt-0.5 text-[9px] uppercase tracking-wide text-zinc-600">
                {entry.publisher || 'unknown publisher'} · {entry.permissions?.length ?? 0} permission(s)
                {entry.verified && entry.verified !== 'unsigned' ? ` · ${entry.verified}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}

      {review && (
        <div className="mt-2 rounded-md border border-white/15 bg-black/20 p-2" role="dialog" aria-label="Review plugin">
          <div className="flex items-center gap-1.5">
            <Plus className="h-3.5 w-3.5 text-zinc-300" />
            <span className="min-w-0 flex-1 truncate font-medium text-zinc-100">{review.name}</span>
            <span className="text-[9px] text-zinc-500">v{review.version}</span>
          </div>
          <p className="mt-0.5 text-[10px] text-zinc-400">{review.description}</p>
          <ul className="mt-1 space-y-0.5 text-[10px] text-zinc-400">
            <li>{review.files} file(s) · {review.installable ? 'bundle verified by checksum' : 'no download URL (listing only)'}</li>
            <li>Permissions: {review.permissions.length ? review.permissions.join(', ') : 'none declared'}</li>
            <li>Publisher: {review.publisher || 'unknown'} · {review.verification || 'unsigned'}</li>
            {review.installedVersion && <li>Installed: v{review.installedVersion}</li>}
            {review.bundled && <li className="text-amber-300/80">Bundled catalogue entry - it has no package to install.</li>}
          </ul>
          <div className="mt-1.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onInstall(review)}
              disabled={!review.installable || installingId === review.id}
              className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
            >
              {installingId === review.id ? 'Installing?' : 'Install (disabled)'}
            </button>
            <button
              type="button"
              onClick={onCloseReview}
              className="rounded-md px-2 py-0.5 text-[10px] text-zinc-400 hover:bg-white/5"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function PluginsGallery({ onInstalled }: { onInstalled?: () => void }) {
  const [entries, setEntries] = useState<RegistryEntry[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bundled, setBundled] = useState(false);
  const [review, setReview] = useState<RegistryPreview | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);

  const load = useCallback(async (value: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await registrySearch(value);
      setEntries(result.results ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the gallery');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(query), query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, load]);

  const openReview = async (entry: RegistryEntry) => {
    setError(null);
    try {
      const preview = await registryPreview(entry.id);
      setBundled(Boolean(preview.bundled));
      setReview(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not review that entry');
    }
  };

  const install = async (preview: RegistryPreview) => {
    setInstallingId(preview.id);
    setError(null);
    try {
      await registryInstall(preview.id, false);
      setReview(null);
      onInstalled?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Install failed');
    } finally {
      setInstallingId(null);
    }
  };

  return (
    <PluginsGalleryView
      entries={entries}
      query={query}
      bundled={bundled}
      loading={loading}
      error={error}
      review={review}
      installingId={installingId}
      onQuery={setQuery}
      onReview={(entry) => void openReview(entry)}
      onInstall={(preview) => void install(preview)}
      onCloseReview={() => setReview(null)}
    />
  );
}
