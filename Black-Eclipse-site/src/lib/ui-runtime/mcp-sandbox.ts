/**
 * Double-Sandboxed MCP Apps Host Utilities.
 *
 * Ported from CopilotKit's `@copilotkit/mcp-apps-renderer/src/sandbox.ts`:
 *  - Default sandbox flags omit `allow-same-origin` so external MCP UI widgets
 *    run in an opaque origin and cannot access host cookies, storage, or DOM.
 *  - Outer `srcdoc` proxy enforces a strict Content-Security-Policy and blocks
 *    inner widgets from forging `ui/notifications/sandbox-*` messages.
 *  - `denyDangerousSchemes` blocks `javascript:`, `data:`, `vbscript:`, `blob:`,
 *    `file:`, and embedded credentials before opening any external link.
 */

export const MCP_SANDBOX_FLAGS = 'allow-scripts allow-forms';

const CSP_HOST_SOURCE = /^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:\/[^\s;'"<>]*)?$/;

const DANGEROUS_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'blob:', 'file:']);

export function sanitizeCspDomains(domains: readonly string[] = []): string[] {
  return domains.filter((d) => typeof d === 'string' && CSP_HOST_SOURCE.test(d.trim()));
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

export function buildMcpSandboxHTML(extraCspDomains: readonly string[] = []): string {
  const allowed = sanitizeCspDomains(extraCspDomains);
  const connectSrc = allowed.length > 0 ? `'none' ${allowed.join(' ')}` : `'none'`;
  const csp = [
    `default-src 'none'`,
    `script-src 'unsafe-inline'`,
    `style-src 'unsafe-inline'`,
    `img-src data: https:`,
    `connect-src ${connectSrc}`,
  ].join('; ');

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
  var inner = null;
  window.addEventListener('message', function (ev) {
    if (ev.source === window.parent) {
      var msg = ev.data;
      if (msg && msg.method === 'ui/notifications/sandbox-resource-ready' && msg.params) {
        if (inner) inner.remove();
        inner = document.createElement('iframe');
        inner.setAttribute('sandbox', msg.params.sandbox || '${MCP_SANDBOX_FLAGS}');
        inner.srcdoc = String(msg.params.html || '');
        document.body.appendChild(inner);
        return;
      }
      if (inner && inner.contentWindow) {
        inner.contentWindow.postMessage(ev.data, '*');
      }
    } else if (inner && ev.source === inner.contentWindow) {
      var out = ev.data;
      if (out && typeof out.method === 'string' && out.method.indexOf('ui/notifications/sandbox-') === 0) {
        return; // Block forged sandbox lifecycle notifications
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
