"""The strategy contract.

A strategy is a **structured specification**, not arbitrary code: a declared
universe, timeframes, indicators, entry/exit rules, risk rules, position sizing
and execution assumptions. This is deliberately a data contract so it is
serializable, versionable, reproducible and safe to run deterministically — the
LLM authors/edits the spec, the engine executes it.

The rule DSL references *price fields* (`open/high/low/close/volume/hl2/hlc3/
ohlc4`) and *indicator outputs* (e.g. `ema_50`, `atr_14`, `macd_12_26_9_signal`).
Validation resolves every reference against the declared indicators, so a typo
is rejected before a single bar is processed.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Annotated, Any, Literal, Optional, Union

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from . import indicators as ind
from . import market_rules
from .data import INTERVAL_SECONDS

# ── Rule DSL ─────────────────────────────────────────────────────────────────

CompareOp = Literal[">", ">=", "<", "<=", "==", "!=", "cross_above", "cross_below"]
PRICE_FIELDS = {"open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"}


ComputeOp = Literal["+", "-", "*", "/", "min", "max"]
UnaryFn = Literal["neg", "abs"]


class BinaryExpr(BaseModel):
    """Arithmetic / min-max over two operands."""

    op: ComputeOp
    left: "Operand"
    right: "Operand"


class UnaryExpr(BaseModel):
    """Unary negation or absolute value."""

    op: UnaryFn
    operand: "Operand"


class LagExpr(BaseModel):
    """A causal lag/shift: the operand's value `bars` ago (NaN before that)."""

    op: Literal["lag"] = "lag"
    operand: "Operand"
    bars: int = 1


# Discriminated on `op` (the op sets are disjoint across the three shapes).
Expr = Annotated[Union[BinaryExpr, UnaryExpr, LagExpr], Field(discriminator="op")]


