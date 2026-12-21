// Pure helpers for the Builds runtime/permission menu and watcher status copy.
// No server code, no state: the runtime supplies the metadata, the UI only maps
// known ids to plain-language keys and falls back to the menu's own labels.

import type { TranslationKey } from '@/lib/i18n/types';
import type { CodeRuntime, CodeRuntimePermission } from './clients/code-client';

export const FALLBACK_PERMISSIONS: readonly CodeRuntimePermission[] = [
  {
    id: 'plan_only',
    label: 'Just tell me what you would do',
    description: 'Read and plan; no changes are made.',
    autonomy: 'plan_only',
  },
  {
    id: 'edit_verify',
    label: 'Make the change and show me',
    description: 'Edit a copy, run the checks, show the result.',
    autonomy: 'edit_verify',
  },
  {
    id: 'approve_external',
    label: 'Do it and ask me before anything outside the app',
    description: 'External actions still wait for one approval.',
    autonomy: 'approve_external',
  },
];

const PERMISSION_KEYS: Record<string, TranslationKey> = {
  plan_only: 'code.task.autonomy.planOnly',
  edit_verify: 'code.task.autonomy.editVerify',
  approve_external: 'code.task.autonomy.approveExternal',
};

const STATUS_ACTION_KEYS: Record<string, TranslationKey> = {
  report: 'code.status.action.report',
  ask: 'code.status.action.ask',
  stop: 'code.status.action.stop',
};

const STATUS_FLAG_KEYS: Record<string, TranslationKey> = {
  non_finite: 'code.status.flag.non_finite',
  stall: 'code.status.flag.stall',
  regression: 'code.status.flag.regression',
  new_error: 'code.status.flag.new_error',
  pending_control: 'code.status.flag.pending_control',
};

/** The runtime's permission menu, or the native fallback while it loads. */
export function permissionOptions(runtime?: CodeRuntime | null): CodeRuntimePermission[] {
  const rows = runtime?.permissions;
  return Array.isArray(rows) && rows.length > 0
    ? rows.filter((row) => row && typeof row.id === 'string' && row.id.trim().length > 0)
    : [...FALLBACK_PERMISSIONS];
}

/** Default permission id for a runtime, guaranteed to be one of its options. */
export function defaultPermissionId(
  runtime?: CodeRuntime | null,
  options: readonly CodeRuntimePermission[] = permissionOptions(runtime),
): string {
  const preferred = runtime?.defaultPermission;
  if (preferred && options.some((option) => option.id === preferred)) return preferred;
  if (options.some((option) => option.id === 'edit_verify')) return 'edit_verify';
  return options[0]?.id ?? 'edit_verify';
}

export function permissionLabelKey(id: string): TranslationKey | null {
  return PERMISSION_KEYS[id] ?? null;
}

export function statusActionKey(action: string): TranslationKey {
  return STATUS_ACTION_KEYS[action] ?? 'code.status.action.report';
}

export function statusFlagKey(kind: string): TranslationKey {
  return STATUS_FLAG_KEYS[kind] ?? 'code.status.flag.default';
}
