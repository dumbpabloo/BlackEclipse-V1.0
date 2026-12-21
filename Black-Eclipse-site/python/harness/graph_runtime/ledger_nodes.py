"""Graph Studio adapter nodes for the General Ledger (`ledger.*`).

Thin adapters over the ONE Python `LedgerService` bound at boot via
`set_ledger_service_provider`. Read nodes (`ledger.trial_balance`,
`ledger.close_preview`, `ledger.suspense_list`) never mutate the book;
`ledger.post` requires operator execution (refused on test/dry runs).
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from .model import ExecutionMode, PortDef, PortType, SideEffect
from .registry import ConfigField, NodeDef, NodeExecContext

_ALL = tuple(ExecutionMode)
_provider: Optional[Callable[[], Any]] = None


def set_ledger_service_provider(provider: Optional[Callable[[], Any]]) -> None:
    global _provider
    _provider = provider


def _service() -> Any:
    svc = _provider() if callable(_provider) else None
    if svc is None:
        raise RuntimeError("ledger service is not bound to graph_runtime")
    return svc


def _exec_trial_balance(ctx: NodeExecContext) -> dict[str, Any]:
    lid = str(ctx.config.get("ledger_id") or ctx.inputs.get("ledger_id") or "").strip()
    if not lid:
        raise ValueError("ledger_id is required")
    as_of = ctx.config.get("as_of") or ctx.inputs.get("as_of")
    return {"trialBalance": _service().trial_balance(lid, as_of=as_of)}


def _exec_close_preview(ctx: NodeExecContext) -> dict[str, Any]:
    lid = str(ctx.config.get("ledger_id") or ctx.inputs.get("ledger_id") or "").strip()
    if not lid:
        raise ValueError("ledger_id is required")
    return {"closeReport": _service().close_report(lid)}


def _exec_suspense_list(ctx: NodeExecContext) -> dict[str, Any]:
    lid = str(ctx.config.get("ledger_id") or ctx.inputs.get("ledger_id") or "").strip()
    if not lid:
        raise ValueError("ledger_id is required")
    code = str(ctx.config.get("suspense_account") or "9999").strip()
    return {"suspense": _service().list_suspense(lid, suspense_account=code)}


def _exec_post(ctx: NodeExecContext) -> dict[str, Any]:
    if getattr(ctx, "mode", None) == ExecutionMode.TEST:
        raise RuntimeError("ledger.post is refused in TEST mode")
    lid = str(ctx.config.get("ledger_id") or ctx.inputs.get("ledger_id") or "").strip()
    entry_date = ctx.config.get("entry_date") or ctx.inputs.get("entry_date")
    lines = ctx.inputs.get("lines") or ctx.config.get("lines") or []
    memo = str(ctx.config.get("memo") or ctx.inputs.get("memo") or "")
    external_id = ctx.config.get("external_id") or ctx.inputs.get("external_id")
    if not lid or not entry_date or not lines:
        raise ValueError("ledger_id, entry_date, and lines are required")
    entry = _service().post(
        lid,
        entry_date=entry_date,
        lines=lines,
        memo=memo,
        source="graph",
        external_id=external_id,
    )
    return {"entry": entry}


def build_ledger_nodes() -> list[NodeDef]:
    return [
        NodeDef(
            type="ledger.trial_balance",
            version="1.0.0",
            label="Ledger Trial Balance",
            category="finance",
            inputs=(
                PortDef(id="ledger_id", name="Ledger ID", type=PortType.STRING),
                PortDef(id="as_of", name="As of", type=PortType.STRING, optional=True),
            ),
            outputs=(PortDef(id="trialBalance", name="Trial Balance", type=PortType.OBJECT),),
            config_fields=(
                ConfigField("ledger_id", "string", "", max_length=120),
                ConfigField("as_of", "string", "", max_length=40),
            ),
            side_effects=SideEffect.READ,
            allowed_modes=_ALL,
            executor=_exec_trial_balance,
            metadata={"docs": "Derive the trial balance and balance checks for a ledger."},
        ),
        NodeDef(
            type="ledger.close_preview",
            version="1.0.0",
            label="Ledger Close Check",
            category="finance",
            inputs=(PortDef(id="ledger_id", name="Ledger ID", type=PortType.STRING),),
            outputs=(PortDef(id="closeReport", name="Close Report", type=PortType.OBJECT),),
            config_fields=(ConfigField("ledger_id", "string", "", max_length=120),),
            side_effects=SideEffect.READ,
            allowed_modes=_ALL,
            executor=_exec_close_preview,
            metadata={"docs": "Run the period close checklist with blockers and warnings."},
        ),
        NodeDef(
            type="ledger.suspense_list",
            version="1.0.0",
            label="Ledger Suspense List",
            category="finance",
            inputs=(PortDef(id="ledger_id", name="Ledger ID", type=PortType.STRING),),
            outputs=(PortDef(id="suspense", name="Suspense", type=PortType.OBJECT),),
            config_fields=(
                ConfigField("ledger_id", "string", "", max_length=120),
                ConfigField("suspense_account", "string", "9999", max_length=40),
            ),
            side_effects=SideEffect.READ,
            allowed_modes=_ALL,
            executor=_exec_suspense_list,
            metadata={"docs": "List open items parked in suspense (default 9999)."},
        ),
        NodeDef(
            type="ledger.post",
            version="1.0.0",
            label="Ledger Post Entry",
            category="finance",
            inputs=(
                PortDef(id="ledger_id", name="Ledger ID", type=PortType.STRING),
                PortDef(id="entry_date", name="Entry Date", type=PortType.STRING),
                PortDef(id="lines", name="Lines", type=PortType.ARRAY),
                PortDef(id="memo", name="Memo", type=PortType.STRING, optional=True),
                PortDef(id="external_id", name="External ID", type=PortType.STRING, optional=True),
            ),
            outputs=(PortDef(id="entry", name="Posted Entry", type=PortType.OBJECT),),
            config_fields=(
                ConfigField("ledger_id", "string", "", max_length=120),
                ConfigField("entry_date", "string", "", max_length=40),
                ConfigField("memo", "string", "", max_length=2000),
                ConfigField("external_id", "string", "", max_length=200),
            ),
            side_effects=SideEffect.WRITE,
            allowed_modes=_ALL,
            executor=_exec_post,
            metadata={"docs": "Post a balanced double-entry journal entry (refused in TEST mode)."},
        ),
    ]


__all__ = ["build_ledger_nodes", "set_ledger_service_provider"]