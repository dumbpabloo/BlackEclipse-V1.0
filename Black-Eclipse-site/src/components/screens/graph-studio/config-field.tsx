'use client';

// ── Config field ─────────────────────────────────────────────────────────────
// ONE renderer for a node config value, used by both the node card (`inline`)
// and the inspector (`panel`). Inline controls are compact Blender-style rows:
// a small label on the left and the widget on the right. The panel variant
// keeps the helper text and full-height controls. Editing is draft-based:
// text/number commit on blur or Enter, Escape reverts, booleans/selects commit
// immediately. `wired` disables the control when an incoming edge supplies it.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { KeyValueEditor } from './key-value-editor';
import type { ConfigFieldDef } from '@/lib/graph-studio/types';

export interface ConfigFieldProps {
  field: ConfigFieldDef;
  value: unknown;
  variant: 'inline' | 'panel';
  wired?: boolean;
  disabled?: boolean;
  /** True when the current value differs from the node definition's default. */
  canReset?: boolean;
  onReset?: () => void;
  onCommit: (value: unknown) => void;
}

const BASE_INPUT =
  'w-full rounded-md border border-black/10 bg-background/60 px-2 text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/50 dark:border-white/10';

const INLINE_INPUT =
  'nodrag nopan h-7 rounded-[5px] border border-black/10 bg-background/60 px-2 text-[10.5px] text-foreground outline-none transition-colors hover:border-black/20 hover:bg-background/75 focus:border-primary/50 focus:bg-background/70 dark:border-white/10 dark:hover:border-white/20';

function formatNumber(value: number, step: number): string {
  const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return Number(value.toFixed(decimals)).toString();
}

/**
 * Blender-style number widget: drag horizontally to scrub, click (without
 * dragging) to type. Shift = fine, Ctrl/Cmd = coarse. The committed value is
 * clamped to the field's declared bounds.
 */
function DragNumber({
  field, value, disabled, onCommit,
}: {
  field: ConfigFieldDef;
  value: unknown;
  disabled?: boolean;
  onCommit: (value: unknown) => void;
}) {
  const step = field.step ?? (
    field.min != null && field.max != null && field.max - field.min <= 2 ? 0.01 : 1
  );
  const initial = value === undefined || value === null ? '' : String(value);
  const [text, setText] = useState(initial);
  const focused = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; value: number; moved: boolean } | null>(null);

  useEffect(() => {
    if (!focused.current && !drag.current) setText(initial);
  }, [initial]);

  const clamp = (next: number): number => {
    let valueOut = next;
    if (field.min != null) valueOut = Math.max(field.min, valueOut);
    if (field.max != null) valueOut = Math.min(field.max, valueOut);
    if (step > 0) valueOut = Math.round(valueOut / step) * step;
    return valueOut;
  };

  const commit = (raw: string) => {
    const next = raw.trim() === '' ? 0 : Number(raw);
    if (!Number.isFinite(next)) {
      setText(initial);
      return;
    }
    const clamped = clamp(next);
    if (clamped !== Number(value)) onCommit(clamped);
    else setText(formatNumber(clamped, step));
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      value={text}
      disabled={disabled}
      placeholder={field.placeholder}
      title="Drag to change · click to type"
      onChange={(event) => setText(event.target.value)}
      onFocus={() => { focused.current = true; }}
      onBlur={() => {
        focused.current = false;
        commit(text);
      }}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        inputRef.current?.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, value: Number(value) || 0, moved: false };
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state) return;
        const dx = event.clientX - state.x;
        if (!state.moved && Math.abs(dx) < 3) return;
        state.moved = true;
        const factor = event.shiftKey ? 0.1 : event.ctrlKey || event.metaKey ? 10 : 1;
        const next = clamp(state.value + dx * step * factor);
        setText(formatNumber(next, step));
        onCommit(next);
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        drag.current = null;
        if (state && !state.moved) {
          focused.current = true;
          inputRef.current?.focus();
          inputRef.current?.select();
        }
        if (inputRef.current?.hasPointerCapture(event.pointerId)) {
          inputRef.current.releasePointerCapture(event.pointerId);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          focused.current = false;
          commit(text);
          inputRef.current?.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          setText(initial);
          focused.current = false;
          inputRef.current?.blur();
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          const direction = event.key === 'ArrowUp' ? 1 : -1;
          const factor = event.shiftKey ? 0.1 : event.ctrlKey || event.metaKey ? 10 : 1;
          const next = clamp((Number(value) || 0) + direction * step * factor);
          setText(formatNumber(next, step));
          onCommit(next);
        }
      }}
      className={cn(INLINE_INPUT, 'w-full tabular-nums')}
    />
  );
}

