/**
 * Double-Sandboxed MCP Apps Host Utilities.
 *
 * Ported from CopilotKit's `@copilotkit/mcp-apps-renderer/src/sandbox.ts` and
 * hardened with the in-app visual runtime's conventions:
 *  - Default sandbox flags omit `allow-same-origin` so external MCP UI widgets
 *    run in an opaque origin and cannot access host cookies, storage, or DOM.
 *  - Outer `srcdoc` proxy enforces a strict Content-Security-Policy and blocks
 *    inner widgets from forging `ui/notifications/sandbox-*` messages.
 *  - CSP resources are allowlisted: with no declared domains every outbound
 *    directive is `'none'` (never the invalid `'none' https://...` mixture).
 *    Declared domains accept only encrypted origins (`https://`, optional `*.`
 *    wildcard, optional path) and `wss://` for `connect-src`; plaintext
 *    `http://`/`ws://`, loopback/localhost and private-network hosts are
 *    rejected, with at most 32 entries of 256 chars each.
 *  - The proxy scrubs Tauri's injected IPC bridge and removes/navigates-stops
 *    the inner frame if it navigates away after its first load.
 *  - `denyDangerousSchemes` blocks `javascript:`, `data:`, `vbscript:`, `blob:`,
 *    `file:`, and embedded credentials before opening any external link.
 */

export const MCP_SANDBOX_FLAGS = 'allow-scripts allow-forms';

export const MCP_HEIGHT_MIN = 80;
export const MCP_HEIGHT_MAX = 2000;
export const MCP_MESSAGE_MAX_CHARS = 4_000;
export const MCP_CSP_MAX_DOMAINS = 32;
export const MCP_CSP_MAX_DOMAIN_LENGTH = 256;

/**
 * Scheme-qualified encrypted origin with optional wildcard subdomain, port and
 * path. Only https:// and wss:// are allowed; http:// and ws:// are plaintext.
 * Commas are excluded from paths because CSP uses them as policy separators.
 */
const CSP_HOST_SOURCE =
  /^(https|wss):\/\/(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d{1,5}))?(\/[^\s;'"<>?,#]*)?$/i;

const RESOURCE_HOST_SOURCE = /^https:\/\//i;

const DANGEROUS_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'blob:', 'file:']);

const PRIVATE_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal'];

