'use client';

// ── macOS window controls ────────────────────────────────────────────────────
// The native shell is frameless on every platform, so the title bar paints its
// own controls. macOS users expect the three traffic lights on the LEFT — close
// (red), minimize (yellow), zoom (green) — not Windows' right-aligned squares.
// Glyphs appear on hover, and the dots dim to grey while the window is unfocused,
// matching AppKit. Actions use the same `be-window` bridge as the Windows chrome.

import { useEffect, useState, type ReactNode } from 'react';

export type MacWindowAction = 'close' | 'minimize' | 'toggle-maximize';

const CONTROLS: ReadonlyArray<{
  action: MacWindowAction;
  label: string;
  title: string;
  dot: string;
  glyph: ReactNode;
}> = [
  {
    action: 'close',
    label: 'Close window',
    title: 'Close',
    dot: 'bg-[#ff5f57]',
    glyph: (
      <svg viewBox="0 0 8 8" aria-hidden className="h-2 w-2">
        <path d="M2 2l4 4M6 2L2 6" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    action: 'minimize',
    label: 'Minimize window',
    title: 'Minimize',
    dot: 'bg-[#febc2e]',
    glyph: (
      <svg viewBox="0 0 8 8" aria-hidden className="h-2 w-2">
        <path d="M1.6 4h4.8" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    action: 'toggle-maximize',
    label: 'Zoom or restore window',
    title: 'Zoom',
    dot: 'bg-[#28c840]',
    glyph: (
      <svg viewBox="0 0 8 8" aria-hidden className="h-2 w-2">
        <path d="M1.4 4.4V1.4h3z" fill="currentColor" />
        <path d="M6.6 3.6v3h-3z" fill="currentColor" />
      </svg>
    ),
  },
];

export function MacTrafficLights({
  onAction,
}: {
  onAction: (action: MacWindowAction) => void;
}) {
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    setFocused(document.hasFocus());
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  return (
    <div
      data-be-no-drag=""
      role="group"
      aria-label="Window controls"
      className="group/lights flex shrink-0 items-center gap-2 pl-1 pr-2"
    >
      {CONTROLS.map((control) => (
        <button
          key={control.action}
          type="button"
          aria-label={control.label}
          title={control.title}
          onClick={() => onAction(control.action)}
          className="grid h-4 w-4 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/40"
        >
          <span
            aria-hidden
            className={`grid h-3 w-3 place-items-center rounded-full border border-black/20 text-black/60 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.45)] transition-[background-color,filter] duration-100 group-hover/lights:text-black/65 hover:brightness-95 active:brightness-90 ${
              focused ? control.dot : 'bg-white/20 group-hover/lights:bg-white/25'
            }`}
          >
            {/* Concept B: hovering any dot reveals all three glyphs (× / − / ⤢),
                matching macOS; keyboard focus reveals them too. */}
            <span className="opacity-0 transition-opacity duration-100 group-hover/lights:opacity-100 group-focus-within/lights:opacity-100">
              {control.glyph}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
