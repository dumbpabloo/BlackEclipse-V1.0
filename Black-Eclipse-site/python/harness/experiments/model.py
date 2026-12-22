"""Research experiment contracts (OpenResearch borrow — Phase A).

An experiment is a durable, evidence-anchored node in a project's experiment
tree. Code lives on Git branches; the tree, runs, verified metrics, views and
costs live in `agent-memory.db`. Nothing here executes work or invents a result.
"""

from __future__ import annotations

from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, Field


class ExperimentStatus(str, Enum):
    PLANNED = "PLANNED"
    RUNNING = "RUNNING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    ARCHIVED = "ARCHIVED"


class RunStatus(str, Enum):
    QUEUED = "QUEUED"
    RUNNING = "RUNNING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"
    TIMED_OUT = "TIMED_OUT"


RUN_TERMINAL = frozenset({RunStatus.SUCCEEDED, RunStatus.FAILED, RunStatus.CANCELLED, RunStatus.TIMED_OUT})


class Experiment(BaseModel):
    id: str
    name: str
    hypothesis: str = ""
    parentId: Optional[str] = None
    rootId: str
    branch: str
    commit: Optional[str] = None
    baseCommit: Optional[str] = None
    status: ExperimentStatus = ExperimentStatus.PLANNED
    archived: bool = False
    workspaceId: Optional[str] = None
    workspaceRootId: Optional[str] = None
    taskId: Optional[str] = None
    runCommand: list[str] = Field(default_factory=list)
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)
    createdAt: str
    updatedAt: str


class CostBreakdown(BaseModel):
    modelSpendUsd: Optional[float] = None
    computeSpendUsd: Optional[float] = None
    computeQuoteUsd: Optional[float] = None
    pricingSource: str = "unavailable"  # quote | provider_billing | local_free | unavailable
    currency: str = "USD"


class ExperimentRun(BaseModel):
    id: str
    experimentId: str
    rootId: str
    backend: str = "local"
    status: RunStatus = RunStatus.QUEUED
    command: list[str] = Field(default_factory=list)
    cwd: Optional[str] = None
    commit: Optional[str] = None
    snapshotId: Optional[str] = None
    snapshotSha256: Optional[str] = None
    workspaceId: Optional[str] = None
    jobId: Optional[str] = None
    taskId: Optional[str] = None
    parentRunId: Optional[str] = None
    logPath: Optional[str] = None
    stdout: str = ""
    stderr: str = ""
    exitCode: Optional[int] = None
    error: Optional[str] = None
    timedOut: bool = False
    cancelRequestedAt: Optional[str] = None
    cancelReason: Optional[str] = None
    cancelVerifiedAt: Optional[str] = None
    cost: CostBreakdown = Field(default_factory=CostBreakdown)
    metadata: dict[str, Any] = Field(default_factory=dict)
    startedAt: Optional[str] = None
    finishedAt: Optional[str] = None
    createdAt: str
    updatedAt: str


class MetricLocator(BaseModel):
    path: str
    line: int = Field(ge=1)
    column: Optional[int] = None


class ExperimentMetric(BaseModel):
    id: str
    experimentId: str
    runId: str
    rootId: str
    name: str
    value: float
    unit: Optional[str] = None
    step: Optional[int] = None
    epoch: Optional[int] = None
    status: str = "OK"  # OK | AMBIGUOUS | UNAVAILABLE
    locator: Optional[MetricLocator] = None
    rawLine: Optional[str] = None
    sourceHash: Optional[str] = None
    parentMetricId: Optional[str] = None
    comparison: Optional[dict[str, Any]] = None
    provenance: dict[str, Any] = Field(default_factory=dict)
    createdAt: str


class ExperimentView(BaseModel):
    id: str
    experimentId: str
    rootId: str
    name: str
    kind: str = "table"  # table | stats | signal | diff
    spec: dict[str, Any] = Field(default_factory=dict)
    version: int = 1
    createdAt: str
    updatedAt: str


class ExperimentEvent(BaseModel):
    id: str
    experimentId: str
    rootId: str
    eventType: str
    data: dict[str, Any] = Field(default_factory=dict)
    createdAt: str


class SwarmSession(BaseModel):
    id: str
    name: str
    objective: str
    rootRunId: str
    status: str = "DRAFT"  # DRAFT | APPROVED | ACTIVE | PAUSED | STOPPED | CANCELLED
    roster: list[str] = Field(default_factory=list)
    envelope: dict[str, Any] = Field(default_factory=dict)
    approvedBy: Optional[str] = None
    approvedAt: Optional[str] = None
    startedAt: Optional[str] = None
    endedAt: Optional[str] = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    createdAt: str
    updatedAt: str


class SwarmClaim(BaseModel):
    id: str
    sessionId: str
    agentId: str
    text: str
    status: str = "PROPOSED"  # PROPOSED | SUPPORTED | REFUTED
    evidenceRefs: list[str] = Field(default_factory=list)
    runId: Optional[str] = None
    reviewerAgentId: Optional[str] = None
    reviewNote: Optional[str] = None
    createdAt: str
    updatedAt: str


__all__ = [
    "CostBreakdown",
    "Experiment",
    "ExperimentEvent",
    "ExperimentMetric",
    "ExperimentRun",
    "ExperimentStatus",
    "ExperimentView",
    "MetricLocator",
    "RUN_TERMINAL",
    "RunStatus",
    "SwarmClaim",
    "SwarmSession",
]
