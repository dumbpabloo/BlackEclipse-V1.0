"""Config-driven multi-model trading shootout over frozen historical data.

Runs 2+ model contenders side-by-side over identical time-gated market bars,
identical starting capital, and isolated `PaperAccount` ledgers. Enforces:
  * strict lookahead prevention (`TimeGatedMarketView` refuses future dates),
  * per-contender failure isolation (one crashing model never aborts the run),
  * deterministic disqualification (`max_position_pct`, `max_drawdown_pct`,
    opposite-side violation),
  * unified financial + inference-cost scorecard persisted on `agent-memory.db`.
"""

from __future__ import annotations

import inspect
import json
import math
import os
import sqlite3
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

from ..paper.store import PaperError, PaperLedger


class LookaheadError(ValueError):
    """Raised when a contender requests market data after the current bar."""


@dataclass(frozen=True)
class ShootoutConfig:
    name: str
    symbols: tuple[str, ...]
    market: str = "us"
    initial_cash: float = 100_000.0
    commission_rate: float = 0.001
    slippage_rate: float = 0.0005
    max_position_pct: float = 100.0
    max_drawdown_pct: float = 100.0
    allow_short: bool = False
    periods_per_year: float = 252.0


@dataclass
class ContenderSpec:
    contender_id: str
    model_label: str
    decide: Callable[..., Any]
    provider: str = "custom"


class TimeGatedMarketView:
    """Read-only market snapshot that strictly forbids peeking past `current_ts`."""

    def __init__(
        self,
        series_by_symbol: dict[str, list[dict[str, Any]]],
        current_ts: str,
    ) -> None:
        self._series = series_by_symbol
        self.current_ts = str(current_ts)

    @property
    def symbols(self) -> tuple[str, ...]:
        return tuple(sorted(self._series.keys()))

    def get_bar(self, symbol: str, ts: Optional[str] = None) -> Optional[dict[str, Any]]:
        target_ts = str(ts) if ts is not None else self.current_ts
        if target_ts > self.current_ts:
            raise LookaheadError(
                f"lookahead refused: requested {target_ts} > current bar {self.current_ts}"
            )
        sym = str(symbol or "").strip().upper()
        bars = self._series.get(sym, [])
        for bar in reversed(bars):
            if str(bar.get("ts")) == target_ts:
                return dict(bar)
        return None

    def get_price(self, symbol: str) -> Optional[float]:
        bar = self.get_bar(symbol)
        if bar is None:
            return None
        val = bar.get("close", bar.get("open"))
        return float(val) if val is not None else None

    def get_history(self, symbol: str, lookback: int = 20) -> list[dict[str, Any]]:
        sym = str(symbol or "").strip().upper()
        bars = [b for b in self._series.get(sym, []) if str(b.get("ts")) <= self.current_ts]
        return [dict(b) for b in bars[-max(1, int(lookback)):]]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _default_path() -> str:
    override = os.environ.get("SHOOTOUT_DB_PATH") or os.environ.get("PAPER_DB_PATH")
    if override:
        return os.path.abspath(override)
    try:
        from ..persistence import default_db_path

        return default_db_path()
    except Exception:  # noqa: BLE001
        return str(Path.home() / ".black-eclipse" / "agent-memory.db")


_SCHEMA = """
CREATE TABLE IF NOT EXISTS ShootoutRun (
  runId      TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  market     TEXT NOT NULL,
  configJson TEXT NOT NULL,
  barCount   INTEGER NOT NULL,
  status     TEXT NOT NULL,
  createdAt  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ShootoutContenderResult (
  resultId           TEXT PRIMARY KEY,
  runId              TEXT NOT NULL,
  contenderId        TEXT NOT NULL,
  modelLabel         TEXT NOT NULL,
  provider           TEXT NOT NULL,
  accountId          TEXT NOT NULL,
  status             TEXT NOT NULL,
  disqualifiedReason TEXT,
  rank               INTEGER NOT NULL,
  metricsJson        TEXT NOT NULL,
  equityCurveJson    TEXT NOT NULL,
  createdAt          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shootout_results_run
  ON ShootoutContenderResult(runId, rank);
"""


