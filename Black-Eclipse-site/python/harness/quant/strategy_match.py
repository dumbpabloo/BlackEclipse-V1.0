"""Strategy identity: dedupe scoring, resolution and version normalisation.

The registry used to grow one id per attempt. This module gives the tool layer a
deterministic way to answer two questions before a write:

  * "is this spec already stored?" (``find_duplicate_candidates``)
  * "which existing strategy does this natural-language intent describe?"
    (``resolve_strategy``)

The scorer is intentionally field-based, not an opaque embedding: a candidate
comes with the fields that overlap, so the model can act on the reason. Nothing
here mutates a strategy or an experiment; callers decide.
"""

from __future__ import annotations

import re
from collections import Counter
from typing import Any, Iterable, Optional

#: Suffixes that are convention noise, not identity. A family is the tokens that
#: remain after these are stripped from the end of a name or id.
NOISE_SUFFIXES: tuple[str, ...] = (
    "ew25_control", "costctrl", "costed", "full", "oos",
)
#: A probe/smoke strategy must be named into the scratch namespace so it never
#: becomes first-class registry furniture. These ids are auto-archived after a
#: short TTL (see `QuantStore.list_strategies`).
SCRATCH_PREFIXES: tuple[str, ...] = ("scratch_", "smoke_")

_VERSION_SUFFIX = re.compile(r"_v\d+$", re.IGNORECASE)
_NON_WORD = re.compile(r"[^a-z0-9]+")
_STOPWORDS = frozenset({
    "a", "an", "and", "the", "in", "on", "of", "for", "to", "with", "by",
    "is", "are", "me", "my", "our", "that", "this", "it", "some", "something",
    "strategy", "strategies", "trading",
})

#: Deterministic intent expansion. These are vocabulary bridges, not a model:
#: "buys dips in a bull market" must reach a dip-entry strategy whose stored
#: name says ``dip``/``trend``. Every expansion is a literal the scorer uses.
INTENT_SYNONYMS: dict[str, tuple[str, ...]] = {
    "buy": ("buy", "long", "entry", "dip"),
    "buys": ("buy", "long", "entry", "dip"),
    "buying": ("buy", "long", "entry", "dip"),
    "dip": ("dip", "pullback", "entry", "mean", "reversion", "rsi"),
    "dips": ("dip", "pullback", "entry", "mean", "reversion", "rsi"),
    "bull": ("bull", "uptrend", "trend", "regime", "above"),
    "bear": ("bear", "downtrend", "trend", "regime", "below"),
    "market": ("market", "regime", "trend"),
    "momentum": ("momentum", "tsmom", "roc", "trend"),
    "trend": ("trend", "momentum", "sma", "ema", "regime"),
    "breakout": ("breakout", "donchian", "channel", "compression"),
    "mean": ("mean", "reversion", "bollinger", "rsi", "dip"),
    "reversion": ("mean", "reversion", "bollinger", "rsi", "dip"),
    "golden": ("golden", "cross", "sma", "ema"),
    "cross": ("cross", "crossover", "golden", "sma", "ema"),
    "volatility": ("volatility", "vol", "atr", "compression"),
    "bonds": ("bond", "tlt", "ief"),
    "gold": ("gold", "gld", "xauusd", "gc"),
}


def normalize_version(version: Optional[str]) -> Optional[str]:
    """Accept ``v2.0.1`` and ``2.0.1`` identically; stored values never change."""
    if version is None:
        return None
    text = str(version).strip()
    if len(text) > 1 and text[0] in ("v", "V") and text[1].isdigit():
        return text[1:]
    return text


def is_scratch_id(strategy_id: Any) -> bool:
    """True when an id declares itself a probe/smoke artifact."""
    return str(strategy_id or "").strip().lower().startswith(SCRATCH_PREFIXES)


def _clean_text(text: Any) -> str:
    return _NON_WORD.sub("_", str(text or "").lower()).strip("_")


def family_tokens(text: Any) -> list[str]:
    """Tokens of a name/id after stripping version and convention suffixes."""
    cleaned = _clean_text(text)
    changed = True
    while changed and cleaned:
        changed = False
        stripped = _VERSION_SUFFIX.sub("", cleaned)
        if stripped != cleaned:
            cleaned = stripped
            changed = True
        for suffix in NOISE_SUFFIXES:
            if cleaned.endswith("_" + suffix):
                cleaned = cleaned[: -(len(suffix) + 1)]
                changed = True
        cleaned = cleaned.strip("_")
    return [t for t in cleaned.split("_") if t]


def token_set(text: Any, *, drop_stopwords: bool = False) -> set[str]:
    tokens = set(family_tokens(text))
    if drop_stopwords:
        tokens -= _STOPWORDS
    return tokens


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _spec_dict(spec: Any) -> dict[str, Any]:
    if isinstance(spec, dict):
        return spec
    if hasattr(spec, "to_dict"):
        return spec.to_dict()
    return {}