function JsonEditor({
  value, rows, onCommit,
}: {
  value: unknown;
  rows: number;
  onCommit: (value: unknown) => void;
}) {
  const serialized = JSON.stringify(value ?? null, null, 2);
  const [text, setText] = useState(serialized);
  const [error, setError] = useState<string | null>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(serialized);
  }, [serialized]);

  const commit = (raw: string) => {
    try {
      onCommit(JSON.parse(raw));
      setError(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON');
      return false;
    }
  };

  return (
    <div className="space-y-1">
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        onFocus={() => { focused.current = true; }}
        onBlur={() => {
          focused.current = false;
          commit(text);
        }}
        rows={rows}
        spellCheck={false}
        className={cn(BASE_INPUT, 'nodrag nowheel resize-y py-1.5 font-mono text-[11px]')}
      />
      <div className="flex items-center gap-2 text-[9.5px]">
        <button
          type="button"
          onClick={() => {
            if (commit(text)) setText(JSON.stringify(JSON.parse(text), null, 2));
          }}
          className="rounded border border-white/10 px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
        >
          Validate & format
        </button>
        {error ? <span className="text-rose-300">{error}</span> : <span className="text-muted-foreground/70">JSON</span>}
      </div>
    </div>
  );
}

/** Compact single-line JSON for the node card; full editing stays in the panel. */
function InlineJsonInput({
  value, disabled, onCommit,
}: {
  value: unknown;
  disabled?: boolean;
  onCommit: (value: unknown) => void;
}) {
  const serialized = JSON.stringify(value ?? null);
  const [text, setText] = useState(serialized);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(serialized);
  }, [serialized]);
  return (
    <input
      type="text"
      value={text}
      disabled={disabled}
      spellCheck={false}
      placeholder="{}"
      onFocus={() => { focused.current = true; }}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        focused.current = false;
        try {
          onCommit(JSON.parse(text));
        } catch {
          setText(serialized);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          focused.current = false;
          (event.target as HTMLInputElement).blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          setText(serialized);
          focused.current = false;
          (event.target as HTMLInputElement).blur();
        }
      }}
      className={cn(INLINE_INPUT, 'w-full font-mono text-[10px]')}
    />
  );
}

function TextAreaInput({
  value, rows, onCommit,
}: {
  value: unknown;
  rows: number;
  onCommit: (value: unknown) => void;
}) {
  const serialized = value == null ? '' : String(value);
  const [text, setText] = useState(serialized);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(serialized);
  }, [serialized]);
  return (
    <textarea
      value={text}
      rows={rows}
      spellCheck={false}
      onFocus={() => { focused.current = true; }}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        focused.current = false;
        if (text !== serialized) onCommit(text);
      }}
      className={cn(BASE_INPUT, 'nodrag nowheel resize-y py-1.5 text-[12px] leading-relaxed')}
    />
  );
}

function ComboboxInput({
  field, value, onCommit, inline = false,
}: {
  field: ConfigFieldDef;
  value: unknown;
  onCommit: (value: unknown) => void;
  inline?: boolean;
}) {
  const listId = useId();
  const serialized = value == null ? '' : String(value);
  const [text, setText] = useState(serialized);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(serialized);
  }, [serialized]);
  return (
    <>
      <input
        value={text}
        list={listId}
        placeholder={field.placeholder}
        onFocus={() => { focused.current = true; }}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          focused.current = false;
          if (text !== serialized) onCommit(text);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            focused.current = false;
            onCommit(text);
            (event.target as HTMLInputElement).blur();
          }
        }}
        className={cn(inline ? INLINE_INPUT : BASE_INPUT, inline ? 'w-full' : 'py-1.5 text-[12px]')}
      />
      <datalist id={listId}>
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </datalist>
    </>
  );
}

