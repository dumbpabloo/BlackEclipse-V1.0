"""Prompt Lab operator routes (Phase 8).

Every route is operator-gated. The session route runs a bounded background
measurement; it never activates a prompt. Activation stays on the existing
surface-candidate path.
"""

from __future__ import annotations

import os
from dataclasses import fields
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from ..deps import require_operator, service
from ..evaluation.tasks import load_builtin_dataset, select_tasks
from ..schemas import ModelSettings
from ..self_improvement.models import HarnessSnapshot
from ..self_improvement.prompt_lab import (
    OptimizationSignals,
    PromptLabStore,
    PromptOptimizationConfig,
    PromptScorer,
    PromptTarget,
    build_model_invoke,
    evaluate_opportunity,
    run_prompt_optimization,
    session_from_dict,
    should_defer_optimization,
    stage_prompt_winner,
)

router = APIRouter(tags=["evolution"])


def _store() -> PromptLabStore:
    return PromptLabStore(service.store)


def _target(payload: dict[str, Any]) -> PromptTarget:
    try:
        return PromptTarget(
            id=str(payload["id"]),
            kind=str(payload.get("kind") or "system_block"),
            baseText=str(payload.get("baseText") or ""),
            slot=str(payload.get("slot") or "system_block"),
            immutablePrefix=str(payload.get("immutablePrefix") or ""),
            immutableSuffix=str(payload.get("immutableSuffix") or ""),
            maxChars=int(payload.get("maxChars") or 4_000),
            description=str(payload.get("description") or ""),
            requiredInvariants=tuple(payload.get("requiredInvariants") or ()),
            optimizable=bool(payload.get("optimizable", True)),
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"invalid prompt target: {exc}") from exc


