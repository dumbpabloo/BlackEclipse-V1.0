import { describe, expect, it } from 'vitest';
import {
  browserLabel,
  browserViewId,
  isEmbeddedSignInBlocked,
  normalizeBrowserUrl,
  resolveBrowserInput,
} from './url';

describe('Eclipse Browser URL rules', () => {
  it('accepts plain http and https addresses', () => {
    expect(normalizeBrowserUrl('https://example.com/path')).toEqual({
      ok: true,
      url: 'https://example.com/path',
    });
    expect(normalizeBrowserUrl('http://127.0.0.1:3000/').ok).toBe(true);
  });

  it('refuses non-web schemes and credentials', () => {
    for (const raw of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,x', 'tauri://localhost/']) {
      expect(normalizeBrowserUrl(raw).ok, raw).toBe(false);
      expect(resolveBrowserInput(raw).ok, raw).toBe(false);
    }
    expect(normalizeBrowserUrl('https://user:pass@example.com/').ok).toBe(false);
  });

  it('turns bare hosts into URLs and localhost into http', () => {
    expect(resolveBrowserInput('example.com').url).toBe('https://example.com/');
    expect(resolveBrowserInput('localhost:3000').url).toBe('http://localhost:3000/');
    expect(resolveBrowserInput('127.0.0.1:8767/health').url).toBe('http://127.0.0.1:8767/health');
  });

  it('turns plain words into a web search', () => {
    const result = resolveBrowserInput('nvidia earnings today');
    expect(result.ok).toBe(true);
    expect(result.url).toBe('https://duckduckgo.com/?q=nvidia%20earnings%20today');
  });

  it('rejects empty input', () => {
    expect(resolveBrowserInput('   ').ok).toBe(false);
    expect(normalizeBrowserUrl('').ok).toBe(false);
  });

  it('flags known embedded sign-in blocked hosts', () => {
    expect(isEmbeddedSignInBlocked('https://accounts.google.com/signin')).toBe(true);
    expect(isEmbeddedSignInBlocked('https://example.com/login')).toBe(false);
    expect(isEmbeddedSignInBlocked('not a url')).toBe(false);
  });

  it('formats labels and safe view ids', () => {
    expect(browserLabel('https://example.com/docs?q=1')).toBe('example.com/docs');
    expect(browserViewId('dt_abc-123')).toBe('dt_abc-123');
    expect(browserViewId('../evil id')).toBe('___evil_id');
  });
});