def _indicator_signature(spec: dict[str, Any]) -> Counter:
    """A multiset of ``(type, sorted params)`` for structural overlap."""
    out: Counter = Counter()
    for decl in spec.get("indicators") or []:
        if not isinstance(decl, dict):
            continue
        params = decl.get("params") or {}
        frozen = tuple(sorted((str(k), str(v)) for k, v in params.items()))
        out[(str(decl.get("type") or "").lower(), frozen)] += 1
    return out


def _counter_jaccard(a: Counter, b: Counter) -> float:
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    intersection = sum((a & b).values())
    union = sum((a | b).values())
    return intersection / union if union else 0.0


def _param_values(spec: dict[str, Any]) -> set[str]:
    values: set[str] = set()
    for decl in spec.get("indicators") or []:
        if not isinstance(decl, dict):
            continue
        for value in (decl.get("params") or {}).values():
            values.add(str(value))
    return values


def _universe(spec: dict[str, Any]) -> set[str]:
    return {
        str(s).upper()
        for s in ((spec.get("universe") or {}).get("symbols") or [])
        if str(s).strip()
    }


def _primary_timeframe(spec: dict[str, Any]) -> str:
    return str((spec.get("timeframes") or {}).get("primary") or "1d")


def _describe_indicators(spec: dict[str, Any]) -> str:
    parts = []
    for decl in spec.get("indicators") or []:
        if not isinstance(decl, dict):
            continue
        params = ",".join(f"{k}={v}" for k, v in sorted((decl.get("params") or {}).items()))
        parts.append(f"{decl.get('type')}({params})" if params else str(decl.get("type")))
    return ", ".join(parts)


def _execution(spec: dict[str, Any]) -> dict[str, Any]:
    return spec.get("execution") or {}


def score_specs(incoming: Any, stored: Any) -> dict[str, Any]:
    """Score an incoming spec against one stored spec.

    Returns ``{"score": float, "fields": [...], "reason": str}``. The reason
    names the fields that overlap (and whether the only difference is cost),
    so a caller never sees a bare float.
    """
    a, b = _spec_dict(incoming), _spec_dict(stored)
    a_name, b_name = token_set(a.get("name")), token_set(b.get("name"))
    a_id, b_id = token_set(a.get("id")), token_set(b.get("id"))
    a_desc = token_set(a.get("description"), drop_stopwords=True)
    b_desc = token_set(b.get("description"), drop_stopwords=True)
    a_ind, b_ind = _indicator_signature(a), _indicator_signature(b)
    a_params, b_params = _param_values(a), _param_values(b)
    a_univ, b_univ = _universe(a), _universe(b)
    a_tf, b_tf = _primary_timeframe(a), _primary_timeframe(b)

    name_j = _jaccard(a_name, b_name)
    id_j = _jaccard(a_id, b_id)
    desc_j = _jaccard(a_desc, b_desc) if (a_desc or b_desc) else 0.5
    ind_j = _counter_jaccard(a_ind, b_ind)
    param_j = _jaccard(a_params, b_params) if (a_params or b_params) else 0.5
    univ_j = _jaccard(a_univ, b_univ)
    tf_eq = 1.0 if a_tf == b_tf else 0.0

    score = (
        0.20 * name_j
        + 0.10 * id_j
        + 0.05 * desc_j
        + 0.30 * ind_j
        + 0.15 * param_j
        + 0.15 * univ_j
        + 0.05 * tf_eq
    )
    # Identical rules over DIFFERENT instruments are a new strategy, not a
    # duplicate: universe compatibility is a hard part of identity. Cap rather
    # than reject so a genuinely overlapping multi-symbol spec still scores.
    if a_univ and b_univ and not (a_univ & b_univ):
        score *= 0.75
        universe_disjoint = True
    else:
        universe_disjoint = False

    fields: list[str] = []
    if ind_j >= 0.5:
        fields.append(f"same indicators ({_describe_indicators(a) or 'none'})")
    if param_j >= 0.5 and a_params:
        fields.append("same parameter set (" + ", ".join(sorted(a_params)) + ")")
    if univ_j >= 0.9 and a_univ:
        fields.append("same universe (" + ", ".join(sorted(a_univ)) + ")")
    elif universe_disjoint:
        fields.append("different universe")
    if tf_eq and a_tf:
        fields.append(f"same primary timeframe ({a_tf})")
    if name_j >= 0.5 or id_j >= 0.5:
        fields.append("same name/id family")
    structural = ind_j >= 0.9 and param_j >= 0.9 and univ_j >= 0.9 and tf_eq
    if structural and _execution(a) != _execution(b):
        fields.append("differs only in cost/execution model")
    if not fields:
        fields.append("no shared identity fields")

    return {"score": round(float(score), 4), "fields": fields, "reason": "; ".join(fields)}


