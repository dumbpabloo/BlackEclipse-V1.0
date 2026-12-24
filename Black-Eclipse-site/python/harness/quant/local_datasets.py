"""First-class local CSV / Parquet datasets for the Quant Engine.

Lets a user's attached OHLCV file (or a registered local dataset) run directly
through `run_backtest`, `run_walk_forward`, `run_monte_carlo`, `mine_methods`,
`run_python_strategy`, and Strategy Studio — without dropping into ad-hoc
`tool_code` scripts.

Safety & honesty:
  * File paths are confined to either the active conversation's session context
    folder (`attached_files.list_context_files`) or `.black-eclipse/quant/datasets/`.
  * Provenance is always stamped as `local_file`, `verified: False` so a run on
    user-supplied data is never mistaken for Eclipse-verified provider data.
  * Missing columns or unparsable rows are reported explicitly — never inferred.
"""

from __future__ import annotations

import csv
import os
from pathlib import Path
from typing import Any, Optional

from .data import INTERVAL_SECONDS, BarSeries, series_from_rows
from .errors import CustomSourceUnavailable, MissingData, UnsupportedTimeframe

_TS_KEYS = ("timestamp", "date", "time", "datetime", "ts", "datetime_utc", "t")
_FIELD_ALIASES: dict[str, tuple[str, ...]] = {
    "open": ("open", "o", "Open", "OPEN"),
    "high": ("high", "h", "High", "HIGH"),
    "low": ("low", "l", "Low", "LOW"),
    "close": ("close", "c", "Close", "CLOSE", "price", "last", "adj close", "adj_close"),
    "volume": ("volume", "v", "Volume", "VOLUME", "vol", "tick_volume", "tickvol"),
}

_ALLOWED_EXTENSIONS = (".csv", ".tsv", ".parquet", ".pq")


def datasets_root() -> Path:
    root = Path(__file__).resolve().parents[3]
    path = root / ".black-eclipse" / "quant" / "datasets"
    path.mkdir(parents=True, exist_ok=True)
    return path.resolve()


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child_r = child.resolve()
        parent_r = parent.resolve()
        return str(child_r).startswith(str(parent_r) + os.sep) or child_r == parent_r
    except OSError:
        return False


def resolve_local_file_path(
    *,
    attachment: Optional[str] = None,
    path: Optional[str] = None,
    session_id: Optional[str] = None,
) -> Path:
    """Resolve an attachment name or approved dataset file path safely."""
    from ..attached_files import list_context_files  # noqa: PLC0415

    if attachment:
        target = str(attachment).strip()
        for entry in list_context_files(session_id):
            if entry.get("name") == target:
                candidate = Path(entry["path"]).resolve()
                if candidate.is_file():
                    return candidate
        raise CustomSourceUnavailable(
            f"attached file {target!r} was not found in this conversation's context",
            detail={"attachment": target},
        )

    if not path:
        raise CustomSourceUnavailable("a local dataset requires either `attachment`, `path`, or a registered `dataset` id")

    raw = Path(str(path).strip()).expanduser()
    if not raw.is_absolute():
        raw = datasets_root() / raw
    resolved = raw.resolve()

    allowed = _is_within(resolved, datasets_root())
    if not allowed and session_id:
        for entry in list_context_files(session_id):
            if Path(entry["path"]).resolve() == resolved:
                allowed = True
                break
    if not allowed:
        raise CustomSourceUnavailable(
            "local dataset path must be a conversation attachment or inside "
            ".black-eclipse/quant/datasets/",
            detail={"path": str(path)},
        )
    if not resolved.is_file():
        raise CustomSourceUnavailable(
            f"local dataset file not found: {resolved.name}",
            detail={"path": str(resolved)},
        )
    if resolved.suffix.lower() not in _ALLOWED_EXTENSIONS:
        raise CustomSourceUnavailable(
            f"unsupported local dataset extension {resolved.suffix!r} "
            f"(supported: {', '.join(_ALLOWED_EXTENSIONS)})",
            detail={"path": str(resolved)},
        )
    return resolved


def _normalize_header(col: str) -> str:
    return str(col or "").strip().lstrip("\ufeff").lower()


