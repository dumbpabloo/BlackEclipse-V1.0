"""Native autonomous Research Mode on Eclipse's ONE runtime (opt-in)."""

from .authorizers import RESEARCH_APPROVAL_KIND, make_research_authorizer
from .bootstrap import install_research_layer, research_for
from .model import (
    REVIEW,
    REVIEW_ALLOWED_TOOLS,
    WORK,
    ResearchError,
    model_snapshot,
    normalize_budget,
)
from .service import GRANT_TOOLS, ResearchService
from .tools import register_research_tools

__all__ = [
    "GRANT_TOOLS",
    "RESEARCH_APPROVAL_KIND",
    "REVIEW",
    "REVIEW_ALLOWED_TOOLS",
    "ResearchError",
    "ResearchService",
    "WORK",
    "install_research_layer",
    "make_research_authorizer",
    "model_snapshot",
    "normalize_budget",
    "register_research_tools",
    "research_for",
]