def compute_scorecard(
    *,
    initial_cash: float,
    equity_curve: list[float],
    fills: list[dict[str, Any]],
    periods_per_year: float = 252.0,
    tokens_input: int = 0,
    tokens_output: int = 0,
    cost_usd: float = 0.0,
    avg_latency_ms: float = 0.0,
    reconciled_ok: bool = True,
) -> dict[str, Any]:
    """Compute financial and inference-cost metrics for a shootout contender."""
    final_equity = equity_curve[-1] if equity_curve else initial_cash
    total_profit = final_equity - initial_cash
    total_return_pct = (total_profit / initial_cash * 100.0) if initial_cash > 0 else 0.0

    returns: list[float] = []
    for prev, curr in zip(equity_curve, equity_curve[1:]):
        if prev > 0:
            returns.append((curr - prev) / prev)

    peak = initial_cash
    max_dd = 0.0
    for eq in equity_curve:
        peak = max(peak, eq)
        if peak > 0:
            max_dd = max(max_dd, (peak - eq) / peak)
    max_dd_pct = max_dd * 100.0

    n = len(returns)
    mean_r = sum(returns) / n if n else 0.0
    var_r = sum((r - mean_r) ** 2 for r in returns) / (n - 1) if n > 1 else 0.0
    std_r = math.sqrt(max(0.0, var_r))
    downside = [r for r in returns if r < 0]
    down_std = (
        math.sqrt(sum(r * r for r in downside) / len(downside)) if downside else 0.0
    )

    ann_factor = math.sqrt(periods_per_year)
    sharpe = (mean_r / std_r * ann_factor) if std_r > 1e-12 else 0.0
    sortino = (mean_r / down_std * ann_factor) if down_std > 1e-12 else 0.0
    ann_return_pct = (
        ((final_equity / initial_cash) ** (periods_per_year / max(1, n)) - 1.0) * 100.0
        if initial_cash > 0 and final_equity > 0 and n > 0
        else 0.0
    )
    calmar = (ann_return_pct / max_dd_pct) if max_dd_pct > 1e-9 else 0.0

    closing_pnls = [float(f.get("realizedPnl") or 0.0) for f in fills if f.get("side") in ("sell", "cover")]
    wins = [p for p in closing_pnls if p > 0]
    losses = [abs(p) for p in closing_pnls if p < 0]
    win_rate_pct = (len(wins) / len(closing_pnls) * 100.0) if closing_pnls else 0.0
    profit_factor = (
        round(sum(wins) / sum(losses), 4)
        if losses and sum(losses) > 0
        else (float("inf") if wins else 0.0)
    )
    if not math.isfinite(profit_factor):
        profit_factor = None

    return_per_dollar = round(total_profit / cost_usd, 4) if cost_usd > 0 else None

    return {
        "initialCash": round(initial_cash, 4),
        "finalEquity": round(final_equity, 4),
        "totalProfit": round(total_profit, 4),
        "totalReturnPct": round(total_return_pct, 4),
        "annualizedReturnPct": round(ann_return_pct, 4),
        "volatilityPct": round(std_r * ann_factor * 100.0, 4),
        "maxDrawdownPct": round(max_dd_pct, 4),
        "sharpeRatio": round(sharpe, 4),
        "sortinoRatio": round(sortino, 4),
        "calmarRatio": round(calmar, 4),
        "tradeCount": len(fills),
        "closedTradeCount": len(closing_pnls),
        "winRatePct": round(win_rate_pct, 4),
        "profitFactor": profit_factor,
        "tokensInput": int(tokens_input),
        "tokensOutput": int(tokens_output),
        "costUsd": round(cost_usd, 6),
        "avgLatencyMs": round(avg_latency_ms, 2),
        "returnPerDollar": return_per_dollar,
        "reconciledOk": bool(reconciled_ok),
    }