class Operand(BaseModel):
    """A rule operand: a reference, a constant, or a typed expression."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")
    ref: Optional[str] = None
    value: Optional[float] = None
    expr: Optional[Expr] = None

    @model_validator(mode="after")
    def _exactly_one(self) -> "Operand":
        present = sum(x is not None for x in (self.ref, self.value, self.expr))
        if present != 1:
            raise ValueError("operand needs exactly one of `ref`, `value` or `expr`")
        return self


BinaryExpr.model_rebuild()
UnaryExpr.model_rebuild()
LagExpr.model_rebuild()


class Condition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["condition"] = "condition"
    left: Operand
    op: CompareOp
    right: Operand


class Group(BaseModel):
    type: Literal["group"] = "group"
    combine: Literal["all", "any"] = "all"
    conditions: list["RuleNode"] = Field(default_factory=list)


RuleNode = Annotated[Union[Condition, Group], Field(discriminator="type")]
Group.model_rebuild()


# ── Exit / sizing / execution sub-models ─────────────────────────────────────

class StopSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["atr", "percent", "fixed"] = "atr"
    value: float = 2.0
    atr_indicator: Optional[str] = None   # default: atr_14 if present


class TakeProfitSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["risk_reward", "percent", "fixed"] = "risk_reward"
    value: float = 2.0


class TrailingStopSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["atr", "percent", "fixed"] = "atr"
    value: float = 3.0
    atr_indicator: Optional[str] = None


class EntryRules(BaseModel):
    long: Optional[Group] = None
    short: Optional[Group] = None


class ExitRules(BaseModel):
    long: Optional[Group] = None       # signal-based exit for longs
    short: Optional[Group] = None
    stop_loss: Optional[StopSpec] = None
    take_profit: Optional[TakeProfitSpec] = None
    trailing_stop: Optional[TrailingStopSpec] = None
    time_stop_bars: Optional[int] = None


class Rules(BaseModel):
    entry: EntryRules = Field(default_factory=EntryRules)
    exit: ExitRules = Field(default_factory=ExitRules)

    @model_validator(mode="before")
    @classmethod
    def _accept_flat_rule_sides(cls, values: Any) -> Any:
        """Accept the older flat `entry: {indicator, comparison, value}` shape.

        Alias for the canonical nested contract: a flat entry/exit is a LONG
        condition. Persisted strategies and older prompts keep loading; new
        docs and errors always show `rules.entry.long`.
        """
        if isinstance(values, dict):
            return _normalize_rules(values)
        return values


SizingType = Literal[
    "fixed_quantity", "fixed_dollar", "percent_equity", "percent_risk", "atr",
    "volatility", "kelly", "fractional_kelly", "risk_parity", "equal_weight",
]


class PositionSizing(BaseModel):
    type: SizingType = "percent_equity"
    value: float = 1.0                 # percent for percent_equity, etc.
    lookback: Optional[int] = None     # volatility window
    atr_indicator: Optional[str] = None
    atr_multiplier: float = 1.0
    kelly_fraction: Optional[float] = 0.5
    max_fraction: Optional[float] = 1.0
    # Exchange/venue constraints.
    min_quantity: float = 0.0
    lot_size: float = 0.0              # 0 = no lot increment
    quantity_precision: Optional[int] = None
    contract_multiplier: float = 1.0


class CommissionModel(BaseModel):
    type: Literal["none", "fixed", "percentage", "per_share", "per_contract", "tiered"] = "none"
    value: float = 0.0                 # per-trade (fixed), percent, or per-unit
    minimum: Optional[float] = None
    # Marginal tiers for `tiered`: each `{"upTo": notional, "rate": percent}`.
    tiers: Optional[list[dict[str, float]]] = None
    contract_multiplier: float = 1.0   # for futures/options (per_contract)


class SlippageModel(BaseModel):
    type: Literal["none", "fixed", "percentage", "volatility", "volume", "randomized"] = "none"
    value: float = 0.0
    # randomized
    seed: Optional[int] = None
    max_ticks: Optional[float] = None
    tick_size: Optional[float] = None


class SpreadModel(BaseModel):
    type: Literal["none", "fixed", "percentage", "bps", "historical"] = "none"
    value: float = 0.0


class MarketImpactModel(BaseModel):
    # `linear`: impact ∝ participation; `sqrt`: the widely-used square-root law
    # (impact ∝ sqrt(participation)). Both are participation models — they are an
    # *assumed* relationship, not a calibrated estimate, and are reported as such.
    type: Literal["none", "linear", "sqrt"] = "none"
    coefficient: float = 0.0           # bps at 100% participation (linear) / sqrt law scalar


class BorrowModel(BaseModel):
    """Short-sale borrow terms. Defaults are permissive and free, so an existing
    strategy keeps its exact behaviour; a caller must opt into a real locate fee,
    borrow rate or unavailability."""
    available: bool = True
    annual_rate_bps: float = 0.0
    locate_fee_bps: float = 0.0
    # Optional symbol allow-list; empty = every symbol allowed.
    symbols: list[str] = Field(default_factory=list)


class FinancingModel(BaseModel):
    """Cash / margin financing. A negative cash balance pays the debit rate; a
    positive balance earns the credit rate. Annual rates in basis points."""
    debit_rate_bps: float = 0.0
    credit_rate_bps: float = 0.0
    day_count: Literal[360, 365] = 360


class MarginModel(BaseModel):
    """Maintenance-margin rules. Disabled by default: a position is never
    liquidated unless the caller explicitly turns margin on."""
    enabled: bool = False
    initial_pct: float = 0.5           # 50% initial margin
    maintenance_pct: float = 0.25      # 25% maintenance
    # Liquidation closes the whole book once equity < maintenance requirement.


class FillModel(BaseModel):
    """Fill-quantity model. `full` fills the remaining order in one bar (the
    historical behaviour). `participation` caps a fill at a share of the bar's
    volume, so a large order fills across bars and a zero-volume bar never fills."""
    type: Literal["full", "participation"] = "full"
    participation_rate: Optional[float] = None   # 0 < rate <= 1
    min_quantity: float = 0.0


class ExecutionAssumptions(BaseModel):
    commission: CommissionModel = Field(default_factory=CommissionModel)
    slippage: SlippageModel = Field(default_factory=SlippageModel)
    spread: SpreadModel = Field(default_factory=SpreadModel)
    market_impact: MarketImpactModel = Field(default_factory=MarketImpactModel)
    borrow: BorrowModel = Field(default_factory=BorrowModel)
    financing: FinancingModel = Field(default_factory=FinancingModel)
    margin: MarginModel = Field(default_factory=MarginModel)
    fill_model: FillModel = Field(default_factory=FillModel)
    latency_bars: int = 0
    fill_at: Literal["next_open", "close"] = "next_open"

    @field_validator("commission", mode="before")
    @classmethod
    def _coerce_commission(cls, value: Any) -> Any:
        """A plain number is shorthand for a fixed per-trade commission."""
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return {"type": "fixed", "value": float(value)}
        return value

    @field_validator("slippage", mode="before")
    @classmethod
    def _coerce_slippage(cls, value: Any) -> Any:
        """A plain number is shorthand for a fixed price-unit slippage."""
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return {"type": "fixed", "value": float(value)}
        return value

    @field_validator("spread", mode="before")
    @classmethod
    def _coerce_spread(cls, value: Any) -> Any:
        """A plain number is shorthand for a fixed price-unit spread."""
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return {"type": "fixed", "value": float(value)}
        return value

    def is_frictionless(self) -> bool:
        return (
            self.commission.type == "none" and self.slippage.type == "none"
            and self.spread.type == "none" and self.market_impact.type == "none"
            and self.borrow.annual_rate_bps == 0 and self.borrow.locate_fee_bps == 0
            and self.financing.debit_rate_bps == 0 and self.financing.credit_rate_bps == 0
        )


class RiskRules(BaseModel):
    max_position_pct: Optional[float] = None       # per-position, % of equity
    max_gross_exposure: Optional[float] = None     # × equity (1.0 = no leverage)
    max_leverage: Optional[float] = None
    max_open_positions: Optional[int] = None
    max_daily_loss_pct: Optional[float] = None
    max_risk_per_trade_pct: Optional[float] = None
    require_stop: bool = False
    allow_long: bool = True
    allow_short: bool = True


class Universe(BaseModel):
    asset_classes: list[str] = Field(default_factory=list)
    symbols: list[str] = Field(default_factory=list)

    @field_validator("symbols")
    @classmethod
    def _clean_symbols(cls, v: list[str]) -> list[str]:
        out = [s.strip().upper() for s in v if s and str(s).strip()]
        if len(set(out)) != len(out):
            raise ValueError("duplicate symbols in universe")
        return out


class Timeframes(BaseModel):
    primary: str = "1d"
    confirmation: list[str] = Field(default_factory=list)

    @field_validator("confirmation")
    @classmethod
    def _dedupe(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for tf in v:
            if tf not in out:
                out.append(tf)
        return out


class IndicatorDecl(BaseModel):
    id: Optional[str] = None
    type: str
    params: dict[str, Any] = Field(default_factory=dict)
    source: Optional[str] = None
    timeframe: Optional[str] = None

    def to_spec(self) -> ind.IndicatorSpec:
        return ind.IndicatorSpec(type=self.type, params=dict(self.params), id=self.id,
                                 source=self.source)


class StrategySpec(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    name: str
    description: str = ""
    version: str = "1.0.0"
    asset_class: Optional[str] = None
    #: The market whose execution mandates apply (see `market_rules`). Recorded
    #: on the run manifest; a non-`us_equity` value makes the market explicit
    #: rather than assumed.
    market: str = "us_equity"
    universe: Universe
    timeframes: Timeframes = Field(default_factory=Timeframes)
    indicators: list[IndicatorDecl] = Field(default_factory=list)
    rules: Rules = Field(default_factory=Rules)
    risk: RiskRules = Field(default_factory=RiskRules)
    position_sizing: PositionSizing = Field(default_factory=PositionSizing)
    execution: ExecutionAssumptions = Field(default_factory=ExecutionAssumptions)
    metadata: dict[str, Any] = Field(default_factory=dict)

    # ── Serialization ────────────────────────────────────────────────────────
    def to_dict(self) -> dict[str, Any]:
        return self.model_dump(mode="json", exclude_none=True)

    def to_json(self, *, indent: int = 2) -> str:
        return json.dumps(self.to_dict(), indent=indent, sort_keys=False)

    def to_yaml(self) -> str:
        return yaml.safe_dump(self.to_dict(), sort_keys=False)


# ── Normalization (accept the YAML shorthand) ────────────────────────────────

_DECL_KEYS = {"id", "type", "params", "source", "timeframe"}


def _split_decl(entry: dict[str, Any]) -> dict[str, Any]:
    """Split a flat indicator declaration into {id,type,params,source,timeframe}.

    Keys the schema does not own (`period`, `fast`, ...) become `params`, so
    both `{type: ema, period: 50}` and `{type: ema, params: {period: 50}}` work.
    """
    decl: dict[str, Any] = {}
    params: dict[str, Any] = dict(entry.get("params") or {})
    for key, val in entry.items():
        if key in _DECL_KEYS:
            decl[key] = val
        else:
            params[key] = val
    if params:
        decl["params"] = params
    return decl


def _normalize_indicators(raw: Any) -> list[dict[str, Any]]:
    """Accept either a list of indicator declarations, or the map shorthand:

        indicators:
          ema:
            - period: 50
            - period: 200
    """
    if raw is None:
        return []
    if isinstance(raw, list):
        out = []
        for item in raw:
            if isinstance(item, str):
                out.append({"type": item})
            elif isinstance(item, dict):
                out.append(_split_decl(item))
        return out
    if isinstance(raw, dict):
        out = []
        for itype, val in raw.items():
            entries = val if isinstance(val, list) else [val]
            for entry in entries:
                if isinstance(entry, dict):
                    merged = {"type": itype, **entry}
                    out.append(_split_decl(merged))
                elif entry is None:
                    out.append({"type": itype})
                else:
                    out.append({"type": itype, "params": {"period": entry}})
        return out
    raise ValueError("indicators must be a list or a mapping")


def _normalize_rule_node(node: Any) -> Any:
    """Inject the `type` discriminator so the YAML shorthand validates.

    A bare list of conditions is an implicit `all` group; a dict with
    left/op/right is a condition; a dict with combine/conditions is a group.
    Nested nodes are normalized recursively.
    """
    if isinstance(node, list):
        return {"type": "group", "combine": "all",
                "conditions": [_normalize_rule_node(c) for c in node]}
    if not isinstance(node, dict):
        return node
    if "type" not in node:
        if "conditions" in node or "combine" in node:
            node = {"type": "group", **node}
        elif "left" in node or "op" in node or "right" in node:
            node = {"type": "condition", **node}
    if node.get("type") == "group":
        node["conditions"] = [_normalize_rule_node(c) for c in node.get("conditions", [])]
    return node


_COMPARISON_ALIASES = {
    "gt": ">", "gte": ">=", "lt": "<", "lte": "<=", "eq": "==", "ne": "!=",
    ">": ">", ">=": ">=", "<": "<", "<=": "<=", "==": "==", "!=": "!=",
    "cross_above": "cross_above", "cross_below": "cross_below",
}


def _flat_condition(node: Any) -> Any:
    """Turn the flat rule shorthand into a canonical Condition dict.

    Accepts `{indicator: 'f', comparison: 'gt', value: 0}` and the mixed
    `{left, op, right}` form. Returns None when the node is not a flat
    condition, so callers can leave structures (groups/stops) untouched.
    """
    if not isinstance(node, dict):
        return None
    has_condition = any(
        key in node for key in ("indicator", "comparison", "left", "op", "right")
    )
    if not has_condition or "conditions" in node or "type" in node:
        return None
    left = node.get("left")
    indicator = node.get("indicator")
    if indicator is not None:
        left = {"ref": str(indicator)}
    comparison = node.get("comparison") or node.get("op")
    if comparison is None:
        comparison = ">"
    right = node.get("right")
    if right is None:
        if "value" in node:
            right = {"value": node.get("value")}
        else:
            return None
    if left is None:
        return None
    op = _COMPARISON_ALIASES.get(str(comparison).strip().lower())
    if op is None:
        op = _COMPARISON_ALIASES.get(str(comparison).strip(), str(comparison))
    result = {"left": left, "op": op, "right": right}
    # Keep unknown keys so validation rejects them (e.g. a guessed `offset`).
    for key, val in node.items():
        if key not in {"indicator", "comparison", "left", "op", "right", "value"}:
            result[key] = val
    return result


def _normalize_rule_side(node: Any) -> Any:
    """Normalize one side, converting a flat condition into the long group."""
    flat = _flat_condition(node)
    if flat is not None:
        return _normalize_rule_node({"conditions": [flat]})
    return _normalize_rule_node(node)


def _normalize_rules(rules: Any) -> Any:
    if not isinstance(rules, dict):
        return rules
    out = dict(rules)
    for section in ("entry", "exit"):
        sec = out.get(section)
        if isinstance(sec, dict):
            sec = dict(sec)
            # A flat entry/exit (or a bare conditions list) is a LONG rule.
            # This is the shape the tool description used to document; it keeps
            # loading while the canonical form is nested per side.
            if "long" not in sec and "short" not in sec:
                if _flat_condition(sec) is not None or "conditions" in sec:
                    sec = {"long": sec}
            for side in ("long", "short"):
                if sec.get(side) is not None:
                    sec[side] = _normalize_rule_side(sec[side])
            out[section] = sec
    return out


def parse_strategy(source: Union[str, dict[str, Any]]) -> StrategySpec:
    """Parse a strategy from YAML/JSON text or a dict, normalizing shorthands.

    Accepts the mission's document shape, where identity lives under a
    top-level `strategy:` block and the rest (universe, timeframes, indicators,
    rules, ...) is top-level; the two are merged.
    """
    if isinstance(source, str):
        text = source.strip()
        if text.startswith("{"):
            data = json.loads(text)
        else:
            data = yaml.safe_load(text)
    else:
        data = dict(source)
    if not isinstance(data, dict):
        raise ValueError("strategy must be an object")
    if isinstance(data.get("strategy"), dict):
        identity = dict(data.pop("strategy"))
        identity.update(data)
        data = identity
    if "indicators" in data:
        data["indicators"] = _normalize_indicators(data["indicators"])
    if "rules" in data:
        data["rules"] = _normalize_rules(data["rules"])
    # `risk.position_sizing` shorthand from the mission example.
    risk = data.get("risk")
    if isinstance(risk, dict) and "position_sizing" in risk and "position_sizing" not in data:
        data["position_sizing"] = risk.pop("position_sizing")
    return StrategySpec.model_validate(data)


# ── Validation ───────────────────────────────────────────────────────────────

@dataclass
class ValidationIssue:
    code: str
    message: str
    path: str = ""
    severity: Literal["error", "warning"] = "error"

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "path": self.path,
                "severity": self.severity}


SUPPORTED_ASSET_CLASSES = {
    "equity", "etf", "fund", "crypto", "fx", "commodity", "index",
    "future", "option", "bond", "macro",
}


def _collect_operands(node: RuleNode, path: str, out: list[tuple[str, Operand]]) -> None:
    if isinstance(node, Condition):
        out.append((f"{path}.left", node.left))
        out.append((f"{path}.right", node.right))
    else:
        for i, child in enumerate(node.conditions):
            _collect_operands(child, f"{path}[{i}]", out)


def _operand_refs(operand: Operand, out: list[tuple[str, str]]) -> None:
    """Collect every reference inside an operand (including nested expressions)."""
    if operand.ref is not None:
        out.append(("", operand.ref))
    if operand.expr is not None:
        _expr_refs(operand.expr, out)


def _expr_refs(expr: Any, out: list[tuple[str, str]]) -> None:
    if isinstance(expr, BinaryExpr):
        _operand_refs(expr.left, out)
        _operand_refs(expr.right, out)
    elif isinstance(expr, (UnaryExpr, LagExpr)):
        _operand_refs(expr.operand, out)


def _validate_group(node: RuleNode, path: str, known_refs: set[str],
                    issues: list[ValidationIssue]) -> None:
    operands: list[tuple[str, Operand]] = []
    _collect_operands(node, path, operands)
    for opath, operand in operands:
        refs: list[tuple[str, str]] = []
        _operand_refs(operand, refs)
        for _, ref in refs:
            ref = ref.strip()
            if ref.lower() in PRICE_FIELDS or ref in known_refs:
                continue
            issues.append(ValidationIssue(
                "UNKNOWN_REFERENCE",
                f"unknown reference {ref!r}; known: {sorted(known_refs)} + price fields",
                opath,
            ))
        if isinstance(operand.expr, LagExpr) and operand.expr.bars < 1:
            issues.append(ValidationIssue(
                "BAD_LAG", "lag bars must be >= 1", opath))


def validate_strategy(spec: StrategySpec) -> list[ValidationIssue]:
    """Return every validation issue (never raises). Empty list = valid."""
    issues: list[ValidationIssue] = []

    if not spec.id or not spec.id.strip():
        issues.append(ValidationIssue("MISSING_ID", "strategy id is required", "id"))
    if not spec.name or not spec.name.strip():
        issues.append(ValidationIssue("MISSING_NAME", "strategy name is required", "name"))
    if spec.asset_class and spec.asset_class not in SUPPORTED_ASSET_CLASSES:
        issues.append(ValidationIssue(
            "UNSUPPORTED_ASSET_CLASS",
            f"asset_class {spec.asset_class!r} is not supported",
            "asset_class",
        ))
    # The market decides settlement, lots, price limits and shorting. An unknown
    # market is an ERROR (the result would be silently US-shaped), and a retail
    # short in a market that bans it is an ERROR before any bar is processed.
    if not market_rules.is_known(spec.market):
        issues.append(ValidationIssue(
            "UNKNOWN_MARKET",
            f"market {spec.market!r} is not known; known: {', '.join(market_rules.MARKETS)}",
            "market",
        ))
    else:
        allowed, reason = market_rules.rules_for(spec.market).can_short()
        if not allowed and spec.risk.allow_short:
            issues.append(ValidationIssue(
                "MARKET_SHORT_NOT_PERMITTED",
                f"{reason}; set risk.allow_short=false or choose a different market",
                "risk.allow_short",
            ))
    if not spec.universe.symbols:
        issues.append(ValidationIssue("EMPTY_UNIVERSE", "at least one symbol is required",
                                      "universe.symbols"))
    if spec.timeframes.primary not in INTERVAL_SECONDS:
        issues.append(ValidationIssue(
            "BAD_PRIMARY_TIMEFRAME",
            f"primary timeframe {spec.timeframes.primary!r} is not supported",
            "timeframes.primary",
        ))
    for tf in spec.timeframes.confirmation:
        if tf not in INTERVAL_SECONDS:
            issues.append(ValidationIssue("BAD_TIMEFRAME", f"unsupported timeframe {tf!r}",
                                          "timeframes.confirmation"))
        elif (spec.timeframes.primary in INTERVAL_SECONDS
              and INTERVAL_SECONDS[tf] <= INTERVAL_SECONDS[spec.timeframes.primary]):
            issues.append(ValidationIssue(
                "CONFIRMATION_NOT_HIGHER",
                f"confirmation timeframe {tf!r} must be higher than primary "
                f"{spec.timeframes.primary!r}",
                "timeframes.confirmation",
            ))

    # Indicators + their output keys.
    known_refs: set[str] = set()
    seen_ids: set[str] = set()
    for i, decl in enumerate(spec.indicators):
        path = f"indicators[{i}]"
        try:
            ind.resolve_spec(decl.to_spec())
        except ind.IndicatorError as exc:
            issues.append(ValidationIssue("BAD_INDICATOR", str(exc), path))
            continue
        rid = decl.id or decl.to_spec().resolved_id()
        if decl.id:
            if decl.id in seen_ids:
                issues.append(ValidationIssue("DUPLICATE_INDICATOR_ID",
                                              f"duplicate indicator id {decl.id!r}", path))
            seen_ids.add(decl.id)
        for key in ind.output_keys(decl.to_spec()):
            if key in known_refs:
                issues.append(ValidationIssue("DUPLICATE_INDICATOR_OUTPUT",
                                              f"indicator output {key!r} declared twice", path))
            known_refs.add(key)
        # Require an explicit id when a custom source/params make the key opaque.
        if rid not in known_refs and not any(k.startswith(rid) for k in known_refs):
            known_refs.add(rid)

    # Rules.
    rules = spec.rules
    if rules.entry.long is None and rules.entry.short is None:
        issues.append(ValidationIssue(
            "NO_ENTRY_RULES",
            "at least one of entry.long / entry.short is required — expected "
            "rules.entry.long (e.g. {conditions: [{left, op, right}]}), not a "
            "flat rules.entry",
            "rules.entry",
        ))
    if rules.entry.long is not None:
        _validate_group(rules.entry.long, "rules.entry.long", known_refs, issues)
    if rules.entry.short is not None:
        _validate_group(rules.entry.short, "rules.entry.short", known_refs, issues)
    if rules.exit.long is not None:
        _validate_group(rules.exit.long, "rules.exit.long", known_refs, issues)
    if rules.exit.short is not None:
        _validate_group(rules.exit.short, "rules.exit.short", known_refs, issues)

    def _has_atr_output() -> bool:
        return any(ref == "atr" or ref.startswith("atr_") for ref in known_refs)

    for name, sl in (("stop_loss", rules.exit.stop_loss),
                     ("trailing_stop", rules.exit.trailing_stop)):
        if sl is not None:
            if sl.value <= 0:
                issues.append(ValidationIssue("BAD_STOP_VALUE",
                                              f"{name}.value must be > 0", f"rules.exit.{name}"))
            if sl.type == "atr":
                if sl.atr_indicator and sl.atr_indicator not in known_refs:
                    issues.append(ValidationIssue("UNKNOWN_ATR_INDICATOR",
                                                  f"{sl.atr_indicator!r} is not a declared indicator",
                                                  f"rules.exit.{name}.atr_indicator"))
                elif not sl.atr_indicator and not _has_atr_output():
                    issues.append(ValidationIssue(
                        "MISSING_ATR_INDICATOR",
                        f"{name} uses type 'atr' but no atr indicator is declared; add an "
                        "indicator {type: 'atr', params: {period: 14}} or set "
                        f"rules.exit.{name}.atr_indicator — without one the stop is never placed",
                        f"rules.exit.{name}.atr_indicator"))
    if rules.exit.take_profit is not None and rules.exit.take_profit.value <= 0:
        issues.append(ValidationIssue("BAD_TAKE_PROFIT",
                                      "take_profit.value must be > 0", "rules.exit.take_profit"))
    if rules.exit.time_stop_bars is not None and rules.exit.time_stop_bars <= 0:
        issues.append(ValidationIssue("BAD_TIME_STOP", "time_stop_bars must be > 0",
                                      "rules.exit.time_stop_bars"))

    # Sizing.
    ps = spec.position_sizing
    required_value = ps.type not in ("equal_weight", "risk_parity")
    if required_value and (ps.value is None or ps.value <= 0):
        issues.append(ValidationIssue("BAD_SIZING_VALUE",
                                      f"position_sizing.value must be > 0 for {ps.type!r}",
                                      "position_sizing.value"))
    if ps.type in ("percent_equity",) and ps.value and ps.value > 100:
        issues.append(ValidationIssue("SIZING_OVER_100",
                                      "percent_equity above 100 implies leverage; "
                                      "set risk.max_leverage explicitly", "position_sizing.value",
                                      severity="warning"))
    if ps.type == "atr":
        if ps.atr_indicator and ps.atr_indicator not in known_refs:
            issues.append(ValidationIssue("UNKNOWN_ATR_INDICATOR",
                                          f"{ps.atr_indicator!r} is not a declared indicator",
                                          "position_sizing.atr_indicator"))
        elif not ps.atr_indicator and not _has_atr_output():
            issues.append(ValidationIssue(
                "MISSING_ATR_INDICATOR",
                "position_sizing uses type 'atr' but no atr indicator is declared; add an "
                "indicator {type: 'atr', params: {period: 14}} or set "
                "position_sizing.atr_indicator",
                "position_sizing.atr_indicator"))

    # Risk coherence.
    r = spec.risk
    if not r.allow_long and not r.allow_short:
        issues.append(ValidationIssue("NO_SIDE_ALLOWED",
                                      "allow_long and allow_short cannot both be false", "risk"))
    if r.max_position_pct is not None and r.max_position_pct <= 0:
        issues.append(ValidationIssue("BAD_RISK", "max_position_pct must be > 0",
                                      "risk.max_position_pct"))
    if r.max_leverage is not None and r.max_leverage <= 0:
        issues.append(ValidationIssue("BAD_RISK", "max_leverage must be > 0", "risk.max_leverage"))
    if r.max_gross_exposure is not None and r.max_leverage is not None \
            and r.max_gross_exposure > r.max_leverage:
        issues.append(ValidationIssue("RISK_INCONSISTENT",
                                      "max_gross_exposure exceeds max_leverage", "risk"))
    if r.require_stop and rules.exit.stop_loss is None and rules.exit.trailing_stop is None:
        issues.append(ValidationIssue("STOP_REQUIRED",
                                      "risk.require_stop is set but no stop is configured",
                                      "risk.require_stop"))

    # Execution.
    if spec.execution.latency_bars < 0:
        issues.append(ValidationIssue("BAD_LATENCY", "latency_bars cannot be negative",
                                      "execution.latency_bars"))
    if spec.execution.fill_at == "close" and spec.execution.latency_bars == 0:
        issues.append(ValidationIssue(
            "AMBIGUOUS_FILL_TIMING",
            "fill_at='close' with latency_bars=0 can fill on the same bar the signal is "
            "computed; set latency_bars>=1 or fill_at='next_open'",
            "execution.fill_at", severity="warning"))

    # Indicator timeframe ordering (a higher timeframe must be declared).
    valid_tfs = {None, spec.timeframes.primary} | set(spec.timeframes.confirmation)
    for i, decl in enumerate(spec.indicators):
        if decl.timeframe is not None and decl.timeframe not in valid_tfs:
            issues.append(ValidationIssue(
                "INDICATOR_TF_UNORDERED",
                f"indicator timeframe {decl.timeframe!r} is neither the primary nor a "
                "declared confirmation timeframe",
                f"indicators[{i}].timeframe"))
    return issues


def errors_only(issues: list[ValidationIssue]) -> list[ValidationIssue]:
    return [i for i in issues if i.severity == "error"]


# ── Version helpers ──────────────────────────────────────────────────────────

VersionPart = Literal["major", "minor", "patch"]


def normalize_version(version: Optional[str]) -> Optional[str]:
    """Accept ``v2.0.1`` and ``2.0.1`` identically at a tool boundary.

    This affects LOOKUP only: stored version strings are never rewritten. Only
    a leading v/V followed by a digit is stripped, so a word that merely starts
    with "v" is left alone.
    """
    if version is None:
        return None
    text = str(version).strip()
    if len(text) > 1 and text[0] in ("v", "V") and text[1].isdigit():
        return text[1:]
    return text


def parse_semver(version: str) -> tuple[int, int, int]:
    core = str(version).split("-")[0].split("+")[0]
    parts = core.split(".")
    while len(parts) < 3:
        parts.append("0")
    try:
        return int(parts[0]), int(parts[1]), int(parts[2])
    except ValueError as exc:
        raise ValueError(f"invalid semver {version!r}") from exc


def bump_version(version: str, part: VersionPart = "patch") -> str:
    major, minor, patch = parse_semver(version)
    if part == "major":
        return f"{major + 1}.0.0"
    if part == "minor":
        return f"{major}.{minor + 1}.0"
    return f"{major}.{minor}.{patch + 1}"


__all__ = [
    "BinaryExpr",
    "CommissionModel",
    "Condition",
    "Expr",
    "LagExpr",
    "UnaryExpr",
    "EntryRules",
    "ExecutionAssumptions",
    "ExitRules",
    "Group",
    "IndicatorDecl",
    "MarketImpactModel",
    "PositionSizing",
    "RiskRules",
    "RuleNode",
    "Rules",
    "SizingType",
    "SlippageModel",
    "SpreadModel",
    "StopSpec",
    "StrategySpec",
    "TakeProfitSpec",
    "Timeframes",
    "TrailingStopSpec",
    "Universe",
    "ValidationIssue",
    "bump_version",
    "errors_only",
    "normalize_version",
    "parse_semver",
    "parse_strategy",
    "validate_strategy",
]
