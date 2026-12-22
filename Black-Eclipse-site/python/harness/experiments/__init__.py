"""Experiments + gated research swarms (OpenResearch borrow plan Phase A/D)."""

from .bootstrap import experiments_for, install_experiments_layer
from .compute import ComputeBackend, ComputeError, ComputeQuote, ComputeReceipt, LocalBackend, SnapshotRef, get_backend, stage_snapshot_files, stage_snapshot_git
from .metrics import MetricError, compare_metric_values, verify_metric_line
from .model import Experiment, ExperimentMetric, ExperimentRun, ExperimentStatus, ExperimentView, RunStatus, SwarmClaim, SwarmSession
from .service import ExperimentError, ExperimentService
from .store import ExperimentStore
from .swarm import SwarmError, SwarmService, normalize_envelope
from .views import ViewError, compile_view, validate_view_spec

__all__ = [
    "ComputeBackend", "ComputeError", "ComputeQuote", "ComputeReceipt",
    "Experiment", "ExperimentError", "ExperimentMetric", "ExperimentRun",
    "ExperimentService", "ExperimentStatus", "ExperimentStore", "ExperimentView",
    "LocalBackend", "MetricError", "RunStatus", "SnapshotRef", "SwarmClaim",
    "SwarmError", "SwarmService", "SwarmSession", "ViewError",
    "compare_metric_values", "compile_view", "experiments_for",
    "get_backend", "install_experiments_layer", "normalize_envelope",
    "stage_snapshot_files", "stage_snapshot_git", "validate_view_spec", "verify_metric_line",
]