@router.get("/evolution/prompt-lab/opportunities")
def list_opportunities(
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    return {"success": True, "opportunities": _store().list_opportunities(
        status=status, limit=limit,
    )}


@router.post("/evolution/prompt-lab/opportunities")
def create_opportunity(
    body: dict[str, Any],
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    target = _target(dict(body.get("target") or {}))
    try:
        signals = OptimizationSignals(**dict(body.get("signals") or {}))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"invalid signals: {exc}") from exc
    opportunity = evaluate_opportunity(
        target,
        str(body.get("triggerKind") or "operator_request"),
        str(body.get("evidenceSignature") or ""),
        signals,
        window=str(body.get("window") or ""),
        protected_by_policy=bool(body.get("protectedByPolicy")),
    )
    return {"success": True, "opportunity": _store().save_opportunity(opportunity)}


@router.post("/evolution/prompt-lab/opportunities/scan")
def scan_opportunities(
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    """Scan evaluation failures, user feedback, and learned skills into inert opportunities."""
    from ..evaluation.store import EvaluationStore  # noqa: PLC0415
    from ..self_improvement.prompt_lab import (  # noqa: PLC0415
        default_triggers,
        opportunities_from_failures,
        opportunities_from_feedback,
        opportunities_from_skills,
    )

    failure_triggers, feedback_triggers = default_triggers()
    store = _store()
    from_failures = opportunities_from_failures(
        EvaluationStore(service.store), failure_triggers,
    )
    from_feedback = opportunities_from_feedback(
        _feedback_store(), feedback_triggers,
    )
    from_skills = opportunities_from_skills(getattr(service, "skill_store", None))
    saved: list[dict[str, Any]] = []
    for opportunity in (
        *from_failures.opportunities,
        *from_feedback.opportunities,
        *from_skills.opportunities,
    ):
        saved.append(store.save_opportunity(opportunity))
    return {
        "success": True,
        "saved": len(saved),
        "opportunities": saved,
        "ignored": [*from_failures.ignored, *from_feedback.ignored, *from_skills.ignored],
    }


@router.get("/evolution/prompt-lab/sessions")
def list_sessions(
    limit: int = Query(default=50, ge=1, le=500),
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    return {"success": True, "sessions": _store().list_sessions(limit=limit)}


@router.get("/evolution/prompt-lab/sessions/{session_id}")
def get_session(
    session_id: str,
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    session = _store().get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="prompt lab session not found")
    return {"success": True, "session": session}


@router.post("/evolution/prompt-lab/sessions/{session_id}/stage")
def stage_session(
    session_id: str,
    body: Optional[dict[str, Any]] = None,
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    """Stage a persisted session's measured winner as an inert candidate."""
    payload = _store().get_session(session_id)
    if payload is None:
        raise HTTPException(status_code=404, detail="prompt lab session not found")
    try:
        session = session_from_dict(payload)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"invalid stored session: {exc}") from exc
    body = dict(body or {})
    base_payload = dict(body.get("baseSnapshot") or session.baseSnapshot or {})
    if base_payload:
        try:
            base = HarnessSnapshot(**base_payload)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail=f"invalid base snapshot: {exc}") from exc
    else:
        from ..agents import get_agent  # noqa: PLC0415
        from ..evaluation.candidate_invoker import base_snapshot_from_agent  # noqa: PLC0415

        base = base_snapshot_from_agent(get_agent(str(body.get("agent") or "eclipse-agent")))
    task_ids = [str(item) for item in (body.get("taskIds") or session.taskIds) if str(item)]
    if not task_ids:
        raise HTTPException(status_code=422, detail="the session records no task ids")
    staged = stage_prompt_winner(
        service.store,
        session,
        base=base,
        task_ids=task_ids,
        dataset=session.config.dataset,
        split=str(body.get("split") or session.config.split),
        scope=str(body.get("scope") or f"prompt-lab:{session.target.id}"),
        trials=session.config.trials,
        seed=session.config.seed,
    )
    return {"success": True, "staged": staged}


@router.get("/evolution/prompt-lab/bindings")
def list_bindings(
    targetId: Optional[str] = Query(default=None),
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    return {
        "success": True,
        "bindings": [item.to_dict() for item in _store().list_bindings(targetId=targetId)],
    }


@router.post("/evolution/prompt-lab/bindings")
def save_binding(
    body: dict[str, Any],
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    from ..self_improvement.prompt_lab import PromptVariantBinding  # noqa: PLC0415

    try:
        binding = PromptVariantBinding(
            targetId=str(body["targetId"]),
            scope=str(body["scope"]),
            variantId=str(body["variantId"]),
            variantVersion=str(body.get("variantVersion") or "1"),
            activationState=str(body.get("activationState") or "active"),
            evidenceRunIds=tuple(body.get("evidenceRunIds") or ()),
            rollbackTo=str(body.get("rollbackTo") or ""),
            activatedBy=str(body.get("activatedBy") or "operator"),
            activatedAt=str(body.get("activatedAt") or ""),
            target=dict(body.get("target") or {}),
            variantText=str(body.get("variantText") or ""),
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"invalid binding: {exc}") from exc
    return {"success": True, "binding": _store().save_binding(binding)}


@router.post("/evolution/prompt-lab/sessions")
async def start_session(
    body: dict[str, Any],
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    """Run a bounded Prompt Lab session and persist its trajectory.

    This is an explicit operator action. It never activates the winner; the
    response is evidence for the existing surface-candidate path.
    """
    # Front-door compatibility: the browser never sees provider vault keys, so a
    # live Prompt Lab session with `useStoredModel` prefers the `modelSettings`
    # injected server-side by Rust `be-server` (works for ANY configured
    # provider). Direct-Python / CLI callers fall back to env vars.
    if body.get("useStoredModel"):
        injected = body.get("modelSettings")
        if isinstance(injected, dict) and injected.get("provider") and injected.get("model"):
            settings = {
                "provider": str(injected["provider"]),
                "model": str(injected["model"]),
                "baseUrl": injected.get("baseUrl") or injected.get("base_url") or None,
                "apiKey": injected.get("apiKey") or injected.get("api_key") or None,
            }
        else:
            provider = str(body.get("provider") or "opencode-go")
            model = str(body.get("model") or "deepseek-v4.1-flash")
            base_url = str(body.get("baseUrl") or "https://opencode.ai/inference/go/openai/v1")
            key_var = "OPENCODE_API_KEY" if provider == "opencode" else "OPENCODE_GO_API_KEY"
            api_key = (os.environ.get(key_var) or "").strip()
            if not api_key:
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"No active model settings were injected and {key_var} is not configured. "
                        "Connect a provider in Settings → AI Provider first."
                    ),
                )
            settings = {
                "provider": provider,
                "model": model,
                "baseUrl": base_url,
                "apiKey": api_key,
            }
        if not body.get("scorerModel"):
            body["scorerModel"] = {**settings, "temperature": 0.0}
        if not body.get("optimizerModel"):
            body["optimizerModel"] = {**settings, "temperature": 1.0}

    target = _target(dict(body.get("target") or {}))
    if target.protected:
        raise HTTPException(status_code=422, detail="the target is protected")
    if should_defer_optimization(
        target.id, market_open=bool(body.get("marketOpen")),
    ):
        raise HTTPException(
            status_code=409,
            detail="finance-critical prompt targets are deferred while the market is open",
        )
    opportunity_id = str(body.get("opportunityId") or "")
    if opportunity_id:
        rows = _store().list_opportunities(limit=1000)
        opportunity = next((row for row in rows if row.get("id") == opportunity_id), None)
        if opportunity is None:
            raise HTTPException(status_code=404, detail="prompt lab opportunity not found")
        if not opportunity.get("eligible") or int(opportunity.get("tier") or 0) < 1:
            raise HTTPException(
                status_code=422,
                detail="the opportunity is not eligible for a Prompt Lab session",
            )
    try:
        dataset = load_builtin_dataset(str(body.get("dataset") or "benchmark_v1"))
        split = str(body.get("split") or "optimization")
        tasks = select_tasks(dataset, split=split)
    except Exception as exc:  # noqa: BLE001 - unknown dataset is a 422
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    wanted = {str(item) for item in (body.get("taskIds") or []) if str(item)}
    if wanted:
        tasks = [task for task in tasks if task.id in wanted]
    if not tasks:
        raise HTTPException(status_code=422, detail="the session selected no tasks")

    config_payload = {key: value for key, value in dict(body.get("config") or {}).items()
                      if key in {field.name for field in fields(PromptOptimizationConfig)}}
    config_payload.setdefault("dataset", str(body.get("dataset") or "benchmark_v1"))
    try:
        config = PromptOptimizationConfig(**config_payload)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=f"invalid config: {exc}") from exc

    live = bool(body.get("live"))
    scorer_settings = None
    optimizer_settings = None
    if body.get("scorerModel"):
        scorer_settings = ModelSettings(**dict(body["scorerModel"]))
        if scorer_settings.temperature is None:
            scorer_settings = scorer_settings.model_copy(update={"temperature": 0.0})
    if body.get("optimizerModel"):
        optimizer_settings = ModelSettings(**dict(body["optimizerModel"]))
        if optimizer_settings.temperature is None:
            optimizer_settings = optimizer_settings.model_copy(
                update={"temperature": config.optimizerTemperature},
            )
    if live and (scorer_settings is None or optimizer_settings is None):
        raise HTTPException(
            status_code=422,
            detail="the live tier needs explicit scorerModel and optimizerModel settings",
        )
    if live and (config.maxCostUsd is None or float(config.maxCostUsd) <= 0):
        raise HTTPException(
            status_code=422,
            detail="the live tier needs a positive maxCostUsd budget",
        )
    if live and (config.maxTokens is None or int(config.maxTokens) <= 0):
        raise HTTPException(
            status_code=422,
            detail="the live tier needs a positive maxTokens budget",
        )
    base_payload = dict(body.get("baseSnapshot") or {})
    if base_payload:
        try:
            base = HarnessSnapshot(**base_payload)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail=f"invalid base snapshot: {exc}") from exc
    else:
        from ..agents import get_agent  # noqa: PLC0415
        from ..evaluation.candidate_invoker import base_snapshot_from_agent  # noqa: PLC0415

        base = base_snapshot_from_agent(get_agent(str(body.get("agent") or "eclipse-agent")))

    scorer = PromptScorer(
        service.store, base=base, live=live, model_settings=scorer_settings,
    )
    invoke = build_model_invoke(optimizer_settings) if optimizer_settings else None
    session = await run_prompt_optimization(
        target,
        tasks,
        config,
        scorer=scorer,
        invoke=invoke,
        exemplars=list(body.get("exemplars") or []) or None,
        session_id=body.get("sessionId"),
        split=split,
        store=service.store,
        persist=True,
        base_snapshot=base.to_dict(include_digest=False),
    )
    staged = None
    if bool(body.get("stage")):
        staged = stage_prompt_winner(
            service.store,
            session,
            base=base,
            task_ids=[task.id for task in tasks],
            dataset=str(body.get("dataset") or "benchmark_v1"),
            dataset_name=getattr(dataset, "name", ""),
            dataset_version=str(getattr(dataset, "version", "") or ""),
            split=str(body.get("stageSplit") or "validation"),
            scope=str(body.get("scope") or f"prompt-lab:{target.id}"),
            trials=config.trials,
            seed=config.seed,
        )
    return {"success": True, "session": session.to_dict(), "staged": staged}


# ── Explicit message feedback (the chat UI's rating signal) ────────────────
# Stored on the same agent-memory store as the Prompt Lab so the evaluation /
# opportunity surfaces can read real user-perceived quality without a second
# database. Explicit ratings only; bounded text; one row per message.


def _feedback_store():
    from ..feedback import FeedbackStore  # noqa: PLC0415

    return FeedbackStore(service.store)


@router.post("/evolution/feedback")
def record_feedback(
    body: dict[str, Any],
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    """Record, update, or clear (rating=null) one assistant-turn rating."""
    try:
        record = _feedback_store().record(
            message_id=body.get("messageId"),
            rating=body.get("rating"),
            chat_id=body.get("chatId"),
            run_id=body.get("runId"),
            agent_id=body.get("agentId"),
            reason=body.get("reason"),
            comment=body.get("comment"),
            prompt=body.get("prompt"),
            response=body.get("response"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    mined = None
    if str(body.get("rating") or "").strip().lower() == "down" and body.get("runId"):
        try:
            from ..evaluation.mining import mine_from_store  # noqa: PLC0415
            from ..evaluation.store import EvaluationStore  # noqa: PLC0415

            mined = mine_from_store(
                EvaluationStore(service.store), service.store, str(body["runId"]),
            )
        except Exception:  # noqa: BLE001 - feedback write must never fail on mining
            mined = None
    return {"success": True, "feedback": record, "mined": mined}


@router.get("/evolution/mined-tasks")
def list_mined_tasks(
    limit: int = Query(default=50, ge=1, le=500),
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    """List sanitized `mined_v1` / production failure regression task drafts."""
    from ..evaluation.store import EvaluationStore  # noqa: PLC0415

    return {"success": True, "tasks": EvaluationStore(service.store).list_candidates(limit=limit)}


@router.post("/evolution/mined-tasks/from-feedback")
def mine_tasks_from_feedback(
    body: Optional[dict[str, Any]] = None,
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    """Convert thumbs-down `UserFeedback` rows into sanitized, inert `mined_v1` drafts."""
    from ..evaluation.mining import mine_feedback_task_draft  # noqa: PLC0415
    from ..evaluation.store import EvaluationStore  # noqa: PLC0415

    limit = max(1, min(int((body or {}).get("limit") or 100), 500))
    eval_store = EvaluationStore(service.store)
    rows = _feedback_store().list(rating="down", limit=limit)
    created, deduplicated, skipped = [], [], 0
    for row in rows:
        result = mine_feedback_task_draft(eval_store, row)
        if result.get("created"):
            created.append(result)
        elif result.get("deduplicated"):
            deduplicated.append(result.get("signature"))
        else:
            skipped += 1
    return {
        "success": True,
        "createdCount": len(created),
        "deduplicatedCount": len(deduplicated),
        "skipped": skipped,
        "created": created,
    }


@router.post("/evolution/prompt-lab/sessions/{session_id}/transfer")
def session_transfer_verdict(
    session_id: str,
    body: dict[str, Any],
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    """Assess whether a session's lift transfers to held-out / cross-model arms."""
    from ..self_improvement.transfer import assess_transfer  # noqa: PLC0415

    if _store().get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="prompt lab session not found")
    optimization = dict(body.get("optimization") or {})
    held_out = dict(body.get("heldOut") or {})
    cross_model = body.get("crossModel") if isinstance(body.get("crossModel"), dict) else None
    min_tasks = max(2, min(int(body.get("minTasks") or 5), 200))
    report = assess_transfer(
        optimization=optimization,
        held_out=held_out,
        cross_model=cross_model,
        min_tasks=min_tasks,
    )
    return {"success": True, "sessionId": session_id, **report}


@router.get("/evolution/feedback")
def list_feedback(
    limit: int = Query(default=100, ge=1, le=500),
    rating: Optional[str] = Query(default=None),
    runId: Optional[str] = Query(default=None),
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    try:
        feedback = _feedback_store().list(limit=limit, rating=rating, run_id=runId)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"success": True, "feedback": feedback}


@router.get("/evolution/feedback/summary")
def feedback_summary(_: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, "summary": _feedback_store().summary()}


__all__ = ["router"]
