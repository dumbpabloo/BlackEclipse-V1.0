"use client";

// ── Shared settings building blocks ─────────────────────────────────────────
// Small presentational primitives reused across every Settings surface: the
// glass panel shell, a labelled field, a switch, and the section/sub-section
// headers. Kept in one module so the individual panels (General, Customization,
// Background, Settings shell) stop re-declaring identical helpers and cannot
// drift apart. Purely presentational — no state, no stores.

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { IconBadge } from "@/components/layout/page-header";
import { useThrottledCommit } from "@/hooks/use-throttled-commit";

/** Frosted-glass panel shell — the standard Settings card. */
export function Panel({
  className,
  children,
  ...rest
}: { className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("rounded-2xl border border-white/10 dark:border-white/5 glass-card overflow-hidden", className)}
      {...rest}
    >
      {children}
    </div>
  );
}

/** A labelled control with an optional hint line beneath it. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs text-muted-foreground font-medium">{label}</Label>
      {children}
      {hint && <p className="text-[10px] text-muted-foreground/70 mt-0.5">{hint}</p>}
    </div>
  );
}

/** Compact switch control (not the shadcn Switch — matches the Settings look). */
export function Toggle({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center border rounded-full transition-colors",
        disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer",
        checked ? "bg-primary/25 border-primary/50" : "bg-muted/60 border-border",
      )}
    >
      <span
        className={cn(
          "inline-block h-3.5 w-3.5 transform rounded-full shadow-sm transition-transform",
          checked ? "translate-x-[18px] bg-primary" : "translate-x-[2px] bg-muted-foreground/70",
        )}
      />
    </button>
  );
}

/** Parse hex (#rgb / #rrggbb) or rgb()/rgba() into canonical lowercase #rrggbb. */
export function colorInputToHex(raw: string): string | null {
  const value = raw.trim();
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const h = value.slice(1).toLowerCase();
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  const match = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/i.exec(value);
  if (!match) return null;
  const channels = match.slice(1, 4).map(Number);
  if (channels.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
  return `#${channels.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Hex-first color control shared by every Settings surface: native swatch plus
 * an editable hex input (and optional reset-to-inherited button). Values are
 * always shown and committed as `#rrggbb`; pasting `rgb(...)` is converted to
 * hex immediately so RGB strings never become the stored form.
 */
export function HexColorInput({
  value,
  fallback,
  pickFallback,
  onChange,
  onReset,
  resetLabel = "Theme",
  ariaLabel,
}: {
  /** Stored hex, or "" when following the inherited fallback. */
  value: string;
  /** CSS color shown on the swatch while value is empty. */
  fallback: string;
  /** Hex the native picker opens on while value is empty. */
  pickFallback: string;
  onChange: (hex: string) => void;
  onReset?: () => void;
  resetLabel?: string;
  ariaLabel: string;
}) {
  const normalized = colorInputToHex(value) ?? "";
  const [text, setText] = useState(normalized);
  useEffect(() => {
    setText((prev) => (/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(prev) && colorInputToHex(prev) === normalized ? prev : normalized));
  }, [normalized]);
  const valid = text.trim() !== "" && colorInputToHex(text) !== null;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const { emit, flush } = useThrottledCommit<string>((hex) => onChangeRef.current(hex), 100);

  const shown = colorInputToHex(text) ?? normalized;
  const activeCls = "bg-primary/10 text-primary border-primary/40";
  const idleCls = "text-muted-foreground border-border/40 hover:text-foreground hover:border-border";

  const handleText = (next: string) => {
    setText(next);
    const hex = colorInputToHex(next);
    if (hex) emit(hex);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label
        className="relative h-9 w-9 shrink-0 cursor-pointer overflow-hidden rounded-xl border border-border/40"
        style={{ backgroundColor: shown || fallback }}
        title={`Pick ${ariaLabel}`}
      >
        <input
          type="color"
          value={shown || pickFallback}
          onChange={(e) => {
            setText(e.target.value);
            emit(e.target.value);
          }}
          onBlur={flush}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          aria-label={ariaLabel}
        />
      </label>
      <input
        value={text}
        onChange={(e) => handleText(e.target.value)}
        onBlur={() => {
          flush();
          const hex = colorInputToHex(text);
          setText(hex ?? normalized);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            const hex = colorInputToHex(text);
            if (hex) {
              emit(hex);
              flush();
              setText(hex);
            } else {
              setText(normalized);
            }
          } else if (e.key === "Escape") {
            setText(normalized);
          }
        }}
        placeholder="#rrggbb"
        spellCheck={false}
        autoComplete="off"
        className={cn(
          "w-[92px] shrink-0 rounded-lg border bg-transparent px-2 py-1.5 font-mono text-[11px] outline-none transition-colors",
          text.trim() === "" || valid
            ? "border-border/40 focus-visible:border-primary/50"
            : "border-rose-500/50 text-rose-400",
        )}
        aria-label={`${ariaLabel} hex value`}
      />
      {onReset && (
        <button
          type="button"
          onClick={() => {
            onReset();
            setText("");
          }}
          className={cn(
            "rounded-xl border px-3 py-2 text-xs font-medium transition-[color,background-color,border-color,opacity,transform] cursor-pointer",
            !value ? activeCls : idleCls,
          )}
        >
          {resetLabel}
        </button>
      )}
    </div>
  );
}

/** Large icon + title header that leads a settings section body. */
export function SectionHeader({
  icon: Icon,
  title,
  description,
}: {
  icon: React.ElementType;
  title: string;
  description: React.ReactNode;
}) {
  return (
    <div className="mb-6">
      <div className="flex items-center gap-3">
        <IconBadge icon={Icon} size="sm" />
        <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
      </div>
      <p className="text-xs text-muted-foreground mt-2 leading-relaxed max-w-lg">{description}</p>
    </div>
  );
}

/** A labelled sub-section within a settings page, for consistent organization. */
export function SubSection({
  icon: Icon,
  title,
  description,
  children,
  className,
}: {
  icon?: React.ElementType;
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("space-y-3", className)}>
      <div className="flex items-center gap-2">
        {Icon && <Icon size={13} className="text-primary shrink-0" />}
        <h3 className="text-xs font-semibold tracking-tight text-foreground">{title}</h3>
      </div>
      {description && <p className="text-[10px] text-muted-foreground leading-relaxed -mt-1">{description}</p>}
      {children}
    </section>
  );
}
