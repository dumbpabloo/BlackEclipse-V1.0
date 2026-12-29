"""Bounded, factual digest for a terminal experiment run.

Used when an experiment terminal event wakes a Research Mode work turn. Only
recorded run fields and verified OK metrics with locators are included; a
missing status or metric stays `UNAVAILABLE` or is omitted, never invented.
"""

from __future__ import annotations

from typing import Any, Optional


def result_digest(store: Any, run_id: str, data: Optional[dict[str, Any]] = None) -> Optional[dict[str, Any]]:
    run_id = str(run_id or "")
    if not run_id:
        return None
    data = data if isinstance(data, dict) else {}
    run = store.get_run(run_id) if store is not None else None
    run_meta = run.get("metadata") if isinstance(run, dict) and isinstance(run.get("metadata"), dict) else {}
    exp_id = str((run or {}).get("experimentId") or data.get("experimentId") or "") or None
    digest: dict[str, Any] = {
        "runId": run_id,
        "experimentId": exp_id or "UNAVAILABLE",
        "status": (run or {}).get("status") or data.get("status") or "UNAVAILABLE",
        "exitCode": (run or {}).get("exitCode") if run and run.get("exitCode") is not None else data.get("exitCode"),
        "error": (run or {}).get("error") or data.get("error"),
        "logPath": (run or {}).get("logPath"),
        "researchId": run_meta.get("researchId") or data.get("researchId"),
        "metrics": [],
    }
    if store is not None and exp_id:
        try:
            for metric in store.list_metrics(exp_id, ok_only=True, limit=50):
                if str(metric.get("runId") or "") != run_id:
                    continue
                loc = metric.get("locator") if isinstance(metric.get("locator"), dict) else {}
                digest["metrics"].append({
                    "id": metric.get("id"), "name": metric.get("name"),
                    "value": metric.get("value"), "unit": metric.get("unit"),
                    "status": metric.get("status"),
                    "locator": {"path": str(loc.get("path") or "")[:500], "line": loc.get("line")},
                })
                if len(digest["metrics"]) >= 10:
                    break
        except Exception:  # noqa: BLE001 - evidence must never break a wake
            pass
    return digest


__all__ = ["result_digest"]
