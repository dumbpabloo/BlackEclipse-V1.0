/**
 * Strict view-only keyboard shortcut allowlist for iframe-forwarded keydowns.
 */

export interface ForwardedKeyEvent {
  key?: unknown;
  code?: unknown;
  ctrlKey?: unknown;
  metaKey?: unknown;
  shiftKey?: unknown;
  altKey?: unknown;
}

export type AllowedVisualShortcut = 'escape' | 'find' | 'command' | 'sidebar' | 'workbench';

export function parseAllowedVisualShortcut(raw: unknown): AllowedVisualShortcut | null {
  if (!raw || typeof raw !== 'object') return null;
  const ev = raw as ForwardedKeyEvent;
  if (typeof ev.key !== 'string') return null;
  const key = ev.key.toLowerCase();
  const mod = Boolean(ev.ctrlKey) || Boolean(ev.metaKey);

  if (key === 'escape' && !mod && !ev.altKey) return 'escape';
  if (!mod) return null;
  if (key === 'f' && !ev.altKey && !ev.shiftKey) return 'find';
  if (key === 'k' && !ev.altKey && !ev.shiftKey) return 'command';
  if (key === 'b' && ev.altKey && !ev.shiftKey) return 'workbench';
  if (key === 'b' && !ev.altKey && !ev.shiftKey) return 'sidebar';
  return null;
}
