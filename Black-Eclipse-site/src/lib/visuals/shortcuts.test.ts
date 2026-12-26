import { describe, expect, it } from 'vitest';
import { parseAllowedVisualShortcut } from './shortcuts';

describe('parseAllowedVisualShortcut', () => {
  it('allows only view-only navigation shortcuts', () => {
    expect(parseAllowedVisualShortcut({ key: 'Escape' })).toBe('escape');
    expect(parseAllowedVisualShortcut({ key: 'f', ctrlKey: true })).toBe('find');
    expect(parseAllowedVisualShortcut({ key: 'K', metaKey: true })).toBe('command');
    expect(parseAllowedVisualShortcut({ key: 'b', ctrlKey: true })).toBe('sidebar');
    expect(parseAllowedVisualShortcut({ key: 'b', ctrlKey: true, altKey: true })).toBe('workbench');
    expect(parseAllowedVisualShortcut({ key: 'r', ctrlKey: true })).toBeNull();
    expect(parseAllowedVisualShortcut({ key: 'w', metaKey: true })).toBeNull();
    expect(parseAllowedVisualShortcut({ key: 'Enter' })).toBeNull();
  });
});
