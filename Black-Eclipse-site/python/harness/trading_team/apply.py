"""The supervised strategy apply path.

This is the one place the trading team may *change* a strategy bot. It is
deliberately narrow:

* a candidate is a new immutable version, validated like any other spec;
* the gate requires a completed backtest and an approved version;
* the bind is **shadow only** — a live or demo bind is refused here;
* the bot is re-prepared with a fresh shadow trial, pinned to the new version.

There is no order path and no live write. The operator's explicit phrase, or the
single-use approval in the agent tool, is required before this runs.
"""

from __future__ import annotations

from typing import Any, Optional

from ..quant.strategy import StrategySpec, bump_version, errors_only, validate_strategy


class ApplyError(ValueError):
    """A stable refusal code, never a bare exception."""

    def __init__(self, code: str, message: str, *, detail: Optional[dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail or {}

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, **self.detail}


def _backtest(store: Any, strategy_id: str, version: str) -> Optional[dict[str, Any]]:
    for row in store.list_experiments(strategy_id=strategy_id, limit=200):
        if str(row.get("strategyVersion") or row.get("version") or "") != str(version):
            continue
        if str(row.get("kind") or "") != "backtest":
            continue
        if str(row.get("status") or "").lower() in ("completed", "complete", "ok"):
            return row
    return None


_RESEARCH_KINDS = ("walk_forward", "monte_carlo", "robustness")
_COMPLETE = ("completed", "complete", "ok", "passed", "pass")


def research_evidence(store: Any, strategy_id: str, version: str) -> dict[str, Any]:
    """The out-of-sample research experiments recorded for one version."""
    rows = store.list_experiments(strategy_id=strategy_id, limit=200)
    found: dict[str, Any] = {}
    for kind in _RESEARCH_KINDS:
        match = next(
            (
                row for row in rows
                if str(row.get("strategyVersion") or row.get("version") or "") == str(version)
                and str(row.get("kind") or "") == kind
                and str(row.get("status") or "").lower() in _COMPLETE
            ),
            None,
        )
        found[kind] = (
            {"id": match.get("id"), "status": match.get("status")}
            if match is not None else None
        )
    return found


def gate(
    store: Any, strategy_id: str, version: str, *, require_research: bool = False,
) -> dict[str, Any]:
    """The evidence a candidate must already have before it can be bound."""
    try:
        meta = store.version_meta(strategy_id, version)
    except Exception as exc:  # noqa: BLE001 - a missing version is a domain refusal
        raise ApplyError(
            "CANDIDATE_NOT_FOUND", str(exc),
            detail={"strategyId": strategy_id, "version": version},
        ) from exc
    backtest = _backtest(store, strategy_id, version)
    if backtest is None:
        raise ApplyError(
            "BACKTEST_REQUIRED",
            "the candidate has no completed backtest; run the backtest gate first",
            detail={"strategyId": strategy_id, "version": version},
        )
    if not store.is_approved(strategy_id, version):
        raise ApplyError(
            "APPROVAL_REQUIRED",
            "the candidate version is not approved; approve it before binding",
            detail={"strategyId": strategy_id, "version": version},
        )
    research = research_evidence(store, strategy_id, version)
    if require_research:
        missing = [kind for kind, found in research.items() if not found]
        if missing:
            raise ApplyError(
                "RESEARCH_REQUIRED",
                "the team path requires completed out-of-sample research: "
                + ", ".join(missing),
                detail={"missing": missing, "research": research},
            )
    return {
        "strategyId": strategy_id,
        "version": version,
        "contentHash": meta.get("contentHash"),
        "immutable": bool(meta.get("immutable")),
        "backtest": {
            "id": backtest.get("id"),
            "status": backtest.get("status"),
            "createdAt": backtest.get("createdAt"),
        },
        "approved": True,
        "research": research,
        "researchComplete": all(bool(found) for found in research.values()),
    }


def create_candidate(
    store: Any,
    strategy_id: str,
    base_version: str,
    updates: dict[str, Any],
    *,
    bump: str = "patch",
) -> dict[str, Any]:
    """Create a new immutable candidate version from a bounded spec patch.

    The base is resolved first; `updates` is merged at the top level and the
    version is bumped. The result is validated with the SAME rules as any other
    strategy, so an invalid candidate is refused before it is stored.
    """
    if not isinstance(updates, dict) or not updates:
        raise ApplyError("UPDATES_REQUIRED", "a candidate needs at least one spec change")
    try:
        current = store.get_strategy(strategy_id, base_version)
    except Exception as exc:  # noqa: BLE001
        raise ApplyError("BASE_NOT_FOUND", str(exc),
                         detail={"strategyId": strategy_id, "version": base_version}) from exc
    spec = dict(current["spec"])
    # A candidate is a version of the SAME strategy: neither its identity nor
    # its version may be smuggled through the patch.
    updates = {
        key: value for key, value in updates.items() if key not in ("id", "version")
    }
    spec.update(updates)
    spec["version"] = bump_version(str(current["version"]), bump)  # type: ignore[arg-type]
    try:
        candidate = StrategySpec.model_validate(spec)
    except Exception as exc:  # noqa: BLE001
        raise ApplyError("CANDIDATE_INVALID", str(exc)) from exc
    issues = errors_only(validate_strategy(candidate))
    if issues:
        raise ApplyError(
            "CANDIDATE_INVALID",
            "the candidate spec is invalid",
            detail={"issues": [issue.to_dict() for issue in issues]},
        )
    return store.save_strategy(candidate)


def apply_candidate(
    *,
    store: Any,
    automations: Any,
    live: Any,
    bot_id: str,
    strategy_id: str,
    candidate_version: str,
    mode: str = "shadow",
    symbols: Optional[list[str]] = None,
    timeframe: str = "",
    confirmation: str = "",
    actor: str = "trading-team",
    require_research: bool = False,
) -> dict[str, Any]:
    """Bind an approved, backtested candidate to a bot and re-prepare it.

    Shadow only by construction. The returned dict names what changed, the
    evidence that allowed it, and the fresh trial.
    """
    if str(mode or "").lower() != "shadow":
        raise ApplyError(
            "SHADOW_ONLY",
            "the automated apply path may only bind a SHADOW bot; demo/live is an operator action",
        )
    bot = automations.get(bot_id)
    if bot is None:
        raise ApplyError("BOT_NOT_FOUND", f"no bot {bot_id!r}", detail={"botId": bot_id})
    if str(getattr(bot.action, "type", "")) != "run_strategy":
        raise ApplyError("NOT_A_STRATEGY_BOT", "this automation is not a strategy bot",
                         detail={"botId": bot_id})

    config = dict(bot.action.config or {})
    current_version = str(config.get("strategyVersion") or "")
    if current_version == str(candidate_version):
        raise ApplyError("ALREADY_BOUND", "the bot is already pinned to this candidate version")

    expected = f"APPLY SHADOW {strategy_id} {candidate_version}"
    if confirmation.strip() != expected:
        raise ApplyError(
            "CONFIRMATION_REQUIRED",
            f"type {expected!r} exactly to bind the candidate",
            detail={"requiredPhrase": expected},
        )

    evidence = gate(
        store, strategy_id, candidate_version, require_research=require_research,
    )
    chosen_symbols = [
        str(symbol).strip().upper()
        for symbol in (symbols or config.get("symbols") or [])
        if str(symbol).strip()
    ]
    if not chosen_symbols:
        raise ApplyError("SYMBOLS_REQUIRED", "the bot has no symbol universe to prepare")

    new_config = {
        **config,
        "strategyId": strategy_id,
        "strategyVersion": candidate_version,
        "mode": "shadow",
        "connectionId": "",
        "trialId": "",
        "consent": None,
        "dryRun": False,
        "symbols": chosen_symbols,
        "timeframe": timeframe or str(config.get("timeframe") or "H1"),
    }
    action = bot.action.model_copy(update={"config": new_config})
    bound = automations.update(bot_id, {"action": action}, updated_by=actor)

    trial = live.prepare(
        strategy_id=strategy_id,
        version=candidate_version,
        symbols=chosen_symbols,
        mode="shadow",
        timeframe=new_config["timeframe"],
        bot_id=bot_id,
        bot_version=bound.version,
        automation_id=bot_id,
    )
    trial_id = str(trial.get("id") or "")
    prepared = automations.attach_trading(
        bot_id,
        trial_id=trial_id,
        consent=None,
        config_patch={"mode": "shadow", "dryRun": False},
    )
    return {
        "applied": True,
        "botId": bot_id,
        "fromVersion": current_version,
        "toVersion": str(candidate_version),
        "mode": "shadow",
        "boundVersion": bound.version,
        "preparedVersion": prepared.version,
        "trialId": trial_id,
        "trial": trial,
        "evidence": evidence,
        "automation": prepared.public(),
        "note": "Bound to a SHADOW bot and re-prepared; live/demo promotion remains an operator action.",
    }


__all__ = [
    "ApplyError", "apply_candidate", "create_candidate", "gate", "research_evidence",
]
