"""The deterministic brain of the trading team: measure, judge, propose.

This module is deliberately *pure*. It takes closed-trade outcomes and a
backtest baseline, computes honest performance metrics, and returns one of six
health verdicts plus the owner of the fix. It never touches a broker, a strategy
store or an LLM, so its answer is reproducible and auditable.

The central rule is the one the product needs most: **the default is KEEP.**
Only a statistically meaningful, sample-adequate edge decay can ever produce a
strategy-change proposal. A thin sample, a losing regime, a broken feed or a
slippage spike all resolve to something other than "rewrite the strategy".
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field, fields
from datetime import datetime, timezone
from statistics import mean, pstdev
from typing import Any, Iterable, Mapping, Optional

# ── Closed vocabularies ─────────────────────────────────────────────────────

INCONCLUSIVE = "INCONCLUSIVE"
HEALTHY = "HEALTHY"
WATCH = "WATCH"
REGIME_OUT = "REGIME_OUT"
BROKEN_OPS = "BROKEN_OPS"
DEGRADED = "DEGRADED"

VERDICTS = (INCONCLUSIVE, HEALTHY, WATCH, REGIME_OUT, BROKEN_OPS, DEGRADED)

NONE = "NONE"
SAMPLE_NOISE = "SAMPLE_NOISE"
DATA_QUALITY = "DATA_QUALITY"
EDGE_DECAY = "EDGE_DECAY"
EXECUTION_DRAG = "EXECUTION_DRAG"
RISK_SIZING = "RISK_SIZING"
REGIME_MISMATCH = "REGIME_MISMATCH"

INEFFICIENCIES = (
    NONE, SAMPLE_NOISE, DATA_QUALITY, EDGE_DECAY,
    EXECUTION_DRAG, RISK_SIZING, REGIME_MISMATCH,
)

KEEP = "KEEP"
REDUCE = "REDUCE"
PAUSE_REPAIR = "PAUSE_REPAIR"
PROPOSE_CHANGE = "PROPOSE_CHANGE"

ACTIONS = (KEEP, REDUCE, PAUSE_REPAIR, PROPOSE_CHANGE)


# ── Input records ───────────────────────────────────────────────────────────


def _num(value: Any, default: Optional[float] = None) -> Optional[float]:
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _text(value: Any) -> str:
    return "" if value is None else str(value)


def _pick(row: Mapping[str, Any], *keys: str) -> Any:
    """First present, non-None value across camelCase and snake_case spellings."""
    for key in keys:
        if key in row and row[key] is not None:
            return row[key]
    return None


def _parse_ts(value: Any) -> Optional[datetime]:
    raw = _text(value).strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _now_iso(now: Any = None) -> str:
    if now is None:
        return datetime.now(timezone.utc).isoformat()
    if isinstance(now, datetime):
        return now.astimezone(timezone.utc).isoformat()
    return _text(now)


@dataclass(frozen=True)
class TradeOutcome:
    """One closed trade, attributed to the bot, strategy and decision."""

    trade_id: str = ""
    bot_id: str = ""
    strategy_id: str = ""
    strategy_version: str = ""
    symbol: str = ""
    side: str = ""
    entry_ts: str = ""
    exit_ts: str = ""
    realized_pnl: float = 0.0
    r_multiple: Optional[float] = None
    fees: float = 0.0
    slippage: Optional[float] = None
    regime: Optional[str] = None
    mode: str = "demo"
    decision_id: Optional[str] = None

    @classmethod
    def from_dict(cls, row: Mapping[str, Any]) -> "TradeOutcome":
        return cls(
            trade_id=_text(_pick(row, "tradeId", "trade_id", "id")),
            bot_id=_text(_pick(row, "botId", "bot_id")),
            strategy_id=_text(_pick(row, "strategyId", "strategy_id")),
            strategy_version=_text(
                _pick(row, "strategyVersion", "strategy_version", "version")
            ),
            symbol=_text(row.get("symbol")),
            side=_text(row.get("side")),
            entry_ts=_text(_pick(row, "entryTs", "entry_ts", "entryTime")),
            exit_ts=_text(_pick(row, "exitTs", "exit_ts", "exitTime")),
            realized_pnl=_num(_pick(row, "realizedPnl", "realized_pnl"), 0.0) or 0.0,
            r_multiple=_num(_pick(row, "rMultiple", "r_multiple")),
            fees=_num(_pick(row, "fees"), 0.0) or 0.0,
            slippage=_num(_pick(row, "slippage")),
            regime=_text(_pick(row, "regime")) or None,
            mode=_text(_pick(row, "mode")) or "demo",
            decision_id=_text(_pick(row, "decisionId", "decision_id")) or None,
        )


@dataclass(frozen=True)
class StrategyBaseline:
    """What the approved backtest led the team to expect."""

    strategy_id: str = ""
    version: str = ""
    expected_avg_r: Optional[float] = None
    expected_win_rate: Optional[float] = None
    expected_std_r: Optional[float] = None
    expected_slippage: Optional[float] = None
    expected_profit_factor: Optional[float] = None
    expected_avg_r_by_regime: dict[str, float] = field(default_factory=dict)
    out_of_sample: bool = True
    source: str = ""

    @classmethod
    def from_dict(cls, row: Optional[Mapping[str, Any]]) -> Optional["StrategyBaseline"]:
        if not row:
            return None
        regimes = _pick(row, "expectedAvgRByRegime", "expected_avg_r_by_regime") or {}
        cleaned: dict[str, float] = {}
        if isinstance(regimes, Mapping):
            for key, value in regimes.items():
                number = _num(value)
                if number is not None:
                    cleaned[str(key)] = number
        out_of_sample = _pick(row, "outOfSample", "out_of_sample")
        return cls(
            strategy_id=_text(_pick(row, "strategyId", "strategy_id")),
            version=_text(_pick(row, "version", "strategyVersion")),
            expected_avg_r=_num(_pick(row, "expectedAvgR", "expected_avg_r")),
            expected_win_rate=_num(_pick(row, "expectedWinRate", "expected_win_rate")),
            expected_std_r=_num(_pick(row, "expectedStdR", "expected_std_r")),
            expected_slippage=_num(_pick(row, "expectedSlippage", "expected_slippage")),
            expected_profit_factor=_num(
                _pick(row, "expectedProfitFactor", "expected_profit_factor")
            ),
            expected_avg_r_by_regime=cleaned,
            out_of_sample=True if out_of_sample is None else bool(out_of_sample),
            source=_text(row.get("source")),
        )


@dataclass(frozen=True)
class TradingTeamPolicy:
    """The thresholds the team agreed to *before* looking at the results."""

    min_trades: int = 30
    min_days: int = 30
    degraded_expectancy_ratio: float = 0.60
    watch_expectancy_ratio: float = 0.85
    degraded_win_rate_delta: float = 0.10
    z_threshold: float = 1.65
    max_slippage_multiple: float = 2.0
    max_cost_share: float = 0.35
    max_changes_per_window: int = 1
    change_window_days: int = 30
    cooldown_days: int = 14
    min_out_of_sample_gain_r: float = 0.02

    @classmethod
    def from_dict(cls, row: Optional[Mapping[str, Any]]) -> "TradingTeamPolicy":
        if not row:
            return cls()
        values: dict[str, Any] = {}
        for spec in fields(cls):
            raw = row.get(spec.name)
            if raw is None:
                raw = row.get(_camel(spec.name))
            if raw is None:
                values[spec.name] = spec.default
            elif isinstance(spec.default, int) and not isinstance(spec.default, bool):
                values[spec.name] = int(raw)
            elif isinstance(spec.default, float):
                values[spec.name] = float(raw)
            else:
                values[spec.name] = raw
        return cls(**values)

    def to_dict(self) -> dict[str, Any]:
        return {
            "minTrades": self.min_trades,
            "minDays": self.min_days,
            "degradedExpectancyRatio": self.degraded_expectancy_ratio,
            "watchExpectancyRatio": self.watch_expectancy_ratio,
            "degradedWinRateDelta": self.degraded_win_rate_delta,
            "zThreshold": self.z_threshold,
            "maxSlippageMultiple": self.max_slippage_multiple,
            "maxCostShare": self.max_cost_share,
            "maxChangesPerWindow": self.max_changes_per_window,
            "changeWindowDays": self.change_window_days,
            "cooldownDays": self.cooldown_days,
            "minOutOfSampleGainR": self.min_out_of_sample_gain_r,
        }


def _camel(value: str) -> str:
    parts = value.split("_")
    return parts[0] + "".join(part[:1].upper() + part[1:] for part in parts[1:])


@dataclass(frozen=True)
class PerformanceMetrics:
    trades: int = 0
    wins: int = 0
    losses: int = 0
    win_rate: float = 0.0
    total_pnl: float = 0.0
    expectancy: float = 0.0
    avg_r: Optional[float] = None
    std_r: Optional[float] = None
    avg_win: float = 0.0
    avg_loss: float = 0.0
    gross_profit: float = 0.0
    gross_loss: float = 0.0
    profit_factor: Optional[float] = None
    max_drawdown: float = 0.0
    avg_slippage: Optional[float] = None
    total_fees: float = 0.0
    cost_share: float = 0.0
    span_days: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "trades": self.trades,
            "wins": self.wins,
            "losses": self.losses,
            "winRate": round(self.win_rate, 4),
            "totalPnl": round(self.total_pnl, 4),
            "expectancy": round(self.expectancy, 4),
            "avgR": None if self.avg_r is None else round(self.avg_r, 4),
            "stdR": None if self.std_r is None else round(self.std_r, 4),
            "avgWin": round(self.avg_win, 4),
            "avgLoss": round(self.avg_loss, 4),
            "grossProfit": round(self.gross_profit, 4),
            "grossLoss": round(self.gross_loss, 4),
            "profitFactor": None if self.profit_factor is None else round(self.profit_factor, 4),
            "maxDrawdown": round(self.max_drawdown, 4),
            "avgSlippage": None if self.avg_slippage is None else round(self.avg_slippage, 6),
            "totalFees": round(self.total_fees, 4),
            "costShare": round(self.cost_share, 4),
            "spanDays": round(self.span_days, 2),
        }


def compute_metrics(outcomes: Iterable[TradeOutcome]) -> PerformanceMetrics:
    rows = list(outcomes)
    if not rows:
        return PerformanceMetrics()

    pnls = [float(row.realized_pnl) for row in rows]
    wins = [value for value in pnls if value > 0]
    losses = [value for value in pnls if value < 0]
    gross_profit = sum(wins)
    gross_loss = -sum(losses)

    r_values = [float(row.r_multiple) for row in rows if row.r_multiple is not None]
    avg_r = mean(r_values) if r_values else None
    std_r = pstdev(r_values) if len(r_values) > 1 else (0.0 if r_values else None)

    slippages = [float(row.slippage) for row in rows if row.slippage is not None]
    total_fees = sum(float(row.fees or 0.0) for row in rows)
    total_costs = total_fees + sum(abs(value) for value in slippages)
    cost_share = total_costs / (abs(sum(pnls)) + total_costs) if total_costs else 0.0

    timestamps = [ts for ts in (_parse_ts(row.entry_ts) for row in rows) if ts is not None]
    span_days = (
        (max(timestamps) - min(timestamps)).total_seconds() / 86_400.0
        if len(timestamps) > 1 else 0.0
    )

    peak = 0.0
    running = 0.0
    max_drawdown = 0.0
    for value in pnls:
        running += value
        peak = max(peak, running)
        max_drawdown = max(max_drawdown, peak - running)

    return PerformanceMetrics(
        trades=len(rows),
        wins=len(wins),
        losses=len(losses),
        win_rate=len(wins) / len(rows),
        total_pnl=sum(pnls),
        expectancy=mean(pnls),
        avg_r=avg_r,
        std_r=std_r,
        avg_win=mean(wins) if wins else 0.0,
        avg_loss=mean(losses) if losses else 0.0,
        gross_profit=gross_profit,
        gross_loss=gross_loss,
        profit_factor=(gross_profit / gross_loss) if gross_loss > 0 else None,
        max_drawdown=max_drawdown,
        avg_slippage=mean(slippages) if slippages else None,
        total_fees=total_fees,
        cost_share=cost_share,
        span_days=span_days,
    )


@dataclass(frozen=True)
class HealthReport:
    verdict: str
    inefficiency: str
    action: str
    reasons: list[str]
    metrics: PerformanceMetrics
    baseline: Optional[StrategyBaseline] = None
    z_score: Optional[float] = None
    expectancy_ratio: Optional[float] = None
    sample_sufficient: bool = False
    computed_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "verdict": self.verdict,
            "inefficiency": self.inefficiency,
            "action": self.action,
            "reasons": list(self.reasons),
            "metrics": self.metrics.to_dict(),
            "baseline": (
                None if self.baseline is None else {
                    "strategyId": self.baseline.strategy_id,
                    "version": self.baseline.version,
                    "expectedAvgR": self.baseline.expected_avg_r,
                    "expectedWinRate": self.baseline.expected_win_rate,
                    "outOfSample": self.baseline.out_of_sample,
                }
            ),
            "zScore": None if self.z_score is None else round(self.z_score, 4),
            "expectancyRatio": (
                None if self.expectancy_ratio is None
                else round(self.expectancy_ratio, 4)
            ),
            "sampleSufficient": self.sample_sufficient,
            "computedAt": self.computed_at,
        }


def _report(
    verdict: str,
    inefficiency: str,
    action: str,
    reasons: list[str],
    metrics: PerformanceMetrics,
    *,
    baseline: Optional[StrategyBaseline] = None,
    z: Optional[float] = None,
    ratio: Optional[float] = None,
    sample: bool = False,
    now: Any = None,
) -> HealthReport:
    return HealthReport(
        verdict=verdict,
        inefficiency=inefficiency,
        action=action,
        reasons=reasons,
        metrics=metrics,
        baseline=baseline,
        z_score=z,
        expectancy_ratio=ratio,
        sample_sufficient=sample,
        computed_at=_now_iso(now),
    )


def evaluate_health(
    outcomes: Iterable[TradeOutcome],
    baseline: Optional[StrategyBaseline] = None,
    policy: Optional[TradingTeamPolicy] = None,
    *,
    now: Any = None,
) -> HealthReport:
    """Judge the live sample against the backtest baseline.

    Order matters: data quality, then sample size, then execution, then edge,
    then regime. A broken feed or a slippage spike must never be misread as a
    strategy problem.
    """
    policy = policy or TradingTeamPolicy()
    rows = list(outcomes)
    metrics = compute_metrics(rows)

    if not rows:
        return _report(
            INCONCLUSIVE, DATA_QUALITY, KEEP,
            ["No closed trades. There is nothing to judge yet."],
            metrics, baseline=baseline, now=now,
        )

    missing = [
        row.trade_id or row.symbol or "unnamed"
        for row in rows
        if not row.exit_ts or row.r_multiple is None
    ]
    if missing:
        return _report(
            BROKEN_OPS, DATA_QUALITY, PAUSE_REPAIR,
            [f"{len(missing)} closed trade(s) have no exit time or R-multiple; "
             "attribution is incomplete, so no strategy judgement is allowed."],
            metrics, baseline=baseline, now=now,
        )

    if baseline is None or baseline.expected_avg_r is None:
        return _report(
            INCONCLUSIVE, DATA_QUALITY, KEEP,
            ["No approved backtest baseline is attached, so there is nothing "
             "honest to compare the live sample against."],
            metrics, baseline=baseline, now=now,
        )

    if baseline.expected_avg_r <= 0:
        return _report(
            INCONCLUSIVE, DATA_QUALITY, KEEP,
            ["The baseline has no positive R expectancy; a strategy change "
             "cannot be justified from a non-positive prior."],
            metrics, baseline=baseline, now=now,
        )

    sample_ok = (
        metrics.trades >= policy.min_trades
        and metrics.span_days >= policy.min_days
    )
    if not sample_ok:
        return _report(
            INCONCLUSIVE, SAMPLE_NOISE, KEEP,
            [
                f"Only {metrics.trades} closed trade(s) over {metrics.span_days:.0f} "
                f"day(s). The policy needs {policy.min_trades} trades and "
                f"{policy.min_days} days before it may call a strategy degraded."
            ],
            metrics, baseline=baseline, sample=False, now=now,
        )

    expected = float(baseline.expected_avg_r)
    avg_r = float(metrics.avg_r or 0.0)
    ratio = avg_r / expected
    z: Optional[float] = None
    if metrics.std_r and metrics.std_r > 0 and metrics.trades > 1:
        z = (avg_r - expected) / (metrics.std_r / math.sqrt(metrics.trades))

    # 1. Execution drag is an operations problem, not a strategy problem.
    if (
        baseline.expected_slippage is not None
        and baseline.expected_slippage > 0
        and metrics.avg_slippage is not None
        and metrics.avg_slippage > baseline.expected_slippage * policy.max_slippage_multiple
    ):
        return _report(
            BROKEN_OPS, EXECUTION_DRAG, PAUSE_REPAIR,
            [
                f"Average slippage {metrics.avg_slippage:.4f} is more than "
                f"{policy.max_slippage_multiple:g}x the modelled "
                f"{baseline.expected_slippage:.4f}. Fix execution before "
                "judging the strategy."
            ],
            metrics, baseline=baseline, z=z, ratio=ratio, sample=True, now=now,
        )
    if metrics.cost_share > policy.max_cost_share and metrics.total_pnl <= 0:
        return _report(
            BROKEN_OPS, EXECUTION_DRAG, PAUSE_REPAIR,
            [
                f"Fees and slippage are {metrics.cost_share:.0%} of the result while "
                "the sample is flat or losing. That is an execution-cost problem "
                "first; do not rewrite the strategy."
            ],
            metrics, baseline=baseline, z=z, ratio=ratio, sample=True, now=now,
        )

    win_drop = (
        float(baseline.expected_win_rate) - metrics.win_rate
        if baseline.expected_win_rate is not None else 0.0
    )
    degraded = ratio <= policy.degraded_expectancy_ratio or (
        z is not None
        and z <= -policy.z_threshold
        and win_drop >= policy.degraded_win_rate_delta
    )
    if degraded:
        return _report(
            DEGRADED, EDGE_DECAY, PROPOSE_CHANGE,
            [
                f"Live R expectancy {avg_r:.3f} is {ratio:.0%} of the approved "
                f"backtest's {expected:.3f} over {metrics.trades} trades"
                + (f" (z={z:.2f})." if z is not None else ".")
                + " This is the only verdict that may generate a strategy change."
            ],
            metrics, baseline=baseline, z=z, ratio=ratio, sample=True, now=now,
        )

    if ratio < policy.watch_expectancy_ratio:
        return _report(
            WATCH, EDGE_DECAY, KEEP,
            [
                f"Live R expectancy is {ratio:.0%} of the baseline, below the "
                f"{policy.watch_expectancy_ratio:.0%} watch line but above the "
                "degraded line. Keep watching; do not change the strategy yet."
            ],
            metrics, baseline=baseline, z=z, ratio=ratio, sample=True, now=now,
        )

    # 2. The edge is intact overall; is the CURRENT regime the problem?
    current_regime = next((row.regime for row in reversed(rows) if row.regime), None)
    if current_regime and baseline.expected_avg_r_by_regime:
        expected_regime = baseline.expected_avg_r_by_regime.get(current_regime)
        regime_rows = [row for row in rows if row.regime == current_regime]
        if expected_regime and expected_regime > 0 and regime_rows:
            regime_r = mean(
                float(row.r_multiple) for row in regime_rows if row.r_multiple is not None
            )
            if regime_r / expected_regime <= policy.degraded_expectancy_ratio:
                return _report(
                    REGIME_OUT, REGIME_MISMATCH, REDUCE,
                    [
                        f"The strategy is healthy overall, but its "
                        f"{current_regime} regime expectancy ({regime_r:.3f}) is "
                        f"{regime_r / expected_regime:.0%} of that regime's baseline. "
                        "Reduce exposure or pause this regime; do not rewrite the edge."
                    ],
                    metrics, baseline=baseline, z=z, ratio=ratio, sample=True, now=now,
                )

    return _report(
        HEALTHY, NONE, KEEP,
        [
            f"Live R expectancy {avg_r:.3f} is {ratio:.0%} of the approved "
            f"backtest over {metrics.trades} trades and {metrics.span_days:.0f} days. "
            "Within expectation; no change is warranted."
        ],
        metrics, baseline=baseline, z=z, ratio=ratio, sample=True, now=now,
    )


# ── Change proposals ────────────────────────────────────────────────────────


@dataclass(frozen=True)
class ChangeProposal:
    """A bounded, evidence-carrying request to change a strategy version."""

    proposal_id: str
    strategy_id: str
    from_version: str
    kind: str
    title: str
    hypothesis: str
    evidence: dict[str, Any]
    acceptance: dict[str, Any]
    risk_delta: str
    requires_operator_approval: bool
    rollback_to: str
    verdict: str = DEGRADED

    def to_dict(self) -> dict[str, Any]:
        return {
            "proposalId": self.proposal_id,
            "strategyId": self.strategy_id,
            "fromVersion": self.from_version,
            "kind": self.kind,
            "title": self.title,
            "hypothesis": self.hypothesis,
            "evidence": self.evidence,
            "acceptance": self.acceptance,
            "riskDelta": self.risk_delta,
            "requiresOperatorApproval": self.requires_operator_approval,
            "rollbackTo": self.rollback_to,
            "verdict": self.verdict,
            # The only supported landing path. It is deliberately a recipe, not
            # an autonomous write: strategy versions are immutable, live needs a
            # fresh mandate, and a person confirms the change.
            "apply": {
                "kind": "strategy_version_and_bind",
                "mode": "shadow",
                "requiresBacktest": True,
                "requiresApproval": True,
                "requiresRePrepare": True,
                "neverAutomaticallyLive": True,
                "steps": [
                    "Create the candidate as a new immutable strategy version.",
                    "Run walk-forward, Monte Carlo and robustness; reject on failure.",
                    "Approve the candidate and bind a SHADOW trading bot to it.",
                    "Judge the shadow trail against the same acceptance checks.",
                    "Only an operator may promote it to demo/live and re-grant consent.",
                ],
            },
        }


def _proposal_id(strategy_id: str, version: str, verdict: str, computed_at: str) -> str:
    payload = json.dumps(
        [strategy_id, version, verdict, computed_at[:10]], separators=(",", ":")
    )
    return "chg_" + hashlib.sha1(payload.encode("utf-8")).hexdigest()[:12]


def change_gate(
    report: HealthReport,
    policy: Optional[TradingTeamPolicy] = None,
    *,
    last_change_at: Any = None,
    changes_in_window: int = 0,
    now: Any = None,
) -> tuple[Optional[ChangeProposal], str]:
    """Return `(proposal, reason)`. A proposal exists only for DEGRADED.

    The budget and cooldown are checked before a proposal is offered, so the
    team cannot churn a strategy just because the same verdict repeats.
    """
    policy = policy or TradingTeamPolicy()
    if report.verdict != DEGRADED:
        return None, (
            f"KEEP: verdict is {report.verdict}; the policy allows a strategy "
            "change only on a statistically degraded edge."
        )
    if changes_in_window >= policy.max_changes_per_window:
        return None, (
            f"KEEP: the change budget of {policy.max_changes_per_window} per "
            f"{policy.change_window_days} days is exhausted."
        )
    last = _parse_ts(last_change_at)
    now_dt = _parse_ts(now) or datetime.now(timezone.utc)
    if last is not None:
        age_days = (now_dt - last).total_seconds() / 86_400.0
        if age_days < policy.cooldown_days:
            return None, (
                f"KEEP: the last change was {age_days:.1f} days ago; the "
                f"{policy.cooldown_days}-day cooldown has not elapsed."
            )

    metrics = report.metrics
    baseline = report.baseline
    expected = float(baseline.expected_avg_r) if baseline and baseline.expected_avg_r else 0.0
    strategy_id = (baseline.strategy_id if baseline else "") or "unknown"
    version = (baseline.version if baseline else "") or "unknown"
    avg_r = metrics.avg_r or 0.0
    ratio = report.expectancy_ratio or 0.0
    proposal = ChangeProposal(
        proposal_id=_proposal_id(strategy_id, version, report.verdict, report.computed_at),
        strategy_id=strategy_id,
        from_version=version,
        kind="parameter_tune",
        title="Test a bounded strategy revision",
        hypothesis=(
            f"Live R expectancy ({avg_r:.3f}) is {ratio:.0%} of the approved "
            f"baseline ({expected:.3f}) over {metrics.trades} trades. A bounded "
            "parameter revision may recover the edge; the incumbent stays pinned "
            "until the candidate proves itself out of sample."
        ),
        evidence={
            "verdict": report.verdict,
            "inefficiency": report.inefficiency,
            "zScore": report.z_score,
            "expectancyRatio": report.expectancy_ratio,
            "metrics": metrics.to_dict(),
        },
        acceptance={
            "minTrades": policy.min_trades,
            "minOutOfSampleGainR": policy.min_out_of_sample_gain_r,
            "requiresWalkForward": True,
            "requiresMonteCarlo": True,
            "requiresRobustness": True,
            "requiresShadowTrial": True,
            "requiresOperatorApproval": True,
        },
        risk_delta="same",
        requires_operator_approval=True,
        rollback_to=version,
    )
    return proposal, "PROPOSE_CHANGE: evidence is sufficient for one bounded candidate."


def outcome_from_journal(
    row: Mapping[str, Any],
    *,
    bot_id: str = "",
    strategy_id: str = "",
    strategy_version: str = "",
    mode: str = "journal",
) -> TradeOutcome:
    """Map one Journal `Trade` row to the engine's outcome shape.

    The Journal owns the trade; this only translates field names. A missing
    R-multiple stays `None` (the engine then refuses to judge), never `0`.
    """
    return TradeOutcome(
        trade_id=_text(_pick(row, "id", "tradeId")),
        bot_id=bot_id,
        strategy_id=_text(_pick(row, "strategyId", "strategy_id")) or strategy_id,
        strategy_version=strategy_version,
        symbol=_text(row.get("symbol")),
        side=_text(_pick(row, "direction", "side")),
        entry_ts=_text(_pick(row, "entryTime", "entryTs")),
        exit_ts=_text(_pick(row, "exitTime", "exitTs")),
        realized_pnl=_num(_pick(row, "pnl", "realizedPnl", "realized_pnl"), 0.0) or 0.0,
        r_multiple=_num(_pick(row, "rMultiple", "r_multiple")),
        fees=_num(_pick(row, "commission", "fee", "fees"), 0.0) or 0.0,
        slippage=_num(row.get("slippage")),
        regime=_text(_pick(row, "marketRegime", "regime")) or None,
        mode=mode,
    )


def outcomes_from_journal(
    rows: Iterable[Mapping[str, Any]],
    *,
    bot_id: str = "",
    strategy_id: str = "",
    strategy_version: str = "",
    mode: str = "journal",
    only_closed: bool = True,
    require_r: bool = True,
) -> list[TradeOutcome]:
    """Select the closed, attributable Journal trades for one strategy.

    When a strategy is requested, a row for another strategy (or with no
    strategy attribution) is skipped. A row with no R-multiple is skipped while
    `require_r` is true, because the engine cannot measure it.
    """
    outcomes: list[TradeOutcome] = []
    for row in rows:
        if not isinstance(row, Mapping):
            continue
        row_strategy = _text(_pick(row, "strategyId", "strategy_id"))
        if strategy_id and row_strategy != strategy_id:
            continue
        if only_closed:
            closed = bool(_pick(row, "exitTime", "exitTs")) or (
                _text(row.get("status")).lower() == "closed"
            )
            if not closed:
                continue
        outcome = outcome_from_journal(
            row,
            bot_id=bot_id,
            strategy_id=strategy_id,
            strategy_version=strategy_version,
            mode=mode,
        )
        if require_r and outcome.r_multiple is None:
            continue
        outcomes.append(outcome)
    return outcomes


def review(
    rows: Iterable[Mapping[str, Any]] | Iterable[TradeOutcome],
    baseline: Optional[Mapping[str, Any]] | StrategyBaseline = None,
    policy: Optional[Mapping[str, Any]] | TradingTeamPolicy = None,
    *,
    last_change_at: Any = None,
    changes_in_window: int = 0,
    now: Any = None,
) -> dict[str, Any]:
    """The one call a Monitor/Manager stage needs: report + gate + next action."""
    outcomes = [
        row if isinstance(row, TradeOutcome) else TradeOutcome.from_dict(row)
        for row in rows
    ]
    base = (
        baseline if isinstance(baseline, StrategyBaseline)
        else StrategyBaseline.from_dict(baseline)
    )
    pol = (
        policy if isinstance(policy, TradingTeamPolicy)
        else TradingTeamPolicy.from_dict(policy)
    )
    report = evaluate_health(outcomes, base, pol, now=now)
    proposal, reason = change_gate(
        report, pol,
        last_change_at=last_change_at,
        changes_in_window=changes_in_window,
        now=now,
    )
    return {
        "report": report.to_dict(),
        "proposal": None if proposal is None else proposal.to_dict(),
        "action": report.action if proposal is None else PROPOSE_CHANGE,
        "reason": reason,
    }


__all__ = [
    "ACTIONS", "BROKEN_OPS", "DEGRADED", "EDGE_DECAY", "EXECUTION_DRAG",
    "HEALTHY", "INCONCLUSIVE", "INEFFICIENCIES", "KEEP", "NONE", "PAUSE_REPAIR",
    "PROPOSE_CHANGE", "REDUCE", "REGIME_MISMATCH", "REGIME_OUT", "RISK_SIZING",
    "SAMPLE_NOISE", "VERDICTS", "WATCH",
    "ChangeProposal", "HealthReport", "PerformanceMetrics", "StrategyBaseline",
    "TradeOutcome", "TradingTeamPolicy", "change_gate", "compute_metrics",
    "evaluate_health", "outcome_from_journal", "outcomes_from_journal", "review",
]
