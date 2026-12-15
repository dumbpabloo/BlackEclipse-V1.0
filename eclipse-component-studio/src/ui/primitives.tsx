import React from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function IconButton({
  title,
  onClick,
  disabled,
  active,
  children,
  size = 'md',
}: {
  title: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  children: React.ReactNode;
  size?: 'sm' | 'md';
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'inline-flex items-center justify-center rounded-lg border border-transparent text-studio-muted transition-colors',
        size === 'md' ? 'h-8 w-8' : 'h-7 w-7',
        disabled ? 'cursor-not-allowed opacity-35' : 'hover:bg-studio-hover hover:text-studio-text',
        active && 'border-studio-border bg-studio-raised text-studio-accent',
      )}
    >
      {children}
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: Array<{ value: T; label: string; icon?: React.ReactNode; title?: string }>;
  onChange: (value: T) => void;
  ariaLabel?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-studio-border bg-studio-panel p-0.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            title={option.title ?? option.label}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cx(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium transition-colors',
              active ? 'bg-studio-raised text-studio-text shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]' : 'text-studio-muted hover:text-studio-text',
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export function Section({
  title,
  hint,
  children,
  defaultOpen = true,
}: {
  title: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <section className="border-b border-studio-border-soft px-4 py-3">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between gap-2 text-left" aria-expanded={open}>
        <span className="text-[11px] font-semibold tracking-[0.01em] text-studio-text">{title}</span>
        <span className="flex items-center gap-2">
          {hint ? <span className="text-[10px] font-normal text-studio-dim">{hint}</span> : null}
          <svg width="10" height="10" viewBox="0 0 10 10" className={cx('text-studio-dim transition-transform', open ? 'rotate-90' : '')} aria-hidden>
            <path d="M3 1.5 7 5l-4 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      {open ? <div className="mt-3 space-y-2.5">{children}</div> : null}
    </section>
  );
}

export function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="min-w-0 truncate text-[11px] text-studio-muted">
      {children}
    </label>
  );
}

export function EmptyHint({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed border-studio-border px-3 py-2.5 text-[11px] leading-relaxed text-studio-dim">{children}</p>;
}

export function Badge({
  children,
  tone = 'neutral',
  title,
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'accent' | 'blue' | 'amber' | 'red';
  title?: string;
}) {
  const tones: Record<string, string> = {
    neutral: 'border-studio-border bg-studio-raised text-studio-muted',
    accent: 'border-[rgba(163,255,74,0.28)] bg-[rgba(163,255,74,0.10)] text-studio-accent',
    blue: 'border-[rgba(114,185,255,0.28)] bg-[rgba(114,185,255,0.10)] text-studio-blue',
    amber: 'border-[rgba(255,200,87,0.28)] bg-[rgba(255,200,87,0.10)] text-studio-amber',
    red: 'border-[rgba(255,107,107,0.30)] bg-[rgba(255,107,107,0.10)] text-studio-red',
  };
  return (
    <span title={title} className={cx('inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none', tones[tone])}>
      {children}
    </span>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="ecs-spin text-studio-accent" aria-hidden>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
