import { describe, expect, it } from 'vitest';
import { en } from '@/lib/i18n/dictionaries/en';
import {
  FALLBACK_PERMISSIONS,
  defaultPermissionId,
  permissionLabelKey,
  permissionOptions,
  statusActionKey,
  statusFlagKey,
} from './code-runtime';
import type { CodeRuntime } from './clients/code-client';

function runtime(overrides: Partial<CodeRuntime> = {}): CodeRuntime {
  return {
    id: 'eclipse-native',
    name: 'Eclipse Code Agent',
    implementation: 'native',
    capabilities: {},
    permissions: [
      { id: 'custom', label: 'Custom', description: 'A custom choice', autonomy: 'plan_only' },
    ],
    defaultPermission: 'custom',
    ...overrides,
  };
}

describe('coding runtime UI helpers', () => {
  it('uses the native fallback menu with the three policy profiles', () => {
    expect(FALLBACK_PERMISSIONS.map((option) => option.id)).toEqual([
      'plan_only', 'edit_verify', 'approve_external',
    ]);
    expect(FALLBACK_PERMISSIONS.map((option) => option.autonomy)).toEqual([
      'plan_only', 'edit_verify', 'approve_external',
    ]);
    expect(permissionOptions(null)).toEqual([...FALLBACK_PERMISSIONS]);
  });

  it('prefers the runtime metadata menu and ignores malformed rows', () => {
    const rows = permissionOptions(runtime({
      permissions: [
        { id: 'one', label: 'One', description: 'd', autonomy: 'plan_only' },
        { id: '  ', label: 'Broken', description: '', autonomy: 'plan_only' },
      ],
    }));
    expect(rows.map((row) => row.id)).toEqual(['one']);
    // An empty menu falls back rather than leaving the composer with no choice.
    expect(permissionOptions(runtime({ permissions: [] })).length).toBe(3);
  });

  it('chooses the runtime default, then edit_verify, then the first option', () => {
    const custom = runtime();
    expect(defaultPermissionId(custom)).toBe('custom');
    expect(defaultPermissionId(runtime({ defaultPermission: 'missing' }))).toBe('custom');
    const withEdit = runtime({
      defaultPermission: 'missing',
      permissions: [
        { id: 'plan_only', label: 'Plan', description: '', autonomy: 'plan_only' },
        { id: 'edit_verify', label: 'Edit', description: '', autonomy: 'edit_verify' },
      ],
    });
    expect(defaultPermissionId(withEdit)).toBe('edit_verify');
    const onlyPlan = runtime({
      permissions: [{ id: 'plan_only', label: 'Plan', description: '', autonomy: 'plan_only' }],
      defaultPermission: 'missing',
    });
    expect(defaultPermissionId(onlyPlan)).toBe('plan_only');
  });

  it('maps known permission/status ids to dictionary keys and falls back safely', () => {
    expect(permissionLabelKey('plan_only')).toBe('code.task.autonomy.planOnly');
    expect(permissionLabelKey('custom')).toBeNull();
    expect(statusActionKey('ask')).toBe('code.status.action.ask');
    expect(statusActionKey('unknown')).toBe('code.status.action.report');
    expect(statusFlagKey('stall')).toBe('code.status.flag.stall');
    expect(statusFlagKey('unknown')).toBe('code.status.flag.default');
    for (const key of [
      permissionLabelKey('plan_only'), permissionLabelKey('edit_verify'),
      permissionLabelKey('approve_external'), statusActionKey('report'),
      statusActionKey('ask'), statusActionKey('stop'), statusFlagKey('non_finite'),
      statusFlagKey('stall'), statusFlagKey('regression'), statusFlagKey('new_error'),
      statusFlagKey('pending_control'), statusFlagKey('default'),
    ]) {
      expect(key && en[key as keyof typeof en]).toBeTruthy();
    }
  });
});