def find_duplicate_candidates(
    incoming: Any, store: Any, *, threshold: float = 0.85,
    include_archived: bool = True,
) -> list[dict[str, Any]]:
    """Every stored strategy at or above ``threshold``, best first.

    Compares against the LATEST stored version of each id. Archived strategies
    are included by default: re-minting an archived duplicate would defeat the
    archive, and the caller still gets an explicit choice via ``force``.
    """
    candidates: list[dict[str, Any]] = []
    incoming_spec = _spec_dict(incoming)
    incoming_id = str(incoming_spec.get("id") or "")
    incoming_version = str(incoming_spec.get("version") or "")
    try:
        rows = store.list_strategies(include_archived=include_archived)
    except TypeError:  # a store without the keyword (never the real one)
        rows = store.list_strategies()
    for row in rows:
        try:
            record = store.get_strategy(row["id"])
        except Exception:  # noqa: BLE001 - a damaged row must not break dedupe
            continue
        # A NEW VERSION of the same id is the sanctioned way to change a
        # parameter; only re-creating the SAME id@version is a duplicate.
        if record["id"] == incoming_id and str(record.get("version")) != incoming_version:
            continue
        scored = score_specs(incoming_spec, record.get("spec") or {})
        if scored["score"] < threshold:
            continue
        candidates.append({
            "id": record["id"],
            "name": record.get("name"),
            "version": record.get("version"),
            "score": scored["score"],
            "reason": scored["reason"],
            "fields": scored["fields"],
            "archived": bool(record.get("archived")),
        })
    candidates.sort(key=lambda c: (-c["score"], c["id"]))
    return candidates


def _intent_tokens(intent: str) -> set[str]:
    tokens = token_set(intent, drop_stopwords=True)
    expanded: set[str] = set(tokens)
    for token in tokens:
        expanded.update(INTENT_SYNONYMS.get(token, ()))
    return expanded


def _candidate_tokens(record: dict[str, Any]) -> set[str]:
    spec = record.get("spec") or {}
    text = " ".join([
        str(record.get("name") or ""),
        str(record.get("description") or ""),
        str(spec.get("description") or ""),
        " ".join(str(i.get("type") or "") for i in spec.get("indicators") or []
                 if isinstance(i, dict)),
        " ".join(sorted(_universe(spec))),
        str((spec.get("metadata") or {}).get("family") or ""),
    ])
    return token_set(text)


def resolve_strategy(
    intent: str, store: Any, *, kind: Optional[str] = None,
    limit: int = 5,
) -> dict[str, Any]:
    """Rank stored strategies against a natural-language intent.

    Deterministic and read-only. When nothing scores, returns ``NO_MATCH`` plus
    the closest three instead of an error; the registry is not a failure.
    """
    wanted = _intent_tokens(intent)
    rows = store.list_strategies()
    scored: list[dict[str, Any]] = []
    for row in rows:
        try:
            record = store.get_strategy(row["id"])
        except Exception:  # noqa: BLE001
            continue
        spec = record.get("spec") or {}
        if kind:
            kind_text = str(kind).lower()
            haystack = " ".join([
                str(record.get("assetClass") or ""),
                str((spec.get("metadata") or {}).get("kind") or ""),
                str((spec.get("metadata") or {}).get("family") or ""),
            ]).lower()
            if kind_text not in haystack and kind_text not in str(record.get("name") or "").lower():
                continue
        candidate = _candidate_tokens(record)
        overlap = wanted & candidate
        # Score is coverage of the request, not raw set size: a long stored
        # description must not outrank a precise short name.
        coverage = len(overlap) / len(wanted) if wanted else 0.0
        exact_name = 1.0 if token_set(intent, drop_stopwords=True) & token_set(record.get("name")) else 0.0
        score = round(0.9 * coverage + 0.1 * exact_name, 4)
        matched = sorted(overlap)
        scored.append({
            "id": record["id"],
            "name": record.get("name"),
            "version": record.get("version"),
            "score": score,
            "reason": (
                "matched " + ", ".join(matched[:8])
                if matched else "closest by name only"
            ),
            "matched": matched,
        })
    scored.sort(key=lambda item: (-item["score"], item["id"]))
    if not scored:
        return {"status": "OK", "intent": intent, "matches": [], "closest": []}
    best = scored[0]["score"]
    matches = [s for s in scored if s["score"] > 0][:limit]
    closest = scored[:3]
    if best <= 0:
        return {
            "status": "NO_MATCH", "intent": intent, "matches": [],
            "closest": closest,
            "hint": "No stored strategy matches this intent; create one, or rephrase.",
        }
    return {
        "status": "OK", "intent": intent, "matches": matches,
        "closest": closest,
        "hint": "Reuse the best match and iterate with version_strategy instead of a new id.",
    }


def oos_coverage(windows: Iterable[dict[str, Any]]) -> dict[str, int]:
    """Count windows and how many carry a real out-of-sample block."""
    window_list = list(windows or [])
    with_oos = 0
    for window in window_list:
        oos = window.get("outOfSample") if isinstance(window, dict) else None
        if isinstance(oos, dict) and any(
            oos.get(key) is not None
            for key in ("total_return", "sharpe", "sortino", "max_drawdown", "trade_count")
        ):
            with_oos += 1
    return {"windows_run": len(window_list), "windows_with_oos": with_oos}


__all__ = [
    "INTENT_SYNONYMS",
    "NOISE_SUFFIXES",
    "SCRATCH_PREFIXES",
    "family_tokens",
    "find_duplicate_candidates",
    "is_scratch_id",
    "normalize_version",
    "oos_coverage",
    "resolve_strategy",
    "score_specs",
    "token_set",
]
