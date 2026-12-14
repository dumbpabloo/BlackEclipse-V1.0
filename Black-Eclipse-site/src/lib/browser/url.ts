// ── Eclipse Browser URL rules ────────────────────────────────────────────────
// Pure, DOM-free helpers shared by the address bar and the Rust view policy.
// Mirrors the shell rule (http/https only, no embedded credentials) and adds
// the omnibox behaviour: bare hosts become https URLs (http for loopback) and
// anything else becomes a web search.

export interface BrowserUrlResult {
  ok: boolean;
  url?: string;
  error?: string;
}

const SEARCH_BASE = 'https://duckduckgo.com/?q=';
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|::1|0\.0\.0\.0)(:\d+)?(\/.*)?$/i;

/** Validate/normalize a full http(s) URL for the native view. */
export function normalizeBrowserUrl(raw: string): BrowserUrlResult {
  const input = String(raw ?? '').trim();
  if (!input) return { ok: false, error: 'Enter a web address or search.' };
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, error: 'That is not a valid web address.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https pages can open in Eclipse Browser.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Addresses with a username or password are refused.' };
  }
  if (!parsed.hostname) return { ok: false, error: 'That web address has no host.' };
  return { ok: true, url: parsed.toString() };
}

/** Turn what the person typed in the address bar into a navigable URL. */
export function resolveBrowserInput(raw: string): BrowserUrlResult {
  const input = String(raw ?? '').trim();
  if (!input) return { ok: false, error: 'Enter a web address or search.' };

  // Explicit scheme: validate it rather than turning "javascript:" into search.
  if (/^[a-z][a-z0-9+.-]*:/i.test(input) && !LOCAL_HOST.test(input)) {
    if (!/^https?:\/\//i.test(input)) {
      return { ok: false, error: 'Only http and https pages can open in Eclipse Browser.' };
    }
    return normalizeBrowserUrl(input);
  }

  const likesHost = !/\s/.test(input) && (
    LOCAL_HOST.test(input) ||
    /^[^\s/]+\.[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/i.test(input) ||
    /^\[[0-9a-f:]+\](?::\d+)?(?:\/.*)?$/i.test(input) ||
    /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(input)
  );
  if (likesHost) {
    const scheme = LOCAL_HOST.test(input) || /^\d{1,3}(?:\.\d{1,3}){3}/.test(input) ? 'http://' : 'https://';
    return normalizeBrowserUrl(`${scheme}${input}`);
  }
  return { ok: true, url: `${SEARCH_BASE}${encodeURIComponent(input)}` };
}

/** Host-and-path label for compact UI; falls back to the raw URL. */
export function browserLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return url;
  }
}

/** Hosts that are known to block embedded-webview sign-in (policy, not a bug). */
export function isEmbeddedSignInBlocked(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return (
      host === 'accounts.google.com' ||
      host === 'accounts.youtube.com' ||
      (host.endsWith('.google.com') && raw.toLowerCase().includes('/signin'))
    );
  } catch {
    return false;
  }
}

/** Safe view id for a desktop tab (Rust accepts ascii alnum, `-`, `_`). */
export function browserViewId(tabId: string): string {
  const cleaned = String(tabId ?? '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return cleaned || 'tab';
}
