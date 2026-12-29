"""Native autonomous Research Mode on Eclipse's ONE runtime (opt-in)."""

from .arm_selector import BANDIT_ARMS, QuantArmBandit, compute_reward, extract_context_vector
from .authorizers import RESEARCH_APPROVAL_KIND, make_research_authorizer
from .bootstrap import install_research_layer, research_for
from .model import (
    REVIEW,
    REVIEW_ALLOWED_TOOLS,
    TREE_STRATEGIES,
    WORK,
    ResearchError,
    model_snapshot,
    normalize_budget,
)
from .service import GRANT_TOOLS, ResearchService
from .tools import register_research_tools

__all__ = [
    "BANDIT_ARMS",
    "GRANT_TOOLS",
    "QuantArmBandit",
    "RESEARCH_APPROVAL_KIND",
    "REVIEW",
    "REVIEW_ALLOWED_TOOLS",
    "ResearchError",
    "ResearchService",
    "TREE_STRATEGIES",
    "WORK",
    "compute_reward",
    "extract_context_vector",
    "install_research_layer",
    "make_research_authorizer",
    "model_snapshot",
    "normalize_budget",
    "register_research_tools",
    "research_for",
]
