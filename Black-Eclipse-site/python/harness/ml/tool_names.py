"""Canonical ML Lab tool names (lightweight, no numpy import)."""

from __future__ import annotations

ML_TOOLS: tuple[str, ...] = (
    "ml_list_datasets", "ml_list_features", "ml_build_dataset", "ml_plan_model",
    "ml_run_experiment", "ml_compare_models", "ml_search_hyperparameters",
    "ml_get_run", "ml_experiment_figures", "ml_list_experiments",
    "ml_reproduce_run", "ml_register_model", "ml_create_ensemble", "ml_list_models",
    "ml_verify_model", "ml_transition_model", "ml_model_drift", "ml_predict",
    "ml_build_training_corpus", "ml_finetune_adapter", "ml_model_capabilities",
    "ml_job_status", "ml_list_jobs", "ml_cancel_job",
)

__all__ = ["ML_TOOLS"]
