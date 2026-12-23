'use client';

// Client hook owning a conversation's session workspace: the loaded listing,
// uploads, deletes, and a refresh trigger. Shared so the composer's Plus button
// and the session bar act on the same state instead of each fetching their own.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteSessionFile,
  fetchSession,
  sessionFileUrl,
  uploadSessionFile,
} from './session-client';
import { SESSION_LIMITS, type FileProvenance, type SessionFile, type SessionInfo } from './session-types';
import { claimPastes, pastedTextName } from './paste';
import type { FileRef, PickedFile } from './file-sources';
import { fetchWorkspaceFileBlob, readWorkspaceFile } from '@/lib/harness/clients/code-browser';
import { fileMime } from '@/lib/files/preview';

export interface PendingFile {
  name: string;
  bytes: number;
  meta?: FileProvenance;
}

/** Normalize any accepted upload input into `PickedFile`s with provenance. */
export function toPickedFiles(input: FileList | File[] | PickedFile[]): PickedFile[] {
  return Array.from(input as ArrayLike<File | PickedFile>).map((item) => {
    if (item && typeof item === 'object' && 'file' in item) {
      const picked = item as PickedFile;
      return { file: picked.file, meta: picked.meta ?? { origin: 'upload' } };
    }
    return { file: item as File, meta: { origin: 'upload' } };
  });
}

/** A pasted document to show on the user turn that first used it. */
export interface PastedAttachment {
  name: string;
  chars: number;
  preview: string;
}

/** How much of a paste is kept for the transcript card (display only). */
export const PASTED_PREVIEW_CHARS = 240;

/**
 * The visible attachment chips: pending files first, then the session's saved
 * context files, de-duplicated by name (a file shown as pending must not appear
 * twice once it lands in the session). Pure, so the display rule is testable.
 */
export function mergeAttachmentChips<T extends { name: string }>(
  pending: T[],
  contextFiles: T[],
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const file of [...pending, ...contextFiles]) {
    if (seen.has(file.name)) continue;
    seen.add(file.name);
    out.push(file);
  }
  return out;
}

export interface SessionController {
  session: SessionInfo | null;
  busy: boolean;
  error: string | null;
  /** Files attached before a conversation exists — shown immediately. */
  pending: PendingFile[];
  /** Context-file names already sent with a turn (hidden from the composer chips). */
  hiddenAttachmentNames: ReadonlySet<string>;
  /** Called on send: clears the attachment chips above the composer. */
  markAttachmentsSent: () => void;
  refresh: () => void;
  uploadFiles: (files: FileList | File[] | PickedFile[]) => Promise<void>;
  /**
   * Attach one PROJECT file by relative path: the runtime reads it (confined to
   * the approved root) and the text is uploaded as context with `project`
   * provenance. Used by the file picker and the composer's `@` palette.
   */
  attachProjectFile: (ref: FileRef) => Promise<void>;
  /**
   * Attach PASTED TEXT as a context document, exactly like an uploaded file
   * (same session folder, same chip, same extraction into the run). Used when a
   * paste is too big to belong in the composer.
   */
  attachText: (text: string, reservedNames?: Iterable<string>) => Promise<void>;
  /**
   * Open an attachment for READING. A pasted text opens the in-memory preview
   * (it is not read back from disk); any other document opens the session file.
   */
  openAttachment: (name: string) => void;
  /** The attached file being previewed (paste or uploaded file), or null. */
  preview: import('@/components/chat/attachment-preview').AttachmentPreviewState | null;
  closePreview: () => void;
  /**
   * Claim the pasted documents added since the last send. They STAY attachments
   * (the run keeps reading them as context); the claim only marks that the next
   * user turn should show them, so an old paste is never re-labelled on every
   * later message.
   */
  claimPastedAttachments: () => PastedAttachment[];
  /** Wait for paste uploads already in flight, so the next run sees them. */
  flushAttachments: () => Promise<void>;
  /**
   * Upload anything attached before the conversation existed into `chatId`, and
   * WAIT for it. Call this before starting a run so the run's context documents
   * include a file attached on the empty state — otherwise the turn starts
   * before the upload lands and the attachment is silently missing.
   */
  flushPending: (chatId: string) => Promise<void>;
  removeFile: (file: SessionFile) => Promise<void>;
  removePending: (name: string) => void;
}

