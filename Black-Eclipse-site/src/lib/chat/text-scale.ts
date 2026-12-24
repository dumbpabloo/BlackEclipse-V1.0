'use client';

// ── Chat text size ──────────────────────────────────────────────────────────
// A conversation-scoped text multiplier for the chat transcript and composer.
// Kept separate from the app-wide theme `fontScale` so reading long answers can
// grow without inflating the sidebar, tab strip or every other screen.
//
// Driven by Ctrl/Cmd + "+" / "-" / "0" (and Ctrl+wheel over the transcript),
// listed in the global shortcut catalogue, and persisted in localStorage
// (`be_chat_text_scale_v1`). Applied as `--chat-font-scale` on <html>;
// `.chat-text-scope` in globals.css multiplies the fixed sizes chat uses.

import { useEffect } from 'react';
import { create } from 'zustand';

export const CHAT_TEXT_SCALE_STORAGE_KEY = 'be_chat_text_scale_v1';

export const CHAT_TEXT_SCALE_MIN = 0.9;
export const CHAT_TEXT_SCALE_MAX = 1.5;
export const CHAT_TEXT_SCALE_STEP = 0.05;
export const DEFAULT_CHAT_TEXT_SCALE = 1;

/** Named steps for any future menu / settings control. */
export const CHAT_FONT_SCALE_OPTIONS = [
  { label: 'Smaller', value: 0.9 },
  { label: 'Default', value: 1 },
  { label: 'Large', value: 1.15 },
  { label: 'Larger', value: 1.3 },
  { label: 'Largest', value: 1.5 },
] as const;

export function clampChatTextScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CHAT_TEXT_SCALE;
  const clamped = Math.min(CHAT_TEXT_SCALE_MAX, Math.max(CHAT_TEXT_SCALE_MIN, value));
  // Snap to the step grid and round to whole percent so repeated stepping
  // never drifts on floats (0.05 * 21 !== 1.05 in binary).
  const snapped = Math.round(clamped / CHAT_TEXT_SCALE_STEP) * CHAT_TEXT_SCALE_STEP;
  return Math.round(snapped * 100) / 100;
}

export function normalizeChatTextScale(raw: unknown): number {
  if (typeof raw === 'number') return clampChatTextScale(raw);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const value = (raw as Record<string, unknown>).scale;
    if (typeof value === 'number') return clampChatTextScale(value);
  }
  return DEFAULT_CHAT_TEXT_SCALE;
}

export type ChatTextScaleAction = 'in' | 'out' | 'reset';

export function stepChatTextScale(current: number, action: ChatTextScaleAction): number {
  if (action === 'reset') return DEFAULT_CHAT_TEXT_SCALE;
  const base = clampChatTextScale(current);
  const delta = action === 'in' ? CHAT_TEXT_SCALE_STEP : -CHAT_TEXT_SCALE_STEP;
  return clampChatTextScale(base + delta);
}

export interface ChatZoomKeyLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

/** Map a desktop browser-zoom chord onto a chat text-scale action. These are
 *  the same chords `desktop-shell-guards` already swallows so the WebView never
 *  page-zooms; they are claimed here as chat text size instead. */
export function resolveChatZoomChord(event: ChatZoomKeyLike): ChatTextScaleAction | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const key = event.key;
  const code = event.code ?? '';
  if (key === '+' || key === '=' || code === 'Equal' || code === 'NumpadAdd') return 'in';
  if (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract') return 'out';
  if (key === '0' || code === 'Digit0' || code === 'Numpad0') return 'reset';
  return null;
}

/** Push the chat text scale onto the document as a CSS variable. */
export function applyChatTextScaleToDocument(scale: number): void {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--chat-font-scale', String(scale));
}

function load(): number {
  if (typeof window === 'undefined') return DEFAULT_CHAT_TEXT_SCALE;
  try {
    const raw = window.localStorage.getItem(CHAT_TEXT_SCALE_STORAGE_KEY);
    if (!raw) return DEFAULT_CHAT_TEXT_SCALE;
    return normalizeChatTextScale(JSON.parse(raw));
  } catch {
    return DEFAULT_CHAT_TEXT_SCALE;
  }
}

function persist(scale: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CHAT_TEXT_SCALE_STORAGE_KEY, JSON.stringify({ scale }));
  } catch {
    /* quota / private mode — in-memory only */
  }
}

export interface ChatTextScaleStore {
  scale: number;
  hydrated: boolean;
  /** Last change, for the brief on-screen readout. `nonce` re-triggers it even
   *  when the clamp stops the percentage from moving. */
  notice: { scale: number; nonce: number } | null;
  hydrate: () => void;
  setScale: (value: number) => void;
  step: (action: ChatTextScaleAction) => void;
  reset: () => void;
  clearNotice: () => void;
}

let noticeNonce = 0;

export const useChatTextScaleStore = create<ChatTextScaleStore>((set, get) => ({
  scale: DEFAULT_CHAT_TEXT_SCALE,
  hydrated: false,
  notice: null,

  hydrate: () => {
    const scale = load();
    applyChatTextScaleToDocument(scale);
    set({ scale, hydrated: true });
  },

  setScale: (value) => {
    const scale = clampChatTextScale(value);
    applyChatTextScaleToDocument(scale);
    persist(scale);
    noticeNonce += 1;
    set({ scale, notice: { scale, nonce: noticeNonce } });
  },

  step: (action) => {
    const next = stepChatTextScale(get().scale, action);
    get().setScale(next);
  },

  reset: () => {
    get().setScale(DEFAULT_CHAT_TEXT_SCALE);
  },

  clearNotice: () => set({ notice: null }),
}));

/** Hydrate the chat text scale from storage and apply it, once. */
export function useHydrateChatTextScale() {
  const hydrate = useChatTextScaleStore((s) => s.hydrate);
  const hydrated = useChatTextScaleStore((s) => s.hydrated);
  useEffect(() => {
    if (!hydrated) hydrate();
  }, [hydrated, hydrate]);
}
