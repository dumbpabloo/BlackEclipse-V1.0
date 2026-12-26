"""The Recursive Self-Improvement Loop (RSL) — native, dark by default.

RSL is a *conductor* over machinery that already exists: post-run review,
mistake capture, the one recurrence ledger, the evolution candidate store, the
evaluator, worktrees, promotion and self-host landing. It adds no second
runtime, database, queue, evaluator or memory system.

R0–R1 implement the observation closure only:

    observe → diagnose → (inert candidate)

The loop is OFF unless `HARNESS_RSL_MODE` is set. Observations are deterministic
and model-free; they never activate a change.
"""

from .archive import ArchiveConfig, StateArchive
from .autonomy import (
    AutonomyKillSwitch,
    autonomy_status,
    classify_ops_risk,
    classify_snapshot_risk,
    decide as autonomy_decide,
)
from .cmp import CMPConfig, descendant_lift, metaproductivity
from .config import DEFAULT_MODE, MODES, RSLConfig
from .diagnosis import Diagnosis, diagnose
from .evidence import build_evidence
from .fitness import compare_fitness, fitness_report, finance_fitness, general_fitness, selfbuild_fitness
from .harness_library import HarnessLibrary, domain_dir_name, has_experience, task_slug
from .hillclimb import HillClimbConfig, run_hillclimb
from .improvement_memory import (
    Attempt,
    ImprovementMemory,
    MemoryConfig,
    Problem,
    Provenance,
    load_memory,
    score_prediction,
)
from .lesson_contract import (
    Lesson,
    NoLearningVerdict,
    aggregate_signals,
    candidate_problems,
)
from .lesson_feedback import (
    LessonOutcomeStore,
    LessonStats,
    rank_lessons,
    retire_unhelpful,
)
from .loop_health import (
    evidence_plan,
    expire_stale_candidates,
    gate_report,
    loop_metrics,
)
from .models import HarnessSnapshot, Observation
from .operators import (
    OPERATORS,
    classify_ops,
    classify_snapshot,
    jaccard_novelty,
    op_signature,
    tokens_for_ops,
)
from .proposer_model import model_settings_from_env, propose_variants
from .replay import ReplaySuite, build_replay_suite, replay_gate
from .security import (
    RSL_DENY_GLOBS,
    RSLTargetError,
    assert_landable_target,
)
from .state import HarnessStateStore
from .surface_tree import (
    DEFAULT_ECLIPSE_SURFACE,
    SurfaceSpec,
    autotrigger,
    diff_summary,
    tree_diversity,
    validate_tree,
)
from .transfer import assess_transfer
from .utility import UtilityWeights, acceptance, utility

__all__ = [
    "ArchiveConfig",
    "Attempt",
    "AutonomyKillSwitch",
    "CMPConfig",
    "DEFAULT_ECLIPSE_SURFACE",
    "DEFAULT_MODE",
    "Diagnosis",
    "HarnessLibrary",
    "HarnessSnapshot",
    "HarnessStateStore",
    "HillClimbConfig",
    "ImprovementMemory",
    "Lesson",
    "LessonOutcomeStore",
    "LessonStats",
    "MODES",
    "MemoryConfig",
    "NoLearningVerdict",
    "OPERATORS",
    "Observation",
    "Problem",
    "Provenance",
    "RSLConfig",
    "RSL_DENY_GLOBS",
    "RSLTargetError",
    "ReplaySuite",
    "StateArchive",
    "SurfaceSpec",
    "UtilityWeights",
    "acceptance",
    "aggregate_signals",
    "assert_landable_target",
    "assess_transfer",
    "autonomy_decide",
    "autonomy_status",
    "autotrigger",
    "build_evidence",
    "build_replay_suite",
    "candidate_problems",
    "classify_ops",
    "classify_ops_risk",
    "classify_snapshot_risk",
    "classify_snapshot",
    "compare_fitness",
    "descendant_lift",
    "diagnose",
    "diff_summary",
    "domain_dir_name",
    "evidence_plan",
    "expire_stale_candidates",
    "finance_fitness",
    "fitness_report",
    "gate_report",
    "general_fitness",
    "has_experience",
    "jaccard_novelty",
    "load_memory",
    "loop_metrics",
    "metaproductivity",
    "model_settings_from_env",
    "op_signature",
    "propose_variants",
    "rank_lessons",
    "replay_gate",
    "retire_unhelpful",
    "run_hillclimb",
    "score_prediction",
    "selfbuild_fitness",
    "task_slug",
    "tokens_for_ops",
    "tree_diversity",
    "utility",
    "validate_tree",
]
