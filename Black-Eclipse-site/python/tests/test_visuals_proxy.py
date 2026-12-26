"""Unit tests for harness.visuals.proxy SSRF isolation checks."""

from __future__ import annotations

from harness.visuals.proxy import check_preview_url, is_blocked_ip, validate_and_pin_host


def test_blocks_private_loopback_cgnat_fakeip_and_ipv6_transitions() -> None:
    blocked_ips = [
        "127.0.0.1",
        "10.0.0.5",
        "192.168.1.10",
        "172.16.0.1",
        "169.254.169.254",
        "100.64.0.1",
        "198.18.0.1",
        "::1",
        "::ffff:127.0.0.1",
        "64:ff9b::1",
        "2002:c0a8:101::1",
        "2001:0::1",
    ]
    for ip in blocked_ips:
        blocked, reason = is_blocked_ip(ip)
        assert blocked, f"Expected {ip} to be blocked"
        assert reason

    assert is_blocked_ip("8.8.8.8") == (False, None)


def test_blocks_local_hosts_and_bad_schemes() -> None:
    assert not validate_and_pin_host("localhost").allowed
    assert not validate_and_pin_host("box.local").allowed
    assert not validate_and_pin_host("svc.internal").allowed
    assert not check_preview_url("file:///etc/passwd").allowed
    assert not check_preview_url("https://user:pass@example.com").allowed
    assert check_preview_url("https://8.8.8.8/chart").allowed