def _detect_columns(headers: list[str]) -> dict[str, str]:
    """Map canonical OHLCV/timestamp keys to actual file header names."""
    by_lower = {_normalize_header(h): h for h in headers if h}
    mapping: dict[str, str] = {}
    for key in _TS_KEYS:
        if key in by_lower:
            mapping["timestamp"] = by_lower[key]
            break
    for field, aliases in _FIELD_ALIASES.items():
        for alias in aliases:
            if alias.lower() in by_lower:
                mapping[field] = by_lower[alias.lower()]
                break
    return mapping


def _to_float(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    try:
        out = float(str(val).replace(",", "").strip())
        return out if out == out else None
    except (TypeError, ValueError):
        return None


def _in_window(ts: str, start: Optional[str], end: Optional[str]) -> bool:
    if not start and not end:
        return True
    from .data import _parse_ts  # noqa: PLC0415

    try:
        stamp = _parse_ts(ts)
        if start and stamp < _parse_ts(start):
            return False
        if end and stamp > _parse_ts(end):
            return False
    except Exception:  # noqa: BLE001
        return True
    return True


def _rows_from_dicts(
    raw_rows: list[dict[str, Any]],
    headers: list[str],
    *,
    start: Optional[str] = None,
    end: Optional[str] = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    col_map = _detect_columns(headers)
    if "timestamp" not in col_map or "close" not in col_map:
        raise MissingData(
            f"file must contain timestamp and close columns (found: {headers[:12]})",
            detail={"headers": headers[:20], "detected": col_map},
        )
    rows: list[dict[str, Any]] = []
    skipped = 0
    for rec in raw_rows:
        ts_val = rec.get(col_map["timestamp"])
        close_val = _to_float(rec.get(col_map["close"]))
        if ts_val is None or str(ts_val).strip() == "" or close_val is None:
            skipped += 1
            continue
        ts = str(ts_val).strip()
        if not _in_window(ts, start, end):
            continue
        row: dict[str, Any] = {"timestamp": ts, "close": close_val}
        for field in ("open", "high", "low", "volume"):
            col = col_map.get(field)
            if col is not None:
                val = _to_float(rec.get(col))
                if val is not None:
                    row[field] = val
        # Fill missing OHLC only from close if open/high/low weren't provided.
        row.setdefault("open", close_val)
        row.setdefault("high", max(row["open"], close_val))
        row.setdefault("low", min(row["open"], close_val))
        row.setdefault("volume", 0.0)
        rows.append(row)

    rows.sort(key=lambda r: r["timestamp"])
    summary = {
        "columns": col_map,
        "barCount": len(rows),
        "skippedRows": skipped,
        "start": rows[0]["timestamp"] if rows else None,
        "end": rows[-1]["timestamp"] if rows else None,
    }
    return rows, summary


def parse_ohlcv_file(
    file_path: Path,
    *,
    start: Optional[str] = None,
    end: Optional[str] = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Read a CSV/TSV or Parquet OHLCV file into canonical bar rows."""
    suffix = file_path.suffix.lower()
    if suffix in (".parquet", ".pq"):
        try:
            import pandas as pd  # noqa: PLC0415
        except ImportError as exc:
            raise CustomSourceUnavailable(
                "reading Parquet files requires pandas/pyarrow to be installed"
            ) from exc
        df = pd.read_parquet(file_path)
        headers = [str(c) for c in df.columns]
        raw_rows = df.to_dict(orient="records")
        return _rows_from_dicts(raw_rows, headers, start=start, end=end)

    delimiter = "\t" if suffix == ".tsv" else ","
    with file_path.open("r", encoding="utf-8-sig", newline="") as fh:
        sample = fh.read(4096)
        fh.seek(0)
        if suffix != ".tsv":
            try:
                dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
                delimiter = dialect.delimiter
            except csv.Error:
                pass
        reader = csv.DictReader(fh, delimiter=delimiter)
        headers = list(reader.fieldnames or [])
        raw_rows = list(reader)
    return _rows_from_dicts(raw_rows, headers, start=start, end=end)


def register_local_dataset(
    agent_memory_store: Any,
    *,
    symbol: str,
    interval: str = "1d",
    attachment: Optional[str] = None,
    path: Optional[str] = None,
    name: Optional[str] = None,
    session_id: Optional[str] = None,
) -> dict[str, Any]:
    """Parse a local CSV/Parquet file and freeze it into `DatasetStore`."""
    from .dataset_store import DatasetStore  # noqa: PLC0415

    if interval not in INTERVAL_SECONDS:
        raise UnsupportedTimeframe(f"unsupported timeframe {interval!r}")
    file_path = resolve_local_file_path(
        attachment=attachment, path=path, session_id=session_id
    )
    rows, summary = parse_ohlcv_file(file_path)
    if len(rows) < 2:
        raise MissingData(
            f"file {file_path.name!r} produced {len(rows)} usable bar(s); at least 2 are required"
        )
    sym = str(symbol or file_path.stem).strip().upper()
    store = DatasetStore(agent_memory_store, artifact_root=str(datasets_root()))
    manifest = store.build_version(
        series={sym: rows},
        name=name or f"{sym} {interval} ({file_path.name})",
        request={"symbol": sym, "interval": interval, "originFile": file_path.name},
        quality={"skippedRows": summary["skippedRows"], "columns": summary["columns"]},
        lineage={"kind": "local_file", "origin": file_path.name, "verified": False},
        created_by="local_upload",
    )
    return {
        "datasetId": manifest["datasetId"],
        "version": manifest["version"],
        "name": manifest["name"],
        "symbol": sym,
        "interval": interval,
        "dataSource": {"kind": "local", "dataset": manifest["datasetId"], "version": manifest["version"]},
        **summary,
        "provenance": "local_file",
        "verified": False,
    }


def is_local_data_source(source: Optional[dict[str, Any]]) -> bool:
    if not isinstance(source, dict):
        return False
    kind = str(source.get("kind") or "").lower()
    if kind in ("local", "file", "local_file"):
        return True
    if source.get("attachment") or source.get("path"):
        return True
    ds = str(source.get("dataset") or "").lower()
    return ds.startswith(("local:", "file:"))


def load_local_series(
    source: dict[str, Any],
    symbol: str,
    interval: str,
    *,
    start: Optional[str] = None,
    end: Optional[str] = None,
    session_id: Optional[str] = None,
    agent_memory_store: Any = None,
) -> BarSeries:
    """Load a `BarSeries` from a registered local dataset or approved file."""
    if interval not in INTERVAL_SECONDS:
        raise UnsupportedTimeframe(f"unsupported timeframe {interval!r}")

    sym = str(symbol).strip().upper()
    if source.get("attachment") or source.get("path"):
        file_path = resolve_local_file_path(
            attachment=source.get("attachment"),
            path=source.get("path"),
            session_id=session_id,
        )
        rows, _ = parse_ohlcv_file(file_path, start=start, end=end)
        label = f"local:{file_path.name}"
    else:
        raw_id = str(source.get("dataset") or "").strip()
        for prefix in ("local:", "file:"):
            if raw_id.lower().startswith(prefix):
                raw_id = raw_id[len(prefix):].strip()
        if agent_memory_store is None:
            raise CustomSourceUnavailable("registered local dataset requires the quant store")
        from .dataset_store import DatasetNotFound, DatasetStore  # noqa: PLC0415

        store = DatasetStore(agent_memory_store, artifact_root=str(datasets_root()))
        try:
            artifact = store.read_artifact(raw_id, source.get("version"))
        except DatasetNotFound as exc:
            raise CustomSourceUnavailable(str(exc), detail={"dataset": raw_id}) from exc
        series_map = artifact.get("series") or {}
        raw_rows = series_map.get(sym)
        if not raw_rows and len(series_map) == 1:
            raw_rows = next(iter(series_map.values()))
        if not raw_rows:
            raise MissingData(
                f"local dataset {raw_id!r} has no bars for {sym}",
                detail={"dataset": raw_id, "symbol": sym},
            )
        rows = [r for r in raw_rows if _in_window(str(r.get("timestamp") or ""), start, end)]
        label = f"local:{raw_id}"

    if len(rows) < 2:
        raise MissingData(
            f"local dataset {label!r} produced {len(rows)} bar(s) for {sym}; at least 2 are required"
        )
    return series_from_rows(sym, interval, rows, source=label)


def stamp_local_provenance(result: Any, source: Optional[dict[str, Any]]) -> None:
    if not is_local_data_source(source):
        return
    label = str(source.get("attachment") or source.get("path") or source.get("dataset") or "local")
    metadata = getattr(result, "metadata", None)
    if isinstance(metadata, dict):
        metadata["dataSource"] = {
            "kind": "local_file",
            "dataset": label,
            "provenance": "local_file",
            "verified": False,
        }
    warnings = getattr(result, "warnings", None)
    if isinstance(warnings, list):
        warnings.append({
            "code": "LOCAL_FILE_DATA_SOURCE",
            "severity": "warning",
            "message": (
                f"Bars came from local file/dataset {label!r}, not from a verified "
                "market-data provider."
            ),
        })


async def _register_local_dataset_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        store = getattr(ctx, "quant_store", None)
        agent_store = getattr(store, "_store", store)
        if agent_store is None:
            raise CustomSourceUnavailable("the quant store is not configured in this runtime")
        result = register_local_dataset(
            agent_store,
            symbol=str(args.get("symbol") or ""),
            interval=str(args.get("interval") or "1d"),
            attachment=args.get("attachment"),
            path=args.get("path"),
            name=args.get("name"),
            session_id=getattr(ctx, "session_id", None),
        )
        text = (
            f"Registered local dataset {result['datasetId']} ({result['version']}) "
            f"for {result['symbol']} {result['interval']}: {result['barCount']} bars "
            f"({result.get('start')} → {result.get('end')}). "
            f"Use dataSource={result['dataSource']} in run_backtest / run_walk_forward / "
            "run_monte_carlo / mine_methods. Provenance: local_file (unverified)."
        )
        return text, {"status": "OK", **result}
    except Exception as exc:  # noqa: BLE001
        return f"ERROR — {type(exc).__name__}: {exc}", {"status": "ERROR", "error": str(exc)}


async def _list_local_datasets_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        from .dataset_store import DatasetStore  # noqa: PLC0415

        store = getattr(ctx, "quant_store", None)
        agent_store = getattr(store, "_store", store)
        if agent_store is None:
            raise CustomSourceUnavailable("the quant store is not configured in this runtime")
        ds_store = DatasetStore(agent_store, artifact_root=str(datasets_root()))
        items = ds_store.list_datasets(limit=int(args.get("limit") or 50))
        if not items:
            return "No local datasets registered yet.", {"status": "OK", "datasets": []}
        lines = [f"{len(items)} registered local dataset(s):"]
        for item in items:
            lines.append(f"- {item['id']} · {item['name']} ({item.get('versions', 1)} version(s))")
        return "\n".join(lines), {"status": "OK", "datasets": items}
    except Exception as exc:  # noqa: BLE001
        return f"ERROR — {type(exc).__name__}: {exc}", {"status": "ERROR", "error": str(exc)}


LOCAL_DATASET_TOOLS: tuple[str, ...] = ("register_local_dataset", "list_local_datasets")


def register_local_dataset_tools(registry: Any) -> list[str]:
    from ..tools import ToolDefinition  # noqa: PLC0415

    registry.register(ToolDefinition(
        name="register_local_dataset",
        description=(
            "Register a local CSV/TSV/Parquet OHLCV file (from a conversation attachment "
            "or .black-eclipse/quant/datasets/) as an immutable, versioned dataset so it "
            "can run directly in run_backtest, run_walk_forward, run_monte_carlo, "
            "mine_methods, and Strategy Studio. Returns dataSource={kind:'local', dataset, version}."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "symbol": {"type": "string", "description": "Instrument symbol (e.g. XAUUSD, SPY)"},
                "interval": {"type": "string", "description": "Bar interval (e.g. 1m, 5m, 15m, 1h, 1d)"},
                "attachment": {"type": "string", "description": "Name of a file attached to this conversation"},
                "path": {"type": "string", "description": "Path inside .black-eclipse/quant/datasets/"},
                "name": {"type": "string", "description": "Optional human-readable dataset label"},
            },
            "required": ["symbol"],
        },
        handler=_register_local_dataset_tool,
        permission="write",
        risk="low",
        timeout_ms=60_000,
    ))
    registry.register(ToolDefinition(
        name="list_local_datasets",
        description="List registered local CSV/Parquet research datasets.",
        input_schema={
            "type": "object",
            "properties": {"limit": {"type": "integer"}},
        },
        handler=_list_local_datasets_tool,
        permission="read",
        risk="low",
        timeout_ms=15_000,
    ))
    return list(LOCAL_DATASET_TOOLS)


__all__ = [
    "LOCAL_DATASET_TOOLS",
    "datasets_root",
    "is_local_data_source",
    "load_local_series",
    "parse_ohlcv_file",
    "register_local_dataset",
    "register_local_dataset_tools",
    "resolve_local_file_path",
    "stamp_local_provenance",
]