function SliderInput({
  field, value, onCommit,
}: {
  field: ConfigFieldDef;
  value: unknown;
  onCommit: (value: unknown) => void;
}) {
  const numeric = Number(value);
  const current = Number.isFinite(numeric) ? numeric : (field.min ?? 0);
  return (
    <div className="flex items-center gap-2">
      <input
        type="range"
        min={field.min ?? 0}
        max={field.max ?? 100}
        step={field.step ?? 1}
        value={current}
        onChange={(event) => onCommit(Number(event.target.value))}
        className="h-1.5 flex-1 accent-primary"
      />
      <span className="w-12 shrink-0 text-right font-mono text-[11px] tabular-nums text-foreground">
        {current}
      </span>
    </div>
  );
}

function InlineRow({ field, children }: { field: ConfigFieldDef; children: ReactNode }) {  // Inline labels drop a trailing parenthetical ("Agent version (0 = latest)")
  // so the narrow card column stays readable; the tooltip keeps the full text.
  const shortLabel = field.label.replace(/\s*\(.*$/, '');
  return (
    <div className="flex h-8 items-center gap-2.5">
      <span
        className="w-[78px] shrink-0 truncate text-[9.5px] font-medium text-muted-foreground/85"
        title={field.help ?? field.label}
      >
        {shortLabel}
        {field.required && <span className="ml-0.5 text-rose-400">*</span>}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

interface AssetMeta {
  assetId: string;
  name: string;
  mime: string;
  bytes: number;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/**
 * Upload / replace one local file. The workflow stores only the asset id; the
 * bytes live in the bounded graph asset store, never in the saved document.
 */
function FileAssetPicker({
  value, disabled, inline, onCommit,
}: {
  value: unknown;
  disabled?: boolean;
  inline: boolean;
  onCommit: (value: unknown) => void;
}) {
  const assetId = typeof value === 'string' ? value : '';
  const inputRef = useRef<HTMLInputElement>(null);
  const [meta, setMeta] = useState<AssetMeta | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!assetId) {
      setMeta(null);
      return;
    }
    let live = true;
    fetch(`/api/graph-studio/assets/${encodeURIComponent(assetId)}`)
      .then((res) => res.json())
      .then((body) => {
        if (!live) return;
        const asset = body?.asset as AssetMeta | undefined;
        if (asset?.assetId) setMeta(asset);
      })
      .catch(() => { /* keep the ref; the runtime will report a missing file */ });
    return () => { live = false; };
  }, [assetId]);

  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/graph-studio/assets', { method: 'POST', body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Upload failed');
      const asset = body.asset as AssetMeta;
      setMeta(asset);
      onCommit(asset.assetId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className={cn('nodrag nopan', inline ? 'space-y-1' : 'space-y-1.5')}>
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}
      />
      {assetId ? (
        <div className={cn(
          'flex items-center gap-2 rounded-[5px] border border-black/10 bg-background/60 px-2 dark:border-white/10',
          inline ? 'h-7 text-[10.5px]' : 'py-1.5 text-[11px]',
        )}>
          <span className="min-w-0 flex-1 truncate" title={meta?.name ?? assetId}>
            {meta?.name ?? assetId}
          </span>
          {meta && (
            <span className="shrink-0 text-[9.5px] text-muted-foreground">
              {formatBytes(meta.bytes)}
            </span>
          )}
          {!disabled && (
            <>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="shrink-0 rounded border border-white/10 px-1.5 py-0.5 text-[9.5px] text-muted-foreground hover:text-foreground"
              >
                Replace
              </button>
              <button
                type="button"
                onClick={() => { setMeta(null); onCommit(''); }}
                className="shrink-0 text-[9.5px] text-muted-foreground hover:text-rose-400"
                title="Remove the file reference"
              >
                Remove
              </button>
            </>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
          className={cn(
            BASE_INPUT,
            'nodrag nopan flex w-full items-center justify-center gap-1.5 border-dashed text-muted-foreground hover:border-primary/40 hover:text-foreground',
            inline ? 'h-7 text-[10px]' : 'py-3 text-[11px]',
          )}
        >
          {busy ? 'Uploading…' : 'Choose a file…'}
        </button>
      )}
      {!inline && (
        <p className="text-[9.5px] leading-snug text-muted-foreground/70">
          Stored locally in the bounded graph asset store. Only the file reference is saved
          in the workflow; the file is never uploaded anywhere.
        </p>
      )}
      {error && <p className="text-[9.5px] leading-snug text-rose-400">{error}</p>}
    </div>
  );
}

interface ImageMeta {
  assetId: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
}

/**
 * Upload / replace one local image. The bytes live in the vision asset store;
 * the workflow stores only the asset id.
 */
function ImageAssetPicker({
  value, disabled, inline, onCommit,
}: {
  value: unknown;
  disabled?: boolean;
  inline: boolean;
  onCommit: (value: unknown) => void;
}) {
  const assetId = typeof value === 'string' ? value : '';
  const inputRef = useRef<HTMLInputElement>(null);
  const [meta, setMeta] = useState<ImageMeta | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!assetId) { setMeta(null); return; }
    let live = true;
    fetch(`/api/graph-studio/images/${encodeURIComponent(assetId)}`)
      .then((res) => res.json())
      .then((body) => {
        if (!live) return;
        const image = body?.image as ImageMeta | undefined;
        if (image?.assetId) setMeta(image);
      })
      .catch(() => { /* keep the ref; the runtime reports a missing image */ });
    return () => { live = false; };
  }, [assetId]);

  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/graph-studio/images', { method: 'POST', body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Upload failed');
      const image = body.image as ImageMeta;
      setMeta(image);
      onCommit(image.assetId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className={cn('nodrag nopan', inline ? 'space-y-1' : 'space-y-1.5')}>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}
      />
      {assetId ? (
        <div className={cn(
          'flex items-center gap-2 rounded-[5px] border border-black/10 bg-background/60 px-1.5 dark:border-white/10',
          inline ? 'h-9' : 'py-1.5',
        )}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/graph-studio/images/${encodeURIComponent(assetId)}/content`}
            alt={meta?.name ?? 'image'}
            className={cn('shrink-0 rounded object-cover', inline ? 'h-7 w-7' : 'h-12 w-12')}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[10.5px]" title={meta?.name ?? assetId}>
              {meta?.name ?? assetId}
            </div>
            {meta && !inline && (
              <div className="text-[9.5px] text-muted-foreground">
                {meta.width}×{meta.height} · {formatBytes(meta.bytes)}
              </div>
            )}
          </div>
          {!disabled && (
            <>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="shrink-0 rounded border border-white/10 px-1.5 py-0.5 text-[9.5px] text-muted-foreground hover:text-foreground"
              >
                Replace
              </button>
              <button
                type="button"
                onClick={() => { setMeta(null); onCommit(''); }}
                className="shrink-0 text-[9.5px] text-muted-foreground hover:text-rose-400"
              >
                Remove
              </button>
            </>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
          className={cn(
            BASE_INPUT,
            'nodrag nopan flex w-full items-center justify-center gap-1.5 border-dashed text-muted-foreground hover:border-primary/40 hover:text-foreground',
            inline ? 'h-7 text-[10px]' : 'py-5 text-[11px]',
          )}
        >
          {busy ? 'Uploading…' : 'Choose an image…'}
        </button>
      )}
      {!inline && (
        <p className="text-[9.5px] leading-snug text-muted-foreground/70">
          Stored locally. Image readings are model observations, never verified market data.
        </p>
      )}
      {error && <p className="text-[9.5px] leading-snug text-rose-400">{error}</p>}
    </div>
  );
}

function parseImageIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  if (typeof value !== 'string' || !value.trim()) return [];
  const text = value.trim();
  try {
    const parsed = text.startsWith('[') ? JSON.parse(text) : text.split(/[,\n]/);
    return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** Multi-image picker for nodes that read several candidate options. */
function ImageListPicker({
  value, disabled, onCommit,
}: {
  value: unknown;
  disabled?: boolean;
  onCommit: (value: unknown) => void;
}) {
  const ids = parseImageIds(value);
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async (files: FileList) => {
    setBusy(true);
    setError(null);
    try {
      const added: string[] = [];
      for (const file of Array.from(files).slice(0, 8 - ids.length)) {
        const form = new FormData();
        form.append('file', file);
        const res = await fetch('/api/graph-studio/images', { method: 'POST', body: form });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || `Upload failed for ${file.name}`);
        added.push(String(body.image.assetId));
      }
      onCommit(JSON.stringify([...ids, ...added]));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="nodrag nopan space-y-1.5">
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/tiff"
        className="hidden"
        onChange={(event) => {
          if (event.target.files?.length) void add(event.target.files);
        }}
      />
      {ids.length > 0 && (
        <div className="grid grid-cols-4 gap-1.5">
          {ids.map((id, index) => (
            <div key={`${id}-${index}`} className="group relative overflow-hidden rounded border border-white/10">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/graph-studio/images/${encodeURIComponent(id)}/content`}
                alt={`option ${index + 1}`}
                className="aspect-square w-full object-cover"
              />
              <span className="absolute left-0.5 top-0.5 rounded bg-black/70 px-1 text-[8.5px] text-white">
                {index + 1}
              </span>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => onCommit(JSON.stringify(ids.filter((_, i) => i !== index)))}
                  className="absolute right-0.5 top-0.5 hidden rounded bg-black/70 px-1 text-[10px] text-white group-hover:block"
                  title="Remove"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={disabled || busy || ids.length >= 8}
          onClick={() => inputRef.current?.click()}
          className={cn(BASE_INPUT, 'flex-1 border-dashed py-1.5 text-[10.5px] text-muted-foreground hover:text-foreground')}
        >
          {busy ? 'Uploading…' : ids.length >= 8 ? '8 images (max)' : `Add images (${ids.length}/8)…`}
        </button>
      </div>
      {error && <p className="text-[9.5px] leading-snug text-rose-400">{error}</p>}
    </div>
  );
}

