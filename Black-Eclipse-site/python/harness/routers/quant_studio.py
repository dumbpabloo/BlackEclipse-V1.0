"""Strategy Studio routes: experiments, compare, diagnostics, Python SDK & local datasets.

Extracted from `routers/quant.py` to keep `quant.py` under the 1,200-line hard
ceiling (matching the `routers/stats.py` and `routers/factors.py` pattern).
"""

from __future__ import annotations

import asyncio
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..deps import require_operator, service
from ..quant.datasets import resolve_dataset
from ..quant.errors import QuantError
from ..quant.sdk_runtime import run_strategy_source

router = APIRouter()


def _store():
    store = getattr(service, "quant_store", None)
    if store is None:
        raise HTTPException(
            status_code=503,
            detail={"code": "QUANT_UNAVAILABLE", "message": "quant store unavailable"},
        )
    return store


def _market_gateway():
    return getattr(service, "market_gateway", None)


def _data_bridge():
    return getattr(service, "data_bridge", None)


def _http(exc: Exception) -> HTTPException:
    if isinstance(exc, QuantError):
        return HTTPException(status_code=422, detail=exc.to_dict())
    return HTTPException(status_code=500, detail={"code": "QUANT_ERROR", "message": str(exc)})


def stamp_any_source(result: Any, source: Optional[dict[str, Any]]) -> None:
    from ..quant.custom_source import stamp_provenance
    from ..quant.local_datasets import is_local_data_source, stamp_local_provenance

    if is_local_data_source(source):
        stamp_local_provenance(result, source)
    else:
        stamp_provenance(result, source)


def dataset_rows(dataset: Any) -> dict[str, list[dict[str, Any]]]:
    return {
        symbol: [
            {"timestamp": s.timestamps[i], "open": float(s.open[i]), "high": float(s.high[i]),
             "low": float(s.low[i]), "close": float(s.close[i]), "volume": float(s.volume[i])}
            for i in range(s.length)
        ]
        for symbol, s in dataset.series.items()
    }


async def run_saved_python_backtest(
    store: Any,
    record: dict[str, Any],
    body: Any,
) -> dict[str, Any]:
    py_spec = record.get("spec") or {}
    py_symbols = [
        str(s).upper()
        for s in (body.symbols or (py_spec.get("universe") or {}).get("symbols") or [])
    ]
    if not py_symbols:
        raise HTTPException(status_code=400, detail={"code": "SDK_NO_SYMBOLS", "message": "symbols required"})
    py_interval = str((py_spec.get("timeframes") or {}).get("primary") or "1d")
    py_source = (
        body.dataSource.model_dump(exclude_none=True)
        if body.dataSource is not None
        else (py_spec.get("metadata") or {}).get("dataSource")
    )
    dataset = await resolve_dataset(
        _market_gateway(), py_symbols, primary=py_interval,
        start=body.start, end=body.end, data_source=py_source,
        bridge=_data_bridge(), store=getattr(store, "_store", store),
    )
    rows = dataset_rows(dataset)
    result, err = await asyncio.to_thread(
        run_strategy_source, record["sourceCode"], rows,
        symbols=py_symbols, interval=py_interval,
        initial_capital=body.initialCapital, risk_free_rate=body.riskFreeRate,
        random_seed=body.randomSeed, params=py_spec.get("params") or {},
        strategy_id=record["id"],
    )
    if err is not None:
        raise HTTPException(status_code=422, detail=err)
    stamp_any_source(result, py_source)
    exp_id = None
    if body.save:
        exp_id = store.save_experiment(
            result, strategy_id=record["id"],
            strategy_version=record.get("version"), kind="python_backtest",
        )
    payload = result.to_dict(include_series=True)
    payload["experimentId"] = exp_id
    return payload


# ── Experiments & comparison ─────────────────────────────────────────────────

@router.get("/quant/experiments")
async def list_experiments(strategyId: Optional[str] = None, limit: int = 50,
                           _: bool = Depends(require_operator)) -> dict:
    return {"experiments": _store().list_experiments(strategy_id=strategyId, limit=limit)}


@router.get("/quant/experiments/{experiment_id}")
async def get_experiment(experiment_id: str, artifact: bool = False,
                         _: bool = Depends(require_operator)) -> dict:
    try:
        return _store().get_experiment(experiment_id, with_artifact=artifact)
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


@router.get("/quant/experiments/{experiment_id}/diagnose")
async def diagnose_experiment_route(
    experiment_id: str, _: bool = Depends(require_operator)
) -> dict:
    try:
        from ..quant.diagnostics import diagnose_experiment_data

        store = _store()
        experiment = store.get_experiment(experiment_id, with_artifact=False)
        try:
            artifact = store.read_artifact(experiment_id)
        except Exception:  # noqa: BLE001
            artifact = None
        return diagnose_experiment_data(experiment, artifact)
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


