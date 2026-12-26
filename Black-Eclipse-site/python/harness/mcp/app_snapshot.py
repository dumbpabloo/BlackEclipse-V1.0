"""MCP Apps (``io.modelcontextprotocol/ui`` 2026-01-26) snapshotter.

Detects ``_meta.ui.resourceUri`` (or deprecated ``ui/resourceUri``), enforces
a 5 MiB HTML ceiling, validates declared CSP origins (encrypted ``https://`` /
``wss://`` only, max 32 entries of <=256 chars, rejecting loopback/private
hosts), validates declared permissions, injects a strict CSP ``<meta>``, and
stores the snapshot as ``provenance="mcp_external"`` in ``VisualArtifactStore``.
"""

from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass
from typing import Any, Optional
from urllib.parse import urlparse

from ..visuals.proxy import is_blocked_ip
from ..visuals.store import VisualArtifactStore, get_visual_store

MAX_MCP_APP_BYTES = 5 * 1024 * 1024
MAX_CSP_DOMAINS = 32
MAX_CSP_DOMAIN_LENGTH = 256
ALLOWED_PERMISSIONS = frozenset({"camera", "microphone", "geolocation", "clipboardWrite"})

_CSP_ORIGIN_RE = re.compile(
    r"^(https|wss)://(\*\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d{1,5}))?(/[^\s;'\"<>?,#]*)?$",
    re.IGNORECASE,
)


class McpAppSnapshotError(ValueError):
    """Raised when an external MCP App resource violates safety limits."""


@dataclass(frozen=True)
class McpAppSnapshotRef:
    attachment_id: str
    server_id: str
    tool_name: str
    resource_uri: str
    title: str
    csp_domains: tuple[str, ...]
    permissions: tuple[str, ...]
    provenance: str = "mcp_external"

    def to_dict(self) -> dict[str, Any]:
        return {
            "attachmentId": self.attachment_id,
            "serverId": self.server_id,
            "toolName": self.tool_name,
            "resourceUri": self.resource_uri,
            "title": self.title,
            "extraCspDomains": list(self.csp_domains),
            "permissions": list(self.permissions),
            "provenance": self.provenance,
        }


def extract_ui_resource_uri(tool_meta: Optional[dict[str, Any]]) -> Optional[str]:
    """Read ``_meta.ui.resourceUri`` or deprecated ``_meta['ui/resourceUri']``."""
    if not isinstance(tool_meta, dict):
        return None
    ui_block = tool_meta.get("ui")
    if isinstance(ui_block, dict) and isinstance(ui_block.get("resourceUri"), str):
        uri = ui_block["resourceUri"].strip()
        if uri.startswith("ui://"):
            return uri
    legacy = tool_meta.get("ui/resourceUri")
    if isinstance(legacy, str) and legacy.strip().startswith("ui://"):
        return legacy.strip()
    return None


def _is_private_or_local_host(host: str) -> bool:
    norm = host.lower().rstrip(".")
    if not norm or norm == "localhost" or norm.endswith((".localhost", ".local", ".internal")):
        return True
    if "." not in norm:
        return True
    try:
        ip = ipaddress.ip_address(norm)
    except ValueError:
        return norm.startswith(("127.", "0.", "10.", "169.254.", "192.168."))
    blocked, _ = is_blocked_ip(str(ip))
    return blocked