export function ConfigField({
  field, value, variant, wired = false, disabled = false, onCommit,
}: ConfigFieldProps) {
  const inline = variant === 'inline';
  const serialized = value === undefined || value === null ? '' : String(value);
  const [text, setText] = useState(serialized);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(serialized);
  }, [serialized]);

  const commitDraft = (raw: string) => {
    if (field.kind === 'number') {
      const next = raw.trim() === '' ? 0 : Number(raw);
      if (!Number.isFinite(next)) {
        setText(serialized);
        return;
      }
      if (next !== Number(value)) onCommit(next);
      else setText(String(next));
      return;
    }
    if (raw !== serialized) onCommit(raw);
  };

  const panelLabel = (
    <>
      <span className="mb-1 block truncate text-[10.5px] text-muted-foreground" title={field.help}>
        {field.label}
        {field.required && <span className="ml-0.5 text-rose-400">*</span>}
      </span>
      {field.help && (
        <p className="mb-1 text-[10px] leading-snug text-muted-foreground/70">{field.help}</p>
      )}
    </>
  );

  const wrap = (control: ReactNode) => (
    inline
      ? <InlineRow field={field}>{control}</InlineRow>
      : <label className="block">{panelLabel}{control}</label>
  );

  if (wired) {
    return wrap(
      <span
        className={cn(
          'flex items-center gap-1 rounded-[5px] border border-dashed border-black/15 bg-black/[0.03] text-muted-foreground dark:border-white/15 dark:bg-white/[0.03]',
          inline ? 'h-7 px-2 text-[10px]' : 'px-2 py-1.5 text-[11px]',
        )}
        title="This value comes from the connected input wire."
      >
        <span className="h-1 w-1 rounded-full bg-primary" />
        From wire
      </span>,
    );
  }

  if (field.kind === 'file') {
    return wrap(
      <FileAssetPicker
        value={value}
        disabled={disabled}
        inline={inline}
        onCommit={onCommit}
      />,
    );
  }

  if (field.kind === 'image') {
    return wrap(
      <ImageAssetPicker
        value={value}
        disabled={disabled}
        inline={inline}
        onCommit={onCommit}
      />,
    );
  }

  if (field.kind === 'images') {
    return wrap(
      <ImageListPicker value={value} disabled={disabled} onCommit={onCommit} />,
    );
  }

  if (field.kind === 'keyvalue') {
    const editable = field.jsonString ? parseJsonRecord(value) : value;
    const commitRecord = (next: unknown) => onCommit(field.jsonString ? JSON.stringify(next) : next);
    return wrap(
      inline
        ? <InlineJsonInput value={editable} disabled={disabled} onCommit={commitRecord} />
        : <KeyValueEditor value={editable} onChange={commitRecord} />,
    );
  }

  if (field.kind === 'json' || field.kind === 'code') {
    return wrap(
      inline
        ? <InlineJsonInput value={value} disabled={disabled} onCommit={onCommit} />
        : <JsonEditor value={value} rows={field.kind === 'code' ? 10 : 5} onCommit={onCommit} />,
    );
  }

  if (field.kind === 'textarea' && inline) {
    return wrap(
      <input
        value={text}
        disabled={disabled}
        placeholder={field.placeholder}
        onChange={(event) => setText(event.target.value)}
        onFocus={() => { focused.current = true; }}
        onBlur={() => {
          focused.current = false;
          commitDraft(text);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            focused.current = false;
            commitDraft(text);
            (event.target as HTMLInputElement).blur();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setText(serialized);
            focused.current = false;
            (event.target as HTMLInputElement).blur();
          }
        }}
        className={cn(INLINE_INPUT, 'w-full')}
      />,
    );
  }

  if (field.kind === 'textarea') {
    return wrap(<TextAreaInput value={value} rows={4} onCommit={onCommit} />);
  }

  if (field.kind === 'combobox') {
    return wrap(<ComboboxInput field={field} value={value} onCommit={onCommit} inline={inline} />);
  }

  if (field.kind === 'boolean') {
    return wrap(
      <span className={cn('flex items-center gap-2', inline && 'h-6')}>
        <input
          type="checkbox"
          checked={Boolean(value)}
          disabled={disabled}
          onChange={(event) => onCommit(event.target.checked)}
          className={cn('nodrag accent-primary', inline ? 'h-3.5 w-3.5' : 'h-4 w-4')}
        />
        {!inline && (
          <span className="text-[11px] text-muted-foreground">
            {Boolean(value) ? 'Enabled' : 'Disabled'}
          </span>
        )}
      </span>,
    );
  }

  if (field.kind === 'select') {
    return wrap(
      <select
        value={serialized}
        disabled={disabled}
        onChange={(event) => onCommit(event.target.value)}
        className={cn(inline ? INLINE_INPUT : BASE_INPUT, inline ? 'w-full pr-1' : 'py-1.5 text-[12px]')}
      >
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        {!field.options?.some((option) => option.value === serialized) && serialized !== '' && (
          <option value={serialized}>{serialized}</option>
        )}
      </select>,
    );
  }

  if (field.kind === 'slider' && !inline) {
    return wrap(<SliderInput field={field} value={value} onCommit={onCommit} />);
  }

  if (inline && field.kind === 'number') {
    return wrap(<DragNumber field={field} value={value} disabled={disabled} onCommit={onCommit} />);
  }

  return wrap(
    <input
      type={field.kind === 'number' ? 'number' : 'text'}
      inputMode={field.kind === 'number' ? 'decimal' : undefined}
      value={text}
      disabled={disabled}
      min={field.kind === 'number' ? field.min : undefined}
      max={field.kind === 'number' ? field.max : undefined}
      step={field.kind === 'number' ? field.step : undefined}
      placeholder={field.placeholder}
      onChange={(event) => setText(event.target.value)}
      onFocus={() => { focused.current = true; }}
      onBlur={() => {
        focused.current = false;
        commitDraft(text);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          focused.current = false;
          commitDraft(text);
          (event.target as HTMLInputElement).blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          setText(serialized);
          focused.current = false;
          (event.target as HTMLInputElement).blur();
        }
      }}
      className={cn(inline ? INLINE_INPUT : BASE_INPUT, inline ? 'w-full tabular-nums' : 'py-1.5 text-[12px]')}
    />,
  );
}
