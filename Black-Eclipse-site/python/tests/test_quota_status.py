"""O7: quota status is honest (never fabricates a remaining number)."""

from __future__ import annotations

from harness.model_runtime.runtime import ModelRuntime


def test_quota_status_reports_unavailable_without_fabricated_numbers():
    rt = ModelRuntime()
    rows = rt.quota_status()
    assert rows, "expected provider rows"
    for row in rows:
        assert set(row) == {"providerId", "label", "enabled", "status", "detail", "remaining", "limit"}
        assert row["remaining"] is None and row["limit"] is None
        assert row["status"] in ("unavailable", "disabled", "available")
        assert row["detail"]
        if row["status"] == "disabled":
            assert row["enabled"] is False
        if row["status"] == "unavailable":
            assert "does not report" in row["detail"]
