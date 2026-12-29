"""Experiments + gated research swarms (OpenResearch borrow plan Phase A/D)."""

from .bootstrap import experiments_for, install_experiments_layer
from .compute import ComputeBackend, ComputeError, ComputeQuote, ComputeReceipt, LocalBackend, SnapshotRef, get_backend, stage_snapshot_files, stage_snapshot_git
from .metrics import MetricError, compare_metric_values, verify_metric_line
from .model import Experiment, ExperimentMetric, ExperimentRun, ExperimentStatus, ExperimentView, RunStatus, SwarmClaim, SwarmSession
from .outcome_memory import format_memory_context, query_research_memory
from .service import ExperimentError, ExperimentService
from .store import ExperimentStore
from .swarm import SwarmError, SwarmService, normalize_envelope
from .tree_scheduler import DIVERSITY_POLICIES, TREE_STRATEGIES, TreeSelection, build_diversity_context, select_next_parent, should_trigger_merge
from .views import ViewError, compile_view, validate_view_spec

__all__ = [
    "ComputeBackend", "ComputeError", "ComputeQuote", "ComputeReceipt",
    "DIVERSITY_POLICIES",
    "Experiment", "ExperimentError", "ExperimentMetric", "ExperimentRun",
    "ExperimentService", "ExperimentStatus", "ExperimentStore", "ExperimentView",
    "LocalBackend", "MetricError", "RunStatus", "SnapshotRef", "SwarmClaim",
    "SwarmError", "SwarmService", "SwarmSession", "TREE_STRATEGIES", "TreeSelection", "ViewError",
    "build_diversity_context", "compare_metric_values", "compile_view", "experiments_for",
    "format_memory_context", "get_backend", "install_experiments_layer", "normalize_envelope",
    "query_research_memory", "select_next_parent", "should_trigger_merge",
    "stage_snapshot_files", "stage_snapshot_git", "validate_view_spec", "verify_metric_line",
]