class ShootoutStore:
    """SQLite persistence for multi-model shootout runs and ranked results."""

    def __init__(self, path: Optional[str] = None) -> None:
        self.path = str(path or _default_path())
        with self._connect() as db:
            db.executescript(_SCHEMA)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path, timeout=15.0)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("PRAGMA busy_timeout = 15000")
        try:
            yield db
        finally:
            db.close()

    def save_run(self, run_payload: dict[str, Any]) -> None:
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                db.execute(
                    "INSERT INTO ShootoutRun (runId,name,market,configJson,barCount,status,createdAt) "
                    "VALUES (?,?,?,?,?,?,?)",
                    (
                        run_payload["runId"],
                        run_payload["name"],
                        run_payload["market"],
                        json.dumps(run_payload["config"], sort_keys=True),
                        int(run_payload["barCount"]),
                        run_payload["status"],
                        run_payload["createdAt"],
                    ),
                )
                for item in run_payload["results"]:
                    db.execute(
                        "INSERT INTO ShootoutContenderResult "
                        "(resultId,runId,contenderId,modelLabel,provider,accountId,status,"
                        "disqualifiedReason,rank,metricsJson,equityCurveJson,createdAt) "
                        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                        (
                            _new_id("sres"),
                            run_payload["runId"],
                            item["contenderId"],
                            item["modelLabel"],
                            item["provider"],
                            item["accountId"],
                            item["status"],
                            item.get("disqualifiedReason"),
                            int(item["rank"]),
                            json.dumps(item["metrics"], sort_keys=True),
                            json.dumps(item["equityCurve"]),
                            run_payload["createdAt"],
                        ),
                    )
                db.commit()
            except Exception:
                db.rollback()
                raise

    def list_runs(self, limit: int = 25) -> list[dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT * FROM ShootoutRun ORDER BY createdAt DESC LIMIT ?",
                (max(1, min(int(limit), 200)),),
            ).fetchall()
            return [
                {
                    "runId": r["runId"],
                    "name": r["name"],
                    "market": r["market"],
                    "config": json.loads(r["configJson"]),
                    "barCount": int(r["barCount"]),
                    "status": r["status"],
                    "createdAt": r["createdAt"],
                }
                for r in rows
            ]

    def get_run(self, run_id: str) -> Optional[dict[str, Any]]:
        with self._connect() as db:
            run = db.execute("SELECT * FROM ShootoutRun WHERE runId=?", (run_id,)).fetchone()
            if run is None:
                return None
            res_rows = db.execute(
                "SELECT * FROM ShootoutContenderResult WHERE runId=? ORDER BY rank ASC",
                (run_id,),
            ).fetchall()
            return {
                "runId": run["runId"],
                "name": run["name"],
                "market": run["market"],
                "config": json.loads(run["configJson"]),
                "barCount": int(run["barCount"]),
                "status": run["status"],
                "createdAt": run["createdAt"],
                "results": [
                    {
                        "resultId": r["resultId"],
                        "contenderId": r["contenderId"],
                        "modelLabel": r["modelLabel"],
                        "provider": r["provider"],
                        "accountId": r["accountId"],
                        "status": r["status"],
                        "disqualifiedReason": r["disqualifiedReason"],
                        "rank": int(r["rank"]),
                        "metrics": json.loads(r["metricsJson"]),
                        "equityCurve": json.loads(r["equityCurveJson"]),
                    }
                    for r in res_rows
                ],
            }


