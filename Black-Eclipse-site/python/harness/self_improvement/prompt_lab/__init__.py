"""OPRO-style prompt optimisation, measured through the existing evaluator.

The Prompt Lab is a proposer/session layer, not a second runtime. It turns a
bounded prompt target into a trajectory of scored candidates, renders that
trajectory into the next optimizer prompt, and stages only an inert surface
candidate for operator review.

See ``docs/harness/prompt-lab.md``.
"""

from __future__ import annotations

from .binding import (
    PromptVariantBinding,
    apply_prompt_binding,
    resolve_prompt_binding,
    should_defer_optimization,
)
from .config import PromptOptimizationConfig
from .contract import (
    PromptCandidate,
    PromptTarget,
    PromptTrajectory,
    clone_snapshot,
    score_bucket,
    skill_instruction_target,
    system_block_target,
    system_prompt_target,
    task_instruction_target,
    tool_guidance_target,
    subagent_prompt_target,
)
from .generator import generate_candidates, build_model_invoke
from .loop import PromptSession, run_prompt_optimization, session_from_dict
from .matrix import (
    PromptMatrixArm,
    PromptMatrixResult,
    PromptMatrixRow,
    render_matrix_markdown,
    run_prompt_matrix,
)
from .meta_prompt import parse_generated_candidates, render_meta_prompt
from .opportunity import (
    OpportunityPolicy,
    OpportunityRegistry,
    OptimizationOpportunity,
    OptimizationSignals,
    evaluate_opportunity,
)
from .promotion import stage_prompt_winner
from .report import render_markdown, session_to_dict
from .runtime import apply_runtime_prompt_binding
from .scorer import PromptScore, PromptScorer
from .skill_eval import SkillRunner, build_skill_evaluator
from .store import PromptLabStore
from .transfer import TransferResult, evaluate_transfer
from .triggers import (
    FailureTrigger,
    FeedbackTrigger,
    TriggerResult,
    default_triggers,
    opportunities_from_failures,
    opportunities_from_feedback,
    opportunities_from_skills,
)
from .validator import PromptValidation, validate_candidate_text, validate_snapshot_authority

__all__ = [
    "OpportunityPolicy",
    "OpportunityRegistry",
    "OptimizationOpportunity",
    "OptimizationSignals",
    "PromptCandidate",
    "PromptLabStore",
    "PromptMatrixArm",
    "PromptMatrixResult",
    "PromptMatrixRow",
    "PromptOptimizationConfig",
    "PromptScore",
    "PromptScorer",
    "PromptSession",
    "PromptTarget",
    "PromptTrajectory",
    "PromptValidation",
    "PromptVariantBinding",
    "TransferResult",
    "apply_prompt_binding",
    "apply_runtime_prompt_binding",
    "build_model_invoke",
    "build_skill_evaluator",
    "clone_snapshot",
    "evaluate_opportunity",
    "evaluate_transfer",
    "FailureTrigger",
    "FeedbackTrigger",
    "default_triggers",
    "generate_candidates",
    "parse_generated_candidates",
    "render_markdown",
    "render_matrix_markdown",
    "render_meta_prompt",
    "run_prompt_matrix",
    "resolve_prompt_binding",
    "run_prompt_optimization",
    "SkillRunner",
    "opportunities_from_failures",
    "opportunities_from_feedback",
    "opportunities_from_skills",
    "score_bucket",
    "session_from_dict",
    "TriggerResult",
    "session_to_dict",
    "should_defer_optimization",
    "skill_instruction_target",
    "stage_prompt_winner",
    "subagent_prompt_target",
    "system_block_target",
    "system_prompt_target",
    "task_instruction_target",
    "tool_guidance_target",
    "validate_candidate_text",
    "validate_snapshot_authority",
]