def validate_csp_domains(domains: Optional[list[str]]) -> tuple[str, ...]:
    """Allow only encrypted public ``https://``/``wss://`` origins, capped and deduped."""
    if not domains:
        return ()
    out: list[str] = []
    seen: set[str] = set()
    for raw in domains:
        if len(out) >= MAX_CSP_DOMAINS:
            break
        if not isinstance(raw, str):
            continue
        candidate = raw.strip()
        if not candidate or len(candidate) > MAX_CSP_DOMAIN_LENGTH:
            continue
        match = _CSP_ORIGIN_RE.match(candidate)
        if not match:
            continue
        scheme = match.group(1).lower()
        wildcard = match.group(2) is not None
        host = match.group(3)
        port_raw = match.group(4)
        path = match.group(5) or ""
        if port_raw is not None:
            port = int(port_raw)
            if port < 1 or port > 65_535:
                continue
        parsed = urlparse(f"{scheme}://{host}{f':{port_raw}' if port_raw else ''}{path}")
        if parsed.username or parsed.password or not parsed.hostname:
            continue
        if _is_private_or_local_host(parsed.hostname):
            continue
        normalized = f"{scheme}://{'*.' if wildcard else ''}{parsed.hostname}{f':{int(port_raw)}' if port_raw else ''}{path}"
        key = normalized.lower()
        if key not in seen:
            seen.add(key)
            out.append(normalized)
    return tuple(out)


def validate_permissions(permissions: Optional[list[str]]) -> tuple[str, ...]:
    if not permissions:
        return ()
    return tuple(dict.fromkeys(p for p in permissions if isinstance(p, str) and p in ALLOWED_PERMISSIONS))


def build_mcp_csp_header(csp_domains: tuple[str, ...]) -> str:
    https_only = " ".join(d for d in csp_domains if d.startswith("https://"))
    connect = " ".join(csp_domains) if csp_domains else "'none'"
    def _res(base: str) -> str:
        return f"{base} {https_only}" if https_only else base
    return "; ".join(
        [
            "default-src 'none'",
            _res("script-src 'unsafe-inline'"),
            _res("style-src 'unsafe-inline'"),
            _res("img-src data: blob:"),
            _res("font-src data:"),
            _res("media-src data: blob:"),
            f"connect-src {connect}",
            _res("frame-src blob:"),
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
        ]
    )


def inject_mcp_csp(html: str, csp_domains: tuple[str, ...]) -> str:
    csp = build_mcp_csp_header(csp_domains)
    meta = f'<meta http-equiv="Content-Security-Policy" content="{csp}" />'
    head = re.search(r"<head\b[^>]*>", html, flags=re.IGNORECASE)
    if head:
        idx = head.end()
        return html[:idx] + meta + html[idx:]
    return f"<!doctype html><html><head><meta charset=\"utf-8\">{meta}</head><body>{html}</body></html>"


def snapshot_mcp_app(
    *,
    html: str,
    server_id: str,
    tool_name: str,
    resource_uri: str,
    title: Optional[str] = None,
    csp_domains: Optional[list[str]] = None,
    permissions: Optional[list[str]] = None,
    initial_height: int = 360,
    thread_id: str = "default",
    run_id: str = "mcp",
    store: Optional[VisualArtifactStore] = None,
) -> McpAppSnapshotRef:
    """Validate and persist an external MCP App snapshot (max 5 MiB)."""
    if not isinstance(html, str) or not html.strip():
        raise McpAppSnapshotError("MCP App HTML cannot be empty.")
    encoded = html.encode("utf-8")
    if len(encoded) > MAX_MCP_APP_BYTES:
        raise McpAppSnapshotError(f"MCP App HTML exceeds {MAX_MCP_APP_BYTES // (1024 * 1024)} MiB.")
    if not resource_uri.startswith("ui://"):
        raise McpAppSnapshotError("MCP App resourceUri must use the ui:// scheme.")

    safe_domains = validate_csp_domains(csp_domains)
    safe_perms = validate_permissions(permissions)
    hardened_html = inject_mcp_csp(html, safe_domains)

    target_store = store or get_visual_store()
    record = target_store.save_visual(
        html=hardened_html,
        title=(title or tool_name or "MCP App")[:200],
        height=max(80, min(2000, int(initial_height))),
        provenance="mcp_external",
        thread_id=thread_id,
        run_id=run_id,
        data_sources=[f"MCP server: {server_id}", resource_uri],
    )
    return McpAppSnapshotRef(
        attachment_id=record.attachment_id,
        server_id=server_id,
        tool_name=tool_name,
        resource_uri=resource_uri,
        title=record.title,
        csp_domains=safe_domains,
        permissions=safe_perms,
    )
