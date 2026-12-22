'use client';

// ── UI focus — the page/workspace the user is currently working on ──────────
// A tiny module-level store the shell and surfaces write when the user moves
// around the app, and the chat reads when it starts a run. It lets the agent
// resolve "this chart"/"my widgets"/"this page" without the user repeating it.
// Presentation-only: it carries no capability and the front door sanitizes +
// bounds it before it reaches the runtime.

import type { UiFocus } from '@/lib/agent/types';

let current: UiFocus | undefined;
const listeners = new Set<(focus: UiFocus | undefined) => void>();

const MAX_TEXT = 80;
const MAX_LIST = 12;

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_TEXT) : undefined;
}

function cleanIndicators(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    const text = cleanText(item);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= MAX_LIST) break;
  }
  return out.length ? out : undefined;
}

/** Set (or clear) the entire focus. Notifies subscribers. */
export function setUiFocus(focus: UiFocus | undefined): void {
  current = focus ? { ...focus } : undefined;
  for (const listener of listeners) listener(current);
}

/**
 * Merge one workspace field (tab, symbol, market, interval, indicators, target)
 * into the current focus. `undefined` removes only that field; the focused page
 * is preserved so moving between the chart and chat does not forget it.
 */
export function setWorkspaceFocus(patch: Partial<UiFocus>): void {
  const next: UiFocus = { ...(current ?? {}) };
  if ('tab' in patch) {
    const tab = cleanText(patch.tab);
    if (tab) next.tab = tab;
    else delete next.tab;
  }
  if ('symbol' in patch) {
    const symbol = cleanText(patch.symbol);
    if (symbol) next.symbol = symbol.toUpperCase();
    else delete next.symbol;
  }
  if ('market' in patch) {
    const market = cleanText(patch.market);
    if (market) next.market = market;
    else delete next.market;
  }
  if ('interval' in patch) {
    const interval = cleanText(patch.interval);
    if (interval) next.interval = interval;
    else delete next.interval;
  }
  if ('target' in patch) {
    const target = cleanText(patch.target);
    if (target) next.target = target;
    else delete next.target;
  }
  if ('indicators' in patch) {
    const indicators = cleanIndicators(patch.indicators);
    if (indicators && indicators.length) next.indicators = indicators;
    else delete next.indicators;
  }
  if ('page' in patch) {
    if (patch.page) next.page = { ...patch.page };
    else delete next.page;
  }
  const changed = JSON.stringify(next) !== JSON.stringify(current ?? {});
  if (!changed) return;
  current = next;
  for (const listener of listeners) listener(current);
}

/** The current focus, read at run-start time. */
export function getUiFocus(): UiFocus | undefined {
  return current;
}

export function clearUiFocus(): void {
  setUiFocus(undefined);
}

export function subscribeUiFocus(listener: (focus: UiFocus | undefined) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
