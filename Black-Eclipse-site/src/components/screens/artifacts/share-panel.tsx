'use client';

// ─── Share dialog + comment pins (W14 UI) ────────────────────────────────────
// One panel in the Artifact Center drawer: create/revoke expiring links (the
// token is shown ONCE), then add comments anchored to a PDF page, a chart point
// or an HTML element. Queueing a comment sends its prompt through the normal
// chat path, so a comment produces one run and one reply.

import { useCallback, useEffect, useState } from 'react';
import { Check, Clock, Copy, Link2, Loader2, MessageSquareText, Trash2, X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useCommandStore } from '@/lib/search/store';
import {
  addShareComment,
  createShare,
  deliverShare,
  listShareComments,
  listShares,
  queueShareComment,
  revokeShare,
  type ShareCommentView,
  type ShareLinkView,
} from '@/lib/harness/clients/shares-client';

const TTL_OPTIONS = [
  { label: '1 day', seconds: 24 * 3600 },
  { label: '7 days', seconds: 7 * 24 * 3600 },
  { label: '30 days', seconds: 30 * 24 * 3600 },
] as const;

/** A short, honest expiry/state label. */
export function shareExpiryLabel(share: ShareLinkView, now: number = Date.now()): string {
  if (share.revokedAt) return 'Revoked';
  const expires = Date.parse(share.expiresAt);
  if (!Number.isFinite(expires)) return 'Unknown expiry';
  const ms = expires - now;
  if (ms <= 0) return 'Expired';
  const days = Math.floor(ms / 86_400_000);
  if (days >= 2) return `Expires in ${days} days`;
  const hours = Math.max(1, Math.floor(ms / 3_600_000));
  return `Expires in ${hours} h`;
}

export function anchorLabel(comment: ShareCommentView): string {
  const anchor = comment.anchor ?? {};
  if (comment.anchorKind === 'pdf_page') return `Page ${String(anchor.page ?? '?')}`;
  if (comment.anchorKind === 'chart_point') {
    return `Chart (${String(anchor.series ?? '?')}, ${String(anchor.x ?? '?')}, ${String(anchor.y ?? '?')})`;
  }
  return `Element ${String(anchor.selector ?? '?')}`;
}

