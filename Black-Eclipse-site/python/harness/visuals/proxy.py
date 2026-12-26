"""SSRF-isolated host/IP validation and DNS-pinning helpers for visual previews.

Reuses ``harness.mcp.ssrf._is_private_ip`` and extends it to block CGNAT,
NAT64 (``64:ff9b::/96``), 6to4 (``2002::/16``), Teredo (``2001::/32``), and
fake-IP DNS ranges (``198.18.0.0/15``) with clear diagnostics.
"""

from __future__ import annotations

import ipaddress
import socket
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlparse

from ..mcp.ssrf import _is_private_ip

_CGNAT = ipaddress.ip_network("100.64.0.0/10")
_FAKE_IP = ipaddress.ip_network("198.18.0.0/15")
_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_6TO4 = ipaddress.ip_network("2002::/16")
_TEREDO = ipaddress.ip_network("2001::/32")
_BLOCKED_SUFFIXES = (".local", ".internal", ".localhost")


@dataclass(frozen=True)
class HostCheckResult:
    allowed: bool
    pinned_ips: tuple[str, ...] = ()
    reason: Optional[str] = None
    warning: Optional[str] = None


def is_blocked_ip(raw_ip: str) -> tuple[bool, Optional[str]]:
    """Return ``(blocked, reason)`` for a literal IP address."""
    try:
        ip = ipaddress.ip_address(raw_ip)
    except ValueError:
        return True, f"Invalid IP literal: {raw_ip}"

    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return is_blocked_ip(str(ip.ipv4_mapped))

    if isinstance(ip, ipaddress.IPv4Address):
        if ip in _CGNAT:
            return True, f"Blocked CGNAT address: {ip}"
        if ip in _FAKE_IP:
            return True, f"Blocked fake-IP / benchmark address: {ip}"
    else:
        if ip in _NAT64:
            return True, f"Blocked NAT64 address: {ip}"
        if ip in _6TO4:
            return True, f"Blocked 6to4 address: {ip}"
        if ip in _TEREDO:
            return True, f"Blocked Teredo address: {ip}"

    if _is_private_ip(str(ip)):
        return True, f"Blocked non-public address: {ip}"
    return False, None


def validate_and_pin_host(host: str, port: int = 443) -> HostCheckResult:
    """Resolve and validate a destination hostname, returning pinned public IPs."""
    normalized = (host or "").strip().lower().rstrip(".")
    if not normalized:
        return HostCheckResult(allowed=False, reason="Empty host")
    if normalized == "localhost" or normalized.endswith(_BLOCKED_SUFFIXES):
        return HostCheckResult(allowed=False, reason=f"Blocked local host: {normalized}")

    try:
        ip = ipaddress.ip_address(normalized)
    except ValueError:
        ip = None

    if ip is not None:
        blocked, reason = is_blocked_ip(str(ip))
        if blocked:
            return HostCheckResult(allowed=False, reason=reason)
        return HostCheckResult(allowed=True, pinned_ips=(str(ip),))

    try:
        infos = socket.getaddrinfo(normalized, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        return HostCheckResult(allowed=False, reason=f"DNS resolution failed: {exc}")
    except OSError as exc:
        return HostCheckResult(allowed=False, reason=f"DNS error: {exc}")

    pinned: list[str] = []
    warning: Optional[str] = None
    for entry in infos:
        addr = entry[4][0]
        try:
            parsed = ipaddress.ip_address(addr)
        except ValueError:
            return HostCheckResult(allowed=False, reason=f"Invalid resolved address: {addr}")
        if isinstance(parsed, ipaddress.IPv4Address) and parsed in _FAKE_IP:
            warning = (
                f"{normalized} resolved to fake-IP range {addr}; local proxy/TUN DNS may be active."
            )
            return HostCheckResult(allowed=False, reason=warning, warning=warning)
        blocked, reason = is_blocked_ip(addr)
        if blocked:
            return HostCheckResult(allowed=False, reason=f"{normalized} -> {reason}")
        if addr not in pinned:
            pinned.append(addr)

    if not pinned:
        return HostCheckResult(allowed=False, reason=f"No public addresses resolved for {normalized}")
    return HostCheckResult(allowed=True, pinned_ips=tuple(pinned), warning=warning)


def check_preview_url(raw_url: str) -> HostCheckResult:
    """Validate an outbound URL requested by a previewed visual page."""
    try:
        parsed = urlparse((raw_url or "").strip())
    except ValueError:
        return HostCheckResult(allowed=False, reason="Invalid URL")
    if parsed.scheme not in ("http", "https"):
        return HostCheckResult(allowed=False, reason=f"Blocked scheme: {parsed.scheme or '(none)'}")
    if parsed.username or parsed.password:
        return HostCheckResult(allowed=False, reason="Embedded URL credentials are not allowed")
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    return validate_and_pin_host(parsed.hostname or "", port=port)
