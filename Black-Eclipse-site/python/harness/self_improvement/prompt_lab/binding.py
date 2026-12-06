"""Phase 8: scoped application of an optimised prompt.

An optimised prompt is never global by default. A deterministic binding maps a
run's scope to a variant; no model chooses the prompt at runtime. The base
prompt is the fallback for every unmatched run.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterable, Optional

from .contract import PROTECTED_TARGET_PREFIXES, PromptTarget

SCOPE_ORDER: tuple[str, ...] = (
    "skill",
    "task_family",
    "agent",
    "model_family",
    "surface",
    "global",
)

FINANCE_CRITICAL_PREFIXES: tuple[str, ...] = (
    "finance.",
    "trading.",
    "portfolio.",
    "orderflow.",
)


@dataclass(frozen=True)
class PromptVariantBinding:
    targetId: str
    scope: str
    variantId: str
    variantVersion: str = "1"
    activationState: str = "active"  # shadow | canary | active | rolled_back
    evidenceRunIds: tuple[str, ...] = ()
    rollbackTo: str = ""
    activatedBy: str = ""
    activatedAt: str = ""
    #: The bounded target definition the variant belongs to. A runtime applies
    #: only a system_block/system_prompt/tool_guidance target; other kinds need
    #: their own owner (skill runtime, delegation, task scorer).
    target: dict[str, Any] = field(default_factory=dict)
    #: The measured instruction text. Kept with the binding so the runtime never
    #: has to scan session history to resolve a prompt.
    variantText: str = ""

    def __post_init__(self) -> None:
        if not str(self.targetId or "").strip():
            raise ValueError("targetId is required")
        if not str(self.scope or "").strip():
            raise ValueError("scope is required")
        if not str(self.variantId or "").strip():
            raise ValueError("variantId is required")
        if self.activationState not in ("shadow", "canary", "active", "rolled_back"):
            raise ValueError("activationState must be shadow/canary/active/rolled_back")
        object.__setattr__(
            self, "evidenceRunIds",
            tuple(str(item) for item in (self.evidenceRunIds or ()) if str(item)),
        )
        object.__setattr__(self, "target", dict(self.target or {}))
        object.__setattr__(self, "variantText", str(self.variantText or ""))

    @property
    def prefix(self) -> str:
        return str(self.scope).split(":", 1)[0]

    @property
    def key(self) -> str:
        return str(self.scope).split(":", 1)[1] if ":" in self.scope else ""

    @property
    def specificity(self) -> int:
        try:
            return len(SCOPE_ORDER) - SCOPE_ORDER.index(self.prefix)
        except ValueError:
            return -1

    def matches(self, context: dict[str, Any]) -> bool:
        if self.prefix == "global":
            return True
        value = context.get(self.prefix)
        return str(value or "") == self.key

    def to_dict(self) -> dict[str, Any]:
        return {
            "targetId": self.targetId,
            "scope": self.scope,
            "variantId": self.variantId,
            "variantVersion": self.variantVersion,
            "activationState": self.activationState,
            "evidenceRunIds": list(self.evidenceRunIds),
            "rollbackTo": self.rollbackTo,
            "activatedBy": self.activatedBy,
            "activatedAt": self.activatedAt,
            "target": dict(self.target),
            "variantText": self.variantText,
        }


def resolve_prompt_binding(
    bindings: Iterable[PromptVariantBinding],
    *,
    targetId: str = "",
    context: Optional[dict[str, Any]] = None,
    allow_canary: bool = False,
) -> Optional[PromptVariantBinding]:
    """Return the most specific active binding for this run, or None for base.

    Ordering is deterministic: skill > task_family > agent > model_family >
    surface > global. A canary binding is only visible when the caller explicitly
    admits a canary scope.
    """
    lookup = dict(context or {})
    candidates = [
        binding for binding in (bindings or ())
        if (not targetId or binding.targetId == targetId)
        and binding.activationState in ({"active", "canary"} if allow_canary else {"active"})
        and binding.matches(lookup)
    ]
    if not candidates:
        return None
    candidates.sort(key=lambda item: (-item.specificity, item.variantId))
    return candidates[0]


def apply_prompt_binding(
    system_prompt: str,
    bindings: Iterable[PromptVariantBinding],
    *,
    context: dict[str, Any],
    targetId: str = "",
    allow_canary: bool = False,
) -> str:
    """Apply the most specific active binding to a run's system prompt.

    Only prompt surfaces the graph owns are applied here: a system block, a full
    system prompt, or tool guidance. Skill/task/subagent targets need their own
    owner and are deliberately left untouched. No binding = the byte-identical
    base prompt.
    """
    binding = resolve_prompt_binding(
        bindings, targetId=targetId, context=context, allow_canary=allow_canary,
    )
    if binding is None or not binding.variantText or not binding.target:
        return system_prompt
    try:
        target = PromptTarget(**dict(binding.target))
    except (TypeError, ValueError):
        return system_prompt
    if target.kind == "system_block":
        return target.render(binding.variantText)
    if target.kind == "system_prompt":
        return binding.variantText
    if target.kind == "tool_guidance":
        return f"{system_prompt}\n\n## Tool guidance\n{binding.variantText}"
    return system_prompt


def should_defer_optimization(
    target_id: str,
    *,
    now: Optional[datetime] = None,
    market_open: bool = False,
) -> bool:
    """Finance-critical targets wait until the market session is closed."""
    current = now or datetime.now(timezone.utc)
    if not market_open:
        return False
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    if any(str(target_id).startswith(prefix) for prefix in FINANCE_CRITICAL_PREFIXES):
        return True
    if any(str(target_id).startswith(prefix) for prefix in PROTECTED_TARGET_PREFIXES):
        return True
    return False


__all__ = [
    "FINANCE_CRITICAL_PREFIXES",
    "PromptVariantBinding",
    "SCOPE_ORDER",
    "resolve_prompt_binding",
    "should_defer_optimization",
]