@router.get("/quant/experiments/{experiment_id}/artifact")
async def get_artifact(experiment_id: str, _: bool = Depends(require_operator)) -> dict:
    try:
        return _store().read_artifact(experiment_id)
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


@router.delete("/quant/experiments/{experiment_id}")
async def delete_experiment(experiment_id: str, _: bool = Depends(require_operator)) -> dict:
    try:
        _store().delete_experiment(experiment_id)
        return {"deleted": True, "experimentId": experiment_id}
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


class CompareBody(BaseModel):
    experimentIds: list[str] = Field(default_factory=list)


@router.post("/quant/compare")
async def compare(body: CompareBody, _: bool = Depends(require_operator)) -> dict:
    try:
        from ..quant.advanced_tools import _comparability_warnings

        comparison = _store().compare_experiments(body.experimentIds)
        comparison["comparability"] = _comparability_warnings(comparison["experiments"])
        return comparison
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


# ── Saved Python SDK strategies ──────────────────────────────────────────────

class SavePythonStrategyBody(BaseModel):
    strategyId: str
    name: Optional[str] = None
    version: str = "1.0.0"
    description: Optional[str] = None
    sourceCode: str
    assetClass: str = "equity"
    symbols: list[str] = Field(default_factory=list)
    interval: str = "1d"
    params: dict[str, Any] = Field(default_factory=dict)
    dataSource: Optional[dict[str, Any]] = None
    strictLint: bool = True
    force: bool = False


@router.post("/quant/strategies/python")
async def save_python_strategy_route(
    body: SavePythonStrategyBody, _: bool = Depends(require_operator)
) -> dict:
    try:
        from ..quant.lookahead_lint import lint_strategy_source, render_findings

        findings = lint_strategy_source(body.sourceCode)
        if findings and body.strictLint:
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "LOOKAHEAD_LINT",
                    "message": render_findings(findings),
                    "findings": [f.to_dict() for f in findings],
                },
            )
        saved = _store().save_python_strategy(
            strategy_id=body.strategyId.strip(),
            name=(body.name or body.strategyId).strip(),
            source_code=body.sourceCode,
            version=body.version,
            description=body.description,
            asset_class=body.assetClass,
            symbols=body.symbols,
            interval=body.interval,
            params=body.params,
            data_source=body.dataSource,
            force=body.force,
        )
        return {"strategy": saved, "lintFindings": [f.to_dict() for f in findings]}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


# ── Local CSV/Parquet research datasets ──────────────────────────────────────

class RegisterLocalDatasetBody(BaseModel):
    symbol: str
    interval: str = "1d"
    name: Optional[str] = None
    filename: Optional[str] = None
    csvText: Optional[str] = None
    attachment: Optional[str] = None
    path: Optional[str] = None
    sessionId: Optional[str] = None


@router.get("/quant/datasets/local")
async def list_local_datasets_route(limit: int = 50, _: bool = Depends(require_operator)) -> dict:
    try:
        from ..quant.dataset_store import DatasetStore
        from ..quant.local_datasets import datasets_root

        store = _store()
        agent_store = getattr(store, "_store", store)
        ds_store = DatasetStore(agent_store, artifact_root=str(datasets_root()))
        return {"datasets": ds_store.list_datasets(limit=limit)}
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


@router.post("/quant/datasets/register")
async def register_local_dataset_route(
    body: RegisterLocalDatasetBody, _: bool = Depends(require_operator)
) -> dict:
    try:
        from ..quant.local_datasets import datasets_root, register_local_dataset

        target_path = body.path
        if body.csvText:
            safe_name = re.sub(
                r"[^A-Za-z0-9._-]+", "_", body.filename or f"{body.symbol}_{body.interval}.csv"
            )
            if not safe_name.lower().endswith((".csv", ".tsv")):
                safe_name += ".csv"
            dest = datasets_root() / safe_name
            dest.write_text(body.csvText, encoding="utf-8")
            target_path = safe_name

        store = _store()
        agent_store = getattr(store, "_store", store)
        return register_local_dataset(
            agent_store,
            symbol=body.symbol,
            interval=body.interval,
            attachment=body.attachment,
            path=target_path,
            name=body.name,
            session_id=body.sessionId,
        )
    except Exception as exc:  # noqa: BLE001
        raise _http(exc) from exc


__all__ = ["dataset_rows", "router", "run_saved_python_backtest", "stamp_any_source"]