function isPrivateHost(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === 'localhost') return true;
  if (PRIVATE_HOSTNAME_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true;
  // Single-label names (intranet, mDNS boxes, numeric shorthands canonicalized
  // by URL) are not public origins.
  if (!normalized.includes('.')) return true;
  // Reject loopback/private prefixes even when they are DNS names that resolve
  // to loopback (e.g. 127.0.0.1.nip.io).
  if (
    normalized.startsWith('127.') ||
    normalized.startsWith('0.') ||
    normalized.startsWith('10.') ||
    normalized.startsWith('169.254.') ||
    normalized.startsWith('192.168.')
  ) {
    return true;
  }
  const m172 = /^172\.(\d{1,3})\./.exec(normalized);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  // Numeric IPv4 literal only; other hostnames stay valid.
  const parts = normalized.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some((octet) => octet > 255)) return true;
  const [a, b] = octets;
  return (
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/**
 * Validate and canonicalize one CSP origin. WHATWG URL parsing runs first so
 * alternate IPv4 spellings (0177.0.0.1, 2130706433, 0x7f000001, 127.1) are
 * normalized before the private-host checks.
 */
function normalizeAllowedCspOrigin(raw: string): string | null {
  if (raw.length === 0 || raw.length > MCP_CSP_MAX_DOMAIN_LENGTH) return null;
  const match = CSP_HOST_SOURCE.exec(raw);
  if (!match) return null;
  const scheme = (match[1] ?? '').toLowerCase();
  const wildcard = match[2] !== undefined;
  const host = match[3] ?? '';
  const portRaw = match[4];
  const path = match[5] ?? '';
  if (portRaw !== undefined) {
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(`${scheme}://${host}${portRaw !== undefined ? `:${portRaw}` : ''}${path}`);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol !== `${scheme}:`) return null;
  if (!parsed.hostname || isPrivateHost(parsed.hostname)) return null;
  const port = portRaw !== undefined ? `:${Number(portRaw)}` : '';
  return `${scheme}://${wildcard ? '*.' : ''}${parsed.hostname}${port}${path}`;
}

export function sanitizeCspDomains(domains: readonly string[] = []): string[] {
  const allowed: string[] = [];
  const seen = new Set<string>();
  for (const raw of domains) {
    if (allowed.length >= MCP_CSP_MAX_DOMAINS) break;
    if (typeof raw !== 'string') continue;
    const normalized = normalizeAllowedCspOrigin(raw.trim());
    if (normalized === null) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    allowed.push(normalized);
  }
  return allowed;
}

export function denyDangerousSchemes(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (DANGEROUS_SCHEMES.has(parsed.protocol.toLowerCase())) return null;
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Clamp an MCP app's `ui/notifications/size-changed` height; null when invalid. */
export function readMcpAppHeight(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(Math.max(MCP_HEIGHT_MIN, Math.min(MCP_HEIGHT_MAX, value)));
}

/** Read the text of a `ui/message` request: `content` text blocks or legacy `text`. */
export function readMcpAppMessageText(params: unknown): string | null {
  if (!params || typeof params !== 'object') return null;
  const raw = params as Record<string, unknown>;
  if (raw.role !== undefined && raw.role !== 'user') return null;
  let texts: string[];
  if (Array.isArray(raw.content)) {
    const parsed = raw.content.map((block) => {
      if (!block || typeof block !== 'object') return null;
      const entry = block as Record<string, unknown>;
      return entry.type === 'text' && typeof entry.text === 'string' ? entry.text : null;
    });
    if (parsed.length === 0 || parsed.some((text) => text === null)) return null;
    texts = parsed as string[];
  } else if (typeof raw.text === 'string') {
    texts = [raw.text];
  } else {
    return null;
  }
  const text = texts.join('\n').trim().slice(0, MCP_MESSAGE_MAX_CHARS);
  return text || null;
}

export function mcpAppCsp(extraCspDomains: readonly string[] = []): string {
  const allowed = sanitizeCspDomains(extraCspDomains);
  // Fetch directives only understand https sources; wss stays in connect-src.
  const resources = allowed.filter((domain) => RESOURCE_HOST_SOURCE.test(domain)).join(' ');
  const connect = allowed.join(' ');
  const withResources = (base: string) => (resources ? `${base} ${resources}` : base);
  return [
    "default-src 'none'",
    withResources("script-src 'unsafe-inline'"),
    withResources("style-src 'unsafe-inline'"),
    withResources('img-src data: blob:'),
    withResources('font-src data:'),
    withResources('media-src data: blob:'),
    `connect-src ${connect || "'none'"}`,
    withResources('frame-src blob:'),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function buildMcpSandboxHTML(extraCspDomains: readonly string[] = []): string {
  const csp = mcpAppCsp(extraCspDomains);

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:transparent;}</style>
</head>
<body>
<script>
(function () {
  // The desktop shell injects its Tauri IPC bridge into every frame. Clear it
  // before any widget document exists so the sandboxed app cannot reach it.
  try{window.__TAURI_INTERNALS__=undefined;}catch(err){}
  try{window.__TAURI__=undefined;}catch(err){}
  var inner = null;
  var innerLoaded = false;
  function stopInner() {
    var current = inner;
    inner = null;
    if (current) {
      try { current.remove(); } catch (err) {}
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-inner-stopped', params: {} }, '*');
    }
  }
  window.addEventListener('message', function (ev) {
    if (ev.source === window.parent) {
      var msg = ev.data;
      if (msg && typeof msg === 'object' && msg.method === 'ui/notifications/sandbox-resource-ready' && msg.params && typeof msg.params.html === 'string') {
        if (inner) inner.remove();
        inner = document.createElement('iframe');
        innerLoaded = false;
        // The host never lets a message widen the inner sandbox flags.
        inner.setAttribute('sandbox', '${MCP_SANDBOX_FLAGS}');
        inner.srcdoc = msg.params.html;
        // A second load means the widget navigated away from its document:
        // remove it and stop forwarding both directions until the host sends
        // a fresh resource.
        inner.addEventListener('load', function () {
          if (innerLoaded) { stopInner(); return; }
          innerLoaded = true;
        });
        document.body.appendChild(inner);
        return;
      }
      if (inner && inner.contentWindow && msg && typeof msg === 'object') {
        inner.contentWindow.postMessage(ev.data, '*');
      }
    } else if (inner && ev.source === inner.contentWindow) {
      var out = ev.data;
      if (!out || typeof out !== 'object' || out.jsonrpc !== '2.0') {
        return;
      }
      if (typeof out.method === 'string' && out.method.indexOf('ui/notifications/sandbox-') === 0) {
        return; // Block forged sandbox lifecycle/stop notifications
      }
      window.parent.postMessage(out, '*');
    }
  });
  window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} }, '*');
})();
</script>
</body>
</html>`;
}