async def run_shootout(
    config: ShootoutConfig,
    series_by_symbol: dict[str, list[dict[str, Any]]],
    contenders: list[ContenderSpec],
    *,
    ledger: Optional[PaperLedger] = None,
    store: Optional[ShootoutStore] = None,
) -> dict[str, Any]:
    """Execute a multi-model trading shootout over frozen historical bars."""
    if not contenders:
        raise ValueError("at least one contender is required")
    normalized_series: dict[str, list[dict[str, Any]]] = {
        str(sym).strip().upper(): sorted(list(bars), key=lambda b: str(b.get("ts", "")))
        for sym, bars in series_by_symbol.items()
    }
    all_timestamps = sorted(
        {str(bar["ts"]) for bars in normalized_series.values() for bar in bars if "ts" in bar}
    )
    if not all_timestamps:
        raise ValueError("series_by_symbol contains no timestamped bars")

    paper = ledger or PaperLedger()
    shootout_store = store or ShootoutStore(paper.path)
    run_id = _new_id("shoot")
    results: list[dict[str, Any]] = []

    for contender in contenders:
        acct = paper.create_account(
            name=f"shootout:{config.name}:{contender.contender_id}",
            initial_cash=config.initial_cash,
        )
        aid = acct["accountId"]
        equity_curve = [float(config.initial_cash)]
        status = "COMPLETED"
        disqualified_reason: Optional[str] = None
        tokens_in = 0
        tokens_out = 0
        cost_usd = 0.0
        latencies: list[float] = []

        for ts in all_timestamps:
            if status != "COMPLETED":
                break
            view = TimeGatedMarketView(normalized_series, ts)
            state = paper.get_account(aid)
            t0 = time.perf_counter()
            try:
                raw_decision = contender.decide(view, state)
                if inspect.isawaitable(raw_decision):
                    raw_decision = await raw_decision
            except Exception as exc:  # noqa: BLE001 - isolate contender failure
                status = "FAILED"
                disqualified_reason = f"contender_error:{exc}"
                break
            latencies.append((time.perf_counter() - t0) * 1000.0)

            orders: list[dict[str, Any]]
            if isinstance(raw_decision, dict):
                orders = list(raw_decision.get("orders") or [])
                tokens_in += int(raw_decision.get("tokensInput") or 0)
                tokens_out += int(raw_decision.get("tokensOutput") or 0)
                cost_usd += float(raw_decision.get("costUsd") or 0.0)
            elif isinstance(raw_decision, list):
                orders = raw_decision
            else:
                orders = []

            for order in orders:
                sym = str(order.get("symbol") or "").strip().upper()
                side = str(order.get("side") or "").strip().lower()
                qty = float(order.get("quantity") or 0.0)
                if side == "short" and not config.allow_short:
                    status = "DISQUALIFIED"
                    disqualified_reason = "SHORT_NOT_ALLOWED"
                    break
                bar_px = view.get_price(sym)
                if bar_px is None or bar_px <= 0:
                    continue
                slip = 1.0 + config.slippage_rate if side in ("buy", "cover") else 1.0 - config.slippage_rate
                exec_px = max(1e-8, bar_px * slip)
                commission = exec_px * qty * config.commission_rate
                try:
                    paper.submit_order(
                        aid,
                        symbol=sym,
                        side=side,
                        quantity=qty,
                        price=exec_px,
                        commission=commission,
                        market=config.market,
                    )
                except PaperError as exc:
                    status = "DISQUALIFIED"
                    disqualified_reason = exc.code
                    break

            if status != "COMPLETED":
                break

            # Mark to market with current bar prices for all open positions
            after_acct = paper.get_account(aid)
            mark_prices: dict[str, float] = {}
            for pos in after_acct["positions"]:
                px = view.get_price(pos["symbol"])
                if px is not None:
                    mark_prices[pos["symbol"]] = px
            if mark_prices:
                mark_rec = paper.mark(aid, mark_prices)
                nav = float(mark_rec["nav"])
                dd_pct = float(mark_rec["drawdown"]) * 100.0
                equity_curve.append(nav)
                if dd_pct > config.max_drawdown_pct:
                    status = "DISQUALIFIED"
                    disqualified_reason = f"MAX_DRAWDOWN_EXCEEDED:{dd_pct:.2f}%"
                    break
                if nav > 0 and config.max_position_pct < 100.0:
                    for pos in after_acct["positions"]:
                        px = mark_prices.get(pos["symbol"], pos["avgCost"])
                        pos_pct = abs(pos["quantity"] * px) / nav * 100.0
                        if pos_pct > config.max_position_pct + 1e-6:
                            status = "DISQUALIFIED"
                            disqualified_reason = f"MAX_POSITION_EXCEEDED:{pos['symbol']}:{pos_pct:.2f}%"
                            break
            else:
                equity_curve.append(float(after_acct["cash"]))

        fills = paper.list_fills(aid)
        recon = paper.reconcile(aid)
        metrics = compute_scorecard(
            initial_cash=config.initial_cash,
            equity_curve=equity_curve,
            fills=fills,
            periods_per_year=config.periods_per_year,
            tokens_input=tokens_in,
            tokens_output=tokens_out,
            cost_usd=cost_usd,
            avg_latency_ms=(sum(latencies) / len(latencies)) if latencies else 0.0,
            reconciled_ok=recon["ok"],
        )
        results.append({
            "contenderId": contender.contender_id,
            "modelLabel": contender.model_label,
            "provider": contender.provider,
            "accountId": aid,
            "status": status,
            "disqualifiedReason": disqualified_reason,
            "metrics": metrics,
            "equityCurve": [round(v, 4) for v in equity_curve],
        })

    # Valid contenders rank ahead of DISQUALIFIED/FAILED, then by totalReturnPct desc
    results.sort(
        key=lambda r: (
            0 if r["status"] == "COMPLETED" else 1,
            -float(r["metrics"]["totalReturnPct"]),
            -float(r["metrics"]["sharpeRatio"]),
        )
    )
    for idx, item in enumerate(results, start=1):
        item["rank"] = idx

    payload = {
        "runId": run_id,
        "name": config.name,
        "market": config.market,
        "config": {
            "symbols": list(config.symbols),
            "initialCash": config.initial_cash,
            "commissionRate": config.commission_rate,
            "slippageRate": config.slippage_rate,
            "maxPositionPct": config.max_position_pct,
            "maxDrawdownPct": config.max_drawdown_pct,
            "allowShort": config.allow_short,
        },
        "barCount": len(all_timestamps),
        "status": "COMPLETED",
        "results": results,
        "createdAt": _now(),
        "mode": "paper",
        "simulation": True,
    }
    shootout_store.save_run(payload)
    return payload


__all__ = [
    "ContenderSpec",
    "LookaheadError",
    "ShootoutConfig",
    "ShootoutStore",
    "TimeGatedMarketView",
    "compute_scorecard",
    "run_shootout",
]
