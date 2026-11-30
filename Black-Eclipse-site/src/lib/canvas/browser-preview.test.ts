import { describe, expect, it } from 'vitest';
import { normalizePreviewUrl, previewLabel } from './browser-preview';

describe('browser preview URLs', () => {
  it('accepts loopback URLs and adds a scheme', () => {
    expect(normalizePreviewUrl('127.0.0.1:3000')).toMatchObject({ ok: true, url: 'http://127.0.0.1:3000/' });
    expect(normalizePreviewUrl('http://localhost:5173/app')?.url).toBe('http://localhost:5173/app');
    expect(normalizePreviewUrl('https://localhost:8443')?.ok).toBe(true);
    expect(normalizePreviewUrl('[::1]:3000')?.ok).toBe(true);
  });

  it('refuses remote hosts, credentials and non-http schemes', () => {
    expect(normalizePreviewUrl('https://example.com')).toMatchObject({ ok: false });
    expect(normalizePreviewUrl('http://user:pass@127.0.0.1:3000')).toMatchObject({ ok: false });
    expect(normalizePreviewUrl('javascript:alert(1)')).toMatchObject({ ok: false });
    expect(normalizePreviewUrl('file:///etc/passwd')).toMatchObject({ ok: false });
    expect(normalizePreviewUrl('')).toMatchObject({ ok: false });
  });

  it('labels a preview compactly', () => {
    expect(previewLabel('http://127.0.0.1:3000/')).toBe('127.0.0.1:3000');
    expect(previewLabel('http://localhost:5173/app')).toBe('localhost:5173/app');
    expect(previewLabel('not a url')).toBe('not a url');
  });
});
