"use client";

// ── Canonical Settings Primitives ───────────────────────────────────────────
// Single source of truth for every Settings surface (T3Code structural
// discipline × BlackEclipse IMPRINT frosted-glass identity):
//   • SettingsSection    — uppercase/muted group heading + unified glass card
//   • SettingsRow        — consistent left title/desc, right bounded control
//   • SettingsToggle     — single accessible switch (replaces 4 duplicates)
//   • SettingsScopeBadge — honest "This device" / "Workspace" / "Draft" pill
//   • SettingsCallout    — inline info / warning / danger banner
//   • SettingsSkeleton   — geometry-matched loading skeleton (IMPRINT rule)
//   • SettingsEmptyState — centered muted empty state

import * as React from "react";
import { RotateCcw } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import type { SettingsScope } from "@/lib/settings/types";

export type { SettingsScope };

const SCOPE_META: Record<SettingsScope, { label: string; title: string; className: string }> = {
  device: {
    label: "This device",
    title: "Stored locally on this device only",
    className: "border-border/40 bg-muted/40 dark:border-white/[0.1] dark:bg-white/[0.03] text-muted-foreground",
  },
  workspace: {
    label: "Workspace",
    title: "Saved to your BlackEclipse workspace server",
    className: "border-primary/25 bg-primary/[0.07] text-primary/90",
  },
  draft: {
    label: "Unsaved draft",
    title: "Changes apply when you click Apply",
    className: "border-amber-400/30 bg-amber-500/10 text-amber-600 dark:text-amber-300",
  },
  mixed: {
    label: "Mixed",
    title: "Contains both device-local and workspace settings",
    className: "border-border/40 bg-muted/40 dark:border-white/[0.1] dark:bg-white/[0.03] text-muted-foreground",
  },
};

/** Quiet scope indicator pill distinguishing local vs workspace vs draft state. */
export function SettingsScopeBadge({
  scope,
  className,
}: {
  scope: SettingsScope;
  className?: string;
}) {
  const meta = SCOPE_META[scope];
  return (
    <span
      title={meta.title}
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] leading-none shrink-0",
        meta.className,
        className,
      )}
    >
      {meta.label}
    </span>
  );
}

/**
 * Grouped settings card with a concise header and unified hairline dividers.
 * Keeps every panel aligned to one predictable rhythm and glass surface.
 */
export function SettingsSection({
  title,
  description,
  icon: Icon,
  scope,
  action,
  children,
  className,
  bodyClassName,
  divided = true,
  ...rest
}: {
  title: string;
  description?: React.ReactNode;
  icon?: React.ElementType;
  scope?: SettingsScope;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  divided?: boolean;
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <section className={cn("space-y-2", className)} {...rest}>
      <div className="flex items-center justify-between gap-3 px-1">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {Icon && <Icon size={13} className="text-muted-foreground shrink-0" />}
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">
              {title}
            </h3>
            {scope && <SettingsScopeBadge scope={scope} />}
          </div>
          {description && (
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground/75">
              {description}
            </p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div
        className={cn(
          "rounded-2xl border border-border/30 dark:border-white/[0.08] glass-card overflow-hidden",
          divided && "divide-y divide-border/20 dark:divide-white/[0.06]",
          bodyClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}

/**
 * Standard horizontal setting row: left-aligned label + description,
 * right-aligned bounded control. Supports `data-setting-id` for setting-level
 * search jumps and an optional per-row reset button.
 */
export function SettingsRow({
  id,
  title,
  description,
  badge,
  scope,
  onReset,
  resetLabel = "Reset to default",
  highlighted = false,
  stackOnMobile = false,
  children,
  className,
}: {
  id?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  scope?: SettingsScope;
  onReset?: () => void;
  resetLabel?: string;
  highlighted?: boolean;
  /** Stack control underneath title/description on narrow screens. */
  stackOnMobile?: boolean;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      data-setting-id={id}
      className={cn(
        "flex justify-between gap-4 px-4 py-3.5 md:px-5 transition-colors",
        stackOnMobile ? "flex-col sm:flex-row sm:items-center" : "items-center",
        highlighted && "bg-primary/[0.07] ring-1 ring-inset ring-primary/50",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium leading-snug text-foreground">
            {title}
          </span>
          {badge}
          {scope && <SettingsScopeBadge scope={scope} />}
        </div>
        {description && (
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {(children || onReset) && (
        <div
          className={cn(
            "flex items-center gap-2 shrink-0",
            stackOnMobile && "w-full sm:w-auto justify-end",
          )}
        >
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              title={resetLabel}
              aria-label={resetLabel}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-white/[0.06] hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <RotateCcw size={13} />
            </button>
          )}
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * Single canonical Settings switch control.
 * Accessible, focus-visible, matches BlackEclipse lime accent tokens.
 */
export function SettingsToggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
        checked ? "bg-primary/25 border-primary/50" : "bg-muted/60 border-border/70",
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

/** Standardized inline callout for notices, warnings, and errors. */
export function SettingsCallout({
  tone = "info",
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  tone?: "info" | "warning" | "danger" | "ok";
  icon?: React.ElementType;
  title?: React.ReactNode;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  const toneCls = {
    info: "border-border/35 bg-muted/40 dark:border-white/[0.1] dark:bg-white/[0.03] text-muted-foreground",
    warning: "border-amber-400/35 bg-amber-500/10 text-amber-700 dark:text-amber-200",
    danger: "border-rose-400/35 bg-rose-500/10 text-rose-700 dark:text-rose-200",
    ok: "border-primary/30 bg-primary/[0.08] text-foreground",
  }[tone];

  return (
    <div
      className={cn(
        "flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-[11px] leading-relaxed",
        toneCls,
        className,
      )}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        {Icon && <Icon size={14} className="mt-0.5 shrink-0" />}
        <div className="min-w-0">
          {title && <p className="font-medium text-foreground">{title}</p>}
          <div>{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/**
 * Geometry-matched loading skeleton mirroring SettingsSection + SettingsRow
 * so dynamic panels stream in without layout jump or generic spinners.
 */
export function SettingsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-6 py-1" aria-label="Loading settings section">
      <div className="space-y-2">
        <Skeleton className="h-3 w-32 rounded-md" />
        <div className="rounded-2xl border border-border/25 dark:border-white/[0.06] glass-card divide-y divide-border/20 dark:divide-white/[0.06] overflow-hidden">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="flex items-center justify-between gap-4 px-5 py-4">
              <div className="space-y-1.5 flex-1">
                <Skeleton className="h-3.5 w-40 rounded-md" />
                <Skeleton className="h-2.5 w-64 max-w-full rounded-md" />
              </div>
              <Skeleton className="h-8 w-24 rounded-lg shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Centered muted empty state matching IMPRINT guidelines. */
export function SettingsEmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: React.ElementType;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-border/30 dark:border-white/[0.08] glass-card px-6 py-12 text-center">
      <Icon size={24} className="text-muted-foreground/60 mb-3" />
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-[11px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
