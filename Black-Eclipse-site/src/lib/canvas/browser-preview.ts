// ??? In-app browser tab (W15 breadth) ???????????????????????????????????????
// The coding workspace can preview a LOCAL app (the runtime's code preview or a
// loopback dev server) in a sandboxed frame. Remote URLs are refused: this is a
// preview of the operator's own machine, never a general web browser.

export const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface PreviewDecision {
  ok: boolean;
  url?: string;
  error?: string;
}

/** Validate/normalize a loopback preview URL. `raw` may omit the scheme. */
export function normalizePreviewUrl(raw: string): PreviewDecision {
  const input = String(raw ?? "").trim();
  if (!input) return { ok: false, error: "Enter a loopback URL, e.g. http://127.0.0.1:3000" };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `http://${input}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: "That is not a valid URL." };
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return { ok: false, error: "Only http(s) loopback URLs can be previewed." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Credentials in a preview URL are refused." };
  }
  if (!LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: "Only 127.0.0.1 / localhost previews are allowed." };
  }
  return { ok: true, url: parsed.toString() };
}

/** A short label for the toolbar. */
export function previewLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
}
