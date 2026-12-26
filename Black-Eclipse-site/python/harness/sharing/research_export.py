"""Anonymized research dataset & trajectory exporter for Black Eclipse.

Reads directly from Eclipse's local SQLite `agent-memory.db` (or `PAPER_DB_PATH`)
and exports clean CSV, JSON, and JSON Schema bundles for offline analysis or safe
sharing. Anonymized by default:
  * stable SHA-256 hashes for account / agent / bot identities,
  * recursive redaction of secret/PII keys in JSON metadata fields,
  * optional `public_structure_only=True` mode replacing free-text fields with
    stable content hashes.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import sqlite3
from pathlib import Path
from typing import Any, Optional

_SECRET_KEY_FRAGMENTS = (
    "token",
    "email",
    "wallet",
    "password",
    "passwd",
    "secret",
    "session",
    "auth",
    "api_key",
    "apikey",
    "bearer",
    "private_key",
)

_ID_HASH_COLUMNS = ("accountId", "agentId", "botId", "contenderId")
_FREE_TEXT_COLUMNS = ("name", "reason", "invalidIf", "sourceUrl", "modelLabel", "disqualifiedReason")
_JSON_COLUMNS = ("metadataJson", "evidenceJson", "configJson", "metricsJson", "equityCurveJson")

DATASETS: dict[str, dict[str, Any]] = {
    "paper_accounts": {
        "table": "PaperAccount",
        "time_col": "createdAt",
        "account_col": "accountId",
        "market_col": None,
        "description": "Simulation-only forward paper-trading accounts.",
    },
    "paper_positions": {
        "table": "PaperPosition",
        "time_col": "updatedAt",
        "account_col": "accountId",
        "market_col": "market",
        "description": "Open simulated paper positions across equity/crypto/fx/polymarket.",
    },
    "paper_orders": {
        "table": "PaperOrder",
        "time_col": "createdAt",
        "account_col": "accountId",
        "market_col": "market",
        "description": "Simulated paper order history.",
    },
    "paper_fills": {
        "table": "PaperFill",
        "time_col": "createdAt",
        "account_col": "accountId",
        "market_col": "market",
        "description": "Executed paper fills with realized PnL.",
    },
    "paper_settlements": {
        "table": "PaperSettlement",
        "time_col": "settledAt",
        "account_col": "accountId",
        "market_col": "market",
        "description": "Resolved prediction-market / expiry settlements.",
    },
    "shootout_runs": {
        "table": "ShootoutRun",
        "time_col": "createdAt",
        "account_col": None,
        "market_col": "market",
        "description": "Multi-model trading shootout runs.",
    },
    "shootout_results": {
        "table": "ShootoutContenderResult",
        "time_col": "createdAt",
        "account_col": "accountId",
        "market_col": None,
        "description": "Per-contender shootout rankings, financial metrics, and inference costs.",
    },
    "signal_predictions": {
        "table": "SignalPrediction",
        "time_col": "createdAt",
        "account_col": None,
        "market_col": "market",
        "description": "Structured predictions extracted from theses/journals/bot signals.",
    },
    "signal_quality_scores": {
        "table": "SignalQualityScore",
        "time_col": "createdAt",
        "account_col": None,
        "market_col": None,
        "description": "5-dimension heuristic signal quality scores.",
    },
    "bot_contributions": {
        "table": "BotContributionLedger",
        "time_col": "createdAt",
        "account_col": None,
        "market_col": None,
        "description": "Idempotent bot contribution/reputation ledger entries.",
    },
}


def _default_db_path() -> str:
    override = os.environ.get("PAPER_DB_PATH")
    if override:
        return os.path.abspath(override)
    try:
        from ..persistence import default_db_path

        return default_db_path()
    except Exception:  # noqa: BLE001
        return str(Path.home() / ".black-eclipse" / "agent-memory.db")


def stable_hash(value: Any, *, salt: str = "eclipse-research-v1", length: int = 16) -> str:
    raw = f"{salt}:{value}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:length]


def redact_secrets(value: Any) -> Any:
    """Recursively redact sensitive keys from nested dicts/lists."""
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            kl = str(k).lower()
            if any(frag in kl for frag in _SECRET_KEY_FRAGMENTS):
                out[k] = "[REDACTED]"
            else:
                out[k] = redact_secrets(v)
        return out
    if isinstance(value, list):
        return [redact_secrets(item) for item in value]
    return value


def _sanitize_row(
    row: dict[str, Any],
    *,
    anonymize: bool,
    public_structure_only: bool,
    salt: str,
) -> dict[str, Any]:
    out = dict(row)
    for col in _JSON_COLUMNS:
        if col in out and isinstance(out[col], str) and out[col].strip():
            try:
                parsed = json.loads(out[col])
                out[col] = json.dumps(redact_secrets(parsed), sort_keys=True, ensure_ascii=False)
            except ValueError:
                pass
    if anonymize:
        for col in _ID_HASH_COLUMNS:
            if col in out and out[col] not in (None, ""):
                out[f"{col}Hash"] = stable_hash(out[col], salt=salt)
                out[col] = f"anon_{out[f'{col}Hash'][:10]}"
        if "name" in out and out["name"] not in (None, ""):
            out["name"] = f"acct_{stable_hash(out['name'], salt=salt, length=10)}"
    if public_structure_only:
        for col in _FREE_TEXT_COLUMNS:
            if col in out and out[col] not in (None, ""):
                out[col] = f"sha256:{stable_hash(out[col], salt=salt, length=16)}"
    return out


def list_datasets() -> list[dict[str, Any]]:
    return [
        {"name": name, "table": spec["table"], "description": spec["description"]}
        for name, spec in sorted(DATASETS.items())
    ]


def dataset_schema(dataset_name: str, *, db_path: Optional[str] = None) -> dict[str, Any]:
    if dataset_name not in DATASETS:
        raise ValueError(f"unknown dataset {dataset_name!r}")
    spec = DATASETS[dataset_name]
    path = str(db_path or _default_db_path())
    properties: dict[str, Any] = {}
    if os.path.exists(path):
        db = sqlite3.connect(path)
        try:
            rows = db.execute(f"PRAGMA table_info({spec['table']})").fetchall()
            for col in rows:
                col_name = col[1]
                col_type = str(col[2] or "").upper()
                if "INT" in col_type:
                    jtype = "integer"
                elif "REAL" in col_type or "FLOAT" in col_type or "NUM" in col_type:
                    jtype = "number"
                else:
                    jtype = "string"
                properties[col_name] = {"type": [jtype, "null"]}
        finally:
            db.close()
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": dataset_name,
        "description": spec["description"],
        "type": "object",
        "properties": properties,
    }


def export_dataset(
    dataset_name: str,
    *,
    db_path: Optional[str] = None,
    start_at: Optional[str] = None,
    end_at: Optional[str] = None,
    market: Optional[str] = None,
    account_ids: Optional[list[str]] = None,
    anonymize: bool = True,
    public_structure_only: bool = False,
    limit: int = 5000,
    salt: str = "eclipse-research-v1",
) -> dict[str, Any]:
    if dataset_name not in DATASETS:
        raise ValueError(f"unknown dataset {dataset_name!r}")
    spec = DATASETS[dataset_name]
    path = str(db_path or _default_db_path())
    if not os.path.exists(path):
        return {
            "dataset": dataset_name,
            "count": 0,
            "anonymized": anonymize,
            "publicStructureOnly": public_structure_only,
            "columns": [],
            "rows": [],
        }

    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    try:
        exists = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            (spec["table"],),
        ).fetchone()
        if exists is None:
            return {
                "dataset": dataset_name,
                "count": 0,
                "anonymized": anonymize,
                "publicStructureOnly": public_structure_only,
                "columns": [],
                "rows": [],
            }
        table_cols = {r["name"] for r in db.execute(f"PRAGMA table_info({spec['table']})").fetchall()}
        clauses: list[str] = []
        params: list[Any] = []
        time_col = spec["time_col"]
        if start_at and time_col in table_cols:
            clauses.append(f"{time_col} >= ?")
            params.append(start_at)
        if end_at and time_col in table_cols:
            clauses.append(f"{time_col} <= ?")
            params.append(end_at)
        market_col = spec["market_col"]
        if market and market_col and market_col in table_cols:
            clauses.append(f"LOWER({market_col}) = LOWER(?)")
            params.append(market.strip())
        account_col = spec["account_col"]
        if account_ids and account_col and account_col in table_cols:
            clean_ids = [str(a).strip() for a in account_ids if str(a).strip()]
            if clean_ids:
                placeholders = ",".join("?" for _ in clean_ids)
                clauses.append(f"{account_col} IN ({placeholders})")
                params.extend(clean_ids)

        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        order = f" ORDER BY {time_col} ASC" if time_col in table_cols else ""
        params.append(max(1, min(int(limit), 50_000)))
        raw_rows = db.execute(
            f"SELECT * FROM {spec['table']}{where}{order} LIMIT ?",
            params,
        ).fetchall()
    finally:
        db.close()

    rows = [
        _sanitize_row(
            dict(r),
            anonymize=anonymize,
            public_structure_only=public_structure_only,
            salt=salt,
        )
        for r in raw_rows
    ]
    columns = list(rows[0].keys()) if rows else []
    return {
        "dataset": dataset_name,
        "count": len(rows),
        "anonymized": anonymize,
        "publicStructureOnly": public_structure_only,
        "columns": columns,
        "rows": rows,
    }


def export_dataset_csv(dataset_name: str, **kwargs: Any) -> str:
    payload = export_dataset(dataset_name, **kwargs)
    buf = io.StringIO()
    cols = payload["columns"]
    if not cols:
        return ""
    writer = csv.DictWriter(buf, fieldnames=cols)
    writer.writeheader()
    writer.writerows(payload["rows"])
    return buf.getvalue()


def export_bundle_to_dir(
    output_dir: str | Path,
    *,
    db_path: Optional[str] = None,
    datasets: Optional[list[str]] = None,
    **filters: Any,
) -> dict[str, Any]:
    out_root = Path(output_dir)
    out_root.mkdir(parents=True, exist_ok=True)
    schemas_dir = out_root / "schemas"
    schemas_dir.mkdir(exist_ok=True)

    selected = datasets or sorted(DATASETS.keys())
    manifest: dict[str, Any] = {"datasets": {}, "outputDir": str(out_root)}
    for name in selected:
        csv_text = export_dataset_csv(name, db_path=db_path, **filters)
        payload = export_dataset(name, db_path=db_path, **filters)
        (out_root / f"{name}.csv").write_text(csv_text, encoding="utf-8")
        schema = dataset_schema(name, db_path=db_path)
        (schemas_dir / f"{name}.schema.json").write_text(
            json.dumps(schema, indent=2, sort_keys=True), encoding="utf-8"
        )
        manifest["datasets"][name] = {"count": payload["count"], "columns": payload["columns"]}
    (out_root / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8"
    )
    return manifest


__all__ = [
    "DATASETS",
    "dataset_schema",
    "export_bundle_to_dir",
    "export_dataset",
    "export_dataset_csv",
    "list_datasets",
    "redact_secrets",
    "stable_hash",
]
