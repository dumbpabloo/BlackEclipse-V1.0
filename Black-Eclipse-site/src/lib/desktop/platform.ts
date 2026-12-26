// ── Desktop platform detection ───────────────────────────────────────────────
// The shell paints its own frameless title bar, so it also owns the window
// controls. Windows/Linux expect minimize / maximize / close on the right;
// macOS users expect the traffic lights on the left. Detect from the WebView's
// navigator (not Rust) because this only affects rendering.

type NavigatorProbe = Pick<Navigator, 'platform' | 'userAgent'>;

/** True on macOS (and desktop-class iPadOS Safari, which reports Mac). */
export function isMacPlatform(probe?: NavigatorProbe): boolean {
  if (probe) return /mac|iphone|ipad|ipod/i.test(`${probe.platform ?? ''} ${probe.userAgent ?? ''}`);
  if (typeof navigator === 'undefined') return false;
  // navigator.platform is deprecated but still reliable in WKWebView/WebView2;
  // userAgent is the fallback when a future WebView drops it.
  return /mac|iphone|ipad|ipod/i.test(`${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`);
}