export function ShareLinkRow({
  share,
  token,
  onCopy,
  onRevoke,
  onOpenComments,
  onQueue,
  comments = [],
  busy = false,
}: {
  share: ShareLinkView;
  token?: string | null;
  onCopy?: () => void;
  onRevoke?: () => void;
  onOpenComments?: () => void;
  onQueue?: (comment: ShareCommentView) => void;
  comments?: ShareCommentView[];
  busy?: boolean;
}) {
  const revoked = Boolean(share.revokedAt);
  return (
    <div className="rounded-lg border border-border/25 p-2.5 text-[11.5px]">
      <div className="flex items-center gap-2">
        <Link2 size={12} className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-foreground/80">{share.id}</span>
        <span className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-[9px] uppercase tracking-wide',
          revoked ? 'bg-white/5 text-muted-foreground/60' : 'bg-emerald-500/15 text-emerald-300')}>
          {shareExpiryLabel(share)}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground/60">
        {share.allowComments && <span>Comments on</span>}
        <span>{share.accessCount ?? 0} opens</span>
        {onOpenComments && share.allowComments && (
          <button type="button" onClick={onOpenComments} className="ml-auto text-foreground/70 hover:text-foreground">
            Comments
          </button>
        )}
        {onRevoke && !revoked && (
          <button type="button" onClick={onRevoke} disabled={busy}
            className="inline-flex items-center gap-1 text-rose-300/80 hover:text-rose-200 disabled:opacity-50">
            <Trash2 size={10} /> Revoke
          </button>
        )}
      </div>
      {token && (
        <div className="mt-1.5 flex items-center gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-[10px] text-amber-200">
          <span className="min-w-0 flex-1 truncate font-mono">{token}</span>
          <button type="button" onClick={onCopy} className="shrink-0 inline-flex items-center gap-1 hover:text-amber-100">
            <Copy size={10} /> Copy once
          </button>
        </div>
      )}
      {comments.length > 0 && (
        <ul className="mt-1.5 space-y-1 border-t border-border/15 pt-1.5">
          {comments.map((comment) => (
            <CommentRow key={comment.id} comment={comment} onQueue={onQueue} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function CommentRow({
  comment,
  onQueue,
}: {
  comment: ShareCommentView;
  onQueue?: (comment: ShareCommentView) => void;
}) {
  return (
    <li className="flex items-start gap-1.5 text-[10.5px]">
      <span className="mt-0.5 shrink-0 rounded bg-white/5 px-1 text-[9px] uppercase tracking-wide text-muted-foreground/60">
        {anchorLabel(comment)}
      </span>
      <span className="min-w-0 flex-1 break-words text-foreground/80">{comment.body}</span>
      {comment.status === 'queued' ? (
        <span className="shrink-0 text-[9px] text-emerald-300/80">Queued</span>
      ) : onQueue ? (
        <button type="button" onClick={() => onQueue(comment)} className="shrink-0 text-[9px] text-primary hover:underline">
          Send to chat
        </button>
      ) : null}
    </li>
  );
}

type AnchorKind = 'pdf_page' | 'chart_point' | 'html_element';

export function ChannelDeliveryView({
  kind,
  destination,
  busy,
  result,
  error,
  onChange,
  onSend,
}: {
  kind: string;
  destination: string;
  busy: boolean;
  result: { success: boolean; url: string; reason?: string } | null;
  error: string | null;
  onChange: (patch: { kind?: string; destination?: string }) => void;
  onSend: () => void;
}) {
  const inputClass = 'w-full rounded-md border border-border/30 bg-transparent px-1.5 py-1 text-[10.5px]';
  return (
    <div className="mt-2 rounded-md border border-border/25 p-2">
      <p className="text-[10px] uppercase tracking-wide text-muted-foreground/60">Send to a channel</p>
      <div className="mt-1 flex items-center gap-1.5">
        <select value={kind} onChange={(e) => onChange({ kind: e.target.value })}
          aria-label="Channel kind" className="rounded-md border border-border/30 bg-transparent px-1 py-0.5 text-[10.5px]">
          <option value="slack">Slack</option>
          <option value="discord">Discord</option>
          <option value="telegram">Telegram</option>
        </select>
        <input value={destination} onChange={(e) => onChange({ destination: e.target.value })}
          placeholder="channel / chat id" aria-label="Channel destination" className={inputClass} />
        <button type="button" onClick={onSend} disabled={busy || !destination.trim()}
          className="shrink-0 rounded-md bg-primary/15 px-2 py-1 text-[10px] text-foreground hover:bg-primary/25 disabled:opacity-40">
          {busy ? 'Sending?' : 'Send'}
        </button>
      </div>
      {result?.success && (
        <p className="mt-1 break-all text-[10px] text-emerald-300">Sent a fresh 7-day link: {result.url}</p>
      )}
      {result && !result.success && (
        <p className="mt-1 text-[10px] text-amber-300/80">Not sent: {result.reason ?? 'provider rejected the message'}</p>
      )}
      {error && <p className="mt-1 text-[10px] text-rose-300">{error}</p>}
      <p className="mt-1 text-[9.5px] text-muted-foreground/50">
        Requires HARNESS_SHARE_BASE_URL and a configured channel; a loopback-only base URL is refused.
      </p>
    </div>
  );
}

export function SharePanel({
  artifactId,
  currentPage = 1,
  onClose,
}: {
  artifactId: string;
  /** The PDF page the viewer is on, used as the default pin. */
  currentPage?: number;
  onClose?: () => void;
}) {
  const [shares, setShares] = useState<ShareLinkView[]>([]);
  const [newToken, setNewToken] = useState<{ id: string; token: string } | null>(null);
  const [ttl, setTtl] = useState<number>(TTL_OPTIONS[1].seconds);
  const [allowComments, setAllowComments] = useState(true);
  const [comments, setComments] = useState<Record<string, ShareCommentView[]>>({});
  const [openShare, setOpenShare] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<AnchorKind>('pdf_page');
  const [page, setPage] = useState(currentPage);
  const [series, setSeries] = useState('1');
  const [x, setX] = useState('');
  const [y, setY] = useState('');
  const [selector, setSelector] = useState('#revenue-chart');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [deliverKind, setDeliverKind] = useState('slack');
  const [deliverTo, setDeliverTo] = useState('');
  const [delivering, setDelivering] = useState(false);
  const [delivery, setDelivery] = useState<{ success: boolean; url: string; reason?: string } | null>(null);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setShares(await listShares());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load share links');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await createShare(artifactId, { ttlSeconds: ttl, allowComments });
      setNewToken({ id: result.share.id, token: result.token });
      setCopied(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create a share link');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await revokeShare(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke the link');
    } finally {
      setBusy(false);
    }
  };

  const openComments = async (id: string) => {
    setOpenShare(id);
    setError(null);
    try {
      const rows = await listShareComments(id);
      setComments((current) => ({ ...current, [id]: rows }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load comments');
    }
  };

  const anchor = (): Record<string, unknown> => {
    if (kind === 'pdf_page') return { kind, page };
    if (kind === 'chart_point') return { kind, series: Number(series), x: Number(x), y: Number(y) };
    return { kind, selector };
  };

  const addComment = async () => {
    if (!openShare || !body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await addShareComment(openShare, body.trim(), anchor());
      setComments((current) => ({ ...current, [openShare]: [...(current[openShare] ?? []), created] }));
      setBody('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the comment');
    } finally {
      setBusy(false);
    }
  };

  const queue = async (comment: ShareCommentView) => {
    setBusy(true);
    setError(null);
    try {
      const result = await queueShareComment(comment.shareId, comment.id);
      setComments((current) => ({
        ...current,
        [comment.shareId]: (current[comment.shareId] ?? []).map((row) =>
          row.id === comment.id ? result.comment : row,
        ),
      }));
      // ONE comment -> ONE turn, through the normal chat path.
      useCommandStore.getState().dispatch({ tab: 'chat', params: { prompt: result.prompt } });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not queue the comment');
    } finally {
      setBusy(false);
    }
  };

  const sendToChannel = async () => {
    const target = shares.find((share) => !share.revokedAt);
    if (!target) {
      setDeliveryError('Create a share link first.');
      return;
    }
    setDelivering(true);
    setDelivery(null);
    setDeliveryError(null);
    try {
      const result = await deliverShare(target.id, deliverKind, deliverTo.trim());
      setDelivery({
        success: result.success,
        url: result.url,
        reason: String((result.delivery as { reason?: string }).reason ?? ''),
      });
    } catch (err) {
      setDeliveryError(err instanceof Error ? err.message : 'Could not send the link');
    } finally {
      setDelivering(false);
    }
  };

  const copy = async () => {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/share/${newToken.token}`);
      setCopied(true);
    } catch {
      setError('Could not copy the link; select the token and copy it manually.');
    }
  };

  return (
    <section className="glass-card-subtle rounded-xl p-3 text-[12px]" aria-label="Share artifact">
      <div className="flex items-center gap-2">
        <Link2 size={13} className="text-primary" />
        <span className="font-medium text-foreground">Share</span>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close share panel"
            className="ml-auto rounded p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground">
            <X size={12} />
          </button>
        )}
      </div>

      {error && <p className="mt-2 rounded-md border border-rose-500/30 bg-rose-500/5 p-1.5 text-[10.5px] text-rose-300">{error}</p>}

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px]">
        <label className="inline-flex items-center gap-1">
          <span className="text-muted-foreground/70">Expires</span>
          <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))}
            className="rounded-md border border-border/30 bg-transparent px-1 py-0.5">
            {TTL_OPTIONS.map((option) => (
              <option key={option.seconds} value={option.seconds}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className="inline-flex items-center gap-1 text-muted-foreground/80">
          <input type="checkbox" checked={allowComments} onChange={(e) => setAllowComments(e.target.checked)} />
          Allow comments
        </label>
        <button type="button" onClick={() => void create()} disabled={busy}
          className="ml-auto inline-flex items-center gap-1 rounded-md bg-primary/15 px-2 py-1 font-medium text-foreground hover:bg-primary/25 disabled:opacity-50">
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Link2 size={11} />} Create link
        </button>
      </div>

      {newToken?.token && (
        <div className="mt-2 rounded-md border border-amber-500/25 bg-amber-500/10 p-2 text-[10.5px] text-amber-200">
          <p className="flex items-center gap-1"><Clock size={10} /> This token is shown once. Copy it now.</p>
          <div className="mt-1 flex items-center gap-1.5">
            <code className="min-w-0 flex-1 truncate font-mono">{newToken.token}</code>
            <button type="button" onClick={() => void copy()} className="inline-flex items-center gap-1 shrink-0 hover:text-amber-100">
              {copied ? <Check size={10} /> : <Copy size={10} />} {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      <div className="mt-2 space-y-1.5">
        {shares.length === 0 && !busy ? (
          <p className="text-[10.5px] text-muted-foreground/60">No share links yet.</p>
        ) : (
          shares.map((share) => (
            <div key={share.id}>
              <ShareLinkRow
                share={share}
                token={newToken?.id === share.id ? newToken.token : null}
                onCopy={() => void copy()}
                onRevoke={() => void revoke(share.id)}
                onOpenComments={() => void openComments(share.id)}
                onQueue={(comment) => void queue(comment)}
                comments={comments[share.id] ?? []}
                busy={busy}
              />
              {openShare === share.id && share.allowComments && (
                <div className="mt-1.5 rounded-lg border border-border/20 p-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <select value={kind} onChange={(e) => setKind(e.target.value as AnchorKind)}
                      className="rounded-md border border-border/30 bg-transparent px-1 py-0.5">
                      <option value="pdf_page">PDF page</option>
                      <option value="chart_point">Chart point</option>
                      <option value="html_element">HTML element</option>
                    </select>
                    {kind === 'pdf_page' && (
                      <input type="number" min={1} value={page} onChange={(e) => setPage(Number(e.target.value) || 1)}
                        aria-label="Comment page" className="w-14 rounded-md border border-border/30 bg-transparent px-1 py-0.5" />
                    )}
                    {kind === 'chart_point' && (
                      <>
                        <input value={series} onChange={(e) => setSeries(e.target.value)} aria-label="Series"
                          className="w-12 rounded-md border border-border/30 bg-transparent px-1 py-0.5" placeholder="series" />
                        <input value={x} onChange={(e) => setX(e.target.value)} aria-label="X"
                          className="w-16 rounded-md border border-border/30 bg-transparent px-1 py-0.5" placeholder="x" />
                        <input value={y} onChange={(e) => setY(e.target.value)} aria-label="Y"
                          className="w-16 rounded-md border border-border/30 bg-transparent px-1 py-0.5" placeholder="y" />
                      </>
                    )}
                    {kind === 'html_element' && (
                      <input value={selector} onChange={(e) => setSelector(e.target.value)} aria-label="Element selector"
                        className="min-w-0 flex-1 rounded-md border border-border/30 bg-transparent px-1 py-0.5 font-mono" />
                    )}
                  </div>
                  <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2}
                    placeholder="What should the agent answer about this part?"
                    aria-label="Comment"
                    className="mt-1.5 w-full resize-none rounded-md border border-border/30 bg-transparent p-1.5 text-[11px]" />
                  <div className="mt-1 flex justify-end">
                    <button type="button" onClick={() => void addComment()} disabled={busy || !body.trim()}
                      className="inline-flex items-center gap-1 rounded-md bg-primary/15 px-2 py-1 text-[10.5px] text-foreground hover:bg-primary/25 disabled:opacity-40">
                      <MessageSquareText size={11} /> Add comment
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {shares.length > 0 && (
        <ChannelDeliveryView
          kind={deliverKind}
          destination={deliverTo}
          busy={delivering}
          result={delivery}
          error={deliveryError}
          onChange={(patch) => {
            if (patch.kind !== undefined) setDeliverKind(patch.kind);
            if (patch.destination !== undefined) setDeliverTo(patch.destination);
          }}
          onSend={() => void sendToChannel()}
        />
      )}
    </section>
  );
}
