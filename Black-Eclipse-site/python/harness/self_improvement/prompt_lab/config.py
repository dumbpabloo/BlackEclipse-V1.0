"""Bounded configuration for one Prompt Lab session."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


@dataclass(frozen=True)
class PromptOptimizationConfig:
    """The OPRO knobs, defaults chosen from the paper and Eclipse's budgets."""

    dataset: str = "benchmark_v1"
    split: str = "optimization"
    validationSplit: str = "validation"
    heldOutSplit: str = "held_out"
    taskIds: tuple[str, ...] = ()
    validationTaskIds: tuple[str, ...] = ()
    candidatesPerStep: int = 8
    maxSteps: int = 5
    bestKInMetaPrompt: int = 20
    exemplars: int = 3
    scoreBuckets: int = 100
    optimizerTemperature: float = 1.0
    maxChars: int = 4_000
    maxEvaluatedCandidates: int = 80
    maxCostUsd: Optional[float] = None
    maxTokens: Optional[int] = None
    maxWallClockSeconds: Optional[float] = None
    patience: int = 2
    plateau: float = 0.005
    seed: int = 0
    live: bool = False
    trials: int = 1
    initialPrompts: tuple[str, ...] = ()
    metadata: dict = field(default_factory=dict)

    def __post_init__(self) -> None:
        if int(self.candidatesPerStep) < 1:
            raise ValueError("candidatesPerStep must be >= 1")
        if int(self.maxSteps) < 0:
            raise ValueError("maxSteps must be >= 0")
        if int(self.bestKInMetaPrompt) < 1:
            raise ValueError("bestKInMetaPrompt must be >= 1")
        if int(self.exemplars) < 0:
            raise ValueError("exemplars must be >= 0")
        if not 1 <= int(self.scoreBuckets) <= 10_000:
            raise ValueError("scoreBuckets must be between 1 and 10000")
        if not 0.0 <= float(self.optimizerTemperature) <= 2.0:
            raise ValueError("optimizerTemperature must be between 0 and 2")
        if int(self.maxChars) < 1:
            raise ValueError("maxChars must be positive")
        if int(self.trials) < 1:
            raise ValueError("trials must be >= 1")
        if self.maxCostUsd is not None and float(self.maxCostUsd) < 0:
            raise ValueError("maxCostUsd must be >= 0")
        if self.maxTokens is not None and int(self.maxTokens) < 0:
            raise ValueError("maxTokens must be >= 0")
        if self.maxWallClockSeconds is not None and float(self.maxWallClockSeconds) < 0:
            raise ValueError("maxWallClockSeconds must be >= 0")

    def to_dict(self) -> dict:
        return {
            "dataset": self.dataset,
            "split": self.split,
            "validationSplit": self.validationSplit,
            "heldOutSplit": self.heldOutSplit,
            "taskIds": list(self.taskIds),
            "validationTaskIds": list(self.validationTaskIds),
            "candidatesPerStep": int(self.candidatesPerStep),
            "maxSteps": int(self.maxSteps),
            "bestKInMetaPrompt": int(self.bestKInMetaPrompt),
            "exemplars": int(self.exemplars),
            "scoreBuckets": int(self.scoreBuckets),
            "optimizerTemperature": float(self.optimizerTemperature),
            "maxChars": int(self.maxChars),
            "maxEvaluatedCandidates": int(self.maxEvaluatedCandidates),
            "maxCostUsd": self.maxCostUsd,
            "maxTokens": self.maxTokens,
            "maxWallClockSeconds": self.maxWallClockSeconds,
            "patience": int(self.patience),
            "plateau": float(self.plateau),
            "seed": int(self.seed),
            "live": bool(self.live),
            "trials": int(self.trials),
            "initialPrompts": list(self.initialPrompts),
            "metadata": dict(self.metadata),
        }


__all__ = ["PromptOptimizationConfig"]