const HIDDEN_ATTACHMENTS_KEY = 'be_hidden_attachments_v1';

function hiddenStorageKey(chatId: string): string {
  return `${HIDDEN_ATTACHMENTS_KEY}:${chatId}`;
}

function readHiddenAttachments(chatId: string | null): Set<string> {
  if (!chatId || typeof window === 'undefined') return new Set();
  try {
    const raw = window.sessionStorage.getItem(hiddenStorageKey(chatId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeHiddenAttachments(chatId: string | null, names: ReadonlySet<string>): void {
  if (!chatId || typeof window === 'undefined') return;
  try {
    if (names.size === 0) window.sessionStorage.removeItem(hiddenStorageKey(chatId));
    else window.sessionStorage.setItem(hiddenStorageKey(chatId), JSON.stringify([...names]));
  } catch {
    // sessionStorage unavailable — keep the in-memory state only.
  }
}

export function useSession(chatId: string | null, refreshKey = 0): SessionController {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const sessionRef = useRef<SessionInfo | null>(null);
  sessionRef.current = session;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localKey, setLocalKey] = useState(0);
  const [pending, setPending] = useState<PendingFile[]>([]);
  // Context files already sent with a turn are hidden from the composer chips
  // (they stay on disk as conversation context and in the Session files list).
  const [hiddenAttachmentNames, setHiddenAttachmentNames] = useState<Set<string>>(new Set());
  const pendingHiddenRef = useRef<Set<string>>(new Set());
  // Pasted text, kept in memory under its attachment name so it can be read
  // back (a preview) and shown on the turn that sent it without a disk
  // round-trip. `claimed` records which pastes already belong to a user turn.
  const pastedTextsRef = useRef(new Map<string, string>());
  const claimedPastesRef = useRef(new Set<string>());
  const [preview, setPreview] = useState<import('@/components/chat/attachment-preview').AttachmentPreviewState | null>(null);
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  // A paste belongs to the conversation it was attached in. Switching chats
  // must not let an unclaimed paste from the old thread appear on a new turn.
  useEffect(() => {
    pastedTextsRef.current.clear();
    claimedPastesRef.current.clear();
    setPreview(null);
  }, [chatId]);
  // Files attached before a conversation exists, flushed on the first reload.
  const pendingRef = useRef<PickedFile[]>([]);
  // Uploads started by a paste. Sending can happen before the round-trip ends.
  const attachingRef = useRef(new Set<Promise<void>>());

  // Restore the hidden chip names for this conversation (and carry over names
  // marked sent while the first message was still creating the conversation).
  useEffect(() => {
    const stored = readHiddenAttachments(chatId);
    const carried = pendingHiddenRef.current;
    const merged = new Set<string>([...stored, ...carried]);
    if (chatId && carried.size > 0) {
      writeHiddenAttachments(chatId, merged);
      pendingHiddenRef.current = new Set();
    }
    setHiddenAttachmentNames(merged);
  }, [chatId]);

  const showAttachmentNames = useCallback((names: string[]) => {
    if (names.length === 0) return;
    for (const name of names) pendingHiddenRef.current.delete(name);
    setHiddenAttachmentNames((prev) => {
      if (!names.some((name) => prev.has(name))) return prev;
      const next = new Set(prev);
      for (const name of names) next.delete(name);
      writeHiddenAttachments(chatIdRef.current, next);
      return next;
    });
  }, []);

  const uploadFiles = useCallback((input: FileList | File[] | PickedFile[]): Promise<void> => {
    const task = (async () => {
      const id = chatIdRef.current;
      const list = toPickedFiles(input);
      if (list.length === 0) return;
      // Re-attaching a filename that was already sent makes its chip visible again.
      showAttachmentNames(list.map(({ file }) => file.name));
      // No conversation yet (empty state): hold the files and SHOW them right away,
      // so attaching before the first message is visible instead of silent. They
      // flush into the session folder once the first message creates the chat.
      if (!id) {
        for (const { file, meta } of list) {
          if (file.size > SESSION_LIMITS.maxFileBytes) {
            const limit = Math.round(SESSION_LIMITS.maxFileBytes / 1024 / 1024);
            setError(`${file.name} exceeds ${limit}MB`);
            continue;
          }
          pendingRef.current.push({ file, meta });
          setPending((prev) => [
            ...prev.filter((p) => p.name !== file.name),
            { name: file.name, bytes: file.size, meta },
          ]);
        }
        setError(null);
        return;
      }
      setBusy(true);
      setError(null);
      try {
        for (const { file, meta } of list) {
          if (file.size > SESSION_LIMITS.maxFileBytes) {
            throw new Error(
              `${file.name} exceeds ${Math.round(SESSION_LIMITS.maxFileBytes / 1024 / 1024)}MB`
            );
          }
          await uploadSessionFile(id, 'context', file.name, file, meta);
        }
        setLocalKey((k) => k + 1);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Upload failed');
      } finally {
        setBusy(false);
      }
    })();
    // Track EVERY upload (not just pastes) so a send waits for an in-flight
    // attachment before starting the run — otherwise a big file lands after the
    // turn already ran and the model never sees it.
    attachingRef.current.add(task);
    return task.finally(() => {
      attachingRef.current.delete(task);
    });
  }, [showAttachmentNames]);

  const markAttachmentsSent = useCallback(() => {
    const names = new Set<string>([
      ...(sessionRef.current?.files ?? [])
        .filter((file) => file.kind === 'context')
        .map((file) => file.name),
      ...pendingRef.current.map((file) => file.file.name),
    ]);
    if (names.size === 0) return;
    setHiddenAttachmentNames((prev) => {
      const next = new Set(prev);
      for (const name of names) next.add(name);
      if (chatIdRef.current) writeHiddenAttachments(chatIdRef.current, next);
      else for (const name of names) pendingHiddenRef.current.add(name);
      return next;
    });
  }, []);

  /**
   * Attach a project file by relative path. The runtime reads it through the
   * SAME confinement the editor and tools use, so a path outside the approved
   * root is refused rather than guessed at.
   */
  const attachProjectFile = useCallback(async (ref: FileRef) => {
    try {
      const meta: FileProvenance = {
        origin: 'project',
        sourcePath: ref.path,
        rootId: ref.rootId ?? null,
        rootLabel: ref.rootLabel ?? null,
      };
      const name = ref.name || ref.path.split('/').pop() || 'file';
      let file: File;
      let redacted = false;
      let sourcePath = ref.path;
      try {
        const result = await readWorkspaceFile(ref.path, ref.rootId ?? null);
        sourcePath = result.path || ref.path;
        redacted = result.redacted;
        file = new File([result.content], name, { type: 'text/plain' });
      } catch {
        // Binary or very large project file: stream the raw bytes so every file
        // type can be attached, not just UTF-8 text.
        const blob = await fetchWorkspaceFileBlob(ref.path, ref.rootId ?? null);
        const type = blob.type && blob.type !== 'application/octet-stream'
          ? blob.type
          : fileMime(name);
        file = new File([blob], name, { type: type.startsWith('text/') ? 'text/plain' : type });
      }
      await uploadFiles([{ file, meta: { ...meta, sourcePath } }]);
      if (redacted) setError(`${name} contained secrets; they were redacted before attaching.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not attach that file');
    }
  }, [uploadFiles]);

  /**
   * Attach pasted text as a context document. It goes through the SAME upload
   * path as a file, so it gets a chip, lands in the session folder, and is
   * extracted into every run exactly like an attached document.
   */
  const attachText = useCallback(async (text: string, reservedNames?: Iterable<string>) => {
    const taken = [
      ...(reservedNames ?? []),
      ...pastedTextsRef.current.keys(),
      ...pendingRef.current.map((f) => f.file.name),
      ...(session?.files ?? []).map((f) => f.name),
    ];
    const name = pastedTextName(taken);
    pastedTextsRef.current.set(name, text);
    claimedPastesRef.current.delete(name);
    const file = new File([text], name, { type: 'text/plain' });
    await uploadFiles([{ file, meta: { origin: 'paste' } }]);
  }, [uploadFiles, session]);

  const flushAttachments = useCallback(async () => {
    if (attachingRef.current.size === 0) return;
    await Promise.allSettled([...attachingRef.current]);
  }, []);

  const openAttachment = useCallback((name: string) => {
    const text = pastedTextsRef.current.get(name);
    if (text !== undefined) {
      setPreview({ name, text });
      return;
    }
    const id = chatIdRef.current;
    if (!id) return;
    const listed = session?.files.find((file) => file.name === name);
    setPreview({
      name,
      url: sessionFileUrl(id, listed?.kind ?? 'context', name),
      bytes: listed?.bytes ?? null,
    });
  }, [session]);

  const closePreview = useCallback(() => setPreview(null), []);

  const claimPastedAttachments = useCallback((): PastedAttachment[] => {
    return claimPastes(pastedTextsRef.current, claimedPastesRef.current).map(({ name, text }) => ({
      name,
      chars: text.length,
      preview: text.slice(0, PASTED_PREVIEW_CHARS),
    }));
  }, []);

  const flushPending = useCallback(async (id: string) => {
    const queued = pendingRef.current;
    if (queued.length === 0) return;
    pendingRef.current = [];
    setPending([]);
    setBusy(true);
    try {
      for (const { file, meta } of queued) {
        await uploadSessionFile(id, 'context', file.name, file, meta);
      }
      setLocalKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }, []);

  const reload = useCallback(async () => {
    const id = chatIdRef.current;
    if (!id) {
      setSession(null);
      return;
    }
    try {
      // A conversation now exists: flush anything attached beforehand.
      if (pendingRef.current.length > 0) {
        await flushPending(id);
      }
      const next = await fetchSession(id);
      // Ignore a response for a conversation the user has since left.
      if (chatIdRef.current === id) {
        setSession(next);
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load session folder');
    }
  }, [flushPending]);
  useEffect(() => { void reload(); }, [reload, refreshKey, localKey]);

  const refresh = useCallback(() => setLocalKey((k) => k + 1), []);

  const removeFile = useCallback(async (file: SessionFile) => {
    const id = chatIdRef.current;
    if (!id) return;
    setBusy(true);
    try {
      await deleteSessionFile(id, file.kind, file.name);
      pastedTextsRef.current.delete(file.name);
      claimedPastesRef.current.delete(file.name);
      showAttachmentNames([file.name]);
      if (preview?.name === file.name) setPreview(null);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  }, [preview, refresh, showAttachmentNames]);

  const removePending = useCallback((name: string) => {
    pendingRef.current = pendingRef.current.filter((f) => f.file.name !== name);
    setPending((prev) => prev.filter((p) => p.name !== name));
    pastedTextsRef.current.delete(name);
    claimedPastesRef.current.delete(name);
    if (preview?.name === name) setPreview(null);
  }, [preview]);

  return { session, busy, error, pending, hiddenAttachmentNames, markAttachmentsSent, refresh, uploadFiles, attachProjectFile, attachText, openAttachment, preview, closePreview, claimPastedAttachments, flushAttachments, flushPending, removeFile, removePending };
}
