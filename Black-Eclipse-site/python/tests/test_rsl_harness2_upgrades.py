"""Tests for Harness2-inspired RSL upgrades in Black Eclipse."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from harness.evaluation.verdict_guard import VerdictLeakError
from harness.self_improvement.harness_library import HarnessLibrary
from harness.self_improvement.lessons import (
    distill_lesson,
    has_supported_edit,
    normalize_edit_attributions,
)
from harness.self_improvement.proposer import ProposalRefused
from harness.self_improvement.proposer_model import (
    COST_TIER_RULE,
    DELIVERABLE_SHAPE_RULE,
    EVIDENCE_BOUNDARY_RULE,
    _prompt,
    assert_work_prompt_clean,
    prompt_fingerprint,
    propose_variants,
)
from harness.self_improvement.recursion import (
    BudgetIdentityError,
    RecursionLedger,
    ops_diversity,
    run_recursive,
    run_sequential,
)
from harness.self_improvement.surface_tree import (
    DEFAULT_ECLIPSE_SURFACE,
    SurfaceSpec,
    autotrigger,
    diff_summary,
    normalize_rel,
    read_tree,
    tree_diversity,
    validate_tree,
    write_tree,
)


class _StubStore:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    def find_candidate_by_signature(self, sig: str) -> dict[str, Any] | None:
        return next((r for r in self.rows if r.get("signature") == sig), None)

    def save_candidate(self, row: dict[str, Any]) -> str:
        lid = f"lesson-{len(self.rows) + 1}"
        self.rows.append({**row, "id": lid})
        return lid


# ---------------------------------------------------------------------------
# 1. surface_tree: autotrigger, validation, diversity, round-trip
# ---------------------------------------------------------------------------


def test_surface_tree_autotrigger_and_validate(tmp_path: Path) -> None:
    tree = {
        "systemprompt.md": "You are a disciplined analyst.",
        "skills/reconcile_totals/SKILL.md": (
            "---\nname: reconcile_totals\n"
            "description: reconciling financial tables across filings\n---\n"
            "Run `python scripts/check_totals.py` before finalizing.\n"
        ),
        "scripts/check_totals.py": "def ok() -> bool:\n    return True\n",
        "hooks.json": json.dumps({
            "hooks": {
                "PostToolUse": [
                    {"matcher": "Bash", "hooks": [{"type": "command", "command": "python scripts/check_totals.py"}]}
                ]
            }
        }),
    }
    # Fails before autotrigger because skill is unnamed in always-on text.
    with pytest.raises(ValueError, match="never named in always-on text"):
        validate_tree(DEFAULT_ECLIPSE_SURFACE, tree)

    repaired = autotrigger(DEFAULT_ECLIPSE_SURFACE, tree)
    assert repaired == ["reconcile_totals"]
    census = validate_tree(DEFAULT_ECLIPSE_SURFACE, tree)
    assert census["skills"] == 1
    assert census["scripts"] == 1
    assert census["hooks"] == 1

    # Round-trip on disk + diff_summary.
    write_tree(DEFAULT_ECLIPSE_SURFACE, tree, tmp_path / "h")
    loaded = read_tree(DEFAULT_ECLIPSE_SURFACE, tmp_path / "h")
    assert loaded == tree
    assert diff_summary(DEFAULT_ECLIPSE_SURFACE, tree, loaded)["modified"] == []


def test_surface_tree_rejects_bad_scripts_hooks_refs_cap_and_leaks() -> None:
    with pytest.raises(ValueError, match="escapes"):
        normalize_rel("../secrets.env")

    bad_tree = {
        "systemprompt.md": "Use `python scripts/missing_helper.py` and pass_rate check.",
        "scripts/broken.py": "def broken(:\n    pass\n",
        "hooks.json": json.dumps({"hooks": {"BogusEvent": []}}),
    }
    with pytest.raises(ValueError) as exc_info:
        validate_tree(DEFAULT_ECLIPSE_SURFACE, bad_tree, always_on_max=20)
    msg = str(exc_info.value)
    assert "over the 20 cap" in msg
    assert "does not compile" in msg
    assert "unknown event" in msg
    assert "missing_helper.py" in msg
    assert "pass_rate" in msg


def test_tree_diversity_detects_collapse_and_spread() -> None:
    a = {"systemprompt.md": "line 1\nline 2\n"}
    b = {"systemprompt.md": "line 1\nline 2\n"}
    collapsed = tree_diversity({"a": a, "b": b})
    assert collapsed["n_distinct"] == 1
    assert collapsed["mean_line_jaccard"] == 1.0

    c = {"systemprompt.md": "line 1\nline 3\nline 4\n"}
    spread = tree_diversity({"a": a, "c": c})
    assert spread["n_distinct"] == 2
    assert spread["mean_line_jaccard"] < 1.0


# ---------------------------------------------------------------------------
# 2. lessons: confounded edit-attribution gate
# ---------------------------------------------------------------------------


def test_distill_lesson_declines_confounded_only_edits() -> None:
    store = _StubStore()
    res = distill_lesson(
        store,
        {"id": "cand-1"},
        decision="adopted",
        cue="reconciling multi-sheet workbooks",
        lesson="Run scripts/check_totals.py before returning.",
        evidence="Base failed sum check; candidate passed.",
        edit_attributions=[
            {
                "component": "systemprompt.md",
                "candidates": ["inv1"],
                "change": "added reminder",
                "observed": "changed alongside 2 other files",
                "verdict": "confounded",
            },
            {
                "component": "guardrails.md",
                "candidates": ["inv1"],
                "change": "reworded rule",
                "observed": "no visible delta",
                "verdict": "no observed effect",
            },
        ],
    )
    assert res["stored"] is False
    assert res["noEntry"] is True
    assert res["reason"] == "confounded_or_unsupported_edits"
    assert store.rows == []


def test_distill_lesson_accepts_helped_edit_attribution_and_blocks_leaks() -> None:
    store = _StubStore()
    edits = [
        {
            "component": "skills/reconcile/SKILL.md",
            "candidates": ["dom1"],
            "change": "added reconciliation checklist",
            "observed": "eliminated subtotal mismatch in rollout dom1",
            "verdict": "helped",
        }
    ]
    assert has_supported_edit(normalize_edit_attributions(edits))
    res = distill_lesson(
        store,
        {"id": "cand-2"},
        decision="adopted",
        cue="reconciling multi-sheet workbooks",
        lesson="Load the reconcile skill when comparing totals.",
        evidence="dom1 eliminated subtotal mismatch vs base.",
        edit_attributions=edits,
    )
    assert res["stored"] is True
    assert len(res["editAttributions"]) == 1

    with pytest.raises(VerdictLeakError):
        distill_lesson(
            store,
            {"id": "cand-3"},
            decision="adopted",
            cue="workbooks",
            lesson="check totals",
            evidence="clean",
            edit_attributions=[
                {
                    "component": "systemprompt.md",
                    "observed": "weighted_composite jumped",
                    "verdict": "helped",
                }
            ],
        )


# ---------------------------------------------------------------------------
# 3. proposer_model: guardrails, retry feedback, and content-addressed cache
# ---------------------------------------------------------------------------


def test_work_prompt_measurement_guard_and_prompt_rules() -> None:
    assert_work_prompt_clean("Reconcile snake_case underscore headers in financial tables.")
    with pytest.raises(ProposalRefused) as exc_info:
        assert_work_prompt_clean("Optimize the rubric score on this benchmark.")
    assert exc_info.value.code == "PROPOSAL_MEASUREMENT_LEAK"

    text = _prompt({"problemStatement": "missing totals"}, k=1)
    assert EVIDENCE_BOUNDARY_RULE in text
    assert DELIVERABLE_SHAPE_RULE in text
    assert COST_TIER_RULE in text


def test_propose_variants_retry_with_feedback_and_cache(tmp_path: Path) -> None:
    calls: list[str] = []
    valid_reply = json.dumps({
        "variants": [
            {
                "kind": "domain",
                "targetPath": "python/harness/prompts.py",
                "rationale": "tighten guidance",
                "ops": [
                    {
                        "op": "replace",
                        "path": "python/harness/prompts.py",
                        "reason": "clarify instruction",
                        "old": "old",
                        "new": "new",
                    }
                ],
            }
        ]
    })

    def _flaky_invoke(prompt: str) -> str:
        calls.append(prompt)
        if len(calls) == 1:
            return "not json at all"
        assert "YOUR PREVIOUS ATTEMPT WAS REJECTED" in prompt
        return valid_reply

    proposals = asyncio.run(
        propose_variants(
            {"id": "c1", "problemStatement": "ambiguous prompt"},
            k=1,
            invoke=_flaky_invoke,
            max_attempts=2,
        )
    )
    assert len(calls) == 2
    assert len(proposals) == 1

    # Content-addressed cache avoids invoking the model a second time.
    cache_calls = 0

    def _cached_invoke(prompt: str) -> str:
        nonlocal cache_calls
        cache_calls += 1
        return valid_reply

    cache_dir = tmp_path / "cache"
    first = asyncio.run(
        propose_variants(
            {"id": "c2", "problemStatement": "cache test"},
            k=1,
            invoke=_cached_invoke,
            cache_dir=cache_dir,
        )
    )
    second = asyncio.run(
        propose_variants(
            {"id": "c2", "problemStatement": "cache test"},
            k=1,
            invoke=_cached_invoke,
            cache_dir=cache_dir,
        )
    )
    assert cache_calls == 1
    assert len(first) == len(second) == 1
    assert len(prompt_fingerprint("hello")) == 16


# ---------------------------------------------------------------------------
# 4. recursion: ledger duplicates, diversity, and sequential mode
# ---------------------------------------------------------------------------


def test_recursion_ledger_catches_duplicate_labels_before_counts() -> None:
    ledger = RecursionLedger(mode="parallel", task_id="t1", k=1)
    ledger.rollout("A")
    ledger.rollout("A")
    with pytest.raises(BudgetIdentityError, match="DUPLICATE labels"):
        ledger.assert_identity(expected_rollouts=2)


def test_run_recursive_emits_diversity_and_ledger_and_sequential_preserves_best() -> None:
    cand = {"id": "obs-1", "targetPath": "python/harness/prompts.py"}
    v_a = {
        "kind": "invariant",
        "targetPath": "python/harness/prompts.py",
        "ops": [{"op": "replace", "path": "python/harness/prompts.py", "old": "a", "new": "b"}],
    }
    v_b = {
        "kind": "domain",
        "targetPath": "python/harness/prompt_guides.py",
        "ops": [{"op": "replace", "path": "python/harness/prompt_guides.py", "old": "x", "new": "y"}],
    }

    res = asyncio.run(
        run_recursive(
            cand,
            verify_fn=lambda p: {"answered": True, "passed": True, "score": 0.8, "benchmark": "MEASURED"},
            k=2,
            variants=[v_a, v_b],
            record=False,
        )
    )
    assert res["diversity"]["n_distinct"] == 2
    assert res["ledger"]["R"] == 2
    assert res["ledger"]["duplicateLabels"] == []
    assert ops_diversity([v_a, v_a])["n_distinct"] == 1

    # Sequential mode: round 1 scores 0.9, round 2 regresses to 0.6 -> keeps round 1 checkpoint.
    scores_by_round = iter([0.9, 0.6])
    seq = asyncio.run(
        run_sequential(
            cand,
            verify_fn=lambda p: {
                "answered": True,
                "passed": True,
                "score": next(scores_by_round),
                "benchmark": "MEASURED",
            },
            rounds=2,
            k_per_round=1,
            round_variants=[[v_a], [v_b]],
        )
    )
    assert seq["refused"] is False
    assert seq["roundsCompleted"] == 2
    assert seq["rounds"][0]["keptCheckpoint"] is False
    assert seq["rounds"][1]["keptCheckpoint"] is True
    assert seq["finalCheckpoint"]["round"] == 1
    assert seq["ledger"]["P"] == 2
    assert seq["ledger"]["R"] == 2


# ---------------------------------------------------------------------------
# 5. harness_library: per-domain full adopted tree store
# ---------------------------------------------------------------------------


def test_harness_library_stores_full_tree_and_enforces_gates(tmp_path: Path) -> None:
    lib = HarnessLibrary(root=tmp_path / "lib", domain="finance/equities")
    tree = {
        "systemprompt.md": "When checking filings, load the `filing_check` skill.",
        "skills/filing_check/SKILL.md": (
            "---\nname: filing_check\ndescription: checking SEC filings\n---\nVerify totals.\n"
        ),
    }
    exp = {
        "cue": "reconciling SEC filing tables",
        "lesson": "Load filing_check skill before computing ratios.",
        "evidence": "dom1 fixed 2/2 subtotal errors observed in base.",
        "confidence": "high",
    }

    # Confounded-only attribution -> declined (returns None).
    assert (
        lib.add(
            "task-1",
            tree,
            experience=exp,
            edit_attributions=[{"component": "systemprompt.md", "verdict": "confounded"}],
        )
        is None
    )
    assert lib.context_dir() is None

    # Supported edit -> stored with full tree + INDEX.md.
    entry = lib.add(
        "task-1",
        tree,
        why="Fixed subtotal drift.",
        label="agg1",
        run_id="run-42",
        experience=exp,
        edit_attributions=[
            {
                "component": "skills/filing_check/SKILL.md",
                "change": "added filing verification skill",
                "observed": "base missed 2 subtotals; agg1 matched all",
                "verdict": "helped",
            }
        ],
    )
    assert entry is not None
    assert lib.context_dir() == lib.dir
    assert lib.entries() == ["task-1"]
    assert lib.tree_of("task-1") == tree
    assert "reconciling SEC filing tables" in lib.index.read_text(encoding="utf-8")

    # Forget removes entry and updates INDEX.md.
    lib.forget(["task-1"])
    assert lib.entries() == []
    assert lib.context_dir() is None
