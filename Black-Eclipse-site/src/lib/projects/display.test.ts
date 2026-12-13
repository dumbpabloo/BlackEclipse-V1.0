import { describe, expect, it } from 'vitest';

import { folderBasename, projectDisplayName, shortenPath } from './display';

// Naming is the one thing every project surface shares, so it is tested pure:
// an explicit name wins, the folder name is the default, and a path never spills
// out of a narrow pill.

describe('folderBasename', () => {
  it('reads the last segment on either separator', () => {
    expect(folderBasename('C:\\Users\\demo\\Documents\\Default Project\\black eclipse')).toBe('black eclipse');
    expect(folderBasename('/home/me/beta')).toBe('beta');
  });

  it('returns null with no path', () => {
    expect(folderBasename(null)).toBeNull();
    expect(folderBasename('')).toBeNull();
  });
});

describe('projectDisplayName', () => {
  it('prefers an explicit trimmed label', () => {
    expect(projectDisplayName({ label: '  Trading desk ', path: '/x/y' })).toBe('Trading desk');
  });

  it('falls back to the folder name, then the neutral default', () => {
    expect(projectDisplayName({ label: null, path: '/x/alpha' })).toBe('alpha');
    expect(projectDisplayName(null)).toBe('Eclipse repo');
    expect(projectDisplayName({ label: '  ', path: null }, 'Eclipse repo')).toBe('Eclipse repo');
  });
});

describe('shortenPath', () => {
  it('leaves a short path alone', () => {
    expect(shortenPath('C:\\work\\alpha', 60)).toBe('C:\\work\\alpha');
  });

  it('keeps the drive and the last folder while bounding the width', () => {
    const long = 'C:\\Users\\demo\\Documents\\Default Project\\a-very-long-middle\\black eclipse';
    const shown = shortenPath(long, 40);
    expect(shown.length).toBeLessThanOrEqual(42);
    expect(shown).toContain('C:');
    expect(shown.endsWith('black eclipse')).toBe(true);
  });

  it('returns an empty string for no path', () => {
    expect(shortenPath(null)).toBe('');
  });
});
